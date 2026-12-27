import { eq } from "drizzle-orm";
import { z } from "zod";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { getRedisClient } from "../../lib/redis.js";
import { AppError } from "../../utils/app-error.js";
import { hashToken, parseDurationToMs } from "../../utils/jwt.js";

const REDIS_PREFIX = "pathvani:auth";

const refreshTokenRecordKey = (tokenHash: string) =>
	`${REDIS_PREFIX}:refresh-token:${tokenHash}`;
const userSessionsKey = (userId: string) =>
	`${REDIS_PREFIX}:user-sessions:${userId}`;
const familyTokensKey = (familyId: string) =>
	`${REDIS_PREFIX}:family-tokens:${familyId}`;

const storedRefreshSessionSchema = z.object({
	userId: z.string().min(1),
	familyId: z.string().min(1),
	used: z.boolean(),
	createdAt: z.string().min(1),
});

export type StoredRefreshSession = z.infer<typeof storedRefreshSessionSchema>;

function getRefreshTtlSeconds(): number {
	const config = getEnvConfig();
	return Math.max(
		60,
		Math.floor(parseDurationToMs(config.JWT_REFRESH_EXPIRES_IN) / 1000),
	);
}

function parseStoredSession(raw: string | null): StoredRefreshSession | null {
	if (!raw) {
		return null;
	}
	try {
		const parsed = storedRefreshSessionSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export async function storeRefreshTokenSession(input: {
	userId: string;
	familyId: string;
	refreshToken: string;
}): Promise<void> {
	const redis = await getRedisClient();
	const tokenHash = hashToken(input.refreshToken);
	const ttlSeconds = getRefreshTtlSeconds();

	const sessionRecord: StoredRefreshSession = {
		userId: input.userId,
		familyId: input.familyId,
		used: false,
		createdAt: new Date().toISOString(),
	};

	const multi = redis.multi();
	multi.set(refreshTokenRecordKey(tokenHash), JSON.stringify(sessionRecord), {
		EX: ttlSeconds,
	});
	multi.sAdd(userSessionsKey(input.userId), tokenHash);
	multi.expire(userSessionsKey(input.userId), ttlSeconds);
	multi.sAdd(familyTokensKey(input.familyId), tokenHash);
	multi.expire(familyTokensKey(input.familyId), ttlSeconds);
	await multi.exec();
}

export async function rotateRefreshTokenSession(input: {
	userId: string;
	familyId: string;
	oldRefreshToken: string;
	newRefreshToken: string;
}): Promise<void> {
	const redis = await getRedisClient();
	const oldTokenHash = hashToken(input.oldRefreshToken);
	const oldKey = refreshTokenRecordKey(oldTokenHash);

	const record = parseStoredSession(await redis.get(oldKey));
	if (!record) {
		throw new AppError(
			401,
			"SESSION_REVOKED",
			"Your session has been revoked or expired. Please log in again.",
		);
	}

	if (record.userId !== input.userId || record.familyId !== input.familyId) {
		await revokeTokenFamily(record.userId, record.familyId);
		throw new AppError(
			401,
			"SESSION_REVOKED",
			"Your session is no longer valid. Please log in again.",
		);
	}

	// OWASP Refresh Token Reuse Detection: an already-rotated token was replayed
	if (record.used) {
		await revokeTokenFamily(input.userId, input.familyId);
		throw new AppError(
			401,
			"REFRESH_TOKEN_REUSE_DETECTED",
			"Security alert: refresh token reuse detected. All sessions in this family have been revoked. Please log in again.",
		);
	}

	const newTokenHash = hashToken(input.newRefreshToken);
	const ttlSeconds = getRefreshTtlSeconds();

	const usedRecord: StoredRefreshSession = {
		...record,
		used: true,
	};

	const nextRecord: StoredRefreshSession = {
		userId: input.userId,
		familyId: input.familyId,
		used: false,
		createdAt: new Date().toISOString(),
	};

	const multi = redis.multi();
	// Keep the rotated token marked as used until its original expiry so replays are detected
	multi.set(oldKey, JSON.stringify(usedRecord), { KEEPTTL: true });
	multi.set(refreshTokenRecordKey(newTokenHash), JSON.stringify(nextRecord), {
		EX: ttlSeconds,
	});
	multi.sAdd(userSessionsKey(input.userId), newTokenHash);
	multi.expire(userSessionsKey(input.userId), ttlSeconds);
	multi.sAdd(familyTokensKey(input.familyId), newTokenHash);
	multi.expire(familyTokensKey(input.familyId), ttlSeconds);
	await multi.exec();
}

export async function revokeRefreshToken(
	userId: string,
	refreshToken: string,
): Promise<void> {
	const redis = await getRedisClient();
	const tokenHash = hashToken(refreshToken);

	const record = parseStoredSession(
		await redis.get(refreshTokenRecordKey(tokenHash)),
	);

	// Revoke the token's rotation family on single-device logout so neither the
	// current token nor any previously rotated token in that device's chain stays alive
	if (record && record.userId === userId) {
		await revokeTokenFamily(userId, record.familyId);
		return;
	}

	const multi = redis.multi();
	multi.del(refreshTokenRecordKey(tokenHash));
	multi.sRem(userSessionsKey(userId), tokenHash);
	await multi.exec();
}

export async function revokeTokenFamily(
	userId: string,
	familyId: string,
): Promise<void> {
	const redis = await getRedisClient();
	const familyKey = familyTokensKey(familyId);
	const hashes = await redis.sMembers(familyKey);

	const multi = redis.multi();
	for (const tokenHash of hashes) {
		multi.del(refreshTokenRecordKey(tokenHash));
		multi.sRem(userSessionsKey(userId), tokenHash);
	}
	multi.del(familyKey);
	await multi.exec();
}

export const INCREMENT_OTP_ATTEMPTS_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
`;

export async function incrementOtpAttemptsAtomically(
	redis: {
		eval: (
			script: string,
			options: { keys: string[]; arguments: string[] },
		) => Promise<unknown>;
	},
	attemptsKey: string,
	ttlSeconds: number,
): Promise<number> {
	const raw = await redis.eval(INCREMENT_OTP_ATTEMPTS_LUA, {
		keys: [attemptsKey],
		arguments: [String(Math.max(1, Math.floor(ttlSeconds)))],
	});
	return Number(raw) || 0;
}

export function sessionRevokedAfterKey(userId: string): string {
	return `session:revoked_after:${userId}`;
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
	const revokedAt = new Date();
	const db = getDb();
	await db
		.update(users)
		.set({ sessionsRevokedAt: revokedAt })
		.where(eq(users.id, userId));

	const redis = await getRedisClient();
	const sessionsKey = userSessionsKey(userId);
	const hashes = await redis.sMembers(sessionsKey);

	// Cache revocation timestamp in Redis briefly as fast secondary guard (F-07)
	const revokedCacheTtlSeconds = 60 * 60;

	if (hashes.length === 0) {
		const multi = redis.multi();
		multi.del(sessionsKey);
		multi.set(sessionRevokedAfterKey(userId), String(revokedAt.getTime()), {
			EX: revokedCacheTtlSeconds,
		});
		await multi.exec();
		return;
	}

	const familyIds = new Set<string>();
	for (const tokenHash of hashes) {
		const record = parseStoredSession(
			await redis.get(refreshTokenRecordKey(tokenHash)),
		);
		if (record?.familyId) {
			familyIds.add(record.familyId);
		}
	}

	const multi = redis.multi();
	for (const tokenHash of hashes) {
		multi.del(refreshTokenRecordKey(tokenHash));
	}
	for (const familyId of familyIds) {
		multi.del(familyTokensKey(familyId));
	}
	multi.del(sessionsKey);
	multi.set(sessionRevokedAfterKey(userId), String(revokedAt.getTime()), {
		EX: revokedCacheTtlSeconds,
	});
	await multi.exec();
}
