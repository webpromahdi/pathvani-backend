import type { CookieOptions, Response } from "express";
import { getEnvConfig } from "../lib/config.js";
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

export function clearAuthCookies(res: Response): void {
	res.clearCookie("accessToken", getAuthCookieOptions());
	res.clearCookie("refreshToken", getAuthCookieOptions());
}
