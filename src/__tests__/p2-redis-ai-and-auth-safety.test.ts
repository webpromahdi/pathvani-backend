import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { isAccessTokenRevoked } from "../lib/passport.js";
import { closeRedis } from "../lib/redis.js";
import { resolveOutboundPromptPiiRedaction } from "../modules/ai-gateway/ai-gateway.service.js";
import {
	CHECK_AND_CONSUME_QUOTA_LUA,
	checkAndConsumeLearnerQuota,
	clearMemoryQuotaCounters,
} from "../modules/ai-gateway/usage-limiter.service.js";
import {
	INCREMENT_OTP_ATTEMPTS_LUA,
	incrementOtpAttemptsAtomically,
} from "../modules/auth/auth.session.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import { AppError } from "../utils/app-error.js";

after(async () => {
	await closeRedis();
});

test("F-31: resolveOutboundPromptPiiRedaction always returns true regardless of LANGSMITH_REDACT_PII", () => {
	assert.equal(resolveOutboundPromptPiiRedaction(), true);
});

test("F-31: CHECK_AND_CONSUME_QUOTA_LUA script is defined and in-memory fallback enforces quota atomically under bursts", async () => {
	assert.ok(CHECK_AND_CONSUME_QUOTA_LUA.includes("redis.call('INCR'"));
	assert.ok(CHECK_AND_CONSUME_QUOTA_LUA.includes("redis.call('EXPIRE'"));

	clearMemoryQuotaCounters();
	const userId = "u-burst-test-001";
	const expectedAllowed = Math.min(
		DEFAULT_CONFIGURATION_PAYLOADS.ai_limits.hourlyRequestsPerLearner,
		DEFAULT_CONFIGURATION_PAYLOADS.ai_limits.dailyRequestsPerLearner,
	);
	const totalBurst = expectedAllowed + 5;
	const results = await Promise.allSettled(
		Array.from({ length: totalBurst }, () =>
			checkAndConsumeLearnerQuota({
				userId,
				bucket: "general",
			}),
		),
	);
	const succeeded = results.filter((r) => r.status === "fulfilled").length;
	const rateLimited = results.filter(
		(r) =>
			r.status === "rejected" &&
			r.reason instanceof AppError &&
			r.reason.statusCode === 429 &&
			r.reason.code === "AI_USAGE_LIMIT_EXCEEDED",
	).length;

	assert.equal(succeeded, expectedAllowed);
	assert.equal(rateLimited, 5);
});

test("F-07: isAccessTokenRevoked rejects tokens issued before sessionsRevokedAt and allows newer ones", () => {
	const revokedAt = new Date("2026-12-27T12:00:00.000Z");
	const revokedAtSec = Math.floor(revokedAt.getTime() / 1000);

	assert.equal(isAccessTokenRevoked(revokedAtSec - 1, revokedAt), true);
	assert.equal(isAccessTokenRevoked(revokedAtSec, revokedAt), false);
	assert.equal(isAccessTokenRevoked(revokedAtSec + 10, revokedAt), false);
	assert.equal(isAccessTokenRevoked(revokedAtSec - 10, null), false);
	assert.equal(isAccessTokenRevoked(undefined, revokedAt), true);
});

test("F-09: incrementOtpAttemptsAtomically uses a single atomic Redis Lua EVAL with TTL self-healing", async () => {
	assert.ok(INCREMENT_OTP_ATTEMPTS_LUA.includes("redis.call('INCR'"));
	assert.ok(INCREMENT_OTP_ATTEMPTS_LUA.includes("redis.call('TTL'"));
	assert.ok(INCREMENT_OTP_ATTEMPTS_LUA.includes("redis.call('EXPIRE'"));

	const calls: Array<{
		script: string;
		options: { keys: string[]; arguments: string[] };
	}> = [];
	const fakeRedis = {
		async eval(
			script: string,
			options: { keys: string[]; arguments: string[] },
		) {
			calls.push({ script, options });
			return 1;
		},
	};

	const count = await incrementOtpAttemptsAtomically(
		fakeRedis,
		"otp:reg:attempts:a@example.com",
		600,
	);
	assert.equal(count, 1);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]?.options.keys, ["otp:reg:attempts:a@example.com"]);
	assert.deepEqual(calls[0]?.options.arguments, ["600"]);
});
