import crypto from "node:crypto";
import { getEnvConfig } from "../../config/index.js";
import {
	type CvAssetJson,
	cvAssetJsonSchema,
} from "../../db/schema/enrollment.js";
import {
	type AllowedAvatarMimeType,
	DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
	type FileStorageAdapter,
	MAX_CV_SIGNED_URL_TTL_SECONDS,
	MIN_CV_SIGNED_URL_TTL_SECONDS,
	type PreparedAvatarUpload,
	type PreparedCvUpload,
	type SignedDownloadUrlOptions,
	type SignedDownloadUrlResult,
	type StorageDeleteResult,
	type StorageHealthInfo,
	type StoredAvatarAsset,
} from "./storage.types.js";

interface StoredSandboxFile {
	asset: CvAssetJson;
	buffer: Buffer;
	fileSha256: string;
	sizeBytes: number;
	mimeType: string;
}

export interface StoredSandboxAvatar {
	asset: StoredAvatarAsset;
	buffer: Buffer;
	mimeType: AllowedAvatarMimeType;
	sizeBytes: number;
	version: string;
}

const sandboxStore = new Map<string, StoredSandboxFile>();
const sandboxAvatarStore = new Map<string, StoredSandboxAvatar>();

function clampSignedUrlTtl(ttlSeconds?: number): number {
	const raw =
		typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds)
			? Math.floor(ttlSeconds)
			: DEFAULT_CV_SIGNED_URL_TTL_SECONDS;
	return Math.max(
		MIN_CV_SIGNED_URL_TTL_SECONDS,
		Math.min(MAX_CV_SIGNED_URL_TTL_SECONDS, raw),
	);
}

/**
 * In-memory sandbox adapter for local development and automated testing.
 * Keeps temporary CV metadata in memory only (never persists files permanently to disk).
 */
export class SandboxStorageAdapter implements FileStorageAdapter {
	readonly providerName = "sandbox" as const;

	healthCheck(): StorageHealthInfo {
		const config = getEnvConfig();
		return {
			provider: this.providerName,
			configured: true,
			folder: config.CLOUDINARY_CV_FOLDER,
		};
	}

	async uploadCv(input: PreparedCvUpload): Promise<CvAssetJson> {
		const fullPublicId = `${input.folder}/${input.publicId}`;
		const fileSha256 =
			input.fileSha256 ??
			crypto.createHash("sha256").update(input.buffer).digest("hex");
		const asset = cvAssetJsonSchema.parse({
			cloudinaryPublicId: fullPublicId,
			url: `https://sandbox-storage.pathvani.local/${encodeURI(fullPublicId)}`,
			fileName: input.sanitizedFileName,
			fileSize: input.buffer.byteLength,
			fileSha256,
			mimeType: input.mimeType,
			accessMode: "sandbox",
			uploadedAt: input.uploadedAt.toISOString(),
			expiresAt: input.expiresAt.toISOString(),
		});

		sandboxStore.set(fullPublicId, {
			asset,
			buffer: Buffer.from(input.buffer),
			fileSha256,
			sizeBytes: input.buffer.byteLength,
			mimeType: input.mimeType,
		});

		return asset;
	}

	async getSignedDownloadUrl(
		publicId: string,
		ttlSeconds: number = DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
		options?: SignedDownloadUrlOptions,
	): Promise<SignedDownloadUrlResult> {
		const ttl = clampSignedUrlTtl(ttlSeconds);
		const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
		const token = crypto.randomBytes(16).toString("hex");
		const query = new URLSearchParams({
			token,
			expiresAt,
		});
		if (options?.fileName) {
			query.set("fileName", options.fileName);
		}

		return {
			url: `https://sandbox-storage.pathvani.local/download/${encodeURI(publicId)}?${query.toString()}`,
			expiresAt,
		};
	}

	async deleteFile(publicId: string): Promise<StorageDeleteResult> {
		const existed = sandboxStore.delete(publicId);
		return {
			deleted: existed || true,
			publicId,
		};
	}

	async uploadAvatar(input: PreparedAvatarUpload): Promise<StoredAvatarAsset> {
		const config = getEnvConfig();
		const fullPublicId = `${input.folder}/${input.publicId}`;
		const version = String(input.uploadedAt.getTime());

		const secureUrl =
			config.NODE_ENV === "test" && !config.APP_URL
				? `https://sandbox-storage.pathvani.local/avatars/v${version}/${encodeURI(fullPublicId)}`
				: `${(config.APP_URL ?? `http://localhost:${config.PORT}`).replace(/\/+$/, "")}/api/v1/users/me/avatar/sandbox?v=${version}`;

		const asset: StoredAvatarAsset = {
			provider: this.providerName,
			publicId: fullPublicId,
			secureUrl,
			mimeType: input.mimeType,
			fileSize: input.buffer.byteLength,
			width: input.width,
			height: input.height,
			uploadedAt: input.uploadedAt.toISOString(),
		};

		sandboxAvatarStore.set(fullPublicId, {
			asset,
			buffer: Buffer.from(input.buffer),
			mimeType: input.mimeType,
			sizeBytes: input.buffer.byteLength,
			version,
		});

		return asset;
	}

	async deleteAvatar(publicId: string): Promise<StorageDeleteResult> {
		const existed = sandboxAvatarStore.delete(publicId);
		return {
			deleted: existed || true,
			publicId,
		};
	}

	hasFile(publicId: string): boolean {
		return sandboxStore.has(publicId);
	}

	hasAvatar(publicId: string): boolean {
		return sandboxAvatarStore.has(publicId);
	}

	getStoredBuffer(publicId: string): Buffer | null {
		const stored = sandboxStore.get(publicId);
		return stored ? Buffer.from(stored.buffer) : null;
	}

	getStoredAvatar(publicId: string): StoredSandboxAvatar | null {
		const stored = sandboxAvatarStore.get(publicId);
		if (!stored) {
			return null;
		}
		return {
			...stored,
			buffer: Buffer.from(stored.buffer),
		};
	}

	clearAll(): void {
		sandboxStore.clear();
		sandboxAvatarStore.clear();
	}
}
