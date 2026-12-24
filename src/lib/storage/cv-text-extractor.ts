import crypto from "node:crypto";
import zlib from "node:zlib";
import { getEnvConfig } from "../../config/index.js";
import { compactCvText, redactPiiFromText } from "../ai/pii-sanitizer.js";
import { getRedisClient } from "../redis.js";
import type { AllowedCvMimeType } from "./storage.types.js";

const ZIP_LOCAL_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const MAX_ZIP_ENTRIES = 1024;
const MAX_DECOMPRESSED_XML_BYTES = 2 * 1024 * 1024; // 2 MB cap against zip bombs
const MAX_PDF_STREAMS_TO_INSPECT = 128;
const MAX_PDF_STREAM_OUT_BYTES = 512 * 1024; // 512 KB per PDF stream
const MAX_EXTRACTED_CHARS = 6_000;
const MIN_MEANINGFUL_TEXT_CHARS = 10;

export const CV_TEXT_CACHE_KEY_PREFIX = "pathvani:cv-text";

interface ZipEntryDescriptor {
	name: string;
	compressionMethod: number;
	compressedSize: number;
	uncompressedSize: number;
	localHeaderOffset: number;
}

export interface CvTextExtractor {
	extractText(
		buffer: Buffer,
		mimeType: AllowedCvMimeType,
	): Promise<string | null>;
}

export interface CachedCvTextResult {
	cached: boolean;
	cacheKey: string;
	digest: string;
}

// Local dev/test fallback when Redis is temporarily unavailable
const memoryCvTextCache = new Map<
	string,
	{ value: string; expiresAtMs: number }
>();
let warnedRedisCvFallback = false;
let redisUnavailableUntilMs = 0;
const REDIS_RETRY_COOLDOWN_MS = 15_000;

function normalizeZipPath(name: string): string {
	return name.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

function parseZipCentralDirectory(buffer: Buffer): ZipEntryDescriptor[] | null {
	if (buffer.length < 22) {
		return null;
	}

	const minEocdOffset = Math.max(0, buffer.length - 65_557);
	let eocdOffset = -1;
	for (let offset = buffer.length - 22; offset >= minEocdOffset; offset -= 1) {
		if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) {
			const commentLen = buffer.readUInt16LE(offset + 20);
			if (offset + 22 + commentLen === buffer.length) {
				eocdOffset = offset;
				break;
			}
		}
	}

	if (eocdOffset < 0) {
		return null;
	}

	const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
	const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
	const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

	if (
		totalEntries === 0 ||
		totalEntries > MAX_ZIP_ENTRIES ||
		centralDirOffset + centralDirSize > eocdOffset
	) {
		return null;
	}

	const entries: ZipEntryDescriptor[] = [];
	let offset = centralDirOffset;

	for (let i = 0; i < totalEntries; i += 1) {
		if (offset + 46 > centralDirOffset + centralDirSize) {
			return null;
		}
		if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL_DIR_SIG) {
			return null;
		}

		const compressionMethod = buffer.readUInt16LE(offset + 10);
		const compressedSize = buffer.readUInt32LE(offset + 20);
		const uncompressedSize = buffer.readUInt32LE(offset + 24);
		const fileNameLength = buffer.readUInt16LE(offset + 28);
		const extraLength = buffer.readUInt16LE(offset + 30);
		const commentLength = buffer.readUInt16LE(offset + 32);
		const localHeaderOffset = buffer.readUInt32LE(offset + 42);

		const nameStart = offset + 46;
		const nameEnd = nameStart + fileNameLength;
		const nextOffset = nameEnd + extraLength + commentLength;
		if (nextOffset > centralDirOffset + centralDirSize) {
			return null;
		}

		const name = buffer.subarray(nameStart, nameEnd).toString("utf8");
		entries.push({
			name,
			compressionMethod,
			compressedSize,
			uncompressedSize,
			localHeaderOffset,
		});

		offset = nextOffset;
	}

	return entries;
}

