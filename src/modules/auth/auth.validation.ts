import { z } from "zod";

const emailField = z
	.email("Please provide a valid email address.")
	.trim()
	.toLowerCase()
	.max(255, "Email address is too long.");

const PASSWORD_RULES = [
	{
		label: "at least 8 characters",
		test: (value: string) => value.length >= 8,
	},
	{
		label: "an uppercase letter (A-Z)",
		test: (value: string) => /[A-Z]/.test(value),
	},
	{
		label: "a lowercase letter (a-z)",
		test: (value: string) => /[a-z]/.test(value),
	},
	{
		label: "a number (0-9)",
		test: (value: string) => /[0-9]/.test(value),
	},
	{
		label: "a special character (e.g. !@#$%)",
		test: (value: string) => /[^A-Za-z0-9]/.test(value),
	},
] as const;

function formatList(items: string[]): string {
	if (items.length === 0) return "";
	if (items.length === 1) return items[0] ?? "";
	if (items.length === 2) return `${items[0]} and ${items[1]}`;
	return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function getMissingPasswordMessage(value: string): string | null {
	if (value.length === 0) {
		return "Password is required.";
	}
	if (value.length > 128) {
		return "Password must be at most 128 characters long.";
	}
	const missing = PASSWORD_RULES.filter((rule) => !rule.test(value)).map(
		(rule) => rule.label,
	);
	if (missing.length === 0) {
		return null;
	}
	return `Password must include ${formatList(missing)}.`;
}

const passwordField = z
	.string("Password is required.")
	.superRefine((value, ctx) => {
		const message = getMissingPasswordMessage(value);
		if (message) {
			ctx.addIssue({
				code: "custom",
				message,
			});
		}
	});

const otpField = z
	.string("Verification code is required.")
	.trim()
	.regex(/^\d{6}$/, "Verification code must be a 6-digit number.");

const phoneField = z.preprocess(
	(value) => {
		if (typeof value === "string" && value.trim().length === 0) {
			return undefined;
		}
		return value;
	},
	z
		.string()
		.trim()
		.min(7, "Phone number must be at least 7 characters.")
		.max(32, "Phone number is too long.")
		.regex(
			/^\+?[0-9\s\-()]{7,32}$/,
			"Phone number can only include digits, spaces, +, -, and parentheses.",
		)
		.transform((value) => value.replace(/[\s\-()]/g, ""))
		.refine(
			(value) => value.replace(/^\+/, "").length >= 7,
			"Phone number must contain at least 7 digits.",
		)
		.optional(),
);

const optionalCurrentPasswordField = z.preprocess((value) => {
	if (typeof value === "string" && value.length === 0) {
		return undefined;
	}
	return value;
}, z
	.string()
	.min(1, "Current password cannot be empty.")
	.max(128, "Current password is too long.")
	.optional());

export const registerSchema = z
	.object({
		fullName: z
			.string("Full name is required.")
			.trim()
			.min(2, "Full name must be at least 2 characters long.")
			.max(160, "Full name must be at most 160 characters long."),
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
			.string("Password is required.")
			.min(1, "Password is required.")
			.max(128, "Password is too long."),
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
		currentPassword: optionalCurrentPasswordField,
		newPassword: passwordField,
	})
	.strict();

export const acceptInviteSchema = z
	.object({
		email: emailField,
		inviteToken: z
			.string("Invite token is required.")
			.trim()
			.min(16, "Invalid invitation link.")
			.max(256, "Invalid invitation link."),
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
