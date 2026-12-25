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
const MAX_EXTRACTED_CHARS = 12_000;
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
	const entries = parseZipEntries(buffer);
	const targetNames = [
		...entries
			.map((entry) => entry.name)
			.filter((name) => /^word\/header\d*\.xml$/i.test(normalizeZipPath(name)))
			.sort(),
		"word/document.xml",
		...entries
			.map((entry) => entry.name)
			.filter((name) => /^word\/footer\d*\.xml$/i.test(normalizeZipPath(name)))
			.sort(),
	];

	const parts: string[] = [];
	const seen = new Set<string>();
	for (const entryName of targetNames) {
		const key = normalizeZipPath(entryName);
		if (seen.has(key)) continue;
		seen.add(key);

		const xmlBuffer = extractZipEntryBuffer(buffer, entryName);
		if (!xmlBuffer || xmlBuffer.byteLength === 0) {
			continue;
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
		if (decoded.length > 0) {
			parts.push(decoded);
		}
	}

	const combined = parts.join("\n").trim();
	return combined.length >= MIN_MEANINGFUL_TEXT_CHARS ? combined : null;
}

const WIN_ANSI_EXTENDED: Readonly<Record<number, string>> = {
	128: "€",
	130: ",",
	131: "f",
	132: '"',
	133: "...",
	136: "^",
	137: "%",
	139: "<",
	145: "'",
	146: "'",
	147: '"',
	148: '"',
	149: "•",
	150: "-",
	151: "-",
	152: "~",
	153: "TM",
	155: ">",
};

function decodePdfByteToChar(byte: number): string {
	const mapped = WIN_ANSI_EXTENDED[byte];
	if (mapped !== undefined) return mapped;
	return String.fromCharCode(byte);
}

function normalizeExtractedPdfText(text: string): string {
	return text
		.normalize("NFKC")
		.replace(/\u00A0/g, " ")
		.replace(/[\u200B-\u200D\uFEFF]/g, "");
}

function decodePdfLiteralStringWithBytes(raw: string): {
	text: string;
	bytes: number[];
} {
	let output = "";
	const bytes: number[] = [];
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i];
		if (ch !== "\\") {
			const code = raw.charCodeAt(i);
			bytes.push(code & 0xff);
			output += code >= 0x80 && code <= 0x9f ? decodePdfByteToChar(code) : ch;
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
				bytes.push(10);
				break;
			case "r":
				output += "\r";
				bytes.push(13);
				break;
			case "t":
				output += "\t";
				bytes.push(9);
				break;
			case "b":
				output += "\b";
				bytes.push(8);
				break;
			case "f":
				output += "\f";
				bytes.push(12);
				break;
			case "(":
			case ")":
			case "\\":
				output += next;
				bytes.push(next.charCodeAt(0));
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
					const byte = Number.parseInt(octal, 8) & 0xff;
					bytes.push(byte);
					output += decodePdfByteToChar(byte);
				} else {
					bytes.push(next.charCodeAt(0) & 0xff);
					output += next;
				}
				break;
			}
		}
	}
	return { text: output, bytes };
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

interface PdfFontInfo {
	toUnicodeCMap?: ReadonlyMap<string, string>;
	widthsByCode?: ReadonlyMap<number, number>;
	defaultWidth?: number;
	isCidFont: boolean;
}

type PdfMatrix = [number, number, number, number, number, number];

const IDENTITY_MATRIX: PdfMatrix = [1, 0, 0, 1, 0, 0];

function multiplyPdfMatrices(a: PdfMatrix, b: PdfMatrix): PdfMatrix {
	return [
		a[0] * b[0] + a[1] * b[2],
		a[0] * b[1] + a[1] * b[3],
		a[2] * b[0] + a[3] * b[2],
		a[2] * b[1] + a[3] * b[3],
		a[4] * b[0] + a[5] * b[2] + b[4],
		a[4] * b[1] + a[5] * b[3] + b[5],
	];
}

function estimateProportionalCharWidth(ch: string): number {
	if (ch === " " || ch === "\t") return 278;
	if (
		ch === "i" ||
		ch === "l" ||
		ch === "I" ||
		ch === "j" ||
		ch === "." ||
		ch === "," ||
		ch === ":" ||
		ch === ";" ||
		ch === "!" ||
		ch === "|" ||
		ch === "'"
	) {
		return 278;
	}
	if (
		ch === "f" ||
		ch === "t" ||
		ch === "r" ||
		ch === "(" ||
		ch === ")" ||
		ch === "[" ||
		ch === "]" ||
		ch === "-" ||
		ch === "/"
	) {
		return 333;
	}
	if (ch === "m" || ch === "w" || ch === "M" || ch === "W" || ch === "@") {
		return 833;
	}
	if (ch >= "A" && ch <= "Z") return 667;
	return 556;
}

function estimateStringWidthUnits(text: string): number {
	let total = 0;
	for (let i = 0; i < text.length; i += 1) {
		total += estimateProportionalCharWidth(text[i] ?? "a");
	}
	return total;
}

