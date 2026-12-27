import crypto from "node:crypto";
import { getEnvConfig } from "../../config/index.js";
import { getRedisClient } from "../../lib/redis.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	type ConfigurationPayloadMap,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../configuration/configuration.validation.js";
import type { AiQuotaBucket } from "./prompts/registry.js";

type AiLimitsPayload = ConfigurationPayloadMap["ai_limits"];

const DHAKA_TIMEZONE = "Asia/Dhaka";
const KEY_PREFIX = "pathvani:ai";

// Local dev/test fallback when Redis is temporarily unavailable
const memoryCounters = new Map<
	string,
	{ value: number; expiresAtMs: number }
>();
const memoryCache = new Map<string, { value: string; expiresAtMs: number }>();
let warnedRedisFallback = false;

export interface QuotaBucketStatus {
	used: number;
	limit: number;
	remaining: number;
}

export interface LearnerAiUsageSnapshot {
	limits: {
		hourlyRequestsPerLearner: number;
		dailyRequestsPerLearner: number;
		coachDailyMessagesPerLearner: number;
		cvAnalysisDailyLimit: number;
		cvRetentionDays: number;
	};
	usage: {
		hourly: QuotaBucketStatus;
		daily: QuotaBucketStatus;
		coachDaily: QuotaBucketStatus;
		cvAnalysisDaily: QuotaBucketStatus;
	};
	window: {
		hourKey: string;
		dayKey: string;
		timezone: string;
	};
}

function getDhakaWindowKeys(now: Date = new Date()): {
	hourKey: string;
	dayKey: string;
} {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: DHAKA_TIMEZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);

	const get = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((p) => p.type === type)?.value ?? "00";

	const dayKey = `${get("year")}${get("month")}${get("day")}`;
	const hourKey = `${dayKey}${get("hour")}`;
	return { hourKey, dayKey };
}

async function resolveAiLimits(
	careerTrackId?: string,
): Promise<AiLimitsPayload> {
	try {
		const config = await getActiveConfiguration("ai_limits", careerTrackId);
		return config.payload;
	} catch {
		return DEFAULT_CONFIGURATION_PAYLOADS.ai_limits;
	}
}

async function tryGetRedis() {
	try {
		return await getRedisClient();
	} catch (error) {
		const env = getEnvConfig();
		if (env.NODE_ENV === "production") {
			throw new AppError(
				503,
				"AI_QUOTA_STORE_UNAVAILABLE",
				"AI quota service is temporarily unavailable. Please try again shortly.",
			);
		}
		if (!warnedRedisFallback) {
			warnedRedisFallback = true;
			console.warn(
				"[AI Gateway] Redis unavailable in non-production; using in-memory quota/cache fallback:",
				error instanceof Error ? error.message : "Unknown error",
			);
		}
		return null;
	}
}

function getMemoryCounter(key: string): number {
	const entry = memoryCounters.get(key);
	if (!entry) {
		return 0;
	}
	if (entry.expiresAtMs <= Date.now()) {
		memoryCounters.delete(key);
		return 0;
	}
	return entry.value;
}

function incrementMemoryCounter(key: string, ttlSeconds: number): number {
	const current = getMemoryCounter(key);
	const next = current + 1;
	const existing = memoryCounters.get(key);
	const expiresAtMs =
		existing && existing.expiresAtMs > Date.now()
			? existing.expiresAtMs
			: Date.now() + ttlSeconds * 1000;
	memoryCounters.set(key, { value: next, expiresAtMs });
	return next;
}

async function getCounter(key: string): Promise<number> {
	const redis = await tryGetRedis();
	if (!redis) {
		return getMemoryCounter(key);
	}
	const raw = await redis.get(key);
	return raw ? Number.parseInt(raw, 10) || 0 : 0;
}

function buildQuotaKeys(userId: string, now: Date = new Date()) {
	const { hourKey, dayKey } = getDhakaWindowKeys(now);
	return {
		hourKey,
		dayKey,
		hourlyKey: `${KEY_PREFIX}:quota:hourly:${userId}:${hourKey}`,
		dailyKey: `${KEY_PREFIX}:quota:daily:${userId}:${dayKey}`,
		coachDailyKey: `${KEY_PREFIX}:quota:coach:${userId}:${dayKey}`,
		cvDailyKey: `${KEY_PREFIX}:quota:cv:${userId}:${dayKey}`,
	};
}

