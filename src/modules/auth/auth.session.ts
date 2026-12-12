import { getEnvConfig } from "../../lib/config.js";
import { getRedisClient } from "../../lib/redis.js";
import { hashToken, parseDurationToMs } from "../../utils/jwt.js";

const REDIS_PREFIX = "pathvani:auth";

const refreshTokenRecordKey = (tokenHash: string) =>
	`${REDIS_PREFIX}:refresh-token:${tokenHash}`;
const userSessionsKey = (userId: string) =>
	`${REDIS_PREFIX}:user-sessions:${userId}`;
const familyTokensKey = (familyId: string) =>
	`${REDIS_PREFIX}:family-tokens:${familyId}`;

export interface StoredRefreshSession {
	userId: string;
	familyId: string;
	used: boolean;
	createdAt: string;
}

function getRefreshTtlSeconds(): number {
	const config = getEnvConfig();
	return Math.max(
		60,
		Math.floor(parseDurationToMs(config.JWT_REFRESH_EXPIRES_IN) / 1000),
	);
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

export async function revokeRefreshToken(
	userId: string,
	refreshToken: string,
): Promise<void> {
	const redis = await getRedisClient();
	const tokenHash = hashToken(refreshToken);

	const raw = await redis.get(refreshTokenRecordKey(tokenHash));
	const multi = redis.multi();
	multi.del(refreshTokenRecordKey(tokenHash));
	multi.sRem(userSessionsKey(userId), tokenHash);

	if (raw) {
		try {
			const parsed = JSON.parse(raw) as Partial<StoredRefreshSession>;
			if (parsed.familyId) {
				multi.sRem(familyTokensKey(parsed.familyId), tokenHash);
			}
		} catch {
			// Ignore malformed session payload during revocation
		}
	}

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

export async function revokeAllUserSessions(userId: string): Promise<void> {
	const redis = await getRedisClient();
	const sessionsKey = userSessionsKey(userId);
	const hashes = await redis.sMembers(sessionsKey);

	if (hashes.length === 0) {
		await redis.del(sessionsKey);
		return;
	}

	const familyIds = new Set<string>();
	for (const tokenHash of hashes) {
		const raw = await redis.get(refreshTokenRecordKey(tokenHash));
		if (raw) {
			try {
				const parsed = JSON.parse(raw) as Partial<StoredRefreshSession>;
				if (parsed.familyId) {
					familyIds.add(parsed.familyId);
				}
			} catch {
				// Ignore malformed session payload
			}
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
	await multi.exec();
}
