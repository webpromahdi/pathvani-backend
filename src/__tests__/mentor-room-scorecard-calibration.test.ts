import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	mentorNotifications,
	reviewRequestTypeEnum,
} from "../db/schema/governance.js";
import {
	calibrationAssessmentStatusEnum,
	mentorCalibrationAssessments,
	mentorScorecardDrafts,
	mockInterviews,
} from "../db/schema/interview.js";
import { PROMPT_REGISTRY } from "../modules/ai-gateway/prompts/registry.js";
import { isMentorCalibrationActive } from "../modules/interview/mentor-management.service.js";
import { assertMentorCancellationAllowed } from "../modules/mentor/mentor-interviews.service.js";
import { computeCalibrationAgreement } from "../modules/mentor/mentor-profile-calibration.service.js";
import {
	computeProInterviewTimerState,
	PRO_INTERVIEW_MAX_DURATION_SECONDS,
	toSafeCandidateQuestionPrompt,
} from "../modules/mentor/mentor-room.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../modules/scoring/mentor-score.service.js";

test("Schema: Mentor Dashboard tables, enums, and mock_interviews timing columns are registered", () => {
	assert.ok(reviewRequestTypeEnum.enumValues.includes("scorecard_correction"));
	assert.deepEqual(calibrationAssessmentStatusEnum.enumValues, [
		"assigned",
		"submitted",
		"passed",
		"recalibration_required",
		"expired",
	]);
	assert.ok("startedAt" in mockInterviews);
	assert.ok("endedAt" in mockInterviews);
	assert.ok("durationSeconds" in mockInterviews);
	assert.ok("currentQuestionIndex" in mockInterviews);
	assert.ok("interviewId" in mentorScorecardDrafts);
	assert.ok("referenceEvaluation" in mentorCalibrationAssessments);
	assert.ok("mentorUserId" in mentorNotifications);
});

test("Room unit: computeProInterviewTimerState enforces 10-minute cap and preserves elapsed time on reconnect", () => {
	const startedAt = new Date("2027-01-10T10:00:00.000Z");

	// Reconnect 4 minutes into the interview -> 360 seconds remaining
	const mid = computeProInterviewTimerState(
		{
			status: "in_progress",
			startedAt,
			endedAt: null,
			durationSeconds: PRO_INTERVIEW_MAX_DURATION_SECONDS,
		},
		new Date("2027-01-10T10:04:00.000Z"),
	);
	assert.equal(mid.maxDurationSeconds, 600);
	assert.equal(mid.elapsedSeconds, 240);
	assert.equal(mid.remainingSeconds, 360);
	assert.equal(mid.isTimerRunning, true);
	assert.equal(mid.isExpired, false);

	// 12 minutes after start -> clamped to 0 remaining, expired = true
	const expired = computeProInterviewTimerState(
		{
			status: "in_progress",
			startedAt,
			endedAt: null,
			durationSeconds: PRO_INTERVIEW_MAX_DURATION_SECONDS,
		},
		new Date("2027-01-10T10:12:00.000Z"),
	);
	assert.equal(expired.elapsedSeconds, 600);
	assert.equal(expired.remainingSeconds, 0);
	assert.equal(expired.isTimerRunning, false);
	assert.equal(expired.isExpired, true);
});

test("Room privacy: toSafeCandidateQuestionPrompt strips mentor-only reference answers and follow-ups", () => {
	const safe = toSafeCandidateQuestionPrompt(
		{
			packId: "11111111-1111-4111-8111-111111111111",
			packVersion: "1.0.0",
			topicFocus: "SQL Indexing",
			questions: [
				{
					question: "When does a composite B-tree index help a range query?",
					referenceAnswer: "SECRET_MENTOR_REFERENCE_ANSWER",
					requiredElements: ["Leftmost prefix rule"],
					commonMisconceptions: ["Assuming column order does not matter"],
					followUps: ["SECRET_FOLLOW_UP"],
				},
			],
		},
		0,
	);

	assert.ok(safe);
	assert.equal(
		safe.question,
		"When does a composite B-tree index help a range query?",
	);
	assert.equal("referenceAnswer" in safe, false);
	assert.equal("followUps" in safe, false);
	assert.equal("requiredElements" in safe, false);
});

