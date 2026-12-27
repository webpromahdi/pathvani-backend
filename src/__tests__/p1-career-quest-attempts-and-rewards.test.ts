import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { missionAttempts } from "../db/schema/quest-mission.js";
import {
	resolveAttemptStartDecision,
	resolveMissionRewardEligibility,
} from "../modules/career-quest/career-quest-attempt.service.js";
import { AppError } from "../utils/app-error.js";

test("F-24: mission_attempts defines partial unique index preventing concurrent duplicate in_progress attempts", () => {
	const cfg = getTableConfig(missionAttempts);
	const oneActiveIdx = cfg.indexes.find(
		(idx) => idx.config.name === "mission_attempts_one_active_per_mission",
	);
	assert.ok(
		oneActiveIdx,
		"Expected mission_attempts_one_active_per_mission partial unique index",
	);
	assert.equal(oneActiveIdx.config.unique, true);
});

test("F-24: resolveAttemptStartDecision resumes active attempts, blocks equivalent_retry while active, and enforces checkpoint quota", () => {
	const activeAttempt = {
		id: "att-1",
		attemptNumber: 1,
		status: "in_progress" as const,
	};
	const evaluatedAttempt = {
		id: "att-1",
		attemptNumber: 1,
		status: "evaluated" as const,
	};

	// 1. start_or_resume with an in_progress attempt -> resume cleanly
	const resume = resolveAttemptStartDecision({
		mode: "start_or_resume",
		missionType: "standard",
		existingAttempts: [activeAttempt],
		checkpointQuota: null,
	});
	assert.equal(resume.action, "resume");
	if (resume.action === "resume") {
		assert.equal(resume.existingAttempt.id, "att-1");
	}

	// 2. equivalent_retry while an in_progress attempt still exists -> 409 ACTIVE_ATTEMPT_IN_PROGRESS
	assert.throws(
		() =>
			resolveAttemptStartDecision({
				mode: "equivalent_retry",
				missionType: "standard",
				existingAttempts: [activeAttempt],
				checkpointQuota: null,
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "ACTIVE_ATTEMPT_IN_PROGRESS",
	);

	// 3. Weekly checkpoint limit exhausted -> 429 CHECKPOINT_WEEKLY_LIMIT_REACHED
	assert.throws(
		() =>
			resolveAttemptStartDecision({
				mode: "start_or_resume",
				missionType: "chapter_checkpoint",
				existingAttempts: [evaluatedAttempt],
				checkpointQuota: {
					maxAttemptsPerWeek: 2,
					attemptsUsedThisWeek: 2,
					attemptsRemainingThisWeek: 0,
					weekStartDate: "2026-12-21",
					canAttemptNow: false,
					blockedReason: "Weekly limit reached",
				},
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 429 &&
			err.code === "CHECKPOINT_WEEKLY_LIMIT_REACHED",
	);

	// 4. Evaluated prior attempt -> creates attempt #2 as equivalent retry on checkpoint
	const create = resolveAttemptStartDecision({
		mode: "start_or_resume",
		missionType: "chapter_checkpoint",
		existingAttempts: [evaluatedAttempt],
		checkpointQuota: {
			maxAttemptsPerWeek: 2,
			attemptsUsedThisWeek: 1,
			attemptsRemainingThisWeek: 1,
			weekStartDate: "2026-12-21",
			canAttemptNow: true,
			blockedReason: null,
		},
	});
	assert.equal(create.action, "create");
	if (create.action === "create") {
		assert.equal(create.nextAttemptNumber, 2);
		assert.equal(create.isEquivalentRetry, true);
	}
});

test("F-25: resolveMissionRewardEligibility blocks unapproved or failed-validation missions from XP and Sprint Consistency credit", () => {
	assert.deepEqual(
		resolveMissionRewardEligibility(
			{ reviewStatus: "approved", validationStatus: "passed" },
			true,
		),
		{
			isApprovedAndValidated: true,
			isScoringEligible: true,
			canAwardXp: true,
			canRecordSprintActivity: true,
		},
	);

	// Assisted approved mission: no Mastery score, but still practice XP & study activity
	assert.deepEqual(
		resolveMissionRewardEligibility(
			{ reviewStatus: "approved", validationStatus: "passed" },
			false,
		),
		{
			isApprovedAndValidated: true,
			isScoringEligible: false,
			canAwardXp: true,
			canRecordSprintActivity: true,
		},
	);

	// Draft / reviewed / failed-validation mission: ZERO Mastery, ZERO XP, ZERO active_day Consistency credit
	for (const mission of [
		{ reviewStatus: "draft" as const, validationStatus: "passed" as const },
		{ reviewStatus: "reviewed" as const, validationStatus: "passed" as const },
		{ reviewStatus: "approved" as const, validationStatus: "failed" as const },
		{ reviewStatus: "approved" as const, validationStatus: "pending" as const },
	]) {
		assert.deepEqual(resolveMissionRewardEligibility(mission, true), {
			isApprovedAndValidated: false,
			isScoringEligible: false,
			canAwardXp: false,
			canRecordSprintActivity: false,
		});
	}
});