function decodePdfHexStringWithMetrics(
	rawHex: string,
	toUnicodeCMap: ReadonlyMap<string, string>,
	fontInfo?: PdfFontInfo,
): { text: string; widthUnits: number; spaceCount: number; charCount: number } {
	const cleaned = rawHex.replace(/\s+/g, "").toUpperCase();
	if (!cleaned) {
		return { text: "", widthUnits: 0, spaceCount: 0, charCount: 0 };
	}
	const evenHex = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;

	const widths = fontInfo?.widthsByCode;
	const defaultWidth = fontInfo?.defaultWidth;

	const measureCode = (code: number, decodedChar: string): number => {
		const w = widths?.get(code);
		if (w !== undefined) return w;
		if (defaultWidth !== undefined && fontInfo?.isCidFont) return defaultWidth;
		return estimateStringWidthUnits(decodedChar);
	};

	// UTF-16BE with BOM
	if (evenHex.startsWith("FEFF") && evenHex.length >= 8) {
		const text = decodeUtf16BeHex(evenHex.slice(4));
		let spaces = 0;
		for (const ch of text) {
			if (ch === " ") spaces += 1;
		}
		return {
			text,
			widthUnits: estimateStringWidthUnits(text),
			spaceCount: spaces,
			charCount: text.length,
		};
	}

	if (toUnicodeCMap.size > 0) {
		// Try 2-byte glyph IDs first (standard for Type0/CID fonts from Word/Google Docs/Chrome)
		if (evenHex.length % 4 === 0) {
			let mapped2 = "";
			let hits2 = 0;
			let widthUnits2 = 0;
			let spaceCount2 = 0;
			const units = evenHex.length / 4;
			for (let i = 0; i < evenHex.length; i += 4) {
				const token = evenHex.slice(i, i + 4);
				const mapped = toUnicodeCMap.get(token);
				if (mapped !== undefined) {
					mapped2 += mapped;
					hits2 += 1;
					const cid = Number.parseInt(token, 16);
					widthUnits2 += measureCode(cid, mapped);
					if (mapped === " ") spaceCount2 += 1;
				}
			}
			if (hits2 > 0 && hits2 >= units * 0.5) {
				return {
					text: mapped2,
					widthUnits: widthUnits2,
					spaceCount: spaceCount2,
					charCount: hits2,
				};
			}
		}

		// Try 1-byte glyph codes
		let mapped1 = "";
		let hits1 = 0;
		let widthUnits1 = 0;
		let spaceCount1 = 0;
		const bytes = evenHex.length / 2;
		for (let i = 0; i < evenHex.length; i += 2) {
			const token = evenHex.slice(i, i + 2);
			const mapped = toUnicodeCMap.get(token);
			if (mapped !== undefined) {
				mapped1 += mapped;
				hits1 += 1;
				const code = Number.parseInt(token, 16);
				widthUnits1 += measureCode(code, mapped);
				if (mapped === " ") spaceCount1 += 1;
			}
		}
		if (hits1 > 0 && hits1 >= bytes * 0.5) {
			return {
				text: mapped1,
				widthUnits: widthUnits1,
				spaceCount: spaceCount1,
				charCount: hits1,
			};
		}
	}

	// Fallback: direct ASCII/Latin-1 bytes when readable
	let ascii = "";
	let widthUnits = 0;
	let spaceCount = 0;
	for (let i = 0; i + 1 < evenHex.length; i += 2) {
		const byte = Number.parseInt(evenHex.slice(i, i + 2), 16);
		if (
			byte === 9 ||
			byte === 10 ||
			byte === 13 ||
			(byte >= 32 && byte <= 126) ||
			(byte >= 0x80 && byte <= 0x9f)
		) {
			const ch = decodePdfByteToChar(byte);
			ascii += ch;
			widthUnits += measureCode(byte, ch);
			if (ch === " ") spaceCount += 1;
		}
	}
	return { text: ascii, widthUnits, spaceCount, charCount: ascii.length };
}

type PdfStreamToken =
	| { kind: "number"; value: number }
	| { kind: "name"; value: string }
	| { kind: "string"; value: string }
	| { kind: "hex"; value: string }
	| { kind: "array"; items: PdfStreamToken[] }
	| { kind: "operator"; value: string };

function isPdfDelimiter(code: number): boolean {
	return (
		code <= 32 ||
		code === 40 || // (
		code === 41 || // )
		code === 60 || // <
		code === 62 || // >
		code === 91 || // [
		code === 93 || // ]
		code === 123 || // {
		code === 125 || // }
		code === 47 || // /
		code === 37 // %
	);
}