export const CHECK_AND_CONSUME_QUOTA_LUA = `
local n = #KEYS
for i = 1, n do
  local current = tonumber(redis.call('GET', KEYS[i]) or '0')
  local limit = tonumber(ARGV[(i - 1) * 2 + 1])
  if current >= limit then
    return {0, i, current}
  end
end
for i = 1, n do
  local nextVal = redis.call('INCR', KEYS[i])
  local ttl = tonumber(ARGV[(i - 1) * 2 + 2])
  if nextVal == 1 or redis.call('TTL', KEYS[i]) < 0 then
    redis.call('EXPIRE', KEYS[i], ttl)
  end
end
return {1, 0, 0}
`;

export function clearMemoryQuotaCounters(): void {
	memoryCounters.clear();
}

function buildQuotaExceededError(
	offendingIndex: number,
	currentUsed: number,
	bucket: AiQuotaBucket,
	limits: Awaited<ReturnType<typeof resolveAiLimits>>,
): AppError {
	if (offendingIndex === 1) {
		return new AppError(
			429,
			"AI_USAGE_LIMIT_EXCEEDED",
			`Hourly AI request limit (${limits.hourlyRequestsPerLearner}/hour) reached. Please try again next hour.`,
			[
				{
					path: "quota.hourly",
					message: `Used ${currentUsed} of ${limits.hourlyRequestsPerLearner}`,
				},
			],
		);
	}
	if (offendingIndex === 2) {
		return new AppError(
			429,
			"AI_USAGE_LIMIT_EXCEEDED",
			`Daily AI request limit (${limits.dailyRequestsPerLearner}/day) reached. Please try again tomorrow.`,
			[
				{
					path: "quota.daily",
					message: `Used ${currentUsed} of ${limits.dailyRequestsPerLearner}`,
				},
			],
		);
	}
	if (bucket === "coach") {
		return new AppError(
			429,
			"AI_USAGE_LIMIT_EXCEEDED",
			`Daily AI Coach message limit (${limits.coachDailyMessagesPerLearner}/day) reached.`,
			[
				{
					path: "quota.coachDaily",
					message: `Used ${currentUsed} of ${limits.coachDailyMessagesPerLearner}`,
				},
			],
		);
	}
	return new AppError(
		429,
		"AI_USAGE_LIMIT_EXCEEDED",
		`Daily CV analysis limit (${limits.cvAnalysisDailyLimit}/day) reached.`,
		[
			{
				path: "quota.cvAnalysisDaily",
				message: `Used ${currentUsed} of ${limits.cvAnalysisDailyLimit}`,
			},
		],
	);
}

/**
 * Server-side AI quota enforcement reading dynamically from active `ai_limits` config.
 * Checks and increments hourly, daily, and feature-specific buckets atomically via
 * Redis Lua `EVAL` (or synchronous check+increment in non-production memory fallback)
 * to prevent TOCTOU burst bypasses (F-31).
 */
export async function checkAndConsumeLearnerQuota(params: {
	userId: string;
	bucket: AiQuotaBucket;
	careerTrackId?: string;
}): Promise<void> {
	const limits = await resolveAiLimits(params.careerTrackId);
	const keys = buildQuotaKeys(params.userId);

	const hourlyTtlSeconds = 60 * 60 + 300;
	const dailyTtlSeconds = 24 * 60 * 60 + 3600;

	const checks: Array<{ key: string; limit: number; ttlSeconds: number }> = [
		{
			key: keys.hourlyKey,
			limit: limits.hourlyRequestsPerLearner,
			ttlSeconds: hourlyTtlSeconds,
		},
		{
			key: keys.dailyKey,
			limit: limits.dailyRequestsPerLearner,
			ttlSeconds: dailyTtlSeconds,
		},
	];

	if (params.bucket === "coach") {
		checks.push({
			key: keys.coachDailyKey,
			limit: limits.coachDailyMessagesPerLearner,
			ttlSeconds: dailyTtlSeconds,
		});
	} else if (params.bucket === "cv_analysis") {
		checks.push({
			key: keys.cvDailyKey,
			limit: limits.cvAnalysisDailyLimit,
			ttlSeconds: dailyTtlSeconds,
		});
	}

	const redis = await tryGetRedis();
	if (!redis) {
		// Synchronous single-tick check + increment (TOCTOU-free in Node event loop)
		for (let i = 0; i < checks.length; i += 1) {
			const item = checks[i];
			if (!item) continue;
			const used = getMemoryCounter(item.key);
			if (used >= item.limit) {
				throw buildQuotaExceededError(i + 1, used, params.bucket, limits);
			}
		}
		for (const item of checks) {
			incrementMemoryCounter(item.key, item.ttlSeconds);
		}
		return;
	}

	const luaKeys = checks.map((c) => c.key);
	const luaArgs = checks.flatMap((c) => [
		String(c.limit),
		String(c.ttlSeconds),
	]);
	const rawResult = await redis.eval(CHECK_AND_CONSUME_QUOTA_LUA, {
		keys: luaKeys,
		arguments: luaArgs,
	});
	if (Array.isArray(rawResult) && Number(rawResult[0]) === 0) {
		const offendingIndex = Number(rawResult[1] ?? 1);
		const currentUsed = Number(rawResult[2] ?? 0);
		throw buildQuotaExceededError(
			offendingIndex,
			currentUsed,
			params.bucket,
			limits,
		);
	}
}

