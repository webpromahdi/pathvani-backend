import { getEnvConfig } from "../../config/index.js";
import {
	type CvAssetJson,
	cvAssetJsonSchema,
} from "../../db/schema/enrollment.js";
import type {
	FileStorageAdapter,
	PreparedCvUpload,
	StorageDeleteResult,
	StorageHealthInfo,
} from "./storage.types.js";

interface StoredSandboxFile {
	asset: CvAssetJson;
	sizeBytes: number;
	mimeType: string;
}

const sandboxStore = new Map<string, StoredSandboxFile>();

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
		const asset = cvAssetJsonSchema.parse({
			cloudinaryPublicId: fullPublicId,
			url: `https://sandbox-storage.pathvani.local/${encodeURI(fullPublicId)}`,
			fileName: input.sanitizedFileName,
			uploadedAt: input.uploadedAt.toISOString(),
			expiresAt: input.expiresAt.toISOString(),
		});

		sandboxStore.set(fullPublicId, {
			asset,
			sizeBytes: input.buffer.byteLength,
			mimeType: input.mimeType,
		});

		return asset;
	}

	async deleteFile(publicId: string): Promise<StorageDeleteResult> {
		const existed = sandboxStore.delete(publicId);
		return {
			deleted: existed || true,
			publicId,
		};
	}

	hasFile(publicId: string): boolean {
		return sandboxStore.has(publicId);
	}

	clearAll(): void {
		sandboxStore.clear();
	}
}
