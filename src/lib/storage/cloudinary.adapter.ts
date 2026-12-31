import crypto from "node:crypto";
import { getEnvConfig } from "../../config/index.js";
import {
	type CvAssetJson,
	cvAssetJsonSchema,
} from "../../db/schema/enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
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

interface CloudinaryUploadResponse {
	public_id?: string;
	secure_url?: string;
	bytes?: number;
	width?: number;
	height?: number;
	version?: number;
	etag?: string;
	error?: { message?: string };
}

interface CloudinaryDestroyResponse {
	result?: string;
	error?: { message?: string };
}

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

function signCloudinaryParams(
	params: Record<string, string>,
	apiSecret: string,
): string {
	const serialized = Object.keys(params)
		.sort()
		.map((key) => `${key}=${params[key]}`)
		.join("&");
	return crypto
		.createHash("sha1")
		.update(`${serialized}${apiSecret}`)
		.digest("hex");
}

function getCloudinaryCredentials(): {
	cloudName: string;
	apiKey: string;
	apiSecret: string;
	folder: string;
} {
	const config = getEnvConfig();
	if (
		!config.CLOUDINARY_CLOUD_NAME ||
		!config.CLOUDINARY_API_KEY ||
		!config.CLOUDINARY_API_SECRET
	) {
		throw new AppError(
			500,
			"STORAGE_NOT_CONFIGURED",
			"Cloudinary storage credentials are not configured.",
		);
	}
	return {
		cloudName: config.CLOUDINARY_CLOUD_NAME,
		apiKey: config.CLOUDINARY_API_KEY,
		apiSecret: config.CLOUDINARY_API_SECRET,
		folder: config.CLOUDINARY_CV_FOLDER,
	};
}

export class CloudinaryStorageAdapter implements FileStorageAdapter {
	readonly providerName = "cloudinary" as const;

	healthCheck(): StorageHealthInfo {
		const config = getEnvConfig();
		const configured = Boolean(
			config.CLOUDINARY_CLOUD_NAME &&
				config.CLOUDINARY_API_KEY &&
				config.CLOUDINARY_API_SECRET,
		);
		return {
			provider: this.providerName,
			configured,
			folder: config.CLOUDINARY_CV_FOLDER,
		};
	}

	async uploadCv(input: PreparedCvUpload): Promise<CvAssetJson> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const deliveryType = "authenticated";
		const tags = [
			"pathvani_cv",
			`purpose_${input.purpose}`,
			`expires_${input.expiresAt.toISOString().slice(0, 10)}`,
		].join(",");

		const fileSha256 =
			input.fileSha256 ??
			crypto.createHash("sha256").update(input.buffer).digest("hex");

