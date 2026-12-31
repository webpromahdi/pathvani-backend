import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	bulkSchedulePeerRoomsSchema,
	createSquadAdminSchema,
	updateSquadAdminSchema,
} from "../modules/admin/admin.validation.js";
import {
	computeBatchSkillGapHeatmap,
	computeReadinessDistribution,
	identifyLearnersRequiringSupport,
} from "../modules/admin/admin-batches.service.js";
import {
	computeMentorCapacityMetrics,
	sanitizeParticipantForAdmin,
	sanitizeScorecardForAdmin,
} from "../modules/admin/admin-interviews.service.js";

let server: http.Server;
let baseUrl = "";

before(async () => {
	server = http.createServer(app);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address();
	if (!addr || typeof addr === "string") {
		throw new Error("Could not bind test HTTP server.");
	}
	baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
	if (server?.listening) {
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}
});

test("Phase 3 unit: computeBatchSkillGapHeatmap excludes not_assessed from assessed average score", () => {
	const heatmap = computeBatchSkillGapHeatmap({
		skills: [
			{ id: "sk-1", name: "React", slug: "react", isMustHave: true },
			{ id: "sk-2", name: "TypeScript", slug: "typescript", isMustHave: false },
		],
		enrollments: [
			{
				skillMap: {
					"sk-1": {
						status: "needs_improvement",
						masteryScore: 40,
						bestScore: 40,
						freshnessFactor: 1,
						checkpointPassed: false,
					},
				},
			},
			{
				skillMap: {
					"sk-1": {
						status: "proficient",
						masteryScore: 80,
						bestScore: 80,
						freshnessFactor: 1,
						checkpointPassed: true,
					},
					"sk-2": {
						status: "not_assessed",
						masteryScore: 0,
						bestScore: 0,
						freshnessFactor: 1,
						checkpointPassed: false,
					},
				},
			},
			{
				skillMap: {},
			},
		],
	});

	assert.equal(heatmap.length, 2);
	const reactRow = heatmap.find((r) => r.skillNodeId === "sk-1");
	assert.ok(reactRow);
	assert.equal(reactRow.statusCounts.needs_improvement, 1);
	assert.equal(reactRow.statusCounts.proficient, 1);
	assert.equal(reactRow.statusCounts.not_assessed, 1);
	// Average strictly over assessed learners: (40 + 80) / 2 = 60, NOT 40!
	assert.equal(reactRow.averageAssessedMastery, 60);

	const tsRow = heatmap.find((r) => r.skillNodeId === "sk-2");
	assert.ok(tsRow);
	assert.equal(tsRow.statusCounts.not_assessed, 3);
	assert.equal(tsRow.averageAssessedMastery, null);
});

test("Phase 3 unit: computeReadinessDistribution uses versioned unlock thresholds cleanly", () => {
	const dist = computeReadinessDistribution({
		scores: [
			{ preMentorScore: 25, readinessScore: 25, mentorScore: null },
			{ preMentorScore: 51, readinessScore: 85, mentorScore: 85 },
			{ preMentorScore: 55, readinessScore: 92, mentorScore: 92 },
			{ preMentorScore: 58, readinessScore: 96, mentorScore: 95 },
		],
		thresholds: {
			mockInterviewMinPreMentorScore: 51,
			verifiedJobsContinuedReadinessScore: 90,
			verifiedJobsInitialReadinessScore: 95,
		},
	});

	assert.equal(dist.totalLearners, 4);
	assert.equal(dist.thresholdAttainment.meetsPreMentorThresholdCount, 3);
	assert.equal(dist.thresholdAttainment.meetsVerifiedJobsContinuedCount, 2);
	assert.equal(dist.thresholdAttainment.meetsVerifiedJobsInitialCount, 1);
	assert.equal(dist.preMentorBuckets.length, 6);
	assert.equal(dist.readinessBuckets.length, 5);
});

