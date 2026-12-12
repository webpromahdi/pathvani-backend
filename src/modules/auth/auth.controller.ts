import type { Request, Response } from "express";
import { setAuthCookies } from "../../utils/cookies.js";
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

export const authController = {
	register,
	verifyEmail,
	resendOtp,
};
