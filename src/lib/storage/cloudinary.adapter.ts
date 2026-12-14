import crypto from "node:crypto";
import { getEnvConfig } from "../../config/index.js";
import {
	type CvAssetJson,
	cvAssetJsonSchema,
} from "../../db/schema/enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type {
	FileStorageAdapter,
	PreparedCvUpload,
	StorageDeleteResult,
	StorageHealthInfo,
} from "./storage.types.js";

interface CloudinaryUploadResponse {
	public_id?: string;
	secure_url?: string;
	error?: { message?: string };
}

interface CloudinaryDestroyResponse {
	result?: string;
	error?: { message?: string };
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
		const tags = [
			"pathvani_cv",
			`purpose_${input.purpose}`,
			`expires_${input.expiresAt.toISOString().slice(0, 10)}`,
		].join(",");

		const paramsToSign: Record<string, string> = {
			folder: input.folder,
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
		formData.append("public_id", input.publicId);
		formData.append("tags", tags);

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

		return cvAssetJsonSchema.parse({
			cloudinaryPublicId: payload.public_id,
			url: payload.secure_url,
			fileName: input.sanitizedFileName,
			uploadedAt: input.uploadedAt.toISOString(),
			expiresAt: input.expiresAt.toISOString(),
		});
	}

	async deleteFile(publicId: string): Promise<StorageDeleteResult> {
		const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const paramsToSign: Record<string, string> = {
			public_id: publicId,
			timestamp,
		};
		const signature = signCloudinaryParams(paramsToSign, apiSecret);

		const body = new URLSearchParams({
			public_id: publicId,
			api_key: apiKey,
			timestamp,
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

		return {
			deleted: payload.result === "ok" || payload.result === "not found",
			publicId,
		};
	}
}
