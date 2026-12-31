import type { CvAssetJson } from "../../db/schema/enrollment.js";

export const MAX_CV_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AVATAR_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AVATAR_DIMENSION_PX = 8192;
export const MAX_AVATAR_TOTAL_PIXELS = 40_000_000;
export const DEFAULT_DIAGNOSTIC_CV_RETENTION_HOURS = 24;
export const DEFAULT_CV_SIGNED_URL_TTL_SECONDS = 300; // 5 minutes
export const MIN_CV_SIGNED_URL_TTL_SECONDS = 30;
export const MAX_CV_SIGNED_URL_TTL_SECONDS = 3600;

export const ALLOWED_CV_MIME_TYPES = [
	"application/pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export type AllowedCvMimeType = (typeof ALLOWED_CV_MIME_TYPES)[number];

export const CV_MIME_TO_EXTENSION: Record<AllowedCvMimeType, string> = {
	"application/pdf": ".pdf",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		".docx",
};

export const ALLOWED_AVATAR_MIME_TYPES = [
	"image/jpeg",
	"image/png",
	"image/webp",
] as const;

export type AllowedAvatarMimeType = (typeof ALLOWED_AVATAR_MIME_TYPES)[number];

export const AVATAR_MIME_TO_EXTENSION: Record<AllowedAvatarMimeType, string> = {
	"image/jpeg": ".jpg",
	"image/png": ".png",
	"image/webp": ".webp",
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
	fileSha256?: string;
	sanitizedFileName: string;
	mimeType: AllowedCvMimeType;
	publicId: string;
	folder: string;
	purpose: CvRetentionPurpose;
	uploadedAt: Date;
	expiresAt: Date;
}

export interface SignedDownloadUrlOptions {
	fileName?: string;
	accessMode?: CvAssetJson["accessMode"];
}

export interface SignedDownloadUrlResult {
	url: string;
	expiresAt: string;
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

export interface PreparedAvatarUpload {
	buffer: Buffer;
	sanitizedFileName: string;
	mimeType: AllowedAvatarMimeType;
	width: number;
	height: number;
	publicId: string;
	folder: string;
	uploadedAt: Date;
}

export interface StoredAvatarAsset {
	provider: StorageProviderName;
	publicId: string;
	secureUrl: string;
	mimeType: AllowedAvatarMimeType;
	fileSize: number;
	width: number;
	height: number;
	uploadedAt: string;
}

export interface FileStorageAdapter {
	readonly providerName: StorageProviderName;
	uploadCv(input: PreparedCvUpload): Promise<CvAssetJson>;
	getSignedDownloadUrl(
		publicId: string,
		ttlSeconds?: number,
		options?: SignedDownloadUrlOptions,
	): Promise<SignedDownloadUrlResult>;
	deleteFile(publicId: string): Promise<StorageDeleteResult>;
	uploadAvatar(input: PreparedAvatarUpload): Promise<StoredAvatarAsset>;
	deleteAvatar(publicId: string): Promise<StorageDeleteResult>;
	healthCheck(): StorageHealthInfo;
}