export async function getLearnerUsageSnapshot(
	userId: string,
	careerTrackId?: string,
): Promise<LearnerAiUsageSnapshot> {
	const limits = await resolveAiLimits(careerTrackId);
	const keys = buildQuotaKeys(userId);

	const [hourlyUsed, dailyUsed, coachUsed, cvUsed] = await Promise.all([
		getCounter(keys.hourlyKey),
		getCounter(keys.dailyKey),
		getCounter(keys.coachDailyKey),
		getCounter(keys.cvDailyKey),
	]);

	return {
		limits: {
			hourlyRequestsPerLearner: limits.hourlyRequestsPerLearner,
			dailyRequestsPerLearner: limits.dailyRequestsPerLearner,
			coachDailyMessagesPerLearner: limits.coachDailyMessagesPerLearner,
			cvAnalysisDailyLimit: limits.cvAnalysisDailyLimit,
			cvRetentionDays: limits.cvRetentionDays,
		},
		usage: {
			hourly: {
				used: hourlyUsed,
				limit: limits.hourlyRequestsPerLearner,
				remaining: Math.max(0, limits.hourlyRequestsPerLearner - hourlyUsed),
			},
			daily: {
				used: dailyUsed,
				limit: limits.dailyRequestsPerLearner,
				remaining: Math.max(0, limits.dailyRequestsPerLearner - dailyUsed),
			},
			coachDaily: {
				used: coachUsed,
				limit: limits.coachDailyMessagesPerLearner,
				remaining: Math.max(0, limits.coachDailyMessagesPerLearner - coachUsed),
			},
			cvAnalysisDaily: {
				used: cvUsed,
				limit: limits.cvAnalysisDailyLimit,
				remaining: Math.max(0, limits.cvAnalysisDailyLimit - cvUsed),
			},
		},
		window: {
			hourKey: keys.hourKey,
			dayKey: keys.dayKey,
			timezone: DHAKA_TIMEZONE,
		},
	};
}

export function buildAiResponseCacheKey(parts: {
	workflow: string;
	promptVersion: string;
	packId: string;
	packVersion: string;
	inputFingerprint: string;
}): string {
	const digest = crypto
		.createHash("sha256")
		.update(
			`${parts.workflow}:${parts.promptVersion}:${parts.packId}:${parts.packVersion}:${parts.inputFingerprint}`,
		)
		.digest("hex");
	return `${KEY_PREFIX}:cache:${parts.workflow}:${digest}`;
}

export async function getCachedAiResponse<T>(key: string): Promise<T | null> {
	const redis = await tryGetRedis();
	if (!redis) {
		const entry = memoryCache.get(key);
		if (!entry) {
			return null;
		}
		if (entry.expiresAtMs <= Date.now()) {
			memoryCache.delete(key);
			return null;
		}
		try {
			return JSON.parse(entry.value) as T;
		} catch {
			return null;
		}
	}

	const raw = await redis.get(key);
	if (!raw) {
		return null;
	}
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

export async function setCachedAiResponse(
	key: string,
	payload: unknown,
	ttlSeconds: number,
): Promise<void> {
	if (ttlSeconds <= 0) {
		return;
	}
	const serialized = JSON.stringify(payload);
	const redis = await tryGetRedis();
	if (!redis) {
		memoryCache.set(key, {
			value: serialized,
			expiresAtMs: Date.now() + ttlSeconds * 1000,
		});
		return;
	}
	await redis.set(key, serialized, { EX: ttlSeconds });
}

export const usageLimiterService = {
	checkAndConsumeLearnerQuota,
	getLearnerUsageSnapshot,
	buildAiResponseCacheKey,
	getCachedAiResponse,
	setCachedAiResponse,
};
