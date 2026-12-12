import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuthWithOptions } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { authController } from "./auth.controller.js";
import {
	loginSchema,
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

const loginRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 10,
	message: "Too many login attempts. Please try again later.",
});

const refreshRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 30,
	message: "Too many token refresh requests. Please try again later.",
});

const requireSessionAllowTempPassword = requireAuthWithOptions({
	allowMustChangePassword: true,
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

router.post(
	"/login",
	loginRateLimiter,
	validateRequest({ body: loginSchema }),
	authController.login,
);

router.post("/refresh-token", refreshRateLimiter, authController.refreshToken);

router.get("/me", requireSessionAllowTempPassword, authController.getMe);

router.post("/logout", requireSessionAllowTempPassword, authController.logout);

router.post(
	"/logout-all",
	requireSessionAllowTempPassword,
	authController.logoutAll,
);

export const authRoutes = router;
