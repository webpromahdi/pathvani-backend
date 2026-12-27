import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	runSingleFlightDailyQuestGeneration,
	shouldAllowDailyQuestGenerationForCaller,
} from "../modules/career-quest/career-quest-daily.service.js";
import { resolveEffectiveReviewItemStatus } from "../modules/career-quest/career-quest-review.service.js";

test("F-23: resolveEffectiveReviewItemStatus promotes due upcoming review items in memory without DB writes", () => {
	assert.equal(
		resolveEffectiveReviewItemStatus("upcoming", "2026-12-27", "2026-12-27"),
		"due",
	);
	assert.equal(
		resolveEffectiveReviewItemStatus("upcoming", "2026-12-25", "2026-12-27"),
		"due",
	);
	assert.equal(
		resolveEffectiveReviewItemStatus("upcoming", "2026-12-28", "2026-12-27"),
		"upcoming",
	);
	assert.equal(
		resolveEffectiveReviewItemStatus("completed", "2026-12-20", "2026-12-27"),
		"completed",
	);
	assert.equal(
		resolveEffectiveReviewItemStatus("due", "2026-12-27", "2026-12-27"),
		"due",
	);
});

test("F-23: 10 concurrent batchmates triggering Daily Quest generation run LLM generation exactly once", async () => {
	let generateCalls = 0;
	const sharedMission = { id: "dq-mission-001", title: "Batch Daily Quest" };

	const results = await Promise.all(
		Array.from({ length: 10 }, () =>
			runSingleFlightDailyQuestGeneration(
				"batch-60:2026-12-27",
				async () => {
					generateCalls += 1;
					await new Promise((resolve) => setTimeout(resolve, 30));
					return sharedMission;
				},
				{ skipRedisLock: true },
			),
		),
	);

	assert.equal(generateCalls, 1);
	for (const res of results) {
		assert.deepEqual(res, sharedMission);
	}

	// Failure cleans up in-flight state so a subsequent retry can succeed
	let failOnce = true;
	await assert.rejects(
		() =>
			runSingleFlightDailyQuestGeneration(
				"batch-retry:2026-12-27",
				async () => {
					if (failOnce) {
						failOnce = false;
						throw new Error("Transient AI timeout");
					}
					return sharedMission;
				},
				{ skipRedisLock: true },
			),
		/Transient AI timeout/,
	);

	const recovered = await runSingleFlightDailyQuestGeneration(
		"batch-retry:2026-12-27",
		async () => sharedMission,
		{ skipRedisLock: true },
	);
	assert.deepEqual(recovered, sharedMission);
});

test("F-23: platform_admin inspecting a learner enrollment never triggers lazy Daily Quest generation", () => {
	assert.equal(
		shouldAllowDailyQuestGenerationForCaller({
			callerRole: "platform_admin",
			hasActivePaidPass: true,
		}),
		false,
	);
	assert.equal(
		shouldAllowDailyQuestGenerationForCaller({
			callerRole: "learner",
			hasActivePaidPass: true,
		}),
		true,
	);
	assert.equal(
		shouldAllowDailyQuestGenerationForCaller({
			callerRole: "learner",
			hasActivePaidPass: false,
		}),
		false,
	);
});
