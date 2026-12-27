import crypto from "node:crypto";
import path from "node:path";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { type CvAssetJson, enrollments } from "../../db/schema/enrollment.js";
import { recordAuditLog } from "../../modules/audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../../modules/configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../../modules/configuration/configuration.validation.js";
import { AppError } from "../../utils/app-error.js";
import { CloudinaryStorageAdapter } from "./cloudinary.adapter.js";
import { deleteCachedCvText, isValidDocxZip } from "./cv-text-extractor.js";
import { SandboxStorageAdapter } from "./sandbox-storage.adapter.js";
import {
	ALLOWED_CV_MIME_TYPES,
	type AllowedCvMimeType,
	CV_MIME_TO_EXTENSION,
	type CvRetentionPurpose,
	DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
	DEFAULT_DIAGNOSTIC_CV_RETENTION_HOURS,
	type FileStorageAdapter,
	MAX_CV_FILE_SIZE_BYTES,
	type SignedDownloadUrlOptions,
	type SignedDownloadUrlResult,
	type StorageDeleteResult,
	type StorageHealthInfo,
	type UploadCvRequest,
} from "./storage.types.js";

const cloudinaryAdapter = new CloudinaryStorageAdapter();
const sandboxAdapter = new SandboxStorageAdapter();

export interface ExpiredCvCleanupResult {
	scanned: number;
	deleted: number;
	failedEnrollmentIds: string[];
}

export function getFileStorageAdapter(): FileStorageAdapter {
	const config = getEnvConfig();
	// Isolate automated tests from live Cloudinary buckets so test fixtures can
	// never mix with or overwrite real learner CV assets.
	if (config.NODE_ENV === "test") {
		return sandboxAdapter;
	}
	if (config.STORAGE_PROVIDER === "cloudinary") {
		const health = cloudinaryAdapter.healthCheck();
		if (health.configured) {
			return cloudinaryAdapter;
		}
		if (config.NODE_ENV === "production") {
			throw new AppError(
				500,
				"STORAGE_NOT_CONFIGURED",
				"Cloudinary storage is enabled in production without required credentials.",
			);
		}
		console.warn(
			"[Storage] STORAGE_PROVIDER=cloudinary without credentials; falling back to sandbox storage adapter.",
		);
	}
	return sandboxAdapter;
}

export function getStorageHealth(): StorageHealthInfo {
	return getFileStorageAdapter().healthCheck();
}

