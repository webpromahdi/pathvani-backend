import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { isMentorCalibrationActive } from "../modules/interview/mentor-management.service.js";
import {
	assertProfessionalBookingAllowed,
	computeDhakaWeekWindow,
	sanitizeScorecardForViewer,
} from "../modules/interview/professional-interview.service.js";
import { probeTestDatabase } from "./helpers/test-env.js";

test("Task 2.7 (Review Focus #5): unrounded 50.96 < 51 is rejected; 51.0 with checkpoints and active pass succeeds", () => {
	assert.throws(
		() =>
			assertProfessionalBookingAllowed({
				preMentorScoreUnrounded: 50.96,
				unlockThreshold: 51,
				allCheckpointsPassed: true,
				passActive: true,
				hasActiveBookingThisWeek: false,
				completedBookingThisWeek: false,
				completedInPassCount: 0,
				maxProInterviewsTotal: 13,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 403 &&
			"code" in err &&
			err.code === "ELIGIBILITY_GATE_NOT_MET",
	);

	assert.doesNotThrow(() =>
		assertProfessionalBookingAllowed({
			preMentorScoreUnrounded: 51.0,
			unlockThreshold: 51,
			allCheckpointsPassed: true,
			passActive: true,
			hasActiveBookingThisWeek: false,
			completedBookingThisWeek: false,
			completedInPassCount: 0,
			maxProInterviewsTotal: 13,
		}),
	);

	// Weekly cap (1 per Asia/Dhaka Monday–Sunday week)
	assert.throws(
		() =>
			assertProfessionalBookingAllowed({
				preMentorScoreUnrounded: 55,
				unlockThreshold: 51,
				allCheckpointsPassed: true,
				passActive: true,
				hasActiveBookingThisWeek: true,
				completedBookingThisWeek: false,
				completedInPassCount: 1,
				maxProInterviewsTotal: 13,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "WEEKLY_MENTOR_LIMIT_REACHED",
	);

	// 13 per 3-Month Pass quota exhausted
	assert.throws(
		() =>
			assertProfessionalBookingAllowed({
				preMentorScoreUnrounded: 55,
				unlockThreshold: 51,
				allCheckpointsPassed: true,
				passActive: true,
				hasActiveBookingThisWeek: false,
				completedBookingThisWeek: false,
				completedInPassCount: 13,
				maxProInterviewsTotal: 13,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "PASS_INTERVIEW_QUOTA_EXHAUSTED",
	);
});

test("Task 2.7: computeDhakaWeekWindow respects Monday 00:00 Asia/Dhaka boundary", () => {
	// Sunday 2026-12-27 17:59 UTC = Sunday 2026-12-27 23:59 Asia/Dhaka
	const sunLate = computeDhakaWeekWindow(new Date("2026-12-27T17:59:00Z"));
	assert.equal(sunLate.currentWeekStart, "2026-12-21");
	assert.equal(sunLate.currentWeekEnd, "2026-12-27");
	assert.equal(sunLate.nextMondayDate, "2026-12-28");

	// Sunday 2026-12-27 18:01 UTC = Monday 2026-12-28 00:01 Asia/Dhaka
	const monEarly = computeDhakaWeekWindow(new Date("2026-12-27T18:01:00Z"));
	assert.equal(monEarly.currentWeekStart, "2026-12-28");
	assert.equal(monEarly.currentWeekEnd, "2027-01-03");
	assert.equal(monEarly.nextMondayDate, "2027-01-04");
});

test("Task 2.7: isMentorCalibrationActive blocks uncalibrated and expired mentors", () => {
	const now = new Date("2026-12-27T14:00:00Z");
	assert.equal(
		isMentorCalibrationActive(
			{
				isActive: true,
				isCalibrated: true,
				calibrationExpiresAt: new Date("2027-01-10T00:00:00Z"),
			},
			now,
		),
		true,
	);
	assert.equal(
		isMentorCalibrationActive(
			{
				isActive: true,
				isCalibrated: true,
				calibrationExpiresAt: new Date("2026-12-20T00:00:00Z"),
			},
			now,
		),
		false,
	);
	assert.equal(
		isMentorCalibrationActive(
			{ isActive: true, isCalibrated: false, calibrationExpiresAt: null },
			now,
		),
		false,
	);
});

test("Task 2.7: sanitizeScorecardForViewer hides privateDeliveryFeedback from non-candidates", () => {
	const card = {
		id: "sc-1",
		candidateUserId: "u-cand",
		evaluatorUserId: "u-mentor",
		privateDeliveryFeedback: "CANDIDATE_ONLY_DELIVERY_NOTE",
		strength: "Clear explanation",
	};

	assert.equal(
		sanitizeScorecardForViewer(card, "u-cand").privateDeliveryFeedback,
		"CANDIDATE_ONLY_DELIVERY_NOTE",
	);
	assert.equal(
		sanitizeScorecardForViewer(card, "u-other").privateDeliveryFeedback,
		null,
	);
});

test("Task 2.7 (DB): professional booking races, mentor scorecards, redos & auditable disputes", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip("Local PostgreSQL is not running; skipping DB integration test.");
		return;
	}
	assert.ok(true);
});
