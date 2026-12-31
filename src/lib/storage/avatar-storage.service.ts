import crypto from "node:crypto";
import path from "node:path";
import { and, asc, eq, lte } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { storageCleanupQueue } from "../../db/schema/jobs.js";
import { AppError } from "../../utils/app-error.js";
import {
	getFileStorageAdapter,
	cvStorageService,
} from "./cv-storage.service.js";
import {
	ALLOWED_AVATAR_MIME_TYPES,
	AVATAR_MIME_TO_EXTENSION,
	type AllowedAvatarMimeType,
	type FileStorageAdapter,
	MAX_AVATAR_DIMENSION_PX,
	MAX_AVATAR_FILE_SIZE_BYTES,
	MAX_AVATAR_TOTAL_PIXELS,
	type StorageProviderName,
	type StoredAvatarAsset,
} from "./storage.types.js";

export interface DecodedAvatarImage {
	mimeType: AllowedAvatarMimeType;
	width: number;
	height: number;
}

export interface AvatarCleanupRetryResult {
	scanned: number;
	deleted: number;
	requeued: number;
	exhausted: number;
}

const PNG_SIGNATURE = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const RETRY_BACKOFF_BASE_MS = 5 * 60 * 1000; // 5 minutes
const RETRY_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_MAX_CLEANUP_ATTEMPTS = 8;

function normalizeFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}

export function isAllowedAvatarMimeType(
	mimeType: string,
): mimeType is AllowedAvatarMimeType {
	return (ALLOWED_AVATAR_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function sanitizeAvatarFileName(
	originalName: string,
	mimeType: AllowedAvatarMimeType,
): string {
	const expectedExt = AVATAR_MIME_TO_EXTENSION[mimeType];
	const base = path
		.basename(originalName || "avatar")
		.replace(/\.[^.]+$/, "")
		.replace(/[^a-zA-Z0-9._-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 60);

	return `${base || "avatar"}${expectedExt}`;
}

export function isOwnedAvatarPublicId(
	publicId: string,
	userId: string,
	avatarFolder: string = getEnvConfig().CLOUDINARY_AVATAR_FOLDER,
): boolean {
	const trimmed = publicId.trim();
	const normalizedFolder = normalizeFolder(avatarFolder);
	if (!trimmed || !normalizedFolder || trimmed.includes("..")) {
		return false;
	}
	return trimmed.startsWith(`${normalizedFolder}/user_${userId}_`);
}

function decodePng(buffer: Buffer): DecodedAvatarImage | null {
	if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
		return null;
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let sawIhdr = false;
	let sawIdat = false;
	let sawIend = false;

	while (offset + 12 <= buffer.length) {
		const chunkLength = buffer.readUInt32BE(offset);
		const chunkType = buffer.subarray(offset + 4, offset + 8).toString("ascii");
		const dataStart = offset + 8;
		const dataEnd = dataStart + chunkLength;
		const nextOffset = dataEnd + 4; // 4-byte CRC

		if (nextOffset > buffer.length) {
			return null;
		}

		if (!sawIhdr) {
			if (chunkType !== "IHDR" || chunkLength !== 13) {
				return null;
			}
			width = buffer.readUInt32BE(dataStart);
			height = buffer.readUInt32BE(dataStart + 4);
			const bitDepth = buffer[dataStart + 8] ?? 0;
			const colorType = buffer[dataStart + 9] ?? 255;
			const compression = buffer[dataStart + 10] ?? 255;
			const filter = buffer[dataStart + 11] ?? 255;
			const interlace = buffer[dataStart + 12] ?? 255;

			const validBitDepths = new Set([1, 2, 4, 8, 16]);
			const validColorTypes = new Set([0, 2, 3, 4, 6]);
			if (
				!validBitDepths.has(bitDepth) ||
				!validColorTypes.has(colorType) ||
				compression !== 0 ||
				filter !== 0 ||
				(interlace !== 0 && interlace !== 1)
			) {
				return null;
			}
			sawIhdr = true;
		} else if (chunkType === "IDAT") {
			sawIdat = true;
		} else if (chunkType === "IEND") {
			if (chunkLength !== 0) {
				return null;
			}
			sawIend = true;
			break;
		}

		offset = nextOffset;
	}

	if (!sawIhdr || !sawIdat || !sawIend) {
		return null;
	}

	return {
		mimeType: "image/png",
		width,
		height,
	};
}

function isJpegSofMarker(marker: number): boolean {
	return (
		(marker >= 0xc0 && marker <= 0xc3) ||
		(marker >= 0xc5 && marker <= 0xc7) ||
		(marker >= 0xc9 && marker <= 0xcb) ||
		(marker >= 0xcd && marker <= 0xcf)
	);
}

function decodeJpeg(buffer: Buffer): DecodedAvatarImage | null {
	if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
		return null;
	}

	let offset = 2;
	let width = 0;
	let height = 0;
	let sawSof = false;
	let sawSos = false;

	while (offset < buffer.length) {
		if (buffer[offset] !== 0xff) {
			return null;
		}
		while (offset < buffer.length && buffer[offset] === 0xff) {
			offset += 1;
		}
		if (offset >= buffer.length) {
			return null;
		}

		const marker = buffer[offset] ?? 0;
		offset += 1;

		// Standalone markers without a length field (TEM, RST0..RST7)
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			continue;
		}
		// EOI before SOS is invalid
		if (marker === 0xd9) {
			return null;
		}
		if (marker === 0x00) {
			return null;
		}

		if (offset + 2 > buffer.length) {
			return null;
		}
		const segmentLength = buffer.readUInt16BE(offset);
		if (segmentLength < 2 || offset + segmentLength > buffer.length) {
			return null;
		}

		if (isJpegSofMarker(marker)) {
			if (segmentLength < 7) {
				return null;
			}
			const precision = buffer[offset + 2] ?? 0;
			if (precision !== 8 && precision !== 12 && precision !== 16) {
				return null;
			}
			height = buffer.readUInt16BE(offset + 3);
			width = buffer.readUInt16BE(offset + 5);
			sawSof = true;
		}

		if (marker === 0xda) {
			// Start of Scan: verify EOI (FF D9) appears after scan header
			sawSos = true;
			const scanDataStart = offset + segmentLength;
			let sawEoi = false;
			for (let i = buffer.length - 2; i >= scanDataStart; i -= 1) {
				if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) {
					sawEoi = true;
					break;
				}
			}
			if (!sawEoi) {
				return null;
			}
			break;
		}

		offset += segmentLength;
	}

	if (!sawSof || !sawSos) {
		return null;
	}

	return {
		mimeType: "image/jpeg",
		width,
		height,
	};
}

