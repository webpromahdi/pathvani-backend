import type { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

export interface RateLimiterOptions {
	windowMs?: number;
	max?: number;
	message?: string;
}

export function createRateLimiter({
	windowMs = 15 * 60 * 1000,
	max = 10,
	message = "Too many requests. Please try again later.",
}: RateLimiterOptions = {}): RequestHandler {
	return rateLimit({
		windowMs,
		limit: max,
		standardHeaders: true,
		legacyHeaders: false,
		validate: { xForwardedForHeader: false },
		keyGenerator: (req: Request): string => ipKeyGenerator(req.ip ?? "unknown"),
		handler: (_req, res) => {
			res.status(429).json({
				success: false,
				message,
				error: {
					code: "RATE_LIMIT_EXCEEDED",
				},
			});
		},
	});
}