test("Phase 3 unit: identifyLearnersRequiringSupport flags at-risk learners with explicit reason codes", () => {
	const now = new Date("2026-12-30T00:00:00.000Z");
	const flagged = identifyLearnersRequiringSupport({
		preMentorThreshold: 51,
		now,
		candidates: [
			{
				enrollmentId: "e-healthy",
				userId: "u-1",
				fullName: "Healthy Learner",
				email: "healthy@test.local",
				preMentorScore: 54,
				readinessScore: 85,
				currentStreak: 7,
				practiceCredits: 3,
				passExpiresAt: new Date("2027-02-20T00:00:00.000Z"),
				failedCheckpointsCount: 0,
				overdueReviewCount: 0,
				daysSinceLastActivity: 1,
			},
			{
				enrollmentId: "e-risk",
				userId: "u-2",
				fullName: "Struggling Learner",
				email: "struggling@test.local",
				preMentorScore: 28,
				readinessScore: 28,
				currentStreak: 0,
				practiceCredits: 0,
				passExpiresAt: new Date("2027-01-05T00:00:00.000Z"),
				failedCheckpointsCount: 2,
				overdueReviewCount: 5,
				daysSinceLastActivity: 10,
			},
		],
	});

	assert.equal(flagged.length, 1);
	assert.equal(flagged[0]?.enrollmentId, "e-risk");
	const codes = new Set(flagged[0]?.reasonCodes ?? []);
	assert.ok(codes.has("LOW_STREAK_INACTIVE"));
	assert.ok(codes.has("CHECKPOINT_REPEATED_FAILURE"));
	assert.ok(codes.has("OVERDUE_REVIEWS"));
	assert.ok(codes.has("LOW_PRACTICE_CREDITS"));
	assert.ok(codes.has("PASS_EXPIRING_SOON"));
});

test("Phase 3 unit: computeMentorCapacityMetrics follows Doc §9.6 formula and handles zero mentors without NaN", () => {
	const result = computeMentorCapacityMetrics({
		eligibleLearnersCount: 300,
		expectedWeeklyInterviewsPerLearner: 1,
		interviewDurationMinutes: 10,
		calibratedMentorsWeeklyCapacitySlots: 250,
		openSlotsThisWeek: 120,
		bookedSlotsThisWeek: 100,
	});
	// Doc §9.6 example: 300 * 1 * 10 = 3000 minutes (50 hours)
	assert.equal(result.weeklyDemandMinutes, 3000);
	assert.equal(result.weeklyDemandHours, 50);
	assert.equal(result.weeklySupplyMinutes, 2500);
	assert.equal(result.capacityGapMinutes, 500);
	assert.equal(result.utilizationPercent, 45.45);

	const zeroMentors = computeMentorCapacityMetrics({
		eligibleLearnersCount: 10,
		expectedWeeklyInterviewsPerLearner: 1,
		interviewDurationMinutes: 10,
		calibratedMentorsWeeklyCapacitySlots: 0,
		openSlotsThisWeek: 0,
		bookedSlotsThisWeek: 0,
	});
	assert.equal(Number.isFinite(zeroMentors.utilizationPercent), true);
	assert.equal(zeroMentors.utilizationPercent, 0);
	assert.equal(zeroMentors.status, "shortage");
});

