import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { authController } from "./auth.controller.js";
import {
	registerSchema,
	resendOtpSchema,
	verifyEmailSchema,
} from "./auth.validation.js";

const router = Router();

const registerRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 10,
	message: "Too many registration attempts. Please try again later.",
});

const verifyOtpRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 15,
	message: "Too many verification attempts. Please try again later.",
});

const resendOtpRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 5,
	message: "Too many OTP resend requests. Please try again later.",
});

router.post(
	"/register",
	registerRateLimiter,
	validateRequest({ body: registerSchema }),
	authController.register,
);

router.post(
	"/verify-email",
	verifyOtpRateLimiter,
	validateRequest({ body: verifyEmailSchema }),
	authController.verifyEmail,
);

router.post(
	"/resend-otp",
	resendOtpRateLimiter,
	validateRequest({ body: resendOtpSchema }),
	authController.resendOtp,
);

export const authRoutes = router;