function parseZipLocalHeaders(buffer: Buffer): ZipEntryDescriptor[] {
	const entries: ZipEntryDescriptor[] = [];
	let offset = 0;

	while (
		entries.length < MAX_ZIP_ENTRIES &&
		offset + 30 <= buffer.length &&
		buffer.readUInt32LE(offset) === ZIP_LOCAL_HEADER_SIG
	) {
		const flags = buffer.readUInt16LE(offset + 6);
		const compressionMethod = buffer.readUInt16LE(offset + 8);
		const compressedSize = buffer.readUInt32LE(offset + 18);
		const uncompressedSize = buffer.readUInt32LE(offset + 22);
		const fileNameLength = buffer.readUInt16LE(offset + 26);
		const extraLength = buffer.readUInt16LE(offset + 28);

		const nameStart = offset + 30;
		const nameEnd = nameStart + fileNameLength;
		const dataStart = nameEnd + extraLength;
		if (dataStart > buffer.length) {
			break;
		}

		const usesDataDescriptor = (flags & 0x08) !== 0;
		if (!usesDataDescriptor && dataStart + compressedSize > buffer.length) {
			break;
		}

		const name = buffer.subarray(nameStart, nameEnd).toString("utf8");
		entries.push({
			name,
			compressionMethod,
			compressedSize,
			uncompressedSize,
			localHeaderOffset: offset,
		});

		if (usesDataDescriptor && compressedSize === 0) {
			break;
		}

		const nextOffset = dataStart + compressedSize;
		if (nextOffset <= offset || nextOffset > buffer.length) {
			break;
		}
		offset = nextOffset;
	}

	return entries;
}

function parseZipEntries(buffer: Buffer): ZipEntryDescriptor[] {
	if (buffer.length < 30 || buffer.readUInt32LE(0) !== ZIP_LOCAL_HEADER_SIG) {
		return [];
	}

	const fromCentralDir = parseZipCentralDirectory(buffer);
	if (fromCentralDir && fromCentralDir.length > 0) {
		return fromCentralDir;
	}

	return parseZipLocalHeaders(buffer);
}

/**
 * Verifies that a buffer has valid ZIP `PK\x03\x04` structure and contains the
 * required DOCX `word/document.xml` entry (rejecting spoofed `.zip` or `.xlsx` uploads).
 */
export function isValidDocxZip(buffer: Buffer): boolean {
	const entries = parseZipEntries(buffer);
	return entries.some(
		(entry) => normalizeZipPath(entry.name) === "word/document.xml",
	);
}

function extractZipEntryBuffer(
	buffer: Buffer,
	targetEntryName: string,
	maxUncompressedBytes: number = MAX_DECOMPRESSED_XML_BYTES,
): Buffer | null {
	const normalizedTarget = normalizeZipPath(targetEntryName);
	const entries = parseZipEntries(buffer);
	const match = entries.find(
		(entry) => normalizeZipPath(entry.name) === normalizedTarget,
	);
	if (!match) {
		return null;
	}

	if (match.uncompressedSize > maxUncompressedBytes) {
		return null;
	}

	const lhOffset = match.localHeaderOffset;
	if (
		lhOffset + 30 > buffer.length ||
		buffer.readUInt32LE(lhOffset) !== ZIP_LOCAL_HEADER_SIG
	) {
		return null;
	}

	const localNameLength = buffer.readUInt16LE(lhOffset + 26);
	const localExtraLength = buffer.readUInt16LE(lhOffset + 28);
	const dataStart = lhOffset + 30 + localNameLength + localExtraLength;
	const dataEnd = dataStart + match.compressedSize;
	if (dataStart > buffer.length || dataEnd > buffer.length) {
		return null;
	}

	const payload = buffer.subarray(dataStart, dataEnd);
	if (match.compressionMethod === 0) {
		return payload;
	}
	if (match.compressionMethod === 8) {
		try {
			return zlib.inflateRawSync(payload, {
				maxOutputLength: maxUncompressedBytes,
			});
		} catch {
			return null;
		}
	}

	return null;
}

function decodeXmlEntities(text: string): string {
	return text
		.replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: "";
		})
		.replace(/&#(\d+);/g, (_match, dec: string) => {
			const code = Number.parseInt(dec, 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: "";
		})
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

function extractDocxPlainText(buffer: Buffer): string | null {
	const xmlBuffer = extractZipEntryBuffer(buffer, "word/document.xml");
	if (!xmlBuffer || xmlBuffer.byteLength === 0) {
		return null;
	}

	const xml = xmlBuffer.toString("utf8");
	const withBreaks = xml
		.replace(/<\/w:p>/g, "\n")
		.replace(/<\/w:tr>/g, "\n")
		.replace(/<w:(?:br|cr)\b[^>]*\/?>/g, "\n")
		.replace(/<w:tab\b[^>]*\/?>/g, " ")
		.replace(/<\/w:tc>/g, " ");

	const stripped = withBreaks.replace(/<[^>]+>/g, "");
	const decoded = decodeXmlEntities(stripped).trim();
	return decoded.length >= MIN_MEANINGFUL_TEXT_CHARS ? decoded : null;
}

