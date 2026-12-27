import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Enrollment } from "../db/schema/enrollment.js";
import type { MockInterview, Scorecard } from "../db/schema/interview.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import {
	buildSharedTurnSchedule,
	makePartnerKey,
	rebuildScheduleAfterDeparture,
} from "../modules/interview/turn-scheduler.service.js";
import { calculatePeerScore } from "../modules/scoring/peer-score.service.js";

const FIXTURE_IDS = ["M", "N", "A", "R", "H", "S"];
const QUESTION_IDS = ["q1", "q2", "q3", "q4", "q5", "q6"];

function assertValidBalancedSchedule(
	attendeeIds: string[],
	turns: Array<{
		interviewerUserId: string;
		candidateUserId: string;
		questionId: string;
	}>,
) {
	assert.equal(turns.length, attendeeIds.length);
	const interviewers = new Set<string>();
	const candidates = new Set<string>();
	const questions = new Set<string>();

	for (const turn of turns) {
		assert.notEqual(
			turn.interviewerUserId,
			turn.candidateUserId,
			"Nobody may interview themselves",
		);
		assert.ok(attendeeIds.includes(turn.interviewerUserId));
		assert.ok(attendeeIds.includes(turn.candidateUserId));
		assert.ok(!interviewers.has(turn.interviewerUserId));
		assert.ok(!candidates.has(turn.candidateUserId));
		interviewers.add(turn.interviewerUserId);
		candidates.add(turn.candidateUserId);
		questions.add(turn.questionId);
	}

	assert.equal(interviewers.size, attendeeIds.length);
	assert.equal(candidates.size, attendeeIds.length);
	assert.equal(questions.size, turns.length);
}

test("Task 2.3: 0 ready closes slot, 1 ready returns insufficient_participants", () => {
	const zero = buildSharedTurnSchedule({
		readyParticipantIds: [],
		questionIds: QUESTION_IDS,
	});
	assert.equal(zero.status, "closed_unused");
	assert.equal(zero.turns.length, 0);
	assert.equal(zero.speakingMinutes, 0);

	const one = buildSharedTurnSchedule({
		readyParticipantIds: ["M"],
		questionIds: QUESTION_IDS,
	});
	assert.equal(one.status, "insufficient_participants");
	assert.equal(one.turns.length, 0);
	assert.equal(one.speakingMinutes, 0);
});

test("Task 2.3: generates exact speaking durations and balanced turns for 2..6 attendees", () => {
	const expectedMinutes: Record<number, number> = {
		2: 10,
		3: 15,
		4: 20,
		5: 25,
		6: 30,
	};
	for (const count of [2, 3, 4, 5, 6]) {
		const ids = FIXTURE_IDS.slice(0, count);
		const plan = buildSharedTurnSchedule({
			readyParticipantIds: ids,
			questionIds: QUESTION_IDS,
		});
		assert.equal(plan.status, "ready");
		assert.equal(plan.speakingMinutes, expectedMinutes[count]);
		assert.equal(plan.turns[plan.turns.length - 1]?.isFinalTurn, true);
		assertValidBalancedSchedule(ids, plan.turns);
	}
});

test("Task 2.3: matches canonical 6-ready and 5-ready (Sadia absent) schedules and all single absences", () => {
	const allSix = buildSharedTurnSchedule({
		readyParticipantIds: FIXTURE_IDS,
		questionIds: QUESTION_IDS,
	});
	assert.deepEqual(
		allSix.turns.map((t) => `${t.interviewerUserId}->${t.candidateUserId}`),
		["M->N", "A->R", "H->S", "N->M", "R->A", "S->H"],
	);

	const withoutSadia = buildSharedTurnSchedule({
		readyParticipantIds: ["M", "N", "A", "R", "H"],
		questionIds: QUESTION_IDS,
	});
	assert.deepEqual(
		withoutSadia.turns.map(
			(t) => `${t.interviewerUserId}->${t.candidateUserId}`,
		),
		["M->N", "A->R", "H->A", "N->M", "R->H"],
	);

	const arbitraryIds = ["u-10", "u-20", "u-30", "u-40", "u-50", "u-60"];
	for (const absent of arbitraryIds) {
		const remaining = arbitraryIds.filter((id) => id !== absent);
		const plan = buildSharedTurnSchedule({
			readyParticipantIds: remaining,
			questionIds: QUESTION_IDS,
		});
		assert.equal(plan.status, "ready");
		assert.equal(plan.speakingMinutes, 25);
		assertValidBalancedSchedule(remaining, plan.turns);
	}
});

test("Task 2.3: respects 2-in-4-weeks partner cap and falls back cleanly to unscored_fallback", () => {
	const avoided = buildSharedTurnSchedule({
		readyParticipantIds: ["M", "N", "A", "R"],
		questionIds: QUESTION_IDS,
		partnerHistory4Weeks: {
			[makePartnerKey("M", "N")]: 2,
		},
	});
	assert.equal(avoided.status, "ready");
	assert.equal(avoided.isScored, true);
	for (const t of avoided.turns) {
		assert.notEqual(
			makePartnerKey(t.interviewerUserId, t.candidateUserId),
			makePartnerKey("M", "N"),
		);
	}

	const unscored = buildSharedTurnSchedule({
		readyParticipantIds: ["M", "N"],
		questionIds: QUESTION_IDS,
		partnerHistory4Weeks: {
			[makePartnerKey("M", "N")]: 2,
		},
	});
	assert.equal(unscored.status, "unscored_fallback");
	assert.equal(unscored.isScored, false);
	assert.equal(
		unscored.turns.every((t) => !t.isScored),
		true,
	);
});

