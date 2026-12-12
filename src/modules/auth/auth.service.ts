import crypto from "node:crypto";
import { eq, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/index.js";
import { type User, users } from "../../db/schema/auth.js";
import { getEnvConfig } from "../../lib/config.js";
import { sendTemplatedEmail } from "../../lib/email.js";
import {
	assertAccountCanAuthenticate,
	type AuthenticatedUser,
} from "../../lib/passport.js";
import { getRedisClient } from "../../lib/redis.js";
import { AppError } from "../../utils/app-error.js";
import {
	createAccessToken,
	createRefreshToken,
	verifyRefreshToken,
} from "../../utils/jwt.js";
import { generateOtp, hashOtp, verifyOtpHash } from "../../utils/otp.js";
import { hashPassword } from "../../utils/password.js";
import {
	revokeAllUserSessions,
	revokeRefreshToken,
	revokeTokenFamily,
	rotateRefreshTokenSession,
	storeRefreshTokenSession,
} from "./auth.session.js";
import type {
	RegisterInput,
	ResendOtpInput,
	VerifyEmailInput,
} from "./auth.validation.js";

const REDIS_PREFIX = "pathvani:auth";
const OTP_TTL_SECONDS = 5 * 60; // 5 minutes
const PENDING_REGISTRATION_TTL_SECONDS = 15 * 60; // 15 minutes (supports resend-otp after OTP expiry)
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

const registrationOtpKey = (email: string) =>
	`${REDIS_PREFIX}:reg-otp:${email}`;
const registrationDataKey = (email: string) =>
	`${REDIS_PREFIX}:reg-data:${email}`;
const registrationAttemptsKey = (email: string) =>
	`${REDIS_PREFIX}:reg-attempts:${email}`;
const registrationResendCooldownKey = (email: string) =>
	`${REDIS_PREFIX}:reg-resend-cooldown:${email}`;

const pendingRegistrationSchema = z.object({
	fullName: z.string().min(2).max(160),
	email: z.email(),
	passwordHash: z.string().min(1),
	phone: z.string().nullable(),
});

export interface SafeAuthUser {
	id: User["id"];
	fullName: User["fullName"];
	email: User["email"];
	phone: User["phone"];
	role: User["role"];
	status: User["status"];
	emailVerifiedAt: User["emailVerifiedAt"];
	phoneVerifiedAt: User["phoneVerifiedAt"];
	mustChangePassword: User["mustChangePassword"];
	createdAt: User["createdAt"];
	updatedAt: User["updatedAt"];
}

export interface SafeUserProfile extends SafeAuthUser {
	recruiterCompanyId: User["recruiterCompanyId"];
	profile: User["profile"];
	mentorProfile: User["mentorProfile"];
}

export interface RegisterResult {
	email: string;
	expiresInSeconds: number;
	resendAvailableInSeconds: number;
}

export interface VerifyEmailResult {
	user: SafeAuthUser;
	accessToken: string;
	refreshToken: string;
}

export interface LoginResult {
	user: AuthenticatedUser;
	accessToken: string;
	refreshToken: string;
}

export interface RefreshTokenResult {
	accessToken: string;
	refreshToken: string;
}

interface PgUniqueError {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function getUniqueConstraintError(err: unknown): {
	isUnique: boolean;
	constraint?: string;
} {
	if (typeof err !== "object" || err === null) {
		return { isUnique: false };
	}
	const pgErr = err as PgUniqueError;
	const code = pgErr.code ?? pgErr.cause?.code;
	const constraint = pgErr.constraint ?? pgErr.cause?.constraint;
	return { isUnique: code === "23505", constraint };
}

export async function registerLearner(
	input: RegisterInput,
): Promise<RegisterResult> {
	const db = getDb();
	const { fullName, email, password, phone } = input;

	const existingUsers = await db
		.select({
			id: users.id,
			email: users.email,
			phone: users.phone,
		})
		.from(users)
		.where(
			phone
				? or(eq(users.email, email), eq(users.phone, phone))
				: eq(users.email, email),
		)
		.limit(2);

	for (const existing of existingUsers) {
		if (existing.email === email) {
			throw new AppError(
				409,
				"EMAIL_ALREADY_REGISTERED",
				"An account with this email already exists.",
			);
		}
		if (phone && existing.phone === phone) {
			throw new AppError(
				409,
				"PHONE_ALREADY_REGISTERED",
				"An account with this phone number already exists.",
			);
		}
	}

	const passwordHash = await hashPassword(password);
	const otp = generateOtp();
	const otpHash = hashOtp(email, otp, "register");

	const pendingPayload = {
		fullName,
		email,
		passwordHash,
		phone: phone ?? null,
	};

	const redis = await getRedisClient();
	const otpKey = registrationOtpKey(email);
	const dataKey = registrationDataKey(email);
	const attemptsKey = registrationAttemptsKey(email);
	const cooldownKey = registrationResendCooldownKey(email);

	const multi = redis.multi();
	multi.set(otpKey, otpHash, { EX: OTP_TTL_SECONDS });
	multi.set(dataKey, JSON.stringify(pendingPayload), {
		EX: PENDING_REGISTRATION_TTL_SECONDS,
	});
	multi.del(attemptsKey);
	multi.set(cooldownKey, "1", { EX: RESEND_COOLDOWN_SECONDS });
	await multi.exec();

	try {
		await sendTemplatedEmail({
			to: email,
			subject: "Verify your Pathvani email address",
			template: "registration-otp",
			data: {
				fullName,
				email,
				otp,
				expirationMinutes: OTP_TTL_SECONDS / 60,
			},
		});
	} catch (error) {
		// Clean up OTP & cooldown so the user is not locked out if SMTP fails
		await redis.del([otpKey, cooldownKey]);
		throw error;
	}

	return {
		email,
		expiresInSeconds: OTP_TTL_SECONDS,
		resendAvailableInSeconds: RESEND_COOLDOWN_SECONDS,
	};
}

export async function verifyRegistrationEmail(
	input: VerifyEmailInput,
): Promise<VerifyEmailResult> {
	const { email, otp } = input;
	const redis = await getRedisClient();

	const otpKey = registrationOtpKey(email);
	const dataKey = registrationDataKey(email);
	const attemptsKey = registrationAttemptsKey(email);
	const cooldownKey = registrationResendCooldownKey(email);

	const [storedOtpHash, pendingRaw] = await Promise.all([
		redis.get(otpKey),
		redis.get(dataKey),
	]);

	if (!storedOtpHash) {
		throw new AppError(
			400,
			"OTP_EXPIRED_OR_INVALID",
			"Verification code is invalid or has expired. Please request a new code.",
		);
	}

	const isOtpMatch = verifyOtpHash(email, otp, "register", storedOtpHash);
	if (!isOtpMatch) {
		const attempts = await redis.incr(attemptsKey);
		if (attempts === 1) {
			await redis.expire(attemptsKey, OTP_TTL_SECONDS);
		}

		if (attempts >= MAX_OTP_ATTEMPTS) {
			await redis.del([otpKey, attemptsKey]);
			throw new AppError(
				429,
				"OTP_MAX_ATTEMPTS_EXCEEDED",
				"Too many failed verification attempts. Please request a new OTP.",
			);
		}

		throw new AppError(400, "INVALID_OTP", "Invalid verification code.");
	}

	if (!pendingRaw) {
		throw new AppError(
			400,
			"REGISTRATION_SESSION_EXPIRED",
			"Registration session has expired. Please register again.",
		);
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(pendingRaw);
	} catch {
		await redis.del([otpKey, dataKey, attemptsKey, cooldownKey]);
		throw new AppError(
			400,
			"REGISTRATION_SESSION_EXPIRED",
			"Registration session is invalid. Please register again.",
		);
	}

	const pendingParsed = pendingRegistrationSchema.safeParse(parsedJson);
	if (!pendingParsed.success) {
		await redis.del([otpKey, dataKey, attemptsKey, cooldownKey]);
		throw new AppError(
			400,
			"REGISTRATION_SESSION_EXPIRED",
			"Registration session is invalid. Please register again.",
		);
	}

	const pending = pendingParsed.data;
	const db = getDb();

	let createdUser: SafeAuthUser | undefined;
	try {
		const inserted = await db
			.insert(users)
			.values({
				fullName: pending.fullName,
				email: pending.email,
				phone: pending.phone,
				passwordHash: pending.passwordHash,
				// Self-registration is strictly Learner-only (Doc §6)
				role: "learner",
				status: "active",
				emailVerifiedAt: new Date(),
				mustChangePassword: false,
			})
			.returning({
				id: users.id,
				fullName: users.fullName,
				email: users.email,
				phone: users.phone,
				role: users.role,
				status: users.status,
				emailVerifiedAt: users.emailVerifiedAt,
				phoneVerifiedAt: users.phoneVerifiedAt,
				mustChangePassword: users.mustChangePassword,
				createdAt: users.createdAt,
				updatedAt: users.updatedAt,
			});

		createdUser = inserted[0];
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique) {
			if (unique.constraint === "users_phone_unique") {
				throw new AppError(
					409,
					"PHONE_ALREADY_REGISTERED",
					"An account with this phone number already exists.",
				);
			}
			throw new AppError(
				409,
				"EMAIL_ALREADY_REGISTERED",
				"An account with this email already exists.",
			);
		}
		throw error;
	}

	if (!createdUser) {
		throw new AppError(
			500,
			"USER_CREATION_FAILED",
			"Failed to create learner account.",
		);
	}

	// Clean up Redis registration keys only after PostgreSQL insert commits
	await redis.del([otpKey, dataKey, attemptsKey, cooldownKey]);

	const familyId = crypto.randomUUID();
	const accessToken = createAccessToken({
		userId: createdUser.id,
		role: createdUser.role,
	});
	const refreshToken = createRefreshToken({
		userId: createdUser.id,
		role: createdUser.role,
		familyId,
	});

	await storeRefreshTokenSession({
		userId: createdUser.id,
		familyId,
		refreshToken,
	});

	// Welcome email is non-critical; never fail account verification if SMTP hiccups
	const config = getEnvConfig();
	const dashboardUrl = `${config.FRONTEND_URL.replace(/\/$/, "")}/dashboard`;
	try {
		await sendTemplatedEmail({
			to: pending.email,
			subject: "Welcome to Pathvani",
			template: "welcome-learner",
			data: {
				fullName: createdUser.fullName,
				dashboardUrl,
			},
		});
	} catch (error) {
		console.warn(
			"[Auth] Failed to send welcome email:",
			error instanceof Error ? error.message : "Unknown error",
		);
	}

	return {
		user: createdUser,
		accessToken,
		refreshToken,
	};
}

export async function resendRegistrationOtp(
	input: ResendOtpInput,
): Promise<RegisterResult> {
	const { email } = input;
	const db = getDb();

	const existing = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);

	if (existing[0]) {
		throw new AppError(
			409,
			"EMAIL_ALREADY_REGISTERED",
			"This email is already verified. Please log in.",
		);
	}

	const redis = await getRedisClient();
	const otpKey = registrationOtpKey(email);
	const dataKey = registrationDataKey(email);
	const attemptsKey = registrationAttemptsKey(email);
	const cooldownKey = registrationResendCooldownKey(email);

	const [pendingRaw, cooldownTtl] = await Promise.all([
		redis.get(dataKey),
		redis.ttl(cooldownKey),
	]);

	if (!pendingRaw) {
		throw new AppError(
			404,
			"REGISTRATION_SESSION_EXPIRED",
			"No pending registration found for this email. Please register again.",
		);
	}

	if (cooldownTtl > 0) {
		throw new AppError(
			429,
			"OTP_COOLDOWN_ACTIVE",
			`Please wait ${cooldownTtl} seconds before requesting another verification code.`,
		);
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(pendingRaw);
	} catch {
		await redis.del([otpKey, dataKey, attemptsKey, cooldownKey]);
		throw new AppError(
			404,
			"REGISTRATION_SESSION_EXPIRED",
			"No pending registration found for this email. Please register again.",
		);
	}

	const pendingParsed = pendingRegistrationSchema.safeParse(parsedJson);
	if (!pendingParsed.success) {
		await redis.del([otpKey, dataKey, attemptsKey, cooldownKey]);
		throw new AppError(
			404,
			"REGISTRATION_SESSION_EXPIRED",
			"No pending registration found for this email. Please register again.",
		);
	}

	const pending = pendingParsed.data;
	const otp = generateOtp();
	const otpHash = hashOtp(email, otp, "register");

	const multi = redis.multi();
	multi.set(otpKey, otpHash, { EX: OTP_TTL_SECONDS });
	multi.expire(dataKey, PENDING_REGISTRATION_TTL_SECONDS);
	multi.del(attemptsKey);
	multi.set(cooldownKey, "1", { EX: RESEND_COOLDOWN_SECONDS });
	await multi.exec();

	try {
		await sendTemplatedEmail({
			to: email,
			subject: "Verify your Pathvani email address",
			template: "registration-otp",
			data: {
				fullName: pending.fullName,
				email,
				otp,
				expirationMinutes: OTP_TTL_SECONDS / 60,
			},
		});
	} catch (error) {
		await redis.del([otpKey, cooldownKey]);
		throw error;
	}

	return {
		email,
		expiresInSeconds: OTP_TTL_SECONDS,
		resendAvailableInSeconds: RESEND_COOLDOWN_SECONDS,
	};
}