function decodePdfLiteralString(raw: string): string {
	let output = "";
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i];
		if (ch !== "\\") {
			output += ch;
			continue;
		}
		const next = raw[i + 1];
		if (next === undefined) {
			break;
		}
		i += 1;
		switch (next) {
			case "n":
				output += "\n";
				break;
			case "r":
				output += "\r";
				break;
			case "t":
				output += "\t";
				break;
			case "b":
				output += "\b";
				break;
			case "f":
				output += "\f";
				break;
			case "(":
			case ")":
			case "\\":
				output += next;
				break;
			case "\n":
				break;
			case "\r":
				if (raw[i + 1] === "\n") {
					i += 1;
				}
				break;
			default: {
				// Octal escape sequence (\ddd)
				if (next >= "0" && next <= "7") {
					let octal = next;
					for (let k = 0; k < 2; k += 1) {
						const digit = raw[i + 1];
						if (digit !== undefined && digit >= "0" && digit <= "7") {
							octal += digit;
							i += 1;
						} else {
							break;
						}
					}
					output += String.fromCharCode(Number.parseInt(octal, 8));
				} else {
					output += next;
				}
				break;
			}
		}
	}
	return output;
}

function decodeUtf16BeHex(hex: string): string {
	let output = "";
	for (let i = 0; i + 3 < hex.length; i += 4) {
		const codeUnit = Number.parseInt(hex.slice(i, i + 4), 16);
		if (Number.isFinite(codeUnit) && codeUnit > 0) {
			output += String.fromCharCode(codeUnit);
		}
	}
	return output;
}

function parsePdfToUnicodeCMap(
	cmapText: string,
	cmap: Map<string, string>,
): void {
	// Parse beginbfchar ... endbfchar pairs: <srcHex> <dstUnicodeHex>
	const bfCharBlocks = cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
	for (const match of bfCharBlocks) {
		const block = match[1];
		if (!block) continue;
		const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
		for (const pair of block.matchAll(pairRegex)) {
			const srcHex = pair[1]?.toUpperCase();
			const dstHex = pair[2]?.toUpperCase();
			if (!srcHex || !dstHex) continue;
			const decoded =
				dstHex.length >= 4
					? decodeUtf16BeHex(dstHex)
					: String.fromCharCode(Number.parseInt(dstHex, 16));
			if (decoded) {
				cmap.set(srcHex, decoded);
			}
		}
	}

	// Parse beginbfrange ... endbfrange entries
	const bfRangeBlocks = cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
	for (const match of bfRangeBlocks) {
		const block = match[1];
		if (!block) continue;
		const lineRegex =
			/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]+)\])/g;
		for (const entry of block.matchAll(lineRegex)) {
			const startHex = entry[1]?.toUpperCase();
			const endHex = entry[2]?.toUpperCase();
			const baseDstHex = entry[3]?.toUpperCase();
			const arraySpec = entry[4];
			if (!startHex || !endHex) continue;

			const startCode = Number.parseInt(startHex, 16);
			const endCode = Number.parseInt(endHex, 16);
			const keyWidth = startHex.length;
			if (
				!Number.isFinite(startCode) ||
				!Number.isFinite(endCode) ||
				endCode < startCode ||
				endCode - startCode > 512
			) {
				continue;
			}

			if (baseDstHex) {
				const baseDst = Number.parseInt(baseDstHex, 16);
				if (!Number.isFinite(baseDst)) continue;
				for (let code = startCode; code <= endCode; code += 1) {
					const srcKey = code
						.toString(16)
						.toUpperCase()
						.padStart(keyWidth, "0");
					const dstCode = baseDst + (code - startCode);
					if (dstCode > 0 && dstCode <= 0x10ffff) {
						cmap.set(srcKey, String.fromCodePoint(dstCode));
					}
				}
			} else if (arraySpec) {
				const items = Array.from(arraySpec.matchAll(/<([0-9a-fA-F]+)>/g));
				for (
					let offset = 0;
					offset < items.length && startCode + offset <= endCode;
					offset += 1
				) {
					const dstHex = items[offset]?.[1]?.toUpperCase();
					if (!dstHex) continue;
					const srcKey = (startCode + offset)
						.toString(16)
						.toUpperCase()
						.padStart(keyWidth, "0");
					const decoded =
						dstHex.length >= 4
							? decodeUtf16BeHex(dstHex)
							: String.fromCharCode(Number.parseInt(dstHex, 16));
					if (decoded) {
						cmap.set(srcKey, decoded);
					}
				}
			}
		}
	}
}