		const paramsToSign: Record<string, string> = {
			folder: input.folder,
			overwrite: "false",
			public_id: input.publicId,
			tags,
			timestamp,
			type: deliveryType,
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const formData = new FormData();
		const blob = new Blob([new Uint8Array(input.buffer)], {
			type: input.mimeType,
		});
		formData.append("file", blob, input.sanitizedFileName);
		formData.append("api_key", apiKey);
		formData.append("timestamp", timestamp);
		formData.append("signature", signature);
		formData.append("folder", input.folder);
		formData.append("overwrite", "false");
		formData.append("public_id", input.publicId);
		formData.append("tags", tags);
		formData.append("type", deliveryType);

		const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/raw/upload`;
		const response = await fetch(endpoint, {
			method: "POST",
			body: formData,
			signal: AbortSignal.timeout(20_000),
		});

		const payload = (await response
			.json()
			.catch(() => ({}))) as CloudinaryUploadResponse;

		if (!response.ok || !payload.public_id || !payload.secure_url) {
			throw new AppError(
				502,
				"CV_STORAGE_UPLOAD_FAILED",
				payload.error?.message
					? `CV upload failed: ${payload.error.message}`
					: "Failed to upload CV file to storage provider.",
			);
		}

		if (
			typeof payload.bytes === "number" &&
			payload.bytes !== input.buffer.byteLength
		) {
			await this.deleteFile(payload.public_id).catch(() => undefined);
			throw new AppError(
				502,
				"CV_STORAGE_INTEGRITY_MISMATCH",
				"Uploaded CV file size did not match the original file.",
			);
		}

		return cvAssetJsonSchema.parse({
			cloudinaryPublicId: payload.public_id,
			url: payload.secure_url,
			fileName: input.sanitizedFileName,
			fileSize: input.buffer.byteLength,
			fileSha256,
			mimeType: input.mimeType,
			accessMode: "authenticated",
			uploadedAt: input.uploadedAt.toISOString(),
			expiresAt: input.expiresAt.toISOString(),
		});
	}

	async getSignedDownloadUrl(
		publicId: string,
		ttlSeconds: number = DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
		options?: SignedDownloadUrlOptions,
	): Promise<SignedDownloadUrlResult> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const ttl = clampSignedUrlTtl(ttlSeconds);
		const nowSec = Math.floor(Date.now() / 1000);
		const expiresAtSec = nowSec + ttl;
		const deliveryType =
			options?.accessMode === "public_legacy" ? "upload" : "authenticated";

		const paramsToSign: Record<string, string> = {
			expires_at: String(expiresAtSec),
			public_id: publicId,
			timestamp: String(nowSec),
			type: deliveryType,
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const query = new URLSearchParams({
			api_key: apiKey,
			expires_at: paramsToSign.expires_at ?? String(expiresAtSec),
			public_id: publicId,
			signature,
			timestamp: paramsToSign.timestamp ?? String(nowSec),
			type: deliveryType,
		});

		return {
			url: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/raw/download?${query.toString()}`,
			expiresAt: new Date(expiresAtSec * 1000).toISOString(),
		};
	}

	private async destroyRawAsset(
		publicId: string,
		deliveryType: "authenticated" | "upload",
	): Promise<string | undefined> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const paramsToSign: Record<string, string> = {
			public_id: publicId,
			timestamp,
			type: deliveryType,
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const body = new URLSearchParams({
			public_id: publicId,
			api_key: apiKey,
			timestamp,
			type: deliveryType,
			signature,
		});

		const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/raw/destroy`;
		const response = await fetch(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: body.toString(),
			signal: AbortSignal.timeout(15_000),
		});

		const payload = (await response
			.json()
			.catch(() => ({}))) as CloudinaryDestroyResponse;

		if (!response.ok) {
			throw new AppError(
				502,
				"CV_STORAGE_DELETE_FAILED",
				payload.error?.message ??
					"Failed to delete CV file from storage provider.",
			);
		}

		return payload.result;
	}

	async deleteFile(publicId: string): Promise<StorageDeleteResult> {
		const authResult = await this.destroyRawAsset(publicId, "authenticated");
		if (authResult === "ok") {
			return { deleted: true, publicId };
		}

		// Fall back to legacy public `upload` type for assets uploaded prior to Phase 04.
		if (authResult === "not found") {
			const legacyResult = await this.destroyRawAsset(publicId, "upload");
			return {
				deleted: legacyResult === "ok" || legacyResult === "not found",
				publicId,
			};
		}

		return {
			deleted: false,
			publicId,
		};
	}

	async uploadAvatar(input: PreparedAvatarUpload): Promise<StoredAvatarAsset> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const tags = "pathvani_avatar";

		const paramsToSign: Record<string, string> = {
			folder: input.folder,
			overwrite: "false",
			public_id: input.publicId,
			tags,
			timestamp,
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const formData = new FormData();
		const blob = new Blob([new Uint8Array(input.buffer)], {
			type: input.mimeType,
		});
		formData.append("file", blob, input.sanitizedFileName);
		formData.append("api_key", apiKey);
		formData.append("timestamp", timestamp);
		formData.append("signature", signature);
		formData.append("folder", input.folder);
		formData.append("overwrite", "false");
		formData.append("public_id", input.publicId);
		formData.append("tags", tags);

		const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`;
		const response = await fetch(endpoint, {
			method: "POST",
			body: formData,
			signal: AbortSignal.timeout(20_000),
		});

		const payload = (await response
			.json()
			.catch(() => ({}))) as CloudinaryUploadResponse;

		if (
			!response.ok ||
			!payload.public_id ||
			!payload.secure_url?.startsWith("https://")
		) {
			throw new AppError(
				502,
				"AVATAR_STORAGE_UPLOAD_FAILED",
				payload.error?.message
					? `Profile photo upload failed: ${payload.error.message}`
					: "Failed to upload profile photo to storage provider.",
			);
		}

		return {
			provider: this.providerName,
			publicId: payload.public_id,
			secureUrl: payload.secure_url,
			mimeType: input.mimeType,
			fileSize:
				typeof payload.bytes === "number"
					? payload.bytes
					: input.buffer.byteLength,
			width: typeof payload.width === "number" ? payload.width : input.width,
			height:
				typeof payload.height === "number" ? payload.height : input.height,
			uploadedAt: input.uploadedAt.toISOString(),
		};
	}

	async deleteAvatar(publicId: string): Promise<StorageDeleteResult> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const paramsToSign: Record<string, string> = {
			invalidate: "true",
			public_id: publicId,
			timestamp,
			type: "upload",
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const body = new URLSearchParams({
			public_id: publicId,
			api_key: apiKey,
			invalidate: "true",
			timestamp,
			type: "upload",
			signature,
		});

		const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`;
		const response = await fetch(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: body.toString(),
			signal: AbortSignal.timeout(15_000),
		});

		const payload = (await response
			.json()
			.catch(() => ({}))) as CloudinaryDestroyResponse;

		if (!response.ok) {
			throw new AppError(
				502,
				"AVATAR_STORAGE_DELETE_FAILED",
				payload.error?.message ??
					"Failed to delete profile photo from storage provider.",
			);
		}

		return {
			deleted: payload.result === "ok" || payload.result === "not found",
			publicId,
		};
	}
}
