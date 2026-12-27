import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const MAX_REQUEST_ID_LENGTH = 128;

export function resolveRequestId(headerValue: unknown): string {
	if (
		typeof headerValue === "string" &&
		headerValue.length > 0 &&
		headerValue.length <= MAX_REQUEST_ID_LENGTH &&
		SAFE_REQUEST_ID_PATTERN.test(headerValue)
	) {
		return headerValue;
	}
	return crypto.randomUUID();
}

export function requestIdMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	const requestId = resolveRequestId(req.headers["x-request-id"]);
	res.locals.requestId = requestId;
	res.setHeader("X-Request-Id", requestId);
	next();
}
