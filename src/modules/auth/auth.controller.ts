import type { NextFunction, Request, RequestHandler, Response } from "express";
import passport from "passport";
import { getEnvConfig } from "../../config/index.js";
import {
	type AuthenticatedUser,
	ensureGoogleStrategyRegistered,
} from "../../lib/passport.js";
import { AppError } from "../../utils/app-error.js";
import {
	clearAuthCookies,
	clearOAuthStateCookie,
	OAUTH_STATE_COOKIE_NAME,
	setAuthCookies,
	setOAuthStateCookie,
} from "../../utils/cookies.js";
import {
	createOAuthStateToken,
	timingSafeStringEqual,
	verifyOAuthStateToken,
} from "../../utils/jwt.js";
import { sendResponse } from "../../utils/send-response.js";
import { authService } from "./auth.service.js";
import type {
	AcceptInviteInput,
	ChangePasswordInput,
	ForgotPasswordInput,
	RegisterInput,
	ResendOtpInput,
	ResetPasswordInput,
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

	// Reuse user already loaded by JwtStrategy to avoid duplicate primary-key SELECT (F-07)
	const user =
		req.user.profile !== undefined
			? {
					id: req.user.id,
					fullName: req.user.fullName,
					avatarUrl: req.user.avatarUrl ?? null,
					email: req.user.email,
					phone: req.user.phone,
					authProvider: req.user.authProvider,
					hasPassword: req.user.hasPassword,
					role: req.user.role,
					status: req.user.status,
					emailVerifiedAt: req.user.emailVerifiedAt,
					phoneVerifiedAt: req.user.phoneVerifiedAt,
					mustChangePassword: req.user.mustChangePassword,
					recruiterCompanyId: req.user.recruiterCompanyId,
					profile: req.user.profile,
					mentorProfile: req.user.mentorProfile ?? null,
					createdAt: req.user.createdAt,
					updatedAt: req.user.updatedAt,
				}
			: await authService.getCurrentUser(req.user.id);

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

async function forgotPassword(req: Request, res: Response): Promise<void> {
	const result = await authService.requestPasswordReset(
		req.body as ForgotPasswordInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			"If an eligible account exists for this email, a password reset OTP has been sent.",
		data: result,
	});
}

async function resetPassword(req: Request, res: Response): Promise<void> {
	await authService.resetPassword(req.body as ResetPasswordInput);
	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: 200,
		message:
			"Password reset successfully. Please log in with your new password.",
	});
}

async function changePassword(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	await authService.changePassword(
		req.user.id,
		req.body as ChangePasswordInput,
	);
	clearAuthCookies(res);

	sendResponse(res, {
		statusCode: 200,
		message:
			"Password changed successfully. All active sessions have been signed out; please log in again.",
	});
}

async function acceptInvite(req: Request, res: Response): Promise<void> {
	const result = await authService.acceptInvite(req.body as AcceptInviteInput);
	setAuthCookies(res, result.accessToken, result.refreshToken);

	sendResponse(res, {
		statusCode: 200,
		message: "Invitation accepted and account activated successfully.",
		data: {
			user: result.user,
			accessToken: result.accessToken,
		},
	});
}

function startGoogleAuth(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	if (!ensureGoogleStrategyRegistered()) {
		next(
			new AppError(
				503,
				"GOOGLE_AUTH_NOT_CONFIGURED",
				"Google authentication is not configured on this server.",
			),
		);
		return;
	}

	const stateToken = createOAuthStateToken();
	setOAuthStateCookie(res, stateToken);

	const authenticate = passport.authenticate("google", {
		scope: ["profile", "email"],
		prompt: "select_account",
		state: stateToken,
		session: false,
	}) as RequestHandler;

	authenticate(req, res, next);
}

const GENERIC_GOOGLE_AUTH_ERROR =
	"Google authentication failed. Please try again.";

export function resolveSafeGoogleCallbackErrorMessage(err: unknown): string {
	if (err instanceof AppError) {
		return err.message;
	}
	return GENERIC_GOOGLE_AUTH_ERROR;
}

function googleCallback(req: Request, res: Response, next: NextFunction): void {
	if (!ensureGoogleStrategyRegistered()) {
		next(
			new AppError(
				503,
				"GOOGLE_AUTH_NOT_CONFIGURED",
				"Google authentication is not configured on this server.",
			),
		);
		return;
	}

	const incomingState =
		typeof req.query.state === "string" ? req.query.state : "";
	const cookieState =
		typeof req.cookies?.[OAUTH_STATE_COOKIE_NAME] === "string"
			? (req.cookies[OAUTH_STATE_COOKIE_NAME] as string)
			: "";

	clearOAuthStateCookie(res);

	const redirectToGoogleError = (message: string) => {
		const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
		res.redirect(
			`${frontendBase}/auth/google/callback?status=error&error=${encodeURIComponent(message)}`,
		);
	};

	if (
		!incomingState ||
		!cookieState ||
		!timingSafeStringEqual(incomingState, cookieState) ||
		!verifyOAuthStateToken(incomingState)
	) {
		redirectToGoogleError(
			"Your Google sign-in session expired. Please try signing in again.",
		);
		return;
	}

	const authenticate = passport.authenticate(
		"google",
		{ session: false },
		async (
			err: unknown,
			user: AuthenticatedUser | false | undefined,
			info: { message?: string } | undefined,
		) => {
			try {
				if (err) {
					if (!(err instanceof AppError)) {
						console.error(
							"[Google OAuth] Internal callback error:",
							err instanceof Error ? err.message : "Unknown error",
						);
					}
					redirectToGoogleError(resolveSafeGoogleCallbackErrorMessage(err));
					return;
				}

				if (!user) {
					redirectToGoogleError(
						info?.message || "Google authentication failed. Please try again.",
					);
					return;
				}

				const result = await authService.createLoginSession(user);
				setAuthCookies(res, result.accessToken, result.refreshToken);

				// Redirect without placing JWTs in URL query params (cookies carry the session)
				const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
				res.redirect(`${frontendBase}/auth/google/callback?status=success`);
			} catch (error) {
				redirectToGoogleError(
					error instanceof AppError
						? error.message
						: "Google authentication failed. Please try again.",
				);
			}
		},
	) as RequestHandler;

	authenticate(req, res, next);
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
	forgotPassword,
	resetPassword,
	changePassword,
	acceptInvite,
	startGoogleAuth,
	googleCallback,
};