export async function createLoginSession(
	user: AuthenticatedUser,
): Promise<LoginResult> {
	const familyId = crypto.randomUUID();
	const accessToken = createAccessToken({
		userId: user.id,
		role: user.role,
	});
	const refreshToken = createRefreshToken({
		userId: user.id,
		role: user.role,
		familyId,
	});

	await storeRefreshTokenSession({
		userId: user.id,
		familyId,
		refreshToken,
	});

	return {
		user,
		accessToken,
		refreshToken,
	};
}

export async function refreshUserSession(
	rawRefreshToken: string,
): Promise<RefreshTokenResult> {
	const verified = verifyRefreshToken(rawRefreshToken);
	if (!verified.success) {
		const isExpired = verified.error.toLowerCase().includes("expired");
		throw new AppError(
			401,
			isExpired ? "REFRESH_TOKEN_EXPIRED" : "INVALID_REFRESH_TOKEN",
			isExpired
				? "Your refresh token has expired. Please log in again."
				: "Invalid refresh token. Please log in again.",
		);
	}

	const { sub: userId, familyId } = verified.data;
	const db = getDb();

	const rows = await db
		.select()
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const user = rows[0];
	if (!user) {
		await revokeTokenFamily(userId, familyId);
		throw new AppError(
			401,
			"SESSION_REVOKED",
			"User account no longer exists. Please log in again.",
		);
	}

	try {
		assertAccountCanAuthenticate(user);
	} catch (error) {
		await revokeAllUserSessions(user.id);
		throw error;
	}

	const newAccessToken = createAccessToken({
		userId: user.id,
		role: user.role,
	});
	const newRefreshToken = createRefreshToken({
		userId: user.id,
		role: user.role,
		familyId,
	});

	await rotateRefreshTokenSession({
		userId: user.id,
		familyId,
		oldRefreshToken: rawRefreshToken,
		newRefreshToken,
	});

	return {
		accessToken: newAccessToken,
		refreshToken: newRefreshToken,
	};
}

export async function getCurrentUser(userId: string): Promise<SafeUserProfile> {
	const db = getDb();
	const rows = await db
		.select({
			id: users.id,
			fullName: users.fullName,
			email: users.email,
			phone: users.phone,
			role: users.role,
			status: users.status,
			emailVerifiedAt: users.emailVerifiedAt,
			phoneVerifiedAt: users.phoneVerifiedAt,
			mustChangePassword: users.mustChangePassword,
			recruiterCompanyId: users.recruiterCompanyId,
			profile: users.profile,
			mentorProfile: users.mentorProfile,
			createdAt: users.createdAt,
			updatedAt: users.updatedAt,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const user = rows[0];
	if (!user) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	return user;
}

export async function logoutCurrentSession(
	userId: string,
	refreshToken?: string,
): Promise<void> {
	if (!refreshToken) {
		return;
	}
	await revokeRefreshToken(userId, refreshToken);
}

export async function logoutAllSessions(userId: string): Promise<void> {
	await revokeAllUserSessions(userId);
}

export const authService = {
	registerLearner,
	verifyRegistrationEmail,
	resendRegistrationOtp,
	createLoginSession,
	refreshUserSession,
	getCurrentUser,
	logoutCurrentSession,
	logoutAllSessions,
};