function decodePdfHexString(
	rawHex: string,
	toUnicodeCMap: ReadonlyMap<string, string>,
): string {
	const cleaned = rawHex.replace(/\s+/g, "").toUpperCase();
	if (!cleaned) return "";
	const evenHex = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;

	// UTF-16BE with BOM
	if (evenHex.startsWith("FEFF") && evenHex.length >= 8) {
		return decodeUtf16BeHex(evenHex.slice(4));
	}

	if (toUnicodeCMap.size > 0) {
		// Try 2-byte glyph IDs first (standard for Type0/CID fonts from Word/Google Docs/Chrome)
		if (evenHex.length % 4 === 0) {
			let mapped2 = "";
			let hits2 = 0;
			const units = evenHex.length / 4;
			for (let i = 0; i < evenHex.length; i += 4) {
				const token = evenHex.slice(i, i + 4);
				const mapped = toUnicodeCMap.get(token);
				if (mapped !== undefined) {
					mapped2 += mapped;
					hits2 += 1;
				}
			}
			if (hits2 > 0 && hits2 >= units * 0.5) {
				return mapped2;
			}
		}

		// Try 1-byte glyph codes
		let mapped1 = "";
		let hits1 = 0;
		const bytes = evenHex.length / 2;
		for (let i = 0; i < evenHex.length; i += 2) {
			const token = evenHex.slice(i, i + 2);
			const mapped = toUnicodeCMap.get(token);
			if (mapped !== undefined) {
				mapped1 += mapped;
				hits1 += 1;
			}
		}
		if (hits1 > 0 && hits1 >= bytes * 0.5) {
			return mapped1;
		}
	}

	// Fallback: direct ASCII/Latin-1 bytes when readable
	let ascii = "";
	for (let i = 0; i + 1 < evenHex.length; i += 2) {
		const byte = Number.parseInt(evenHex.slice(i, i + 2), 16);
		if (
			byte === 9 ||
			byte === 10 ||
			byte === 13 ||
			(byte >= 32 && byte <= 126)
		) {
			ascii += String.fromCharCode(byte);
		}
	}
	return ascii;
}

function extractPdfTextFromContentStream(
	content: string,
	toUnicodeCMap: ReadonlyMap<string, string>,
): string[] {
	const chunks: string[] = [];
	const btEtRegex = /BT([\s\S]*?)ET/g;
	for (const blockMatch of content.matchAll(btEtRegex)) {
		const block = blockMatch[1];
		if (!block) {
			continue;
		}

		const blockLines: string[] = [];
		let currentLine = "";

		// Tokenize TJ arrays, literal strings (...), hex strings <...>, and line-break operators
		const tokenRegex =
			/\[((?:[^[\]]|\((?:\\.|[^\\()])*\))*)\]\s*TJ|\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]+)>\s*(?:Tj|'|")|\b(?:T\*|TD|Td)\b/g;

		for (const match of block.matchAll(tokenRegex)) {
			const tjArray = match[1];
			const literal = match[2];
			const hex = match[3];

			if (tjArray !== undefined) {
				const innerRegex =
					/\(((?:\\.|[^\\()])*)\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g;
				for (const item of tjArray.matchAll(innerRegex)) {
					if (item[1] !== undefined) {
						currentLine += decodePdfLiteralString(item[1]);
					} else if (item[2] !== undefined) {
						currentLine += decodePdfHexString(item[2], toUnicodeCMap);
					} else if (item[3] !== undefined) {
						const kern = Number.parseFloat(item[3]);
						if (
							Number.isFinite(kern) &&
							kern <= -120 &&
							currentLine.length > 0 &&
							!currentLine.endsWith(" ")
						) {
							currentLine += " ";
						}
					}
				}
			} else if (literal !== undefined) {
				currentLine += decodePdfLiteralString(literal);
			} else if (hex !== undefined) {
				currentLine += decodePdfHexString(hex, toUnicodeCMap);
			} else {
				// Line/position break operator (T*, Td, TD)
				const trimmed = currentLine.trim();
				if (trimmed.length > 0) {
					blockLines.push(trimmed);
				}
				currentLine = "";
			}
		}

		const trailing = currentLine.trim();
		if (trailing.length > 0) {
			blockLines.push(trailing);
		}

		if (blockLines.length > 0) {
			chunks.push(blockLines.join("\n"));
		}
	}
	return chunks;
}