test("Interviews unit: assertMentorCancellationAllowed enforces scheduled status and 2-hour window", () => {
	const now = new Date("2027-01-10T10:00:00.000Z");

	// 3 hours ahead -> allowed
	assert.doesNotThrow(() =>
		assertMentorCancellationAllowed({
			status: "scheduled",
			scheduledStartAt: new Date("2027-01-10T13:00:00.000Z"),
			now,
		}),
	);

	// 1 hour ahead -> rejected with CANCELLATION_WINDOW_PASSED
	assert.throws(
		() =>
			assertMentorCancellationAllowed({
				status: "scheduled",
				scheduledStartAt: new Date("2027-01-10T11:00:00.000Z"),
				now,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"code" in err &&
			err.code === "CANCELLATION_WINDOW_PASSED",
	);

	// Already completed -> rejected with INTERVIEW_NOT_CANCELLABLE
	assert.throws(
		() =>
			assertMentorCancellationAllowed({
				status: "completed",
				scheduledStartAt: new Date("2027-01-10T13:00:00.000Z"),
				now,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"code" in err &&
			err.code === "INTERVIEW_NOT_CANCELLABLE",
	);
});

test("Calibration unit: computeCalibrationAgreement scores exact and mismatched levels accurately", () => {
	const refCriteria = [
		{
			criterionKey: "tech",
			criterionName: "Technical Accuracy",
			level: 3 as const,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[3],
			weight: 1,
		},
		{
			criterionKey: "logic",
			criterionName: "Logical Reasoning",
			level: 3 as const,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[3],
			weight: 1,
		},
		{
			criterionKey: "comm",
			criterionName: "Communication",
			level: 2 as const,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[2],
			weight: 1,
		},
	];
	const refOverall = calculateScorecardOverallNormalized(refCriteria);

	// Exact match -> 100% agreement, passes 80% threshold
	const exact = computeCalibrationAgreement({
		mentorCriteria: refCriteria,
		referenceEvaluation: {
			criteriaScores: refCriteria,
			overallNormalized: refOverall,
			rationale: "Reference rationale",
		},
		agreementThresholdPercent: 80,
	});
	assert.equal(exact.overallAgreementPercent, 100);
	assert.equal(exact.passedThreshold, true);

	// Large mismatch -> fails 80% threshold (recalibration_required)
	const [c0, c1, c2] = refCriteria;
	assert.ok(c0 && c1 && c2);
	const mismatch = computeCalibrationAgreement({
		mentorCriteria: [
			{ ...c0, level: 1, normalizedScore: 0 },
			{ ...c1, level: 1, normalizedScore: 0 },
			{ ...c2, level: 4, normalizedScore: 100 },
		],
		referenceEvaluation: {
			criteriaScores: refCriteria,
			overallNormalized: refOverall,
			rationale: "Reference rationale",
		},
		agreementThresholdPercent: 80,
	});
	assert.equal(mismatch.passedThreshold, false);
	assert.ok(mismatch.overallAgreementPercent < 50);

	// Expired calibration gate check
	assert.equal(
		isMentorCalibrationActive(
			{
				isActive: true,
				isCalibrated: true,
				calibrationExpiresAt: new Date("2026-01-01T00:00:00Z"),
			},
			new Date("2027-01-10T00:00:00Z"),
		),
		false,
	);
});

test("AI Gateway unit: mentor_scorecard_note_draft sandbox generator produces Zod-valid assessment note", () => {
	const def = PROMPT_REGISTRY.mentor_scorecard_note_draft;
	const output = def.sandboxGenerator(
		{
			careerTrackTitle: "Backend Engineering",
			criteriaScores: [
				{
					criterionName: "Technical Accuracy",
					level: 3,
					levelLabel: "Proficient",
				},
				{
					criterionName: "Problem Solving",
					level: 2,
					levelLabel: "Developing",
				},
				{
					criterionName: "Communication Clarity",
					level: 4,
					levelLabel: "Advanced",
				},
			],
			strength: "Explained SQL transaction isolation cleanly.",
			improvementPoint: "Clarify retry idempotency under network timeouts.",
			mustHaveFlags: ["Database Indexing"],
		},
		{
			careerTrackId: "11111111-1111-4111-8111-111111111111",
			careerTrackName: "Backend Engineering",
			careerTrackSlug: "backend-engineering",
			careerTrackCategory: "Engineering",
			packId: "11111111-1111-4111-8111-111111111111",
			packVersion: "1.0.0",
			ragIndexRef: null,
			scoringGuide: {
				levels: [
					{
						level: 1,
						label: "Insufficient",
						normalizedScore: 0,
						description: "Insufficient",
					},
					{
						level: 2,
						label: "Developing",
						normalizedScore: 33.33,
						description: "Developing",
					},
					{
						level: 3,
						label: "Proficient",
						normalizedScore: 66.67,
						description: "Proficient",
					},
					{
						level: 4,
						label: "Advanced",
						normalizedScore: 100,
						description: "Advanced",
					},
				],
				criteria: [],
				feedbackRequirements: [],
			},
			mustHaveSkillIds: [],
			contextText: "",
			estimatedTokens: 0,
			truncated: false,
			retrievedSkillNodes: [],
			retrievedMissionIds: [],
			retrievedChunks: [],
			provenance: [],
		},
	);

	const parsed = def.outputSchema.safeParse(output);
	assert.equal(parsed.success, true);
	assert.ok(output.draftAssessmentNote.includes("Backend Engineering"));
	assert.ok(output.draftAssessmentNote.includes("Database Indexing"));
});
