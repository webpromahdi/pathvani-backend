import crypto from "node:crypto";
import { eq, or } from "drizzle-orm";
import type { Request } from "express";
import passport from "passport";
import {
	Strategy as GoogleStrategy,
	type Profile,
	type VerifyCallback,
} from "passport-google-oauth20";
import {
	ExtractJwt,
	Strategy as JwtStrategy,
	type StrategyOptionsWithoutRequest,
} from "passport-jwt";
import { Strategy as LocalStrategy } from "passport-local";
import { getEnvConfig } from "../config/index.js";
import { getDb } from "../db/index.js";
import type { MentorProfileJson, UserProfileJson } from "../db/schema/auth.js";
import { type User, users } from "../db/schema/auth.js";
import { getRedisClient } from "./redis.js";
import { AppError } from "../utils/app-error.js";
import {
	hashPassword,
	needsPasswordRehash,
	verifyPassword,
} from "../utils/password.js";

declare global {
	namespace Express {
		interface User {
			id: string;
			fullName: string;
			avatarUrl: string | null;
			email: string | null;
			phone: string | null;
			authProvider: "credential" | "google";
			hasPassword: boolean;
			role: "learner" | "mentor" | "platform_admin" | "recruiter";
			status: "pending_invite" | "active" | "suspended" | "deleted";
			emailVerifiedAt: Date | null;
			phoneVerifiedAt: Date | null;
			mustChangePassword: boolean;
			recruiterCompanyId: string | null;
			profile?: UserProfileJson;
			mentorProfile?: MentorProfileJson | null;
			sessionsRevokedAt?: Date | null;
			createdAt: Date;
			updatedAt: Date;
		}
	}
}

export type AuthenticatedUser = Express.User;

let dummyHashPromise: Promise<string> | null = null;
let strategiesRegistered = false;
let googleStrategyRegistered = false;

function getDummyPasswordHash(): Promise<string> {
	if (!dummyHashPromise) {
		dummyHashPromise = hashPassword(crypto.randomBytes(32).toString("hex"));
	}
	return dummyHashPromise;
}

export function toAuthenticatedUser(user: User): AuthenticatedUser {
	return {
		id: user.id,
		fullName: user.fullName,
		avatarUrl: user.avatarUrl ?? null,
		email: user.email,
		phone: user.phone,
		authProvider: user.authProvider,
		hasPassword: Boolean(user.passwordHash),
		role: user.role,
		status: user.status,
		emailVerifiedAt: user.emailVerifiedAt,
		phoneVerifiedAt: user.phoneVerifiedAt,
		mustChangePassword: user.mustChangePassword,
		recruiterCompanyId: user.recruiterCompanyId,
		profile: user.profile,
		mentorProfile: user.mentorProfile,
		sessionsRevokedAt: user.sessionsRevokedAt,
		createdAt: user.createdAt,
		updatedAt: user.updatedAt,
	};
}

/**
 * Checks whether a JWT access token issued at `iatSeconds` predates the user's
 * `sessions_revoked_at` timestamp (F-07). Uses whole-second comparison matching JWT `iat`.
 */
export function isAccessTokenRevoked(
	iatSeconds: unknown,
	sessionsRevokedAt: Date | null | undefined,
): boolean {
	if (!sessionsRevokedAt) {
		return false;
	}
	if (typeof iatSeconds !== "number" || !Number.isFinite(iatSeconds)) {
		return true;
	}
	const revokedAtSec = Math.floor(sessionsRevokedAt.getTime() / 1000);
	return iatSeconds < revokedAtSec;
}

export function assertAccountCanAuthenticate(user: User): void {
	if (user.status === "deleted" || user.deletedAt !== null) {
		throw new AppError(
			403,
			"ACCOUNT_DELETED",
			"This account has been deleted. Please contact support.",
		);
	}

	if (user.status === "suspended") {
		throw new AppError(
			403,
			"ACCOUNT_SUSPENDED",
			"Your account has been suspended. Please contact support.",
		);
	}

	if (user.status === "pending_invite") {
		throw new AppError(
			403,
			"ACCOUNT_INVITE_PENDING",
			"Please accept your invitation link before accessing your account.",
		);
	}
}