function isReadablePlainText(text: string): boolean {
	if (text.length < MIN_MEANINGFUL_TEXT_CHARS) {
		return false;
	}
	let printable = 0;
	let alphaNum = 0;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (
			code === 9 ||
			code === 10 ||
			code === 13 ||
			(code >= 32 && code <= 126) ||
			code >= 160
		) {
			printable += 1;
		}
		if (
			(code >= 48 && code <= 57) ||
			(code >= 65 && code <= 90) ||
			(code >= 97 && code <= 122)
		) {
			alphaNum += 1;
		}
	}
	return printable / text.length >= 0.8 && alphaNum >= 6;
}

/**
 * Pure-TypeScript zero-dependency PDF text extractor supporting:
 * - Uncompressed and `/FlateDecode` streams (up to 128 streams, 512 KB cap each)
 * - Literal strings `(...)`, hex strings `<...>`, UTF-16BE BOM, and `TJ` arrays
 * - `/ToUnicode` CMap `beginbfchar`/`beginbfrange` decoding (Google Docs, Word, LaTeX, Chrome PDFs)
 * Safely returns `null` for encrypted or image-only/scanned PDFs without fabricating text.
 */
function extractSimplePdfPlainText(buffer: Buffer): string | null {
	const latin1 = buffer.toString("latin1");
	if (latin1.includes("/Encrypt")) {
		return null;
	}

	const toUnicodeCMap = new Map<string, string>();
	parsePdfToUnicodeCMap(latin1, toUnicodeCMap);

	const inflatedStreams: string[] = [];
	let inspectedStreams = 0;
	let searchFrom = 0;
	while (inspectedStreams < MAX_PDF_STREAMS_TO_INSPECT) {
		const streamIdx = latin1.indexOf("stream", searchFrom);
		if (streamIdx === -1) {
			break;
		}
		const headerWindow = latin1.slice(Math.max(0, streamIdx - 280), streamIdx);
		let dataStart = streamIdx + 6;
		if (latin1[dataStart] === "\r" && latin1[dataStart + 1] === "\n") {
			dataStart += 2;
		} else if (latin1[dataStart] === "\n" || latin1[dataStart] === "\r") {
			dataStart += 1;
		} else {
			searchFrom = streamIdx + 6;
			continue;
		}

		const endIdx = latin1.indexOf("endstream", dataStart);
		if (endIdx === -1) {
			break;
		}
		searchFrom = endIdx + 9;

		if (!headerWindow.includes("/FlateDecode")) {
			continue;
		}

		inspectedStreams += 1;
		const compressed = buffer.subarray(dataStart, endIdx);
		try {
			const inflated = zlib.inflateSync(compressed, {
				maxOutputLength: MAX_PDF_STREAM_OUT_BYTES,
			});
			const streamText = inflated.toString("latin1");
			if (
				streamText.includes("beginbfchar") ||
				streamText.includes("beginbfrange")
			) {
				parsePdfToUnicodeCMap(streamText, toUnicodeCMap);
			} else if (streamText.includes("BT") && streamText.includes("ET")) {
				inflatedStreams.push(streamText);
			}
		} catch {
			// Skip unreadable/non-text streams safely
		}
	}

	const collected: string[] = [
		...extractPdfTextFromContentStream(latin1, toUnicodeCMap),
	];
	for (const streamText of inflatedStreams) {
		collected.push(
			...extractPdfTextFromContentStream(streamText, toUnicodeCMap),
		);
	}

	const joined = collected
		.join("\n")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return isReadablePlainText(joined) ? joined : null;
}

/**
 * Built-in zero-dependency CV text extractor supporting DOCX (`word/document.xml`)
 * via Node's `zlib` and safe best-effort extraction for uncompressed/FlateDecode PDFs.
 * Complex/encrypted PDFs cleanly return `null`.
 */
export class DefaultCvTextExtractor implements CvTextExtractor {
	async extractText(
		buffer: Buffer,
		mimeType: AllowedCvMimeType,
	): Promise<string | null> {
		try {
			if (
				mimeType ===
				"application/vnd.openxmlformats-officedocument.wordprocessingml.document"
			) {
				return extractDocxPlainText(buffer);
			}
			if (mimeType === "application/pdf") {
				return extractSimplePdfPlainText(buffer);
			}
			return null;
		} catch {
			return null;
		}
	}
}

