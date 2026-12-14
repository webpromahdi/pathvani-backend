import type { CookieOptions, Response } from "express";
import { getEnvConfig } from "../config/index.js";
import { parseDurationToMs } from "./jwt.js";

export function getAuthCookieOptions(maxAgeMs?: number): CookieOptions {
	const isProduction = getEnvConfig().NODE_ENV === "production";
	return {
		httpOnly: true,
		secure: isProduction,
		sameSite: isProduction ? "none" : "lax",
		path: "/",
		...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
	};
}

export function setAuthCookies(
	res: Response,
	accessToken: string,
	refreshToken: string,
): void {
	const config = getEnvConfig();
	const accessMaxAgeMs = parseDurationToMs(config.JWT_ACCESS_EXPIRES_IN);
	const refreshMaxAgeMs = parseDurationToMs(config.JWT_REFRESH_EXPIRES_IN);

	res.cookie("accessToken", accessToken, getAuthCookieOptions(accessMaxAgeMs));
	res.cookie(
		"refreshToken",
		refreshToken,
		getAuthCookieOptions(refreshMaxAgeMs),
	);
}

export const OAUTH_STATE_COOKIE_NAME = "pathvani_oauth_state";
const OAUTH_STATE_MAX_AGE_MS = 5 * 60 * 1000;

export function clearAuthCookies(res: Response): void {
	res.clearCookie("accessToken", getAuthCookieOptions());
	res.clearCookie("refreshToken", getAuthCookieOptions());
}

export function getOAuthStateCookieOptions(maxAgeMs?: number): CookieOptions {
	const isProduction = getEnvConfig().NODE_ENV === "production";
	return {
		httpOnly: true,
		secure: isProduction,
		// OAuth redirect callbacks arrive via top-level navigation from Google, requiring Lax
		sameSite: "lax",
		path: "/api/v1/auth/google/callback",
		...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
	};
}

export function setOAuthStateCookie(res: Response, stateToken: string): void {
	res.cookie(
		OAUTH_STATE_COOKIE_NAME,
		stateToken,
		getOAuthStateCookieOptions(OAUTH_STATE_MAX_AGE_MS),
	);
}

export function clearOAuthStateCookie(res: Response): void {
	res.clearCookie(OAUTH_STATE_COOKIE_NAME, getOAuthStateCookieOptions());
}
