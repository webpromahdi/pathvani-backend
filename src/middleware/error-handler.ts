import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { getEnvConfig } from "../config/index.js";
import { AppError, type ErrorDetail } from "../utils/app-error.js";
import { logger } from "../utils/logger.js";

interface PgErrorShape {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

interface HttpSyntaxError extends SyntaxError {
	status?: number;
}

function getPgErrorInfo(err: unknown): { code?: string; constraint?: string } {
	if (typeof err !== "object" || err === null) {
		return {};
	}
	const pgErr = err as PgErrorShape;
	return {
		code: pgErr.code ?? pgErr.cause?.code,
		constraint: pgErr.constraint ?? pgErr.cause?.constraint,
	};
}

export function errorHandler(
	err: unknown,
	_req: Request,
	res: Response,
	_next: NextFunction,
): void {
	let statusCode = 500;
	let code = "INTERNAL_SERVER_ERROR";
	let message = "Internal server error";
	let details: ErrorDetail[] | undefined;

	if (err instanceof AppError) {
		statusCode = err.statusCode;
		code = err.code;
		message = err.message;
		details = err.details;
	} else if (err instanceof ZodError) {
		statusCode = 422;
		code = "VALIDATION_ERROR";
		details = err.issues.map((issue) => ({
			path: issue.path.map(String).join(".") || "request",
			message: issue.message,
		}));
		message =
			details.length === 1 && details[0]?.message
				? details[0].message
				: "Please check the highlighted fields and try again.";
	} else if (
		err instanceof SyntaxError &&
		(err as HttpSyntaxError).status === 400
	) {
		statusCode = 400;
		code = "INVALID_JSON";
		message = "Malformed JSON request body";
	} else {
		const pgInfo = getPgErrorInfo(err);
		if (pgInfo.code === "23505") {
			statusCode = 409;
			code = "CONFLICT";
			message = "A record with the provided unique value already exists";
		} else if (pgInfo.code === "23503") {
			statusCode = 400;
			code = "FOREIGN_KEY_VIOLATION";
			message = "Referenced record does not exist";
		} else if (pgInfo.code === "22P02") {
			statusCode = 400;
			code = "INVALID_INPUT";
			message = "Invalid input format";
		}
	}

	if (statusCode >= 500) {
		const isDev = process.env.NODE_ENV !== "production";
		const requestId =
			typeof res.locals.requestId === "string"
				? res.locals.requestId
				: undefined;
		logger.error("Unhandled request error", {
			...(requestId ? { requestId } : {}),
			statusCode,
			code,
			error:
				err instanceof Error
					? isDev
						? err.stack
						: err.message
					: "Unknown error",
		});
		// Ensure production never leaks unexpected internal error messages
		try {
			if (getEnvConfig().NODE_ENV === "production") {
				message = "Internal server error";
			}
		} catch {
			// Config itself may have failed to parse; keep generic message
		}
	}

	res.status(statusCode).json({
		success: false,
		message,
		error: {
			code,
			...(details && details.length > 0 ? { details } : {}),
		},
	});
}
