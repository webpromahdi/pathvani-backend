import { z } from "zod";

const emailField = z
	.email("Please provide a valid email address")
	.trim()
	.toLowerCase()
	.max(255, "Email address is too long");

const passwordField = z
	.string("Password is required")
	.min(8, "Password must be at least 8 characters long")
	.max(128, "Password must be at most 128 characters long")
	.regex(/[a-z]/, "Password must contain at least 1 lowercase letter")
	.regex(/[A-Z]/, "Password must contain at least 1 uppercase letter")
	.regex(/[0-9]/, "Password must contain at least 1 number")
	.regex(/[^A-Za-z0-9]/, "Password must contain at least 1 special character");

const otpField = z
	.string("OTP is required")
	.trim()
	.regex(/^\d{6}$/, "OTP must be a 6-digit numeric code");

const phoneField = z
	.string()
	.trim()
	.min(7, "Phone number must be at least 7 characters")
	.max(32, "Phone number is too long")
	.regex(/^\+?[0-9\s\-()]{7,32}$/, "Phone number contains invalid characters")
	.transform((value) => value.replace(/[\s\-()]/g, ""))
	.optional();

export const registerSchema = z
	.object({
		fullName: z
			.string("Full name is required")
			.trim()
			.min(2, "Full name must be at least 2 characters long")
			.max(160, "Full name must be at most 160 characters long"),
		email: emailField,
		password: passwordField,
		phone: phoneField,
	})
	.strict();

export const verifyEmailSchema = z
	.object({
		email: emailField,
		otp: otpField,
	})
	.strict();

export const resendOtpSchema = z
	.object({
		email: emailField,
	})
	.strict();

export const loginSchema = z
	.object({
		email: emailField,
		password: z
			.string("Password is required")
			.min(1, "Password is required")
			.max(128, "Password is too long"),
	})
	.strict();

export const forgotPasswordSchema = z
	.object({
		email: emailField,
	})
	.strict();

export const resetPasswordSchema = z
	.object({
		email: emailField,
		otp: otpField,
		newPassword: passwordField,
	})
	.strict();

export const changePasswordSchema = z
	.object({
		currentPassword: z
			.string()
			.min(1, "Current password cannot be empty")
			.max(128, "Current password is too long")
			.optional(),
		newPassword: passwordField,
	})
	.strict();

export const acceptInviteSchema = z
	.object({
		email: emailField,
		inviteToken: z
			.string("Invite token is required")
			.trim()
			.min(16, "Invalid invite token")
			.max(256, "Invalid invite token"),
		password: passwordField,
	})
	.strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type ResendOtpInput = z.infer<typeof resendOtpSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;
