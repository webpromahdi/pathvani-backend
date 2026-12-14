import crypto from "node:crypto";
import { getEnvConfig } from "../config/index.js";

export type OtpPurpose = "register" | "forgot-password";

export function generateOtp(): string {
	return crypto.randomInt(100000, 1000000).toString();
}

export function hashOtp(
	email: string,
	otp: string,
	purpose: OtpPurpose,
): string {
	const config = getEnvConfig();
	const secret = config.OTP_SECRET ?? config.JWT_ACCESS_SECRET;
	return crypto
		.createHmac("sha256", secret)
		.update(`${purpose}:${email}:${otp}`)
		.digest("hex");
}

export function verifyOtpHash(
	email: string,
	otp: string,
	purpose: OtpPurpose,
	expectedHash: string,
): boolean {
	const actualHash = hashOtp(email, otp, purpose);
	const actualBuffer = Buffer.from(actualHash, "hex");
	const expectedBuffer = Buffer.from(expectedHash, "hex");

	if (actualBuffer.length !== expectedBuffer.length) {
		return false;
	}

	return crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}