function tokenizePdfContentStream(content: string): PdfStreamToken[] {
	const tokens: PdfStreamToken[] = [];
	const len = content.length;
	let i = 0;

	const readToken = (): PdfStreamToken | null => {
		while (i < len) {
			const code = content.charCodeAt(i);
			if (code <= 32) {
				i += 1;
				continue;
			}
			// Comment % ... EOL
			if (code === 37) {
				while (
					i < len &&
					content.charCodeAt(i) !== 10 &&
					content.charCodeAt(i) !== 13
				) {
					i += 1;
				}
				continue;
			}
			break;
		}

		if (i >= len) return null;
		const code = content.charCodeAt(i);

		// Literal string (...)
		if (code === 40) {
			i += 1;
			const start = i;
			let depth = 1;
			while (i < len && depth > 0) {
				const c = content.charCodeAt(i);
				if (c === 92) {
					i += 2;
					continue;
				}
				if (c === 40) depth += 1;
				else if (c === 41) depth -= 1;
				i += 1;
			}
			const raw = content.slice(start, depth === 0 ? i - 1 : i);
			return { kind: "string", value: raw };
		}

		// Dictionary << ... >> or Hex string <...>
		if (code === 60) {
			if (content.charCodeAt(i + 1) === 60) {
				i += 2;
				let dictDepth = 1;
				while (i < len && dictDepth > 0) {
					if (content.charCodeAt(i) === 40) {
						readToken();
						continue;
					}
					if (
						content.charCodeAt(i) === 60 &&
						content.charCodeAt(i + 1) === 60
					) {
						dictDepth += 1;
						i += 2;
						continue;
					}
					if (
						content.charCodeAt(i) === 62 &&
						content.charCodeAt(i + 1) === 62
					) {
						dictDepth -= 1;
						i += 2;
						continue;
					}
					i += 1;
				}
				return { kind: "operator", value: "<<>>" };
			}
			i += 1;
			const start = i;
			while (i < len && content.charCodeAt(i) !== 62) {
				i += 1;
			}
			const rawHex = content.slice(start, i);
			if (i < len && content.charCodeAt(i) === 62) i += 1;
			return { kind: "hex", value: rawHex };
		}

		// Array [...]
		if (code === 91) {
			i += 1;
			const items: PdfStreamToken[] = [];
			while (i < len) {
				while (i < len && content.charCodeAt(i) <= 32) i += 1;
				if (i >= len) break;
				if (content.charCodeAt(i) === 93) {
					i += 1;
					break;
				}
				const item = readToken();
				if (!item) break;
				items.push(item);
			}
			return { kind: "array", items };
		}

		// Stray closing delimiters
		if (
			code === 93 ||
			code === 62 ||
			code === 41 ||
			code === 123 ||
			code === 125
		) {
			i += 1;
			return { kind: "operator", value: content[i - 1] ?? "" };
		}

		// Name /Foo
		if (code === 47) {
			i += 1;
			const start = i;
			while (i < len && !isPdfDelimiter(content.charCodeAt(i))) {
				i += 1;
			}
			return { kind: "name", value: content.slice(start, i) };
		}

		// Number or operator
		const start = i;
		while (i < len && !isPdfDelimiter(content.charCodeAt(i))) {
			i += 1;
		}
		const word = content.slice(start, i);
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
			const num = Number.parseFloat(word);
			if (Number.isFinite(num)) {
				return { kind: "number", value: num };
			}
		}
		return { kind: "operator", value: word };
	};

	while (i < len) {
		const token = readToken();
		if (!token) break;
		tokens.push(token);
	}

	return tokens;
}

interface PdfTextRun {
	pageX: number;
	pageEndX: number;
	pageY: number;
	fontSize: number;
	text: string;
}

