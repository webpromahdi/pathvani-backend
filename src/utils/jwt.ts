import crypto from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { getEnvConfig } from "../config/index.js";
import type { User } from "../db/schema/auth.js";

export type UserRole = User["role"];

export interface AccessTokenPayload {
	sub: string;
	role: UserRole;
	type: "access";
	jti: string;
}

export interface RefreshTokenPayload {
	sub: string;
	role: UserRole;
	familyId: string;
	type: "refresh";
	jti: string;
}

export type VerifiedTokenResult<T> =
	| { success: true; data: T }
	| { success: false; error: string };

const DURATION_UNITS_MS: Record<string, number> = {
	s: 1000,
	m: 60 * 1000,
	h: 60 * 60 * 1000,
	d: 24 * 60 * 60 * 1000,
};

export function parseDurationToMs(duration: string): number {
	const trimmed = duration.trim();
	const match = /^(\d+)([smhd])?$/i.exec(trimmed);
	if (!match?.[1]) {
		throw new Error(`Invalid duration format: "${duration}"`);
	}

	const amount = Number.parseInt(match[1], 10);
	const unit = (match[2] ?? "s").toLowerCase();
	const multiplier = DURATION_UNITS_MS[unit];
	if (!multiplier) {
		throw new Error(`Unsupported duration unit in: "${duration}"`);
	}

	return amount * multiplier;
}

export function hashToken(token: string): string {
	return crypto.createHash("sha256").update(token).digest("hex");
}

export function createAccessToken(input: {
	userId: string;
	role: UserRole;
}): string {
	const config = getEnvConfig();
	const expiresInSeconds = Math.max(
		1,
		Math.floor(parseDurationToMs(config.JWT_ACCESS_EXPIRES_IN) / 1000),
	);

	const payload: AccessTokenPayload = {
		sub: input.userId,
		role: input.role,
		type: "access",
		jti: crypto.randomUUID(),
	};

	return jwt.sign(payload, config.JWT_ACCESS_SECRET, {
		algorithm: "HS256",
		expiresIn: expiresInSeconds,
	});
}

export function createRefreshToken(input: {
	userId: string;
	role: UserRole;
	familyId: string;
}): string {
	const config = getEnvConfig();
	const expiresInSeconds = Math.max(
		1,
		Math.floor(parseDurationToMs(config.JWT_REFRESH_EXPIRES_IN) / 1000),
	);

	const payload: RefreshTokenPayload = {
		sub: input.userId,
		role: input.role,
		familyId: input.familyId,
		type: "refresh",
		jti: crypto.randomUUID(),
	};

	return jwt.sign(payload, config.JWT_REFRESH_SECRET, {
		algorithm: "HS256",
		expiresIn: expiresInSeconds,
	});
}

export function verifyAccessToken(
	token: string,
): VerifiedTokenResult<AccessTokenPayload & JwtPayload> {
	const config = getEnvConfig();
	try {
		const decoded = jwt.verify(token, config.JWT_ACCESS_SECRET, {
			algorithms: ["HS256"],
		});
		if (
			typeof decoded !== "object" ||
			decoded === null ||
			decoded.type !== "access" ||
			typeof decoded.sub !== "string"
		) {
			return { success: false, error: "Invalid access token payload" };
		}
		return {
			success: true,
			data: decoded as AccessTokenPayload & JwtPayload,
		};
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Invalid access token";
		return { success: false, error: message };
	}
}

export function verifyRefreshToken(
	token: string,
): VerifiedTokenResult<RefreshTokenPayload & JwtPayload> {
	const config = getEnvConfig();
	try {
		const decoded = jwt.verify(token, config.JWT_REFRESH_SECRET, {
			algorithms: ["HS256"],
		});
		if (
			typeof decoded !== "object" ||
			decoded === null ||
			decoded.type !== "refresh" ||
			typeof decoded.sub !== "string" ||
			typeof decoded.familyId !== "string"
		) {
			return { success: false, error: "Invalid refresh token payload" };
		}
		return {
			success: true,
			data: decoded as RefreshTokenPayload & JwtPayload,
		};
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Invalid refresh token";
		return { success: false, error: message };
	}
}

export function createOAuthStateToken(): string {
	const config = getEnvConfig();
	return jwt.sign(
		{
			nonce: crypto.randomBytes(24).toString("hex"),
			type: "oauth_state",
		},
		config.JWT_ACCESS_SECRET,
		{
			algorithm: "HS256",
			expiresIn: 5 * 60,
		},
	);
}

export function verifyOAuthStateToken(token: string): boolean {
	const config = getEnvConfig();
	try {
		const decoded = jwt.verify(token, config.JWT_ACCESS_SECRET, {
			algorithms: ["HS256"],
		});
		return (
			typeof decoded === "object" &&
			decoded !== null &&
			decoded.type === "oauth_state" &&
			typeof decoded.nonce === "string"
		);
	} catch {
		return false;
	}
}

export function timingSafeStringEqual(a: string, b: string): boolean {
	const aBuf = Buffer.from(a, "utf8");
	const bBuf = Buffer.from(b, "utf8");
	if (aBuf.length !== bBuf.length) {
		return false;
	}
	return crypto.timingSafeEqual(aBuf, bBuf);
}
