import type { NextFunction, Request, RequestHandler, Response } from "express";
import passport from "passport";
import type { AuthenticatedUser } from "../../lib/passport.js";
import { AppError } from "../../utils/app-error.js";
import { clearAuthCookies, setAuthCookies } from "../../utils/cookies.js";
import { sendResponse } from "../../utils/send-response.js";
import { authService } from "./auth.service.js";
import type {
	RegisterInput,
	ResendOtpInput,
	VerifyEmailInput,
} from "./auth.validation.js";

async function register(req: Request, res: Response): Promise<void> {
	const result = await authService.registerLearner(req.body as RegisterInput);

	sendResponse(res, {
		statusCode: 201,
		message: "Registration OTP sent to your email. Valid for 5 minutes.",
		data: result,
	});
}

async function verifyEmail(req: Request, res: Response): Promise<void> {
	const { user, accessToken, refreshToken } =
		await authService.verifyRegistrationEmail(req.body as VerifyEmailInput);

	setAuthCookies(res, accessToken, refreshToken);

	sendResponse(res, {
		statusCode: 200,
		message: "Email verified successfully.",
		data: {
			user,
			accessToken,
		},
	});
}

async function resendOtp(req: Request, res: Response): Promise<void> {
	const result = await authService.resendRegistrationOtp(
		req.body as ResendOtpInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			"A new verification OTP has been sent to your email. Valid for 5 minutes.",
		data: result,
	});
}

function login(req: Request, res: Response, next: NextFunction): void {
	const authenticate = passport.authenticate(
		"local",
		{ session: false },
		async (
			err: unknown,
			user: AuthenticatedUser | false | undefined,
			info: { message?: string } | undefined,
		) => {
			try {
				if (err) {
					next(err);
					return;
				}
				if (!user) {
					next(
						new AppError(
							401,
							"INVALID_CREDENTIALS",
							info?.message || "Invalid email or password.",
						),
					);
					return;
				}

				const result = await authService.createLoginSession(user);
				setAuthCookies(res, result.accessToken, result.refreshToken);

				sendResponse(res, {
					statusCode: 200,
					message: "Logged in successfully.",
					data: {
						user: result.user,
						accessToken: result.accessToken,
					},
				});
			} catch (error) {
				next(error);
			}
		},
	) as RequestHandler;

	authenticate(req, res, next);
}

async function refreshToken(req: Request, res: Response): Promise<void> {
	const rawRefreshToken = req.cookies?.refreshToken;
	if (typeof rawRefreshToken !== "string" || rawRefreshToken.length === 0) {
		throw new AppError(
			401,
			"REFRESH_TOKEN_MISSING",
			"No refresh token provided. Please log in again.",
		);
	}

	try {
		const { accessToken, refreshToken: newRefreshToken } =
			await authService.refreshUserSession(rawRefreshToken);

		setAuthCookies(res, accessToken, newRefreshToken);

		sendResponse(res, {
			statusCode: 200,
			message: "Token refreshed successfully.",
			data: {
				accessToken,
			},
		});
	} catch (error) {
		if (error instanceof AppError) {
			clearAuthCookies(res);
		}
		throw error;
	}
}

async function getMe(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const user = await authService.getCurrentUser(req.user.id);

	sendResponse(res, {
		statusCode: 200,
		message: "User profile fetched successfully.",
		data: { user },
	});
}

async function logout(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const rawRefreshToken =
		typeof req.cookies?.refreshToken === "string"
			? req.cookies.refreshToken
			: undefined;

	await authService.logoutCurrentSession(req.user.id, rawRefreshToken);
	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: 200,
		message: "Logged out successfully.",
	});
}

async function logoutAll(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	await authService.logoutAllSessions(req.user.id);
	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: 200,
		message: "Logged out from all devices successfully.",
	});
}

export const authController = {
	register,
	verifyEmail,
	resendOtp,
	login,
	refreshToken,
	getMe,
	logout,
	logoutAll,
};