test("Task 2.3 (Review Focus #3): stress case M->N completed then N leaves preserves turn ID, avoids duplicate credit, emits 1 candidate makeup offer", () => {
	const initial = buildSharedTurnSchedule({
		readyParticipantIds: FIXTURE_IDS,
		questionIds: QUESTION_IDS,
		revision: 1,
	});
	const turn1Id = initial.turns[0]?.id;
	const withTurn1Done = {
		...initial,
		turns: initial.turns.map((t, idx) =>
			idx === 0 ? { ...t, status: "completed" as const } : t,
		),
	};

	const rebuilt = rebuildScheduleAfterDeparture({
		currentPlan: withTurn1Done,
		departedParticipantId: "N",
		connectedParticipantIds: ["M", "A", "R", "H", "S"],
		questionIds: QUESTION_IDS,
	});

	assert.equal(rebuilt.revision, 2);
	assert.equal(rebuilt.turns[0]?.id, turn1Id);
	assert.equal(rebuilt.turns[0]?.status, "completed");
	assert.equal(
		rebuilt.turns.filter((t) => t.interviewerUserId === "M").length,
		1,
	);
	const pending = rebuilt.turns.filter((t) => t.status !== "completed");
	for (const t of pending) {
		assert.notEqual(t.interviewerUserId, "N");
		assert.notEqual(t.candidateUserId, "N");
		assert.notEqual(t.interviewerUserId, t.candidateUserId);
	}
	assert.equal(rebuilt.makeupOffers.length, 1);
	assert.equal(rebuilt.makeupOffers[0]?.missingRole, "candidate");
});

test("Task 2.3: below-2 attendees ends gracefully preserving completed turns and emitting makeup offer", () => {
	const initial = buildSharedTurnSchedule({
		readyParticipantIds: ["M", "N"],
		questionIds: QUESTION_IDS,
		revision: 1,
	});
	const rebuilt = rebuildScheduleAfterDeparture({
		currentPlan: {
			...initial,
			turns: initial.turns.map((t, idx) =>
				idx === 0 ? { ...t, status: "completed" as const } : t,
			),
		},
		departedParticipantId: "N",
		connectedParticipantIds: ["M"],
		questionIds: QUESTION_IDS,
	});
	assert.equal(rebuilt.status, "insufficient_participants");
	assert.equal(rebuilt.turns.length, 1);
	assert.equal(rebuilt.turns[0]?.status, "completed");
	assert.equal(rebuilt.makeupOffers.length, 1);
	assert.equal(rebuilt.makeupOffers[0]?.userId, "M");
	assert.equal(rebuilt.makeupOffers[0]?.missingRole, "candidate");
});

test("Task 2.3: calculatePeerScore ignores unscored mock_interviews (isScored === false) for participation, performance, and contribution", () => {
	const now = new Date("2026-12-20T06:00:00.000Z");
	const start = new Date("2026-12-19T06:00:00.000Z");
	const end = new Date("2026-12-19T06:05:00.000Z");

	const enrollment = {
		id: "e1",
		userId: "u1",
		careerTrackId: "t1",
		accessTier: "paid_pass",
		status: "active",
		passStartedAt: new Date("2026-12-01T00:00:00.000Z"),
		passExpiresAt: new Date("2027-03-01T00:00:00.000Z"),
		practiceCredits: 3,
	} as unknown as Enrollment;

	const unscoredInterview = {
		id: "int-unscored",
		interviewType: "peer",
		careerTrackId: "t1",
		candidateUserId: "u1",
		interviewerUserId: "u2",
		peerFormat: "candidate_only",
		status: "completed",
		isScored: false,
		scheduledStartAt: start,
		scheduledEndAt: end,
		weekStartDate: "2026-12-14",
	} as unknown as MockInterview;

	const unscoredScorecard = {
		id: "sc-unscored",
		interviewId: "int-unscored",
		scorecardType: "peer",
		evaluatorUserId: "u2",
		candidateUserId: "u1",
		careerTrackId: "t1",
		overallNormalized: "95.000",
		supersedesId: null,
		submittedAt: end,
		createdAt: end,
	} as unknown as Scorecard;

	const result = calculatePeerScore({
		enrollment,
		interviews: [unscoredInterview],
		scorecardsList: [unscoredScorecard],
		effectiveLedgerEntries: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		practiceCredits: DEFAULT_CONFIGURATION_PAYLOADS.practice_credits,
		asOfDate: now,
	});

	assert.equal(result.weeklyParticipation[0]?.candidateCount, 0);
	assert.equal(result.performanceScore, 0);
	assert.equal(result.peerPoints, 0);
});