function extractPdfTextFromContentStream(
	content: string,
	fallbackCMap: ReadonlyMap<string, string>,
	fontInfos?: ReadonlyMap<string, PdfFontInfo>,
): string[] {
	if (!content.includes("BT") || !content.includes("ET")) {
		return [];
	}

	const tokens = tokenizePdfContentStream(content);
	const runs: PdfTextRun[] = [];

	let ctm: PdfMatrix = [...IDENTITY_MATRIX];
	const ctmStack: PdfMatrix[] = [];
	let inText = false;
	let tm: PdfMatrix = [...IDENTITY_MATRIX];
	let tlm: PdfMatrix = [...IDENTITY_MATRIX];
	let activeFontInfo: PdfFontInfo | undefined;
	let activeCMap: ReadonlyMap<string, string> = fallbackCMap;
	let fontSize = 12;
	let textLeading = 0;
	let charSpace = 0;
	let wordSpace = 0;
	let horizScale = 1;

	const operands: PdfStreamToken[] = [];

	const popNumber = (): number | null => {
		const tok = operands.pop();
		return tok?.kind === "number" ? tok.value : null;
	};

	const emitStringToken = (tok: PdfStreamToken): void => {
		const trm = multiplyPdfMatrices(tm, ctm);
		const pageX = trm[4];
		const pageY = trm[5];
		const scaleX = Math.hypot(trm[0], trm[1]) || 1;
		const scaleY = Math.hypot(trm[2], trm[3]) || 1;
		const effectiveFontSize = Math.max(4, Math.abs(fontSize) * scaleY);

		let decodedText = "";
		let widthUnits = 0;
		let spaceCount = 0;
		let charCount = 0;

		if (tok.kind === "string") {
			const { text, bytes } = decodePdfLiteralStringWithBytes(tok.value);
			decodedText = text;
			charCount = bytes.length;
			const widths = activeFontInfo?.widthsByCode;
			for (let idx = 0; idx < bytes.length; idx += 1) {
				const byte = bytes[idx] ?? 0;
				const ch = text[idx] ?? "";
				if (ch === " ") spaceCount += 1;
				const w = widths?.get(byte);
				widthUnits +=
					w !== undefined ? w : estimateProportionalCharWidth(ch || "a");
			}
		} else if (tok.kind === "hex") {
			const res = decodePdfHexStringWithMetrics(
				tok.value,
				activeCMap,
				activeFontInfo,
			);
			decodedText = res.text;
			widthUnits = res.widthUnits;
			spaceCount = res.spaceCount;
			charCount = res.charCount;
		} else {
			return;
		}

		const absFontSize = Math.abs(fontSize) || 12;
		const textAdvance =
			((widthUnits / 1000) * absFontSize +
				charCount * charSpace +
				spaceCount * wordSpace) *
			horizScale;
		const pageAdvance = Math.max(0, textAdvance * scaleX);

		tm = multiplyPdfMatrices([1, 0, 0, 1, textAdvance, 0], tm);

		const normalized = normalizeExtractedPdfText(decodedText);
		if (normalized.length > 0) {
			runs.push({
				pageX,
				pageEndX: pageX + pageAdvance,
				pageY,
				fontSize: effectiveFontSize,
				text: normalized,
			});
		}
	};

	const emitTjArray = (items: PdfStreamToken[]): void => {
		const absFontSize = Math.abs(fontSize) || 12;
		for (const item of items) {
			if (item.kind === "string" || item.kind === "hex") {
				emitStringToken(item);
			} else if (item.kind === "number") {
				// Per PDF spec §9.4.4, negative numbers advance rightward in text space
				const dx = (-item.value / 1000) * absFontSize * horizScale;
				tm = multiplyPdfMatrices([1, 0, 0, 1, dx, 0], tm);
			}
		}
	};

	for (const token of tokens) {
		if (token.kind !== "operator") {
			operands.push(token);
			if (operands.length > 32) {
				operands.shift();
			}
			continue;
		}

		const op = token.value;
		switch (op) {
			case "q":
				if (ctmStack.length < 64) {
					ctmStack.push([...ctm]);
				}
				break;
			case "Q": {
				const popped = ctmStack.pop();
				if (popped) ctm = popped;
				break;
			}
			case "cm": {
				const f = popNumber();
				const e = popNumber();
				const d = popNumber();
				const c = popNumber();
				const b = popNumber();
				const a = popNumber();
				if (
					a !== null &&
					b !== null &&
					c !== null &&
					d !== null &&
					e !== null &&
					f !== null
				) {
					ctm = multiplyPdfMatrices([a, b, c, d, e, f], ctm);
				}
				break;
			}
			case "BT":
				inText = true;
				tm = [...IDENTITY_MATRIX];
				tlm = [...IDENTITY_MATRIX];
				break;
			case "ET":
				inText = false;
				break;
			case "Tf": {
				const size = popNumber();
				const nameTok = operands.pop();
				if (size !== null && size !== 0) {
					fontSize = size;
				}
				if (nameTok?.kind === "name") {
					activeFontInfo = fontInfos?.get(nameTok.value);
					activeCMap = activeFontInfo?.toUnicodeCMap ?? fallbackCMap;
				}
				break;
			}
			case "TL": {
				const leading = popNumber();
				if (leading !== null) textLeading = leading;
				break;
			}
			case "Tc": {
				const tc = popNumber();
				if (tc !== null) charSpace = tc;
				break;
			}
			case "Tw": {
				const tw = popNumber();
				if (tw !== null) wordSpace = tw;
				break;
			}
			case "Tz": {
				const tz = popNumber();
				if (tz !== null && tz > 0) horizScale = tz / 100;
				break;
			}
			case "Tm": {
				const f = popNumber();
				const e = popNumber();
				const d = popNumber();
				const c = popNumber();
				const b = popNumber();
				const a = popNumber();
				if (
					a !== null &&
					b !== null &&
					c !== null &&
					d !== null &&
					e !== null &&
					f !== null
				) {
					tm = [a, b, c, d, e, f];
					tlm = [...tm];
				}
				break;
			}
			case "Td": {
				const ty = popNumber();
				const tx = popNumber();
				if (tx !== null && ty !== null) {
					tlm = multiplyPdfMatrices([1, 0, 0, 1, tx, ty], tlm);
					tm = [...tlm];
				}
				break;
			}
			case "TD": {
				const ty = popNumber();
				const tx = popNumber();
				if (tx !== null && ty !== null) {
					textLeading = -ty;
					tlm = multiplyPdfMatrices([1, 0, 0, 1, tx, ty], tlm);
					tm = [...tlm];
				}
				break;
			}
			case "T*": {
				tlm = multiplyPdfMatrices([1, 0, 0, 1, 0, -textLeading], tlm);
				tm = [...tlm];
				break;
			}
			case "Tj": {
				const arg = operands.pop();
				if (inText && arg) {
					emitStringToken(arg);
				}
				break;
			}
			case "TJ": {
				const arg = operands.pop();
				if (inText && arg?.kind === "array") {
					emitTjArray(arg.items);
				}
				break;
			}
			case "'": {
				const arg = operands.pop();
				if (inText && arg) {
					tlm = multiplyPdfMatrices([1, 0, 0, 1, 0, -textLeading], tlm);
					tm = [...tlm];
					emitStringToken(arg);
				}
				break;
			}
			case '"': {
				const arg = operands.pop();
				const ac = popNumber();
				const aw = popNumber();
				if (aw !== null) wordSpace = aw;
				if (ac !== null) charSpace = ac;
				if (inText && arg) {
					tlm = multiplyPdfMatrices([1, 0, 0, 1, 0, -textLeading], tlm);
					tm = [...tlm];
					emitStringToken(arg);
				}
				break;
			}
			default:
				break;
		}

		operands.length = 0;
	}

	if (runs.length === 0) {
		return [];
	}

	// Reassemble visual lines from positioned runs using exact baseline & horizontal gap metrics
	const lines: string[] = [];
	let currentLine = "";
	let currentLineY: number | null = null;
	let currentLineEndX = 0;
	let currentLineFontSize = 12;
	let pendingSpace = false;

	const flushLine = () => {
		const trimmed = currentLine.replace(/[ \t]{2,}/g, " ").trim();
		if (trimmed.length > 0) {
			lines.push(trimmed);
		}
		currentLine = "";
		pendingSpace = false;
	};

	for (const run of runs) {
		const lineTolerance = Math.max(
			2.5,
			Math.min(run.fontSize, currentLineFontSize) * 0.45,
		);
		const isNewLine =
			currentLineY !== null &&
			Math.abs(run.pageY - currentLineY) > lineTolerance;

		if (isNewLine) {
			flushLine();
			currentLineY = null;
		}

		const isPureWhitespace = /^\s+$/.test(run.text);
		if (isPureWhitespace) {
			if (currentLine.length > 0) {
				pendingSpace = true;
			}
			if (currentLineY === null) {
				currentLineY = run.pageY;
				currentLineFontSize = run.fontSize;
			}
			currentLineEndX = Math.max(currentLineEndX, run.pageEndX);
			continue;
		}

		if (currentLineY === null) {
			currentLineY = run.pageY;
			currentLineFontSize = run.fontSize;
			currentLine = run.text;
			currentLineEndX = run.pageEndX;
			pendingSpace = false;
			continue;
		}

		const refFontSize = Math.min(run.fontSize, currentLineFontSize);
		const gap = run.pageX - currentLineEndX;
		const spaceThreshold = Math.max(1.5, refFontSize * 0.16);
		const needsSpace =
			pendingSpace ||
			(!currentLine.endsWith(" ") &&
				!run.text.startsWith(" ") &&
				(gap > spaceThreshold || gap < -refFontSize * 0.5));

		if (needsSpace && currentLine.length > 0 && !currentLine.endsWith(" ")) {
			currentLine += " ";
		}

		currentLine += run.text;
		currentLineEndX = Math.max(run.pageEndX, run.pageX);
		currentLineFontSize = run.fontSize;
		pendingSpace = false;
	}

	flushLine();
	return lines;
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

function parsePdfObjectStreamEntries(
	streamText: string,
	headerWindow: string,
	objectBodyByNum: Map<number, string>,
): void {
	const nMatch = /\/N\s+(\d+)/.exec(headerWindow);
	const firstMatch = /\/First\s+(\d+)/.exec(headerWindow);
	if (!nMatch?.[1] || !firstMatch?.[1]) return;
	const count = Number.parseInt(nMatch[1], 10);
	const firstOffset = Number.parseInt(firstMatch[1], 10);
	if (
		!Number.isFinite(count) ||
		!Number.isFinite(firstOffset) ||
		count <= 0 ||
		count > 512 ||
		firstOffset <= 0 ||
		firstOffset >= streamText.length
	) {
		return;
	}

	const headerTokens = streamText
		.slice(0, firstOffset)
		.trim()
		.split(/\s+/)
		.map((token) => Number.parseInt(token, 10));
	if (headerTokens.length < count * 2) return;

	const pairs: Array<{ objNum: number; offset: number }> = [];
	for (let i = 0; i < count; i += 1) {
		const objNum = headerTokens[i * 2];
		const offset = headerTokens[i * 2 + 1];
		if (
			objNum !== undefined &&
			offset !== undefined &&
			Number.isFinite(objNum) &&
			Number.isFinite(offset)
		) {
			pairs.push({ objNum, offset });
		}
	}

	for (let i = 0; i < pairs.length; i += 1) {
		const current = pairs[i];
		if (!current) continue;
		const start = firstOffset + current.offset;
		const nextOffset = pairs[i + 1]?.offset;
		const end =
			nextOffset !== undefined ? firstOffset + nextOffset : streamText.length;
		if (start >= firstOffset && end > start && end <= streamText.length) {
			objectBodyByNum.set(current.objNum, streamText.slice(start, end));
		}
	}
}

function extractBalancedPdfArray(
	source: string,
	openBracketIdx: number,
): string | null {
	if (source[openBracketIdx] !== "[") return null;
	let depth = 0;
	for (let idx = openBracketIdx; idx < source.length; idx += 1) {
		const ch = source[idx];
		if (ch === "[") depth += 1;
		else if (ch === "]") {
			depth -= 1;
			if (depth === 0) {
				return source.slice(openBracketIdx + 1, idx);
			}
		}
	}
	return null;
}

function parseCidFontWidths(wArrayBody: string): Map<number, number> {
	const widths = new Map<number, number>();
	const tokens = wArrayBody.match(/\[|\]|[+-]?(?:\d+\.?\d*|\.\d+)/g);
	if (!tokens) return widths;

	let i = 0;
	while (i < tokens.length) {
		const firstRaw = tokens[i];
		if (!firstRaw || firstRaw === "[" || firstRaw === "]") {
			i += 1;
			continue;
		}
		const startCid = Number.parseInt(firstRaw, 10);
		if (!Number.isFinite(startCid)) {
			i += 1;
			continue;
		}
		const next = tokens[i + 1];
		if (next === "[") {
			i += 2;
			let cid = startCid;
			while (i < tokens.length && tokens[i] !== "]") {
				const w = Number.parseFloat(tokens[i] ?? "");
				if (Number.isFinite(w)) {
					widths.set(cid, w);
				}
				cid += 1;
				i += 1;
			}
			if (tokens[i] === "]") i += 1;
		} else {
			const endCid = Number.parseInt(next ?? "", 10);
			const w = Number.parseFloat(tokens[i + 2] ?? "");
			if (
				Number.isFinite(endCid) &&
				Number.isFinite(w) &&
				endCid >= startCid &&
				endCid - startCid <= 4096
			) {
				for (let cid = startCid; cid <= endCid; cid += 1) {
					widths.set(cid, w);
				}
			}
			i += 3;
		}
	}
	return widths;
}

function parseSimpleFontWidths(
	body: string,
	objectBodyByNum: ReadonlyMap<number, string>,
): Map<number, number> | undefined {
	const firstCharMatch = /\/FirstChar\s+(\d+)/.exec(body);
	if (!firstCharMatch?.[1]) return undefined;
	const firstChar = Number.parseInt(firstCharMatch[1], 10);
	if (!Number.isFinite(firstChar)) return undefined;

	const widthsKeyMatch = /\/Widths\s*(?:(\d+)\s+\d+\s+R|(\[))/.exec(body);
	if (!widthsKeyMatch) return undefined;

	let arrayContent: string | null = null;
	if (widthsKeyMatch[1]) {
		const refObj = objectBodyByNum.get(Number.parseInt(widthsKeyMatch[1], 10));
		if (refObj) {
			const openIdx = refObj.indexOf("[");
			if (openIdx >= 0) arrayContent = extractBalancedPdfArray(refObj, openIdx);
		}
	} else {
		const openIdx = body.indexOf("[", widthsKeyMatch.index);
		if (openIdx >= 0) arrayContent = extractBalancedPdfArray(body, openIdx);
	}
	if (!arrayContent) return undefined;

	const nums = arrayContent.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g);
	if (!nums || nums.length === 0) return undefined;

	const widths = new Map<number, number>();
	for (let idx = 0; idx < nums.length; idx += 1) {
		const w = Number.parseFloat(nums[idx] ?? "");
		if (Number.isFinite(w)) {
			widths.set(firstChar + idx, w);
		}
	}
	return widths.size > 0 ? widths : undefined;
}

function buildPerFontInfos(
	latin1: string,
	objectBodyByNum: ReadonlyMap<number, string>,
	cmapsByObjNum: ReadonlyMap<number, Map<string, string>>,
): Map<string, PdfFontInfo> {
	const fontObjToInfo = new Map<number, PdfFontInfo>();

	for (const [objNum, body] of objectBodyByNum.entries()) {
		if (
			!body.includes("/Type /Font") &&
			!body.includes("/ToUnicode") &&
			!body.includes("/DescendantFonts") &&
			!body.includes("/Widths")
		) {
			continue;
		}

		const toUnicodeMatch = /\/ToUnicode\s+(\d+)\s+\d+\s+R\b/.exec(body);
		const cmap = toUnicodeMatch?.[1]
			? cmapsByObjNum.get(Number.parseInt(toUnicodeMatch[1], 10))
			: undefined;

		let widthsByCode: Map<number, number> | undefined;
		let defaultWidth: number | undefined;
		let isCidFont = false;

		const descMatch =
			/\/DescendantFonts\s*(?:\[\s*(\d+)\s+\d+\s+R|(\d+)\s+\d+\s+R)/.exec(body);
		if (descMatch) {
			isCidFont = true;
			let cidObjNum = descMatch[1]
				? Number.parseInt(descMatch[1], 10)
				: descMatch[2]
					? Number.parseInt(descMatch[2], 10)
					: Number.NaN;
			let cidBody = Number.isFinite(cidObjNum)
				? objectBodyByNum.get(cidObjNum)
				: undefined;
			// Handle indirect array for DescendantFonts
			if (cidBody && !cidBody.includes("/CIDFont")) {
				const innerRef = /(\d+)\s+\d+\s+R/.exec(cidBody);
				if (innerRef?.[1]) {
					cidObjNum = Number.parseInt(innerRef[1], 10);
					cidBody = objectBodyByNum.get(cidObjNum);
				}
			}
			if (cidBody) {
				const dwMatch = /\/DW\s+([+-]?(?:\d+\.?\d*|\.\d+))/.exec(cidBody);
				if (dwMatch?.[1]) {
					const parsedDw = Number.parseFloat(dwMatch[1]);
					if (Number.isFinite(parsedDw)) defaultWidth = parsedDw;
				}
				const wMatch = /\/W\s*(?:(\d+)\s+\d+\s+R|(\[))/.exec(cidBody);
				if (wMatch) {
					let wArrayBody: string | null = null;
					if (wMatch[1]) {
						const wObj = objectBodyByNum.get(Number.parseInt(wMatch[1], 10));
						if (wObj) {
							const openIdx = wObj.indexOf("[");
							if (openIdx >= 0) {
								wArrayBody = extractBalancedPdfArray(wObj, openIdx);
							}
						}
					} else {
						const openIdx = cidBody.indexOf("[", wMatch.index);
						if (openIdx >= 0) {
							wArrayBody = extractBalancedPdfArray(cidBody, openIdx);
						}
					}
					if (wArrayBody) {
						const parsed = parseCidFontWidths(wArrayBody);
						if (parsed.size > 0) widthsByCode = parsed;
					}
				}
			}
		} else {
			widthsByCode = parseSimpleFontWidths(body, objectBodyByNum);
		}

		if (cmap || widthsByCode || isCidFont) {
			fontObjToInfo.set(objNum, {
				...(cmap && cmap.size > 0 ? { toUnicodeCMap: cmap } : {}),
				...(widthsByCode ? { widthsByCode } : {}),
				...(defaultWidth !== undefined ? { defaultWidth } : {}),
				isCidFont,
			});
		}
	}

	const fontNameToInfo = new Map<string, PdfFontInfo>();
	if (fontObjToInfo.size === 0) {
		return fontNameToInfo;
	}

	const sources = [latin1, ...objectBodyByNum.values()];
	for (const source of sources) {
		for (const fontDictMatch of source.matchAll(/\/Font\s*<<([\s\S]*?)>>/g)) {
			const dictBody = fontDictMatch[1];
			if (!dictBody) continue;
			for (const entry of dictBody.matchAll(
				/\/([A-Za-z0-9._+-]+)\s+(\d+)\s+\d+\s+R\b/g,
			)) {
				const fontName = entry[1];
				const refObjNum = entry[2] ? Number.parseInt(entry[2], 10) : Number.NaN;
				if (!fontName || !Number.isFinite(refObjNum)) continue;
				const info = fontObjToInfo.get(refObjNum);
				if (info && !fontNameToInfo.has(fontName)) {
					fontNameToInfo.set(fontName, info);
				}
			}
		}
	}

	return fontNameToInfo;
}

/**
 * Pure-TypeScript zero-dependency PDF text extractor supporting:
 * - Uncompressed and `/FlateDecode` streams (up to 128 streams, 512 KB cap each)
 * - PDF 1.5+ `/ObjStm` object streams for font/CMap resolution
 * - Per-font `/ToUnicode` CMap decoding and `/W`/`/Widths` glyph advance metrics
 * - Full 2D affine coordinate tracking (`q`/`Q`/`cm`/`Tm`/`Td`/`TD`/`T*`/`TJ`/`Tj`)
 *   so Google Docs/Skia, Chrome, Word, and LaTeX PDFs preserve exact words and line breaks
 * Safely returns `null` for encrypted or image-only/scanned PDFs without fabricating text.
 */
function extractSimplePdfPlainText(buffer: Buffer): string | null {
	const latin1 = buffer.toString("latin1");
	if (latin1.includes("/Encrypt")) {
		return null;
	}

	const fallbackCMap = new Map<string, string>();
	const cmapsByObjNum = new Map<number, Map<string, string>>();
	const objectBodyByNum = new Map<number, string>();

	// Index top-level PDF objects so `/ToUnicode`, `/Font`, and `/W` references resolve accurately
	for (const objMatch of latin1.matchAll(
		/(?:^|[\r\n\s])(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g,
	)) {
		const objNum = objMatch[1] ? Number.parseInt(objMatch[1], 10) : Number.NaN;
		const body = objMatch[2] ?? "";
		if (!Number.isFinite(objNum)) continue;
		// Keep dictionary header portion (avoid copying huge binary stream payloads)
		const streamPos = body.indexOf("stream");
		objectBodyByNum.set(
			objNum,
			streamPos >= 0 ? body.slice(0, streamPos) : body.slice(0, 32_768),
		);
		if (body.includes("beginbfchar") || body.includes("beginbfrange")) {
			const objCMap = new Map<string, string>();
			parsePdfToUnicodeCMap(body, objCMap);
			if (objCMap.size > 0) {
				cmapsByObjNum.set(objNum, objCMap);
				for (const [k, v] of objCMap.entries()) {
					if (!fallbackCMap.has(k)) fallbackCMap.set(k, v);
				}
			}
		}
	}

	const inflatedStreams: string[] = [];
	const uncompressedContentStreams: string[] = [];
	let inspectedStreams = 0;
	let searchFrom = 0;
	while (inspectedStreams < MAX_PDF_STREAMS_TO_INSPECT) {
		const streamIdx = latin1.indexOf("stream", searchFrom);
		if (streamIdx === -1) {
			break;
		}
		const headerWindow = latin1.slice(Math.max(0, streamIdx - 640), streamIdx);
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
			if (!headerWindow.includes("/Filter")) {
				const rawStreamText = latin1.slice(dataStart, endIdx);
				if (rawStreamText.includes("BT") && rawStreamText.includes("ET")) {
					uncompressedContentStreams.push(rawStreamText);
				}
			}
			continue;
		}

		inspectedStreams += 1;
		const compressed = buffer.subarray(dataStart, endIdx);
		let inflated: Buffer | null = null;
		try {
			inflated = zlib.inflateSync(compressed, {
				maxOutputLength: MAX_PDF_STREAM_OUT_BYTES,
			});
		} catch {
			// Some PDF writers append trailing whitespace/newlines before `endstream`
			let trimmedEnd = endIdx;
			while (
				trimmedEnd > dataStart &&
				(buffer[trimmedEnd - 1] === 0x0a ||
					buffer[trimmedEnd - 1] === 0x0d ||
					buffer[trimmedEnd - 1] === 0x20)
			) {
				trimmedEnd -= 1;
			}
			if (trimmedEnd > dataStart) {
				try {
					inflated = zlib.inflateSync(buffer.subarray(dataStart, trimmedEnd), {
						maxOutputLength: MAX_PDF_STREAM_OUT_BYTES,
					});
				} catch {
					inflated = null;
				}
			}
		}

		if (!inflated) {
			continue;
		}

		const streamText = inflated.toString("latin1");

		if (headerWindow.includes("/ObjStm")) {
			parsePdfObjectStreamEntries(streamText, headerWindow, objectBodyByNum);
		} else if (
			streamText.includes("beginbfchar") ||
			streamText.includes("beginbfrange")
		) {
			const objHeaderMatches = Array.from(
				headerWindow.matchAll(/(\d+)\s+\d+\s+obj\b/g),
			);
			const lastObjNumRaw = objHeaderMatches[objHeaderMatches.length - 1]?.[1];
			const objNum = lastObjNumRaw
				? Number.parseInt(lastObjNumRaw, 10)
				: Number.NaN;
			const objCMap = new Map<string, string>();
			parsePdfToUnicodeCMap(streamText, objCMap);
			if (objCMap.size > 0) {
				if (Number.isFinite(objNum)) {
					cmapsByObjNum.set(objNum, objCMap);
				}
				for (const [k, v] of objCMap.entries()) {
					if (!fallbackCMap.has(k)) fallbackCMap.set(k, v);
				}
			}
		} else if (streamText.includes("BT") && streamText.includes("ET")) {
			inflatedStreams.push(streamText);
		}
	}

	const fontInfos = buildPerFontInfos(latin1, objectBodyByNum, cmapsByObjNum);

	const collected: string[] = [];
	if (uncompressedContentStreams.length > 0) {
		for (const rawStream of uncompressedContentStreams) {
			collected.push(
				...extractPdfTextFromContentStream(rawStream, fallbackCMap, fontInfos),
			);
		}
	} else if (inflatedStreams.length === 0) {
		// Fallback for minimal/synthetic uncompressed PDFs without explicit stream wrappers
		collected.push(
			...extractPdfTextFromContentStream(latin1, fallbackCMap, fontInfos),
		);
	}
	for (const streamText of inflatedStreams) {
		collected.push(
			...extractPdfTextFromContentStream(streamText, fallbackCMap, fontInfos),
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

export function computeCvTextDigest(text: string): string {
	return crypto.createHash("sha256").update(text).digest("hex");
}

export async function getCachedCvText(
	enrollmentId: string,
	cacheKey?: string,
	expectedDigest?: string,
): Promise<string | null> {
	const key = cacheKey ?? buildCvTextCacheKey(enrollmentId);
	let value: string | null = null;
	const redis = await tryGetRedisForCvCache();
	if (redis) {
		try {
			value = (await redis.get(key)) ?? null;
		} catch {
			return null;
		}
	} else {
		const env = getEnvConfig();
		if (env.NODE_ENV !== "production") {
			const entry = memoryCvTextCache.get(key);
			if (entry) {
				if (entry.expiresAtMs <= Date.now()) {
					memoryCvTextCache.delete(key);
				} else {
					value = entry.value;
				}
			}
		}
	}

	if (value === null) {
		return null;
	}

	if (expectedDigest && computeCvTextDigest(value) !== expectedDigest) {
		await deleteCachedCvText(enrollmentId, key);
		return null;
	}

	return value;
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