const defaultExtractor: CvTextExtractor = new DefaultCvTextExtractor();
let activeExtractor: CvTextExtractor = defaultExtractor;

export function getCvTextExtractor(): CvTextExtractor {
	return activeExtractor;
}

export function setCvTextExtractor(extractor: CvTextExtractor): void {
	activeExtractor = extractor;
}

export function resetCvTextExtractor(): void {
	activeExtractor = defaultExtractor;
}

export function buildCvTextCacheKey(enrollmentId: string): string {
	return `${CV_TEXT_CACHE_KEY_PREFIX}:${enrollmentId}`;
}

export async function extractRedactedCvText(
	buffer: Buffer,
	mimeType: AllowedCvMimeType,
	maxChars: number = MAX_EXTRACTED_CHARS,
): Promise<string | null> {
	const rawText = await activeExtractor.extractText(buffer, mimeType);
	if (!rawText) {
		return null;
	}
	const compacted = compactCvText(rawText, maxChars);
	const redacted = redactPiiFromText(compacted).trim();
	return redacted.length >= MIN_MEANINGFUL_TEXT_CHARS ? redacted : null;
}

async function tryGetRedisForCvCache() {
	if (Date.now() < redisUnavailableUntilMs) {
		return null;
	}
	try {
		return await getRedisClient();
	} catch (error) {
		redisUnavailableUntilMs = Date.now() + REDIS_RETRY_COOLDOWN_MS;
		const env = getEnvConfig();
		if (!warnedRedisCvFallback) {
			warnedRedisCvFallback = true;
			console.warn(
				env.NODE_ENV === "production"
					? "[Storage] Redis unavailable in production; skipping ephemeral CV text cache."
					: "[Storage] Redis unavailable in non-production; using in-memory CV text cache fallback:",
				error instanceof Error ? error.message : "Unknown error",
			);
		}
		return null;
	}
}

/**
 * Stores redacted, compacted CV plain text ephemerally in Redis under
 * `pathvani:cv-text:<enrollmentId>` with TTL matching `cvAsset.expiresAt`.
 * Raw CV text is never persisted permanently in PostgreSQL (Doc §12.2, §12.7).
 */
export async function cacheExtractedCvText(
	enrollmentId: string,
	redactedText: string,
	expiresAt: Date,
): Promise<CachedCvTextResult> {
	const cacheKey = buildCvTextCacheKey(enrollmentId);
	const digest = crypto.createHash("sha256").update(redactedText).digest("hex");
	const ttlSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);

	if (ttlSeconds <= 0) {
		return { cached: false, cacheKey, digest };
	}

	const redis = await tryGetRedisForCvCache();
	if (redis) {
		try {
			await redis.set(cacheKey, redactedText, { EX: ttlSeconds });
			return { cached: true, cacheKey, digest };
		} catch (error) {
			console.warn(
				"[Storage] Failed to write CV text to Redis cache:",
				error instanceof Error ? error.message : "Unknown error",
			);
			return { cached: false, cacheKey, digest };
		}
	}

	const env = getEnvConfig();
	if (env.NODE_ENV !== "production") {
		memoryCvTextCache.set(cacheKey, {
			value: redactedText,
			expiresAtMs: expiresAt.getTime(),
		});
		return { cached: true, cacheKey, digest };
	}

	return { cached: false, cacheKey, digest };
}

export async function getCachedCvText(
	enrollmentId: string,
	cacheKey?: string,
): Promise<string | null> {
	const key = cacheKey ?? buildCvTextCacheKey(enrollmentId);
	const redis = await tryGetRedisForCvCache();
	if (redis) {
		try {
			const cached = await redis.get(key);
			return cached ?? null;
		} catch {
			return null;
		}
	}

	const env = getEnvConfig();
	if (env.NODE_ENV !== "production") {
		const entry = memoryCvTextCache.get(key);
		if (!entry) {
			return null;
		}
		if (entry.expiresAtMs <= Date.now()) {
			memoryCvTextCache.delete(key);
			return null;
		}
		return entry.value;
	}

	return null;
}

export async function deleteCachedCvText(
	enrollmentId: string,
	cacheKey?: string,
): Promise<void> {
	const key = cacheKey ?? buildCvTextCacheKey(enrollmentId);
	memoryCvTextCache.delete(key);

	const redis = await tryGetRedisForCvCache();
	if (redis) {
		try {
			await redis.del(key);
		} catch {
			// Best-effort cleanup
		}
	}
}

export function clearMemoryCvTextCache(): void {
	memoryCvTextCache.clear();
}