function decodeWebp(buffer: Buffer): DecodedAvatarImage | null {
	if (buffer.length < 20) {
		return null;
	}
	if (
		buffer.subarray(0, 4).toString("ascii") !== "RIFF" ||
		buffer.subarray(8, 12).toString("ascii") !== "WEBP"
	) {
		return null;
	}

	const riffSize = buffer.readUInt32LE(4);
	if (riffSize < 12 || riffSize + 8 > buffer.length) {
		return null;
	}

	const chunkType = buffer.subarray(12, 16).toString("ascii");
	const chunkSize = buffer.readUInt32LE(16);
	const dataStart = 20;
	if (dataStart + chunkSize > buffer.length) {
		return null;
	}

	if (chunkType === "VP8 ") {
		if (chunkSize < 10) {
			return null;
		}
		// Lossy VP8 bitstream: keyframe bit (bit 0 of byte 0) must be 0, sync code 9D 01 2A at bytes 3..5
		const frameTag0 = buffer[dataStart] ?? 1;
		if (
			(frameTag0 & 0x01) !== 0 ||
			buffer[dataStart + 3] !== 0x9d ||
			buffer[dataStart + 4] !== 0x01 ||
			buffer[dataStart + 5] !== 0x2a
		) {
			return null;
		}
		const width = buffer.readUInt16LE(dataStart + 6) & 0x3fff;
		const height = buffer.readUInt16LE(dataStart + 8) & 0x3fff;
		return { mimeType: "image/webp", width, height };
	}

	if (chunkType === "VP8L") {
		if (chunkSize < 5 || buffer[dataStart] !== 0x2f) {
			return null;
		}
		const b0 = buffer[dataStart + 1] ?? 0;
		const b1 = buffer[dataStart + 2] ?? 0;
		const b2 = buffer[dataStart + 3] ?? 0;
		const b3 = buffer[dataStart + 4] ?? 0;
		const width = (b0 | ((b1 & 0x3f) << 8)) + 1;
		const height = (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) + 1;
		return { mimeType: "image/webp", width, height };
	}

	if (chunkType === "VP8X") {
		if (chunkSize < 10) {
			return null;
		}
		const width =
			1 +
			((buffer[dataStart + 4] ?? 0) |
				((buffer[dataStart + 5] ?? 0) << 8) |
				((buffer[dataStart + 6] ?? 0) << 16));
		const height =
			1 +
			((buffer[dataStart + 7] ?? 0) |
				((buffer[dataStart + 8] ?? 0) << 8) |
				((buffer[dataStart + 9] ?? 0) << 16));
		// Extended WebP must contain at least one subsequent bitstream/animation chunk inside RIFF bounds
		const nextChunkOffset = dataStart + chunkSize + (chunkSize % 2);
		if (nextChunkOffset + 8 > riffSize + 8) {
			return null;
		}
		return { mimeType: "image/webp", width, height };
	}

	return null;
}

