import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer, { MulterError } from "multer";
import {
	isAllowedCvMimeType,
	MAX_CV_FILE_SIZE_BYTES,
} from "../lib/storage/index.js";
import { AppError } from "../utils/app-error.js";

const cvMulter = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: MAX_CV_FILE_SIZE_BYTES,
		files: 1,
	},
	fileFilter: (_req, file, callback) => {
		const mime = file.mimetype.trim().toLowerCase();

		if (mime.startsWith("audio/") || mime.startsWith("video/")) {
			callback(
				new AppError(
					400,
					"MEDIA_STORAGE_FORBIDDEN",
					"Audio and video recordings cannot be uploaded or stored on Pathvani.",
				),
			);
			return;
		}

		if (!isAllowedCvMimeType(mime)) {
			callback(
				new AppError(
					422,
					"UNSUPPORTED_FILE_TYPE",
					"Only PDF, DOCX, and plain-text (.txt) CV files are allowed.",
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
			`CV file exceeds the maximum allowed size of ${Math.floor(MAX_CV_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
		);
	}

	if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
		return new AppError(
			422,
			"INVALID_UPLOAD_FIELD",
			"Upload a single CV file under the expected form field.",
		);
	}

	return new AppError(
		400,
		"FILE_UPLOAD_ERROR",
		err.message || "Failed to process uploaded CV file.",
	);
}

/**
 * Parses a single temporary CV file into memory (`req.file`) without writing to disk.
 * Downstream services pass `req.file.buffer` to `cvStorageService.uploadTemporaryCv(...)`.
 */
export function uploadSingleCv(fieldName = "cv"): RequestHandler {
	const handler = cvMulter.single(fieldName);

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
