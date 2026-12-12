import argon2, { type HashOptions } from "argon2";

// OWASP Password Storage Cheat Sheet (RFC 9106) baseline for Argon2id
export const ARGON2_OPTIONS: HashOptions = {
	type: argon2.argon2id,
	memoryCost: 19456, // 19 MiB
	timeCost: 2,
	parallelism: 1,
};

export async function hashPassword(plainTextPassword: string): Promise<string> {
	return argon2.hash(plainTextPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(
	storedHash: string,
	plainTextPassword: string,
): Promise<boolean> {
	try {
		return await argon2.verify(storedHash, plainTextPassword);
	} catch {
		return false;
	}
}

export function needsPasswordRehash(storedHash: string): boolean {
	try {
		return argon2.needsRehash(storedHash, {
			memoryCost: ARGON2_OPTIONS.memoryCost,
			timeCost: ARGON2_OPTIONS.timeCost,
			parallelism: ARGON2_OPTIONS.parallelism,
		});
	} catch {
		return false;
	}
}