export function isAllowedCvMimeType(
	mimeType: string,
): mimeType is AllowedCvMimeType {
	return (ALLOWED_CV_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function sanitizeCvFileName(
	originalName: string,
	mimeType: AllowedCvMimeType,
): string {
	const expectedExt = CV_MIME_TO_EXTENSION[mimeType];
	const base = path
		.basename(originalName || "cv")
		.replace(/\.[^.]+$/, "")
		.replace(/[^a-zA-Z0-9._-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 80);

	return `${base || "cv"}${expectedExt}`;
}

function validateFileMagicBytes(
	buffer: Buffer,
	mimeType: AllowedCvMimeType,
): void {
	if (mimeType === "application/pdf") {
		const header = buffer.subarray(0, 5).toString("ascii");
		if (header !== "%PDF-") {
			throw new AppError(
				422,
				"INVALID_CV_FILE_CONTENT",
				"Uploaded PDF file signature is invalid.",
			);
		}
		return;
	}

	if (
		mimeType ===
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	) {
		const isZip =
			buffer.length >= 4 &&
			buffer[0] === 0x50 &&
			buffer[1] === 0x4b &&
			buffer[2] === 0x03 &&
			buffer[3] === 0x04;
		if (!isZip || !isValidDocxZip(buffer)) {
			throw new AppError(
				422,
				"INVALID_CV_FILE_CONTENT",
				"Uploaded DOCX file signature or archive structure is invalid.",
			);
		}
	}
}

export function validateCvBuffer(input: {
	buffer: Buffer;
	originalName: string;
	mimeType: string;
}): {
	mimeType: AllowedCvMimeType;
	sanitizedFileName: string;
} {
	const normalizedMime = input.mimeType.trim().toLowerCase();

	// Doc §12.2: Never store audio or video recordings.
	if (
		normalizedMime.startsWith("audio/") ||
		normalizedMime.startsWith("video/")
	) {
		throw new AppError(
			400,
			"MEDIA_STORAGE_FORBIDDEN",
			"Audio and video recordings cannot be uploaded or stored on Pathvani.",
		);
	}

	if (!isAllowedCvMimeType(normalizedMime)) {
		throw new AppError(
			422,
			"UNSUPPORTED_FILE_TYPE",
			"Only PDF (.pdf) and DOCX (.docx) CV files are allowed.",
		);
	}

	if (!input.buffer || input.buffer.byteLength === 0) {
		throw new AppError(422, "EMPTY_FILE", "Uploaded CV file cannot be empty.");
	}

	if (input.buffer.byteLength > MAX_CV_FILE_SIZE_BYTES) {
		throw new AppError(
			413,
			"FILE_TOO_LARGE",
			`CV file exceeds the maximum allowed size of ${Math.floor(MAX_CV_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
		);
	}

	validateFileMagicBytes(input.buffer, normalizedMime);

	return {
		mimeType: normalizedMime,
		sanitizedFileName: sanitizeCvFileName(input.originalName, normalizedMime),
	};
}

export async function resolveCvExpiryDate(
	purpose: CvRetentionPurpose,
	careerTrackId?: string,
	retentionHoursOverride?: number,
	now: Date = new Date(),
): Promise<Date> {
	if (
		retentionHoursOverride !== undefined &&
		Number.isFinite(retentionHoursOverride) &&
		retentionHoursOverride > 0
	) {
		return new Date(now.getTime() + retentionHoursOverride * 60 * 60 * 1000);
	}

	if (purpose === "diagnostic_temp") {
		return new Date(
			now.getTime() + DEFAULT_DIAGNOSTIC_CV_RETENTION_HOURS * 60 * 60 * 1000,
		);
	}

	let retentionDays = DEFAULT_CONFIGURATION_PAYLOADS.ai_limits.cvRetentionDays;
	try {
		const config = await getActiveConfiguration("ai_limits", careerTrackId);
		retentionDays = config.payload.cvRetentionDays;
	} catch {
		// Fall back to default retention if configurations have not been seeded yet.
	}

	return new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);
}

export async function uploadTemporaryCv(
	input: UploadCvRequest,
): Promise<CvAssetJson> {
	const { mimeType, sanitizedFileName } = validateCvBuffer({
		buffer: input.buffer,
		originalName: input.originalName,
		mimeType: input.mimeType,
	});

	const purpose: CvRetentionPurpose = input.purpose ?? "diagnostic_temp";
	const uploadedAt = new Date();
	const expiresAt = await resolveCvExpiryDate(
		purpose,
		input.careerTrackId,
		input.retentionHoursOverride,
		uploadedAt,
	);

	const config = getEnvConfig();
	const randomSuffix = crypto.randomBytes(6).toString("hex");
	const publicId = `${input.userId}_${input.enrollmentId}_${Date.now()}_${randomSuffix}`;
	const fileSha256 = crypto
		.createHash("sha256")
		.update(input.buffer)
		.digest("hex");

	const adapter = getFileStorageAdapter();
	return adapter.uploadCv({
		buffer: input.buffer,
		fileSha256,
		sanitizedFileName,
		mimeType,
		publicId,
		folder: config.CLOUDINARY_CV_FOLDER,
		purpose,
		uploadedAt,
		expiresAt,
	});
}

export function isCvAssetExpired(
	cvAsset: Pick<CvAssetJson, "expiresAt">,
	now: Date = new Date(),
): boolean {
	const expiresAtMs = Date.parse(cvAsset.expiresAt);
	if (!Number.isFinite(expiresAtMs)) {
		return true;
	}
	return expiresAtMs <= now.getTime();
}

export async function getSignedCvDownloadUrl(
	publicId: string,
	ttlSeconds: number = DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
	options?: SignedDownloadUrlOptions,
): Promise<SignedDownloadUrlResult> {
	const adapter = getFileStorageAdapter();
	return adapter.getSignedDownloadUrl(publicId, ttlSeconds, options);
}

export async function deleteTemporaryCv(
	publicId: string,
): Promise<StorageDeleteResult> {
	const adapter = getFileStorageAdapter();
	return adapter.deleteFile(publicId);
}

function isStorageNotFoundError(err: unknown): boolean {
	if (err instanceof AppError && err.statusCode === 404) {
		return true;
	}
	if (err instanceof Error && /not[\s_-]?found/i.test(err.message)) {
		return true;
	}
	return false;
}

export interface PurgeExpiredCvDeps {
	adapter: Pick<FileStorageAdapter, "deleteFile">;
	clearEnrollmentCvAsset: (enrollmentId: string) => Promise<void>;
	recordPurgeAudit: (entry: {
		category: "security";
		actorUserId: null;
		targetType: "enrollment";
		targetId: string;
		action: "cv.expired_purged";
		metadata: Record<string, unknown>;
	}) => Promise<void>;
}

/**
 * Deletes a single expired CV asset idempotently across object storage, extracted-text cache,
 * PostgreSQL `enrollments.cv_asset`, and non-PII security audit logging.
 */
export async function purgeSingleExpiredCvRow(
	row: { id: string; cvAsset: CvAssetJson },
	deps: PurgeExpiredCvDeps,
): Promise<void> {
	try {
		await deps.adapter.deleteFile(row.cvAsset.cloudinaryPublicId);
	} catch (error) {
		if (!isStorageNotFoundError(error)) {
			throw error;
		}
	}

	await deleteCachedCvText(row.id, row.cvAsset.extractedTextCacheKey);
	await deps.clearEnrollmentCvAsset(row.id);
	await deps.recordPurgeAudit({
		category: "security",
		actorUserId: null,
		targetType: "enrollment",
		targetId: row.id,
		action: "cv.expired_purged",
		metadata: {
			expiresAt: row.cvAsset.expiresAt,
			accessMode: row.cvAsset.accessMode,
		},
	});
}

/**
 * Finds enrollment CV assets whose mandatory `expiresAt` timestamp has elapsed,
 * deletes them from object storage, clears cached extracted text, clears `enrollments.cvAsset`,
 * and records a non-PII security audit log entry.
 */
export async function cleanupExpiredCvAssets(
	now: Date = new Date(),
	options?: { limit?: number; enrollmentId?: string },
): Promise<ExpiredCvCleanupResult> {
	const db = getDb();
	const limit = Math.min(500, Math.max(1, options?.limit ?? 100));
	const expiredRows = await db
		.select({
			id: enrollments.id,
			cvAsset: enrollments.cvAsset,
		})
		.from(enrollments)
		.where(
			and(
				isNotNull(enrollments.cvAsset),
				sql`(${enrollments.cvAsset}->>'expiresAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
				...(options?.enrollmentId
					? [eq(enrollments.id, options.enrollmentId)]
					: []),
			),
		)
		.limit(limit);

	const adapter = getFileStorageAdapter();
	let deleted = 0;
	const failedEnrollmentIds: string[] = [];

	for (const row of expiredRows) {
		if (!row.cvAsset) {
			continue;
		}
		try {
			await purgeSingleExpiredCvRow(
				{ id: row.id, cvAsset: row.cvAsset },
				{
					adapter,
					clearEnrollmentCvAsset: async (enrollmentId) => {
						await db
							.update(enrollments)
							.set({ cvAsset: null })
							.where(eq(enrollments.id, enrollmentId));
					},
					recordPurgeAudit: async (entry) => {
						await recordAuditLog(entry);
					},
				},
			);
			deleted += 1;
		} catch (error) {
			console.error(
				`[Storage] Failed to clean up expired CV for enrollment ${row.id}:`,
				error instanceof Error ? error.message : "Unknown error",
			);
			failedEnrollmentIds.push(row.id);
		}
	}

	return {
		scanned: expiredRows.length,
		deleted,
		failedEnrollmentIds,
	};
}

export const cvStorageService = {
	getFileStorageAdapter,
	getStorageHealth,
	validateCvBuffer,
	isCvAssetExpired,
	resolveCvExpiryDate,
	uploadTemporaryCv,
	getSignedCvDownloadUrl,
	deleteTemporaryCv,
	cleanupExpiredCvAssets,
	sandboxAdapter,
};
