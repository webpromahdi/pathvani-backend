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
const MAX_PDF_STREAMS_TO_INSPECT = 32;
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

function extractPdfTextFromContentStream(content: string): string[] {
	const chunks: string[] = [];
	const btEtRegex = /BT([\s\S]*?)ET/g;
	for (const blockMatch of content.matchAll(btEtRegex)) {
		const block = blockMatch[1];
		if (!block) {
			continue;
		}
		const literalRegex = /\(((?:\\.|[^\\()])*)\)/g;
		const blockParts: string[] = [];
		for (const litMatch of block.matchAll(literalRegex)) {
			const rawLiteral = litMatch[1];
			if (!rawLiteral) {
				continue;
			}
			const decoded = decodePdfLiteralString(rawLiteral).trim();
			if (decoded.length > 0) {
				blockParts.push(decoded);
			}
		}
		if (blockParts.length > 0) {
			chunks.push(blockParts.join(" "));
		}
	}
	return chunks;
}

function isReadablePlainText(text: string): boolean {
	if (text.length < MIN_MEANINGFUL_TEXT_CHARS) {
		return false;
	}
	let printable = 0;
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
	}
	return printable / text.length >= 0.8;
}

/**
 * Best-effort zero-dependency PDF text extractor.
 * Safely returns `null` for encrypted, scanned, or custom-font-encoded PDFs
 * until an approved dedicated PDF parser (e.g. `pdf-parse`) is plugged in.
 */
function extractSimplePdfPlainText(buffer: Buffer): string | null {
	const latin1 = buffer.toString("latin1");
	if (latin1.includes("/Encrypt")) {
		return null;
	}

	const collected: string[] = extractPdfTextFromContentStream(latin1);

	let inspectedStreams = 0;
	let searchFrom = 0;
	while (inspectedStreams < MAX_PDF_STREAMS_TO_INSPECT) {
		const streamIdx = latin1.indexOf("stream", searchFrom);
		if (streamIdx === -1) {
			break;
		}
		const headerWindow = latin1.slice(Math.max(0, streamIdx - 240), streamIdx);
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
			const streamChunks = extractPdfTextFromContentStream(
				inflated.toString("latin1"),
			);
			collected.push(...streamChunks);
		} catch {
			// Skip unreadable/non-text streams safely
		}
	}

	const joined = collected.join("\n").trim();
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