function extractAccessToken(req: Request): string | null {
	const cookieToken = req.cookies?.accessToken;
	if (typeof cookieToken === "string" && cookieToken.trim().length > 0) {
		return cookieToken.trim();
	}
	return ExtractJwt.fromAuthHeaderAsBearerToken()(req);
}

export function resolveVerifiedGoogleEmail(
	emails?: ReadonlyArray<{ value?: string; verified?: boolean }>,
): string {
	if (!emails || emails.length === 0) {
		throw new AppError(
			400,
			"GOOGLE_EMAIL_MISSING",
			"No email address was returned by Google.",
		);
	}

	const verifiedEntry = emails.find(
		(entry) => entry.verified === true && Boolean(entry.value?.trim()),
	);
	if (!verifiedEntry?.value) {
		throw new AppError(
			403,
			"GOOGLE_EMAIL_NOT_VERIFIED",
			"Your Google account email address must be verified to sign in.",
		);
	}

	return verifiedEntry.value.trim().toLowerCase();
}

export function validateGoogleOAuthAccountLink(
	user: User,
	googleProfileId: string,
): void {
	assertAccountCanAuthenticate(user);

	if (user.mustChangePassword) {
		throw new AppError(
			403,
			"PASSWORD_CHANGE_REQUIRED",
			"Complete your account password setup before signing in with Google.",
		);
	}

	if (!user.googleId && user.role !== "learner") {
		throw new AppError(
			403,
			"GOOGLE_OAUTH_LEARNER_ONLY",
			"Automatic Google Sign-In linking is only available for Learner accounts. Please sign in with your email and password.",
		);
	}

	if (user.googleId && user.googleId !== googleProfileId) {
		throw new AppError(
			409,
			"GOOGLE_ACCOUNT_CONFLICT",
			"This email is already linked to a different Google account.",
		);
	}
}

export function ensureGoogleStrategyRegistered(): boolean {
	if (googleStrategyRegistered) {
		return true;
	}

	let config: ReturnType<typeof getEnvConfig>;
	try {
		config = getEnvConfig();
	} catch {
		return false;
	}

	if (
		!config.GOOGLE_CLIENT_ID ||
		!config.GOOGLE_CLIENT_SECRET ||
		!config.GOOGLE_CLIENT_CALLBACK_URL
	) {
		return false;
	}

	passport.use(
		new GoogleStrategy(
			{
				clientID: config.GOOGLE_CLIENT_ID,
				clientSecret: config.GOOGLE_CLIENT_SECRET,
				callbackURL: config.GOOGLE_CLIENT_CALLBACK_URL,
			},
			async (
				_accessToken: string,
				_refreshToken: string,
				profile: Profile,
				done: VerifyCallback,
			) => {
				try {
					const email = resolveVerifiedGoogleEmail(profile.emails);
					const db = getDb();

					const existingRows = await db
						.select()
						.from(users)
						.where(or(eq(users.googleId, profile.id), eq(users.email, email)))
						.limit(1);

					let user = existingRows[0];

					if (user) {
						validateGoogleOAuthAccountLink(user, profile.id);

						if (!user.googleId || !user.emailVerifiedAt) {
							const updatedRows = await db
								.update(users)
								.set({
									googleId: user.googleId ?? profile.id,
									emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
								})
								.where(eq(users.id, user.id))
								.returning();

							if (updatedRows[0]) {
								user = updatedRows[0];
							}
						}

						done(null, toAuthenticatedUser(user));
						return;
					}

					const fallbackName = email.split("@")[0] ?? "Pathvani Learner";
					const fullName = (profile.displayName?.trim() || fallbackName).slice(
						0,
						160,
					);

					const insertedRows = await db
						.insert(users)
						.values({
							fullName,
							email,
							authProvider: "google",
							googleId: profile.id,
							// Google self-onboarding is strictly Learner-only (Doc §6)
							role: "learner",
							status: "active",
							emailVerifiedAt: new Date(),
							mustChangePassword: false,
						})
						.returning();

					const created = insertedRows[0];
					if (!created) {
						done(
							new AppError(
								500,
								"USER_CREATION_FAILED",
								"Failed to create account with Google.",
							),
						);
						return;
					}

					done(null, toAuthenticatedUser(created));
				} catch (error) {
					done(error);
				}
			},
		),
	);

	googleStrategyRegistered = true;
	return true;
}

