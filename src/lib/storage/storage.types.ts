import type { CvAssetJson } from "../../db/schema/enrollment.js";

export const MAX_CV_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_DIAGNOSTIC_CV_RETENTION_HOURS = 24;

export const ALLOWED_CV_MIME_TYPES = [
	"application/pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"text/plain",
] as const;

export type AllowedCvMimeType = (typeof ALLOWED_CV_MIME_TYPES)[number];

export const CV_MIME_TO_EXTENSION: Record<AllowedCvMimeType, string> = {
	"application/pdf": ".pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		".docx",
	"text/plain": ".txt",
};

/**
 * - `diagnostic_temp`: short-lived temporary CV uploaded only for diagnostic extraction/gap analysis.
 * - `application_cv`: retained for `ai_limits.cvRetentionDays` (default 30 days) for CV Studio / Job Applications.
 */
export type CvRetentionPurpose = "diagnostic_temp" | "application_cv";

export type StorageProviderName = "sandbox" | "cloudinary";

export interface UploadCvRequest {
	buffer: Buffer;
	originalName: string;
	mimeType: string;
	userId: string;
	enrollmentId: string;
	careerTrackId?: string;
	purpose?: CvRetentionPurpose;
	retentionHoursOverride?: number;
}

export interface PreparedCvUpload {
	buffer: Buffer;
	sanitizedFileName: string;
	mimeType: AllowedCvMimeType;
	publicId: string;
	folder: string;
	purpose: CvRetentionPurpose;
	uploadedAt: Date;
	expiresAt: Date;
}

export interface StorageDeleteResult {
	deleted: boolean;
	publicId: string;
}

export interface StorageHealthInfo {
	provider: StorageProviderName;
	configured: boolean;
	folder: string;
}

export interface FileStorageAdapter {
	readonly providerName: StorageProviderName;
	uploadCv(input: PreparedCvUpload): Promise<CvAssetJson>;
	deleteFile(publicId: string): Promise<StorageDeleteResult>;
	healthCheck(): StorageHealthInfo;
}