test("Phase 3 privacy: admin interview serializers strip privateObserverNotes and privateDeliveryFeedback", () => {
	const safeParticipant = sanitizeParticipantForAdmin({
		id: "p-1",
		userId: "u-1",
		fullName: "Learner A",
		seatNumber: 1,
		lobbyStatus: "ready",
		liveStatus: "connected",
		consentedToShared: true,
		consentedToUnscored: false,
		leftDeliberately: false,
		lastHeartbeatAt: null,
		privateObserverNotes: "SECRET PRIVATE NOTES",
	});
	assert.equal("privateObserverNotes" in safeParticipant, false);

	const safeScorecard = sanitizeScorecardForAdmin({
		id: "sc-1",
		interviewId: "i-1",
		scorecardType: "professional",
		evaluatorUserId: "m-1",
		candidateUserId: "u-1",
		overallNormalized: "80.000",
		strength: "Good",
		improvementPoint: "Edge cases",
		assessmentNote: "Strong fundamentals",
		mustHaveFlags: [],
		submittedAt: new Date(),
		supersedesId: null,
		correctionReason: null,
		privateDeliveryFeedback: "SECRET PRIVATE SPEAKING DELIVERY FEEDBACK",
	});
	assert.equal("privateDeliveryFeedback" in safeScorecard, false);
});

test("Phase 3 validation: Squad and Bulk Peer Room Zod schemas enforce <=6 capacity and strict fields", () => {
	assert.equal(
		createSquadAdminSchema.safeParse({
			batchId: "11111111-1111-4111-8111-111111111111",
			name: "Squad Alpha",
			maxMembers: 6,
		}).success,
		true,
	);
	assert.equal(
		createSquadAdminSchema.safeParse({
			batchId: "11111111-1111-4111-8111-111111111111",
			name: "Too Big",
			maxMembers: 8,
		}).success,
		false,
	);
	assert.equal(
		updateSquadAdminSchema.safeParse({ status: "archived" }).success,
		true,
	);
	assert.equal(
		bulkSchedulePeerRoomsSchema.safeParse({
			careerTrackId: "11111111-1111-4111-8111-111111111111",
			topicSkillNodeId: "22222222-2222-4222-8222-222222222222",
			difficulty: "intermediate",
			startAt: "2026-12-31T10:00:00+06:00",
			roomCount: 3,
			intervalMinutes: 30,
			roomLabelPrefix: "Squad Room",
		}).success,
		true,
	);
});

test("Phase 3 HTTP: Batches Analytics and Interviews admin routes reject unauthenticated callers with 401", async () => {
	const id = "11111111-1111-4111-8111-111111111111";
	const endpoints = [
		`GET /api/v1/admin/batches/${id}/members`,
		`GET /api/v1/admin/batches/${id}/analytics/progress`,
		`GET /api/v1/admin/batches/${id}/analytics/skill-gap-heatmap`,
		`GET /api/v1/admin/batches/${id}/analytics/career-quest`,
		`GET /api/v1/admin/batches/${id}/analytics/readiness-distribution`,
		`GET /api/v1/admin/batches/${id}/learners-requiring-support`,
		`GET /api/v1/admin/interviews/squads`,
		`POST /api/v1/admin/interviews/squads`,
		`GET /api/v1/admin/interviews/squads/${id}`,
		`PATCH /api/v1/admin/interviews/squads/${id}`,
		`GET /api/v1/admin/interviews/peer-rooms`,
		`POST /api/v1/admin/interviews/peer-rooms/bulk-schedule`,
		`PATCH /api/v1/admin/interviews/peer-rooms/${id}`,
		`GET /api/v1/admin/interviews/peer-rooms/${id}/participants`,
		`GET /api/v1/admin/interviews/peer-rooms/${id}/turns`,
		`GET /api/v1/admin/interviews/peer-monitoring`,
		`GET /api/v1/admin/interviews/professional`,
		`GET /api/v1/admin/interviews/professional/${id}`,
		`POST /api/v1/admin/interviews/technical-issues/${id}/redo`,
		`GET /api/v1/admin/interviews/analytics/peer-participation`,
		`GET /api/v1/admin/interviews/analytics/mentor-capacity`,
	];

	for (const entry of endpoints) {
		const [method, urlPath] = entry.split(" ");
		const res = await fetch(`${baseUrl}${urlPath}`, { method });
		assert.equal(
			res.status,
			401,
			`Expected 401 for ${entry}, got ${res.status}`,
		);
	}
});