export function configurePassport(): void {
	if (strategiesRegistered) {
		return;
	}
	strategiesRegistered = true;

	passport.use(
		new LocalStrategy(
			{
				usernameField: "email",
				passwordField: "password",
				session: false,
			},
			async (rawEmail, password, done) => {
				try {
					const email = rawEmail.trim().toLowerCase();
					const db = getDb();
					const rows = await db
						.select()
						.from(users)
						.where(eq(users.email, email))
						.limit(1);

					const user = rows[0];

					if (!user?.passwordHash) {
						// Constant-work verification against a dummy Argon2id hash to prevent user enumeration timing leaks
						await verifyPassword(await getDummyPasswordHash(), password);
						done(null, false, { message: "Invalid email or password." });
						return;
					}

					const isPasswordValid = await verifyPassword(
						user.passwordHash,
						password,
					);
					if (!isPasswordValid) {
						done(null, false, { message: "Invalid email or password." });
						return;
					}

					assertAccountCanAuthenticate(user);

					if (!user.emailVerifiedAt && !user.phoneVerifiedAt) {
						done(
							new AppError(
								403,
								"EMAIL_NOT_VERIFIED",
								"Please verify your email address before logging in.",
							),
						);
						return;
					}

					// Transparently upgrade password hash if Argon2id parameters increased
					if (needsPasswordRehash(user.passwordHash)) {
						try {
							const upgradedHash = await hashPassword(password);
							await db
								.update(users)
								.set({ passwordHash: upgradedHash })
								.where(eq(users.id, user.id));
						} catch (rehashError) {
							console.warn(
								"[Auth] Non-fatal password rehash failed:",
								rehashError instanceof Error
									? rehashError.message
									: "Unknown error",
							);
						}
					}

					done(null, toAuthenticatedUser(user));
				} catch (error) {
					done(error);
				}
			},
		),
	);

	const jwtStrategyOptions: StrategyOptionsWithoutRequest = {
		jwtFromRequest: extractAccessToken,
		secretOrKeyProvider: (_req, _rawJwtToken, done) => {
			try {
				done(null, getEnvConfig().JWT_ACCESS_SECRET);
			} catch (error) {
				done(error);
			}
		},
		algorithms: ["HS256"],
	};

	passport.use(
		new JwtStrategy(jwtStrategyOptions, async (payload: unknown, done) => {
			try {
				if (
					typeof payload !== "object" ||
					payload === null ||
					!("sub" in payload) ||
					!("type" in payload) ||
					payload.type !== "access" ||
					typeof payload.sub !== "string"
				) {
					done(null, false, { message: "Invalid access token." });
					return;
				}

				const db = getDb();
				const rows = await db
					.select()
					.from(users)
					.where(eq(users.id, payload.sub))
					.limit(1);

				const user = rows[0];
				if (!user) {
					done(null, false, { message: "User not found." });
					return;
				}

				assertAccountCanAuthenticate(user);

				// Immediately reject Bearer access tokens issued before logout-all / password reset (F-07)
				const iat =
					"iat" in payload ? (payload as { iat?: unknown }).iat : undefined;
				let effectiveRevokedAt = user.sessionsRevokedAt;
				if (!effectiveRevokedAt) {
					try {
						const redis = await getRedisClient();
						if (redis.isReady) {
							const rawRevoked = await redis.get(
								`session:revoked_after:${user.id}`,
							);
							if (rawRevoked) {
								const parsedMs = Number(rawRevoked);
								if (Number.isFinite(parsedMs) && parsedMs > 0) {
									effectiveRevokedAt = new Date(parsedMs);
								}
							}
						}
					} catch {
						// DB timestamp remains authoritative when Redis is unreachable
					}
				}
				if (isAccessTokenRevoked(iat, effectiveRevokedAt)) {
					done(null, false, {
						message: "Session has been revoked. Please sign in again.",
					});
					return;
				}

				done(null, toAuthenticatedUser(user));
			} catch (error) {
				done(error, false);
			}
		}),
	);

	ensureGoogleStrategyRegistered();
}
