import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import type { Request } from "express";
import passport from "passport";
import {
	ExtractJwt,
	Strategy as JwtStrategy,
	type StrategyOptionsWithoutRequest,
} from "passport-jwt";
import { Strategy as LocalStrategy } from "passport-local";
import { getDb } from "../db/index.js";
import { type User, users } from "../db/schema/auth.js";
import { getEnvConfig } from "./config.js";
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
			email: string | null;
			phone: string | null;
			role: "learner" | "mentor" | "platform_admin" | "recruiter";
			status: "pending_invite" | "active" | "suspended" | "deleted";
			emailVerifiedAt: Date | null;
			phoneVerifiedAt: Date | null;
			mustChangePassword: boolean;
			recruiterCompanyId: string | null;
			createdAt: Date;
			updatedAt: Date;
		}
	}
}

export type AuthenticatedUser = Express.User;

let dummyHashPromise: Promise<string> | null = null;
let strategiesRegistered = false;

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
		email: user.email,
		phone: user.phone,
		role: user.role,
		status: user.status,
		emailVerifiedAt: user.emailVerifiedAt,
		phoneVerifiedAt: user.phoneVerifiedAt,
		mustChangePassword: user.mustChangePassword,
		recruiterCompanyId: user.recruiterCompanyId,
		createdAt: user.createdAt,
		updatedAt: user.updatedAt,
	};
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
				done(null, toAuthenticatedUser(user));
			} catch (error) {
				done(error, false);
			}
		}),
	);
}
