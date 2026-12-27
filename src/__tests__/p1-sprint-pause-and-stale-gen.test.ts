import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { computePauseRangeAfterSingleDateCancellation } from "../modules/sprint/sprint-pause.service.js";
import { isSprintGenerationStale } from "../modules/sprint/sprint.service.js";

test("F-19: computePauseRangeAfterSingleDateCancellation keeps multi-day sprint_pauses synchronized across cancel, trim, and split", () => {
	// Study days: Mon-Fri (1..5), Sat=6, Sun=7
	// 2026-05-10 = Sunday (7), 2026-05-11 = Monday (1), 2026-05-12 = Tuesday (2)
	const studyDays = new Set<number>([1, 2, 3, 4, 5]);
	const today = "2026-05-09";

	// 1. Single-day pause -> cancel
	const single = computePauseRangeAfterSingleDateCancellation(
		{ startDate: "2026-05-11", endDate: "2026-05-11" },
		"2026-05-11",
		studyDays,
		today,
	);
	assert.deepEqual(single, { action: "cancel" });

	// 2. Multi-day pause: cancel start boundary -> trim_start
	const trimStart = computePauseRangeAfterSingleDateCancellation(
		{ startDate: "2026-05-10", endDate: "2026-05-12" },
		"2026-05-10",
		studyDays,
		today,
	);
	assert.equal(trimStart.action, "trim_start");
	if (trimStart.action === "trim_start") {
		assert.equal(trimStart.nextStartDate, "2026-05-11");
		assert.equal(trimStart.calendarDays, 2);
		assert.equal(trimStart.preparationDays, 2);
		assert.equal(trimStart.lifecycleState, "scheduled");
	}

	// 3. Multi-day pause: cancel end boundary -> trim_end
	const trimEnd = computePauseRangeAfterSingleDateCancellation(
		{ startDate: "2026-05-10", endDate: "2026-05-12" },
		"2026-05-12",
		studyDays,
		"2026-05-10",
	);
	assert.equal(trimEnd.action, "trim_end");
	if (trimEnd.action === "trim_end") {
		assert.equal(trimEnd.nextEndDate, "2026-05-11");
		assert.equal(trimEnd.nextResumeDate, "2026-05-12");
		assert.equal(trimEnd.calendarDays, 2);
		assert.equal(trimEnd.preparationDays, 1); // Sun(rest) + Mon(study)
		assert.equal(trimEnd.lifecycleState, "active");
	}

	// 4. Multi-day pause: cancel middle day -> split into left + right ranges
	const split = computePauseRangeAfterSingleDateCancellation(
		{ startDate: "2026-05-10", endDate: "2026-05-12" },
		"2026-05-11",
		studyDays,
		"2026-05-10",
	);
	assert.equal(split.action, "split");
	if (split.action === "split") {
		assert.equal(split.left.startDate, "2026-05-10");
		assert.equal(split.left.endDate, "2026-05-10");
		assert.equal(split.left.resumeDate, "2026-05-11");
		assert.equal(split.left.calendarDays, 1);
		assert.equal(split.left.lifecycleState, "active");

		assert.equal(split.right.startDate, "2026-05-12");
		assert.equal(split.right.endDate, "2026-05-12");
		assert.equal(split.right.resumeDate, "2026-05-13");
		assert.equal(split.right.calendarDays, 1);
		assert.equal(split.right.preparationDays, 1);
		assert.equal(split.right.lifecycleState, "scheduled");
	}
});

test("F-20: isSprintGenerationStale detects stuck queued/processing rows past threshold without expiring active runs", () => {
	const now = new Date("2026-12-27T12:00:00.000Z");
	const thresholdMs = 90_000;

	// Fresh 30s-old processing row is NOT stale
	assert.equal(
		isSprintGenerationStale(
			{
				status: "processing",
				updatedAt: new Date(now.getTime() - 30_000),
				startedAt: new Date(now.getTime() - 30_000),
			},
			now,
			thresholdMs,
		),
		false,
	);

	// 5-minute-old stuck processing row IS stale
	assert.equal(
		isSprintGenerationStale(
			{
				status: "processing",
				updatedAt: new Date(now.getTime() - 5 * 60_000),
				startedAt: new Date(now.getTime() - 5 * 60_000),
			},
			now,
			thresholdMs,
		),
		true,
	);

	// 3-minute-old stuck queued row IS stale
	assert.equal(
		isSprintGenerationStale(
			{
				status: "queued",
				updatedAt: new Date(now.getTime() - 3 * 60_000),
				startedAt: new Date(now.getTime() - 3 * 60_000),
			},
			now,
			thresholdMs,
		),
		true,
	);

	// Completed/failed rows are NEVER stale
	assert.equal(
		isSprintGenerationStale(
			{
				status: "completed",
				updatedAt: new Date(now.getTime() - 10 * 60_000),
				startedAt: new Date(now.getTime() - 10 * 60_000),
			},
			now,
			thresholdMs,
		),
		false,
	);
});
