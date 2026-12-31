import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer, { MulterError } from "multer";
import {
	isAllowedAvatarMimeType,
	MAX_AVATAR_FILE_SIZE_BYTES,
} from "../lib/storage/index.js";
import { AppError } from "../utils/app-error.js";

const avatarMulter = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: MAX_AVATAR_FILE_SIZE_BYTES,
		files: 1,
	},
	fileFilter: (_req, file, callback) => {
		const mime = file.mimetype.trim().toLowerCase();

		if (mime.startsWith("audio/") || mime.startsWith("video/")) {
			callback(
				new AppError(
					400,
					"MEDIA_STORAGE_FORBIDDEN",
					"Audio and video files cannot be uploaded as profile photos.",
				),
			);
			return;
		}

		if (!isAllowedAvatarMimeType(mime)) {
			callback(
				new AppError(
					422,
					"UNSUPPORTED_FILE_TYPE",
					"Only JPG, PNG, or WebP images are supported for profile photos.",
				),
			);
			return;
		}

		callback(null, true);
	},
});

function mapMulterError(err: MulterError): AppError {
	if (err.code === "LIMIT_FILE_SIZE") {
		return new AppError(
			413,
			"FILE_TOO_LARGE",
			`Profile photo exceeds the maximum allowed size of ${Math.floor(MAX_AVATAR_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
		);
	}

	if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
		return new AppError(
			422,
			"INVALID_UPLOAD_FIELD",
			"Upload a single profile photo under the `avatar` form field.",
		);
	}

	return new AppError(
		400,
		"FILE_UPLOAD_ERROR",
		err.message || "Failed to process uploaded profile photo.",
	);
}

/**
 * Parses a single profile photo into memory (`req.file`) without writing to disk.
 * Downstream services validate the decoded image bytes and upload via `avatarStorageService`.
 */
export function uploadSingleAvatar(fieldName = "avatar"): RequestHandler {
	const handler = avatarMulter.single(fieldName);

	return (req: Request, res: Response, next: NextFunction): void => {
		handler(req, res, (err: unknown) => {
			if (!err) {
				next();
				return;
			}
			if (err instanceof MulterError) {
				next(mapMulterError(err));
				return;
			}
			next(err);
		});
	};
}
