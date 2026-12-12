import type { NextFunction, Request, RequestHandler, Response } from "express";
import passport from "passport";
import type { AuthenticatedUser } from "../lib/passport.js";
import { AppError } from "../utils/app-error.js";
import type { UserRole } from "../utils/jwt.js";

export interface RequireAuthOptions {
	roles?: UserRole[];
	allowMustChangePassword?: boolean;
}

interface PassportAuthInfo {
	name?: string;
	message?: string;
}

function mapJwtAuthFailure(info: PassportAuthInfo | undefined): AppError {
	const name = info?.name ?? "";
	const message = info?.message ?? "";

	if (
		name === "TokenExpiredError" ||
		message.toLowerCase().includes("expired")
	) {
		return new AppError(
			401,
			"TOKEN_EXPIRED",
			"Your session has expired. Please refresh your token or log in again.",
		);
	}

	if (
		name === "JsonWebTokenError" ||
		message.toLowerCase().includes("invalid") ||
		message.toLowerCase().includes("malformed") ||
		message.toLowerCase().includes("signature")
	) {
		return new AppError(
			401,
			"INVALID_TOKEN",
			"Invalid authentication token. Please log in again.",
		);
	}

	return new AppError(
		401,
		"UNAUTHENTICATED",
		"Authentication required. Please log in to access this resource.",
	);
}

export function requireAuthWithOptions(
	options: RequireAuthOptions = {},
): RequestHandler {
	const { roles = [], allowMustChangePassword = false } = options;

	return (req: Request, res: Response, next: NextFunction): void => {
		const authenticate = passport.authenticate(
			"jwt",
			{ session: false },
			(
				err: unknown,
				user: AuthenticatedUser | false | undefined,
				info: PassportAuthInfo | undefined,
			) => {
				if (err) {
					next(err);
					return;
				}

				if (!user) {
					next(mapJwtAuthFailure(info));
					return;
				}

				if (user.mustChangePassword && !allowMustChangePassword) {
					next(
						new AppError(
							403,
							"PASSWORD_CHANGE_REQUIRED",
							"You must change your temporary password before accessing this resource.",
						),
					);
					return;
				}

				if (roles.length > 0 && !roles.includes(user.role)) {
					next(
						new AppError(
							403,
							"FORBIDDEN",
							"You do not have permission to access this resource.",
						),
					);
					return;
				}

				req.user = user;
				next();
			},
		) as RequestHandler;

		authenticate(req, res, next);
	};
}

export function requireAuth(...roles: UserRole[]): RequestHandler {
	return requireAuthWithOptions({ roles });
}

export function optionalAuth(): RequestHandler {
	return (req: Request, res: Response, next: NextFunction): void => {
		const authenticate = passport.authenticate(
			"jwt",
			{ session: false },
			(err: unknown, user: AuthenticatedUser | false | undefined) => {
				if (!err && user && !user.mustChangePassword) {
					req.user = user;
				}
				next();
			},
		) as RequestHandler;

		authenticate(req, res, next);
	};
}