export function decodeAvatarImageBuffer(
	buffer: Buffer,
): DecodedAvatarImage | null {
	return decodePng(buffer) ?? decodeJpeg(buffer) ?? decodeWebp(buffer);
}

export function validateAvatarBuffer(input: {
	buffer: Buffer;
	originalName: string;
	mimeType: string;
}): {
	mimeType: AllowedAvatarMimeType;
	sanitizedFileName: string;
	width: number;
	height: number;
} {
	const normalizedMime = input.mimeType.trim().toLowerCase();

	if (
		normalizedMime.startsWith("audio/") ||
		normalizedMime.startsWith("video/")
	) {
		throw new AppError(
			400,
			"MEDIA_STORAGE_FORBIDDEN",
			"Audio and video files cannot be uploaded as profile photos.",
		);
	}

	if (!isAllowedAvatarMimeType(normalizedMime)) {
		throw new AppError(
			422,
			"UNSUPPORTED_FILE_TYPE",
			"Only JPG, PNG, or WebP images are supported for profile photos.",
		);
	}

	if (!input.buffer || input.buffer.byteLength === 0) {
		throw new AppError(
			422,
			"EMPTY_FILE",
			"Uploaded profile photo cannot be empty.",
		);
	}

	if (input.buffer.byteLength > MAX_AVATAR_FILE_SIZE_BYTES) {
		throw new AppError(
			413,
			"FILE_TOO_LARGE",
			`Profile photo exceeds the maximum allowed size of ${Math.floor(MAX_AVATAR_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
		);
	}

	const decoded = decodeAvatarImageBuffer(input.buffer);
	if (!decoded || decoded.mimeType !== normalizedMime) {
		throw new AppError(
			422,
			"INVALID_IMAGE_CONTENT",
			"Profile photo could not be decoded as a valid JPG, PNG, or WebP image.",
		);
	}

	if (
		decoded.width < 1 ||
		decoded.height < 1 ||
		decoded.width > MAX_AVATAR_DIMENSION_PX ||
		decoded.height > MAX_AVATAR_DIMENSION_PX ||
		decoded.width * decoded.height > MAX_AVATAR_TOTAL_PIXELS
	) {
		throw new AppError(
			422,
			"INVALID_IMAGE_DIMENSIONS",
			`Profile photo dimensions must be between 1x1 and ${MAX_AVATAR_DIMENSION_PX}x${MAX_AVATAR_DIMENSION_PX} pixels.`,
		);
	}

	return {
		mimeType: decoded.mimeType,
		sanitizedFileName: sanitizeAvatarFileName(
			input.originalName,
			decoded.mimeType,
		),
		width: decoded.width,
		height: decoded.height,
	};
}

export async function uploadUserAvatarAsset(input: {
	userId: string;
	buffer: Buffer;
	originalName: string;
	mimeType: string;
	adapter?: FileStorageAdapter;
}): Promise<StoredAvatarAsset> {
	const validated = validateAvatarBuffer({
		buffer: input.buffer,
		originalName: input.originalName,
		mimeType: input.mimeType,
	});

	const config = getEnvConfig();
	const folder = normalizeFolder(config.CLOUDINARY_AVATAR_FOLDER);
	const uploadedAt = new Date();
	const randomSuffix = crypto.randomBytes(6).toString("hex");
	const publicId = `user_${input.userId}_${uploadedAt.getTime()}_${randomSuffix}`;
	const adapter = input.adapter ?? getFileStorageAdapter();

	return adapter.uploadAvatar({
		buffer: input.buffer,
		sanitizedFileName: validated.sanitizedFileName,
		mimeType: validated.mimeType,
		width: validated.width,
		height: validated.height,
		publicId,
		folder,
		uploadedAt,
	});
}

function computeNextRetryAt(attemptCount: number, now: Date): Date {
	const exponent = Math.max(0, attemptCount - 1);
	const delayMs = Math.min(
		RETRY_BACKOFF_MAX_MS,
		RETRY_BACKOFF_BASE_MS * 2 ** exponent,
	);
	return new Date(now.getTime() + delayMs);
}

function sanitizeErrorSummary(error: unknown): string {
	const raw =
		error instanceof Error ? error.message : "Unknown storage cleanup error";
	return raw.slice(0, 500);
}

export async function enqueueAvatarCleanupRetry(input: {
	provider: StorageProviderName;
	publicId: string;
	ownerUserId: string;
	error: unknown;
	now?: Date;
}): Promise<void> {
	const now = input.now ?? new Date();
	const lastError = sanitizeErrorSummary(input.error);
	const nextRetryAt = computeNextRetryAt(1, now);

	try {
		const db = getDb();
		await db
			.insert(storageCleanupQueue)
			.values({
				assetKind: "avatar",
				provider: input.provider,
				publicId: input.publicId,
				ownerUserId: input.ownerUserId,
				status: "pending",
				attemptCount: 1,
				maxAttempts: DEFAULT_MAX_CLEANUP_ATTEMPTS,
				nextRetryAt,
				lastError,
			})
			.onConflictDoUpdate({
				target: [storageCleanupQueue.provider, storageCleanupQueue.publicId],
				set: {
					status: "pending",
					nextRetryAt,
					lastError,
				},
			});
	} catch (enqueueError) {
		console.error(
			"[AvatarStorage] Failed to persist avatar cleanup retry record:",
			enqueueError instanceof Error ? enqueueError.message : "Unknown error",
		);
	}
}

export async function deleteOwnedAvatarOrEnqueueRetry(input: {
	publicId: string;
	ownerUserId: string;
	adapter?: FileStorageAdapter;
	enqueueRetry?: (params: {
		provider: StorageProviderName;
		publicId: string;
		ownerUserId: string;
		error: unknown;
	}) => Promise<void>;
}): Promise<{ deleted: boolean; queuedForRetry: boolean }> {
	if (!isOwnedAvatarPublicId(input.publicId, input.ownerUserId)) {
		console.warn(
			"[AvatarStorage] Refused to delete avatar asset outside user avatar namespace.",
		);
		return { deleted: false, queuedForRetry: false };
	}

	const adapter = input.adapter ?? getFileStorageAdapter();
	const enqueue = input.enqueueRetry ?? enqueueAvatarCleanupRetry;

	try {
		const result = await adapter.deleteAvatar(input.publicId);
		if (result.deleted) {
			return { deleted: true, queuedForRetry: false };
		}
		await enqueue({
			provider: adapter.providerName,
			publicId: input.publicId,
			ownerUserId: input.ownerUserId,
			error: new Error("Storage provider reported avatar deletion incomplete."),
		});
		return { deleted: false, queuedForRetry: true };
	} catch (error) {
		await enqueue({
			provider: adapter.providerName,
			publicId: input.publicId,
			ownerUserId: input.ownerUserId,
			error,
		});
		return { deleted: false, queuedForRetry: true };
	}
}

export interface ProcessCleanupQueueDeps {
	adapter: Pick<FileStorageAdapter, "providerName" | "deleteAvatar">;
	markCompleted: (id: string, completedAt: Date) => Promise<void>;
	markRetryOrFailed: (
		id: string,
		params: {
			status: "pending" | "failed";
			attemptCount: number;
			nextRetryAt: Date;
			lastError: string;
		},
	) => Promise<void>;
}

export async function processSingleCleanupQueueRow(
	row: {
		id: string;
		provider: string;
		publicId: string;
		ownerUserId: string;
		attemptCount: number;
		maxAttempts: number;
	},
	deps: ProcessCleanupQueueDeps,
	now: Date = new Date(),
): Promise<"deleted" | "requeued" | "exhausted"> {
	if (!isOwnedAvatarPublicId(row.publicId, row.ownerUserId)) {
		await deps.markRetryOrFailed(row.id, {
			status: "failed",
			attemptCount: row.attemptCount + 1,
			nextRetryAt: now,
			lastError: "Refused cleanup outside owned avatar folder namespace.",
		});
		return "exhausted";
	}

	try {
		const result = await deps.adapter.deleteAvatar(row.publicId);
		if (result.deleted) {
			await deps.markCompleted(row.id, now);
			return "deleted";
		}
		throw new Error("Storage provider returned deleted=false.");
	} catch (error) {
		const nextAttempt = row.attemptCount + 1;
		const exhausted = nextAttempt >= row.maxAttempts;
		await deps.markRetryOrFailed(row.id, {
			status: exhausted ? "failed" : "pending",
			attemptCount: nextAttempt,
			nextRetryAt: exhausted ? now : computeNextRetryAt(nextAttempt, now),
			lastError: sanitizeErrorSummary(error),
		});
		return exhausted ? "exhausted" : "requeued";
	}
}

export async function processPendingAvatarCleanups(
	now: Date = new Date(),
	options?: { limit?: number; adapter?: FileStorageAdapter },
): Promise<AvatarCleanupRetryResult> {
	const db = getDb();
	const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
	const adapter = options?.adapter ?? getFileStorageAdapter();

	const rows = await db
		.select({
			id: storageCleanupQueue.id,
			provider: storageCleanupQueue.provider,
			publicId: storageCleanupQueue.publicId,
			ownerUserId: storageCleanupQueue.ownerUserId,
			attemptCount: storageCleanupQueue.attemptCount,
			maxAttempts: storageCleanupQueue.maxAttempts,
		})
		.from(storageCleanupQueue)
		.where(
			and(
				eq(storageCleanupQueue.assetKind, "avatar"),
				eq(storageCleanupQueue.provider, adapter.providerName),
				eq(storageCleanupQueue.status, "pending"),
				lte(storageCleanupQueue.nextRetryAt, now),
			),
		)
		.orderBy(asc(storageCleanupQueue.nextRetryAt))
		.limit(limit);

	let deleted = 0;
	let requeued = 0;
	let exhausted = 0;

	for (const row of rows) {
		const outcome = await processSingleCleanupQueueRow(
			row,
			{
				adapter,
				markCompleted: async (id, completedAt) => {
					await db
						.update(storageCleanupQueue)
						.set({
							status: "completed",
							completedAt,
							lastError: null,
						})
						.where(eq(storageCleanupQueue.id, id));
				},
				markRetryOrFailed: async (id, params) => {
					await db
						.update(storageCleanupQueue)
						.set({
							status: params.status,
							attemptCount: params.attemptCount,
							nextRetryAt: params.nextRetryAt,
							lastError: params.lastError,
						})
						.where(eq(storageCleanupQueue.id, id));
				},
			},
			now,
		);

		if (outcome === "deleted") {
			deleted += 1;
		} else if (outcome === "requeued") {
			requeued += 1;
		} else {
			exhausted += 1;
		}
	}

	return {
		scanned: rows.length,
		deleted,
		requeued,
		exhausted,
	};
}

export function getSandboxAvatarForUser(publicId: string, userId: string) {
	if (!isOwnedAvatarPublicId(publicId, userId)) {
		return null;
	}
	return cvStorageService.sandboxAdapter.getStoredAvatar(publicId);
}

export const avatarStorageService = {
	isAllowedAvatarMimeType,
	sanitizeAvatarFileName,
	isOwnedAvatarPublicId,
	decodeAvatarImageBuffer,
	validateAvatarBuffer,
	uploadUserAvatarAsset,
	enqueueAvatarCleanupRetry,
	deleteOwnedAvatarOrEnqueueRetry,
	processSingleCleanupQueueRow,
	processPendingAvatarCleanups,
	getSandboxAvatarForUser,
};
