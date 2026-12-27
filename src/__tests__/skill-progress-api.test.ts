import "./helpers/test-env.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import { careerTracks, skillNodes } from "../db/schema/career-track.js";
import { enrollments } from "../db/schema/enrollment.js";
import { auditLogs } from "../db/schema/governance.js";
import {
	missionAttempts,
	missionGenerations,
	questMissions,
	targetedReviewItems,
	xpEvents,
} from "../db/schema/quest-mission.js";
import { scoreLedger } from "../db/schema/scoring.js";
import { sprintDays } from "../db/schema/sprint.js";
import { createAccessToken } from "../utils/jwt.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdMissionIds: string[] = [];

before(async () => {
	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;

	const { probeTestDatabase } = await import("./helpers/test-env.js");
	dbReady = await probeTestDatabase();
});

after(async () => {
	if (dbReady) {
		const { getDb } = await import("../db/index.js");
		const { withTestLedgerCleanup } = await import("./helpers/test-env.js");
		const db = getDb();
		if (createdEnrollmentIds.length > 0) {
			await withTestLedgerCleanup(async (tx) => {
				const typedTx = tx as typeof db;
				await typedTx
					.delete(xpEvents)
					.where(inArray(xpEvents.enrollmentId, createdEnrollmentIds));
				await typedTx
					.delete(scoreLedger)
					.where(inArray(scoreLedger.enrollmentId, createdEnrollmentIds));
			});
			await db
				.delete(targetedReviewItems)
				.where(inArray(targetedReviewItems.enrollmentId, createdEnrollmentIds));
			await db
				.delete(sprintDays)
				.where(inArray(sprintDays.enrollmentId, createdEnrollmentIds));
			await db
				.delete(missionGenerations)
				.where(inArray(missionGenerations.enrollmentId, createdEnrollmentIds));
			await db
				.delete(missionAttempts)
				.where(inArray(missionAttempts.enrollmentId, createdEnrollmentIds));
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdMissionIds.length > 0) {
			await db
				.delete(missionGenerations)
				.where(inArray(missionGenerations.targetMissionId, createdMissionIds));
			await db
				.delete(questMissions)
				.where(inArray(questMissions.id, createdMissionIds));
		}
		if (createdUserIds.length > 0) {
			await withTestLedgerCleanup(async (tx) => {
				const typedTx = tx as typeof db;
				await typedTx
					.delete(auditLogs)
					.where(inArray(auditLogs.actorUserId, createdUserIds));
			});
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	}

	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
	const { closeDb } = await import("../db/index.js");
	const { closeRedis } = await import("../lib/redis.js");
	await Promise.allSettled([closeRedis(), closeDb()]);
});

function assertNoProtectedAnswerKeys(payload: unknown, label: string): void {
	const text = JSON.stringify(payload);
	for (const forbidden of [
		"correctOptionId",
		"correctOptionIds",
		"referenceAnswer",
		"conceptCriteria",
		"requiredConcepts",
		"retryVariant",
	]) {
		assert.equal(
			text.includes(`"${forbidden}"`),
			false,
			`Protected field "${forbidden}" leaked in ${label}`,
		);
	}
}

test("Task 1.2 contract: SkillMapNodeEnrichedView source includes additive summary, recommendedNext, and chapter enrichment fields", async () => {
	const fs = await import("node:fs/promises");
	const typesSource = await fs.readFile(
		new URL("../modules/career-quest/career-quest.types.ts", import.meta.url),
		"utf8",
	);
	const catalogSource = await fs.readFile(
		new URL(
			"../modules/career-quest/career-quest-catalog.service.ts",
			import.meta.url,
		),
		"utf8",
	);

	assert.match(typesSource, /effectiveFreshnessStatus/);
	assert.match(typesSource, /masteryPercent:\s*number\s*\|\s*null/);
	assert.match(typesSource, /requiresGeneration:\s*boolean/);
	assert.match(catalogSource, /computeTopicProgressMetrics/);
	assert.match(catalogSource, /computeSkillProgressSummary/);
	assert.match(catalogSource, /selectRecommendedNextAction/);
	assert.match(catalogSource, /recommendedNext,/);
	assert.match(catalogSource, /summary,/);
});

test("Task 1.2 HTTP: GET .../skill-map returns additive summary, recommendedNext, topic fields, and respects status filter & free/expired read-only access", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const futureExpiry = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
	const pastExpiry = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);

	const [track] = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "frontend-developer"))
		.limit(1);
	assert.ok(track?.activePackId);

	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, track.id));
	assert.ok(trackNodes.some((n) => n.nodeType === "topic"));

	const [paidUser, freeUser, expiredUser] = await db
		.insert(users)
		.values([
			{
				email: `sp-paid-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "SP Paid",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `sp-free-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "SP Free",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `sp-exp-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "SP Expired",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
		])
		.returning();
	assert.ok(paidUser && freeUser && expiredUser);
	createdUserIds.push(paidUser.id, freeUser.id, expiredUser.id);

	const [paidEnroll, freeEnroll, expiredEnroll] = await db
		.insert(enrollments)
		.values([
			{
				userId: paidUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: now,
				passExpiresAt: futureExpiry,
			},
			{
				userId: freeUser.id,
				careerTrackId: track.id,
				accessTier: "free",
				status: "active",
			},
			{
				userId: expiredUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "expired",
				passStartedAt: new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000),
				passExpiresAt: pastExpiry,
			},
		])
		.returning();
	assert.ok(paidEnroll && freeEnroll && expiredEnroll);
	createdEnrollmentIds.push(paidEnroll.id, freeEnroll.id, expiredEnroll.id);

	const paidToken = createAccessToken({ userId: paidUser.id, role: "learner" });
	const freeToken = createAccessToken({ userId: freeUser.id, role: "learner" });
	const expiredToken = createAccessToken({
		userId: expiredUser.id,
		role: "learner",
	});

	const fullRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnroll.id}/skill-map`,
		{ headers: { Authorization: `Bearer ${paidToken}` } },
	);
	assert.equal(fullRes.status, 200);
	const fullBody = (await fullRes.json()) as {
		success: boolean;
		data: {
			summary: {
				totalSkillsCount: number;
				notAssessedCount: number;
				assessedSkillsCount: number;
			};
			recommendedNext: {
				id: string;
				topicNodeId: string;
				actionType: string;
				ctaLabel: string;
			} | null;
			skills: Array<{
				skillNodeId: string;
				status: string;
				masteryScore: number;
				masteryPercent: number | null;
				effectiveFreshnessStatus: string | null;
				chapters: Array<{
					chapterNodeId: string;
					status: string;
					masteryPercent: number | null;
					actionType: string;
					estimatedMinutes: number;
					dueReviewsCount: number;
					weakConceptNames: string[];
					requiresGeneration: boolean;
				}>;
			}>;
		};
	};
	assert.equal(fullBody.success, true);
	assertNoProtectedAnswerKeys(fullBody, "GET skill-map");
	assert.ok(fullBody.data.summary.totalSkillsCount > 0);
	assert.ok(fullBody.data.recommendedNext);
	const firstSkill = fullBody.data.skills[0];
	assert.ok(firstSkill);
	assert.equal(firstSkill.masteryPercent, null);
	assert.equal(firstSkill.effectiveFreshnessStatus, null);
	const firstChapter = firstSkill.chapters[0];
	assert.ok(firstChapter);
	assert.equal(firstChapter.status, "not_assessed");
	assert.equal(firstChapter.masteryPercent, null);
	assert.equal(firstChapter.actionType, "explore");
	assert.equal(typeof firstChapter.estimatedMinutes, "number");
	assert.equal(typeof firstChapter.requiresGeneration, "boolean");

	// Status filter must filter skills[] while keeping full-track summary counts
	const filteredRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnroll.id}/skill-map?status=needs_improvement`,
		{ headers: { Authorization: `Bearer ${paidToken}` } },
	);
	assert.equal(filteredRes.status, 200);
	const filteredBody = (await filteredRes.json()) as typeof fullBody;
	assert.equal(filteredBody.data.skills.length, 0);
	assert.equal(
		filteredBody.data.summary.totalSkillsCount,
		fullBody.data.summary.totalSkillsCount,
	);

	// Free tier read-only 200 OK
	const freeRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${freeEnroll.id}/skill-map`,
		{ headers: { Authorization: `Bearer ${freeToken}` } },
	);
	assert.equal(freeRes.status, 200);
	const freeBody = (await freeRes.json()) as {
		data: { accessState: { canStartOrEdit: boolean } };
	};
	assert.equal(freeBody.data.accessState.canStartOrEdit, false);

	// Expired pass read-only 200 OK with suspended freshness
	const expRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${expiredEnroll.id}/skill-map`,
		{ headers: { Authorization: `Bearer ${expiredToken}` } },
	);
	assert.equal(expRes.status, 200);
	const expBody = (await expRes.json()) as {
		data: {
			accessState: { canStartOrEdit: boolean; isPassExpired: boolean };
			skills: Array<{ freshnessStatus: string }>;
		};
	};
	assert.equal(expBody.data.accessState.canStartOrEdit, false);
	assert.equal(expBody.data.accessState.isPassExpired, true);
	assert.equal(expBody.data.skills[0]?.freshnessStatus, "suspended");
});

test("Task 1.3 unit: launch validation schema & pure mission candidate selector enforce priority order", async () => {
	const { launchSkillProgressTopicBodySchema, topicNodeParamsSchema } =
		await import("../modules/career-quest/career-quest.validation.js");
	const { selectTopicMissionCandidate } = await import(
		"../modules/career-quest/skill-progress-launch.service.js"
	);

	assert.equal(
		topicNodeParamsSchema.safeParse({
			enrollmentId: "11111111-1111-4111-8111-111111111111",
			topicNodeId: "22222222-2222-4222-8222-222222222222",
		}).success,
		true,
	);
	assert.equal(
		topicNodeParamsSchema.safeParse({
			enrollmentId: "bad",
			topicNodeId: "22222222-2222-4222-8222-222222222222",
		}).success,
		false,
	);
	assert.equal(
		launchSkillProgressTopicBodySchema.safeParse({
			actionType: "practice",
			extra: true,
		}).success,
		false,
	);
	const validBody = launchSkillProgressTopicBodySchema.parse({
		actionType: "review",
	});
	assert.equal(validBody.async, false);

	const now = new Date("2026-12-27T10:00:00Z");
	const baseMission = {
		careerTrackId: "track-1",
		packId: "pack-1",
		packVersion: "1.0.0",
		contentVersion: "1.0",
		scoringGuideRef: null,
		skillNodeId: "skill-1",
		chapterNodeId: "topic-1",
		conceptNodeId: null,
		prerequisiteChapterNodeId: null,
		difficulty: "beginner" as const,
		content: { missionBrief: "Brief", challenges: [] },
		estimatedMinutes: 12,
		passThreshold: 70,
		maxPoints: "100.00",
		maxXp: 50,
		restrictsAssistanceDuringAttempt: false,
		reviewStatus: "approved" as const,
		validationStatus: "passed",
		generationMetadata: {
			retrievedChunkRefs: [],
			validationIssues: [],
			repairAttempts: 0,
		},
		promptVersion: "v1",
		aiProvider: "sandbox",
		aiModel: "sandbox",
		questDate: null,
		batchId: null,
		generatedByUserId: null,
		reviewedByUserId: null,
		reviewedAt: null,
		reviewNote: null,
		sortOrder: 0,
		createdAt: now,
		updatedAt: now,
	};

	const stdDoneLow = {
		...baseMission,
		id: "m-std-low",
		missionType: "standard" as const,
		title: "Std Low",
	};
	const stdDoneHigh = {
		...baseMission,
		id: "m-std-high",
		missionType: "standard" as const,
		title: "Std High",
	};
	const stdUncompleted = {
		...baseMission,
		id: "m-std-new",
		missionType: "standard" as const,
		title: "Std New",
	};
	const revMission = {
		...baseMission,
		id: "m-rev",
		missionType: "review" as const,
		title: "Review",
	};

	const baseAttempt = {
		enrollmentId: "e-1",
		userId: "u-1",
		attemptNumber: 1,
		currentStage: "summary" as const,
		currentQuestionIndex: 0,
		version: 1,
		isIndependent: true,
		isScoringEligible: true,
		isEquivalentRetry: false,
		parentAttemptId: null,
		usedHint: false,
		usedWorkedExample: false,
		usedReview: false,
		usedSimplerPractice: false,
		assistanceEvents: [],
		responses: {},
		flaggedQuestionIds: [],
		savedState: {},
		retryChallengeOverrides: {},
		score: "80.00",
		passed: true,
		xpAwarded: 20,
		xpCapNote: null,
		packId: "pack-1",
		packVersion: "1.0.0",
		contentVersion: "1.0",
		scoringConfigId: null,
		submissionIdempotencyKey: null,
		aiEvaluation: null,
		startedAt: now,
		submittedAt: now,
		lastSavedAt: now,
		createdAt: now,
		updatedAt: now,
	};

	// 1. Active in_progress attempt wins first
	const activePicked = selectTopicMissionCandidate({
		actionType: "practice",
		topicMissions: [stdDoneLow, stdUncompleted, revMission],
		attempts: [
			{
				...baseAttempt,
				id: "att-active",
				missionId: "m-rev",
				status: "in_progress",
				score: null,
				passed: false,
			},
		],
	});
	assert.equal(activePicked?.mission.id, "m-rev");
	assert.equal(activePicked?.resumedAttemptId, "att-active");

	// 2. Uncompleted preferred type wins when no active attempt
	const uncompletedPicked = selectTopicMissionCandidate({
		actionType: "practice",
		topicMissions: [stdDoneLow, stdUncompleted, revMission],
		attempts: [
			{
				...baseAttempt,
				id: "att-done",
				missionId: "m-std-low",
				status: "evaluated",
				score: "55.00",
				passed: false,
			},
		],
	});
	assert.equal(uncompletedPicked?.mission.id, "m-std-new");
	assert.equal(uncompletedPicked?.resumedAttemptId, null);

	// 3. Lowest-best-score completed mission wins for reinforcement when all completed
	const reinforcePicked = selectTopicMissionCandidate({
		actionType: "practice",
		topicMissions: [stdDoneHigh, stdDoneLow],
		attempts: [
			{
				...baseAttempt,
				id: "att-high",
				missionId: "m-std-high",
				status: "evaluated",
				score: "92.00",
			},
			{
				...baseAttempt,
				id: "att-low",
				missionId: "m-std-low",
				status: "evaluated",
				score: "48.00",
			},
		],
	});
	assert.equal(reinforcePicked?.mission.id, "m-std-low");

	// 4. Empty topic missions returns null (triggers AI generation)
	assert.equal(
		selectTopicMissionCandidate({
			actionType: "explore",
			topicMissions: [],
			attempts: [],
		}),
		null,
	);
});

test("Task 1.3 HTTP: POST .../skill-map/topics/:topicNodeId/launch enforces free/expired/cross-user/404 gates and resolves or generates missions", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const futureExpiry = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
	const pastExpiry = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);

	const [track] = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "frontend-developer"))
		.limit(1);
	assert.ok(track?.activePackId);

	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, track.id));
	const topicNode = trackNodes.find((n) => n.nodeType === "topic");
	assert.ok(topicNode);

	const [paidUser, otherUser, freeUser, expiredUser] = await db
		.insert(users)
		.values([
			{
				email: `launch-paid-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Launch Paid",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `launch-other-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Launch Other",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `launch-free-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Launch Free",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `launch-exp-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Launch Expired",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
		])
		.returning();
	assert.ok(paidUser && otherUser && freeUser && expiredUser);
	createdUserIds.push(paidUser.id, otherUser.id, freeUser.id, expiredUser.id);

	const [paidEnroll, freeEnroll, expiredEnroll] = await db
		.insert(enrollments)
		.values([
			{
				userId: paidUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: now,
				passExpiresAt: futureExpiry,
			},
			{
				userId: freeUser.id,
				careerTrackId: track.id,
				accessTier: "free",
				status: "active",
			},
			{
				userId: expiredUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "expired",
				passStartedAt: new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000),
				passExpiresAt: pastExpiry,
			},
		])
		.returning();
	assert.ok(paidEnroll && freeEnroll && expiredEnroll);
	createdEnrollmentIds.push(paidEnroll.id, freeEnroll.id, expiredEnroll.id);

	const paidToken = createAccessToken({ userId: paidUser.id, role: "learner" });
	const otherToken = createAccessToken({
		userId: otherUser.id,
		role: "learner",
	});
	const freeToken = createAccessToken({ userId: freeUser.id, role: "learner" });
	const expiredToken = createAccessToken({
		userId: expiredUser.id,
		role: "learner",
	});

	const launchPath = (enrollId: string, tid: string) =>
		`${baseUrl}/api/v1/career-quest/enrollments/${enrollId}/skill-map/topics/${tid}/launch`;

	// Free tier -> 403 PAID_PASS_REQUIRED
	const freeRes = await fetch(launchPath(freeEnroll.id, topicNode.id), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${freeToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ actionType: "practice" }),
	});
	assert.equal(freeRes.status, 403);
	const freeJson = (await freeRes.json()) as { error: { code: string } };
	assert.equal(freeJson.error.code, "PAID_PASS_REQUIRED");

	// Expired pass -> 403 PASS_EXPIRED
	const expRes = await fetch(launchPath(expiredEnroll.id, topicNode.id), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${expiredToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ actionType: "practice" }),
	});
	assert.equal(expRes.status, 403);
	const expJson = (await expRes.json()) as { error: { code: string } };
	assert.equal(expJson.error.code, "PASS_EXPIRED");

	// Cross-user -> 403 ENROLLMENT_ACCESS_DENIED
	const otherRes = await fetch(launchPath(paidEnroll.id, topicNode.id), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${otherToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ actionType: "practice" }),
	});
	assert.equal(otherRes.status, 403);
	const otherJson = (await otherRes.json()) as { error: { code: string } };
	assert.equal(otherJson.error.code, "ENROLLMENT_ACCESS_DENIED");

	// Unknown topicNodeId -> 404 CHAPTER_NODE_NOT_FOUND
	const missingRes = await fetch(
		launchPath(paidEnroll.id, crypto.randomUUID()),
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${paidToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ actionType: "explore" }),
		},
	);
	assert.equal(missingRes.status, 404);
	const missingJson = (await missingRes.json()) as { error: { code: string } };
	assert.equal(missingJson.error.code, "CHAPTER_NODE_NOT_FOUND");

	// Active paid launch resolves or generates mission cleanly
	const okRes = await fetch(launchPath(paidEnroll.id, topicNode.id), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${paidToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ actionType: "practice" }),
	});
	assert.ok([200, 201].includes(okRes.status));
	const okJson = (await okRes.json()) as {
		success: boolean;
		data: {
			topicNodeId: string;
			actionType: string;
			missionId: string | null;
			destinationPath: string | null;
			generation: { packId: string; packVersion: string | null } | null;
		};
	};
	assert.equal(okJson.success, true);
	assert.equal(okJson.data.topicNodeId, topicNode.id);
	assert.ok(okJson.data.missionId);
	assert.equal(
		okJson.data.destinationPath,
		`/learner/career-quest/missions/${okJson.data.missionId}?from=skill-progress&mode=practice`,
	);
	if (okRes.status === 201 && okJson.data.missionId) {
		createdMissionIds.push(okJson.data.missionId);
		assert.ok(okJson.data.generation?.packId);
		assert.ok(okJson.data.generation?.packVersion);
	}
});
