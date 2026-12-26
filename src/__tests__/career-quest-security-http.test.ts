import "dotenv/config";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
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
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	delete process.env.AI_CUSTOM_PROVIDER;
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;

	try {
		const { getPool } = await import("../db/index.js");
		await getPool().query("SELECT 1");
		dbReady = true;
	} catch {
		dbReady = false;
	}
});

after(async () => {
	if (dbReady) {
		const { getDb } = await import("../db/index.js");
		const db = getDb();
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(xpEvents)
				.where(inArray(xpEvents.enrollmentId, createdEnrollmentIds));
			await db
				.delete(targetedReviewItems)
				.where(inArray(targetedReviewItems.enrollmentId, createdEnrollmentIds));
			await db
				.delete(scoreLedger)
				.where(inArray(scoreLedger.enrollmentId, createdEnrollmentIds));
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
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.actorUserId, createdUserIds));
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

test("Career Quest HTTP security, access tiers, anti-leakage, concurrent submission idempotency, async generation, Admin review, and 8-screen API coverage", async (t) => {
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
	const rootSkill = trackNodes.find((n) => n.nodeType === "skill");
	const chapterNode = trackNodes.find(
		(n) => n.nodeType === "topic" && n.parentId === rootSkill?.id,
	);
	const conceptNode = trackNodes.find(
		(n) => n.nodeType === "concept" && n.parentId === chapterNode?.id,
	);
	assert.ok(rootSkill && chapterNode && conceptNode);

	const [paidLearner, otherLearner, freeLearner, expiredLearner, adminUser] =
		await db
			.insert(users)
			.values([
				{
					email: `cq-http-paid-${suffix}@example.com`,
					passwordHash: "hash",
					fullName: "Paid Learner",
					role: "learner",
					status: "active",
					emailVerifiedAt: now,
				},
				{
					email: `cq-http-other-${suffix}@example.com`,
					passwordHash: "hash",
					fullName: "Other Learner",
					role: "learner",
					status: "active",
					emailVerifiedAt: now,
				},
				{
					email: `cq-http-free-${suffix}@example.com`,
					passwordHash: "hash",
					fullName: "Free Learner",
					role: "learner",
					status: "active",
					emailVerifiedAt: now,
				},
				{
					email: `cq-http-exp-${suffix}@example.com`,
					passwordHash: "hash",
					fullName: "Expired Learner",
					role: "learner",
					status: "active",
					emailVerifiedAt: now,
				},
				{
					email: `cq-http-admin-${suffix}@example.com`,
					passwordHash: "hash",
					fullName: "Platform Admin",
					role: "platform_admin",
					status: "active",
					emailVerifiedAt: now,
				},
			])
			.returning();
	assert.ok(
		paidLearner && otherLearner && freeLearner && expiredLearner && adminUser,
	);
	createdUserIds.push(
		paidLearner.id,
		otherLearner.id,
		freeLearner.id,
		expiredLearner.id,
		adminUser.id,
	);

	const [paidEnrollment, freeEnrollment, expiredEnrollment] = await db
		.insert(enrollments)
		.values([
			{
				userId: paidLearner.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: now,
				passExpiresAt: futureExpiry,
			},
			{
				userId: freeLearner.id,
				careerTrackId: track.id,
				accessTier: "free",
				status: "active",
			},
			{
				userId: expiredLearner.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "expired",
				passStartedAt: new Date(now.getTime() - 92 * 24 * 60 * 60 * 1000),
				passExpiresAt: pastExpiry,
			},
		])
		.returning();
	assert.ok(paidEnrollment && freeEnrollment && expiredEnrollment);
	createdEnrollmentIds.push(
		paidEnrollment.id,
		freeEnrollment.id,
		expiredEnrollment.id,
	);

	const paidToken = createAccessToken({
		userId: paidLearner.id,
		role: "learner",
	});
	const otherToken = createAccessToken({
		userId: otherLearner.id,
		role: "learner",
	});
	const freeToken = createAccessToken({
		userId: freeLearner.id,
		role: "learner",
	});
	const expiredToken = createAccessToken({
		userId: expiredLearner.id,
		role: "learner",
	});
	const adminToken = createAccessToken({
		userId: adminUser.id,
		role: "platform_admin",
	});

	// 1. Unauthenticated -> 401
	const unauthRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/overview`,
	);
	assert.equal(unauthRes.status, 401);

	// 2. Cross-learner isolation -> 403 ENROLLMENT_ACCESS_DENIED
	const crossRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/overview`,
		{ headers: { Authorization: `Bearer ${otherToken}` } },
	);
	assert.equal(crossRes.status, 403);
	const crossBody = (await crossRes.json()) as { error: { code: string } };
	assert.equal(crossBody.error.code, "ENROLLMENT_ACCESS_DENIED");

	// 3. Free-tier gating: blocked on Career Quest overview/writes, allowed read-only on Skill Map & Career Road
	const freeOverviewRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${freeEnrollment.id}/overview`,
		{ headers: { Authorization: `Bearer ${freeToken}` } },
	);
	assert.equal(freeOverviewRes.status, 403);
	assert.equal(
		((await freeOverviewRes.json()) as { error: { code: string } }).error.code,
		"PAID_PASS_REQUIRED",
	);

	const freeSkillMapRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${freeEnrollment.id}/skill-map`,
		{ headers: { Authorization: `Bearer ${freeToken}` } },
	);
	assert.equal(freeSkillMapRes.status, 200);
	const freeSkillMapBody = (await freeSkillMapRes.json()) as {
		data: { accessState: { canStartOrEdit: boolean } };
	};
	assert.equal(freeSkillMapBody.data.accessState.canStartOrEdit, false);

	// 4. Expired Paid Pass: read-only historical access allowed (200), writes blocked (403 PASS_EXPIRED)
	const expOverviewRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${expiredEnrollment.id}/overview`,
		{ headers: { Authorization: `Bearer ${expiredToken}` } },
	);
	assert.equal(expOverviewRes.status, 200);
	const expOverviewBody = (await expOverviewRes.json()) as {
		data: { accessState: { isPassExpired: boolean; canStartOrEdit: boolean } };
	};
	assert.equal(expOverviewBody.data.accessState.isPassExpired, true);
	assert.equal(expOverviewBody.data.accessState.canStartOrEdit, false);

	const expWriteRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${expiredEnrollment.id}/missions/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${expiredToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ conceptNodeId: conceptNode.id }),
		},
	);
	assert.equal(expWriteRes.status, 403);

	// 5. Generate mission synchronously -> 201 + anti-leakage check
	const genRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/missions/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${paidToken}`,
				"Content-Type": "application/json",
				"Idempotency-Key": `http-gen-${suffix}`,
			},
			body: JSON.stringify({
				conceptNodeId: conceptNode.id,
				missionType: "standard",
				challengeCount: 2,
				forceNew: true,
			}),
		},
	);
	assert.equal(genRes.status, 201);
	const genBody = (await genRes.json()) as {
		data: {
			generation: { id: string; status: string };
			mission: {
				id: string;
				challenges: Array<{ id: string; responseMode: string }>;
			};
		};
	};
	assertNoProtectedAnswerKeys(genBody, "POST /missions/generate");
	const missionId = genBody.data.mission.id;
	createdMissionIds.push(missionId);

	// 6. Async generation -> 202 + poll GET /generations/:id until completed
	const asyncGenRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/missions/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${paidToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				chapterNodeId: chapterNode.id,
				missionType: "standard",
				challengeCount: 2,
				forceNew: true,
				async: true,
			}),
		},
	);
	assert.equal(asyncGenRes.status, 202);
	const asyncGenBody = (await asyncGenRes.json()) as {
		data: { generation: { id: string } };
	};
	let polledMissionId: string | null = null;
	let lastPollStatus = "queued";
	let lastPollError: string | null = null;
	for (let i = 0; i < 40; i += 1) {
		const pollRes: Response = await fetch(
			`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/generations/${asyncGenBody.data.generation.id}`,
			{ headers: { Authorization: `Bearer ${paidToken}` } },
		);
		assert.equal(pollRes.status, 200);
		const pollBody = (await pollRes.json()) as {
			data: {
				generation: {
					status: string;
					errorCode?: string | null;
					errorMessage?: string | null;
				};
				mission: { id: string } | null;
			};
		};
		assertNoProtectedAnswerKeys(pollBody, "GET /generations/:id");
		lastPollStatus = pollBody.data.generation.status;
		lastPollError = pollBody.data.generation.errorMessage ?? null;
		if (lastPollStatus === "completed") {
			polledMissionId = pollBody.data.mission?.id ?? null;
			break;
		}
		if (lastPollStatus === "failed") {
			break;
		}
		await new Promise((r) => setTimeout(r, 300));
	}
	assert.ok(
		polledMissionId,
		`Async generation should finish cleanly (status=${lastPollStatus}, error=${lastPollError})`,
	);
	createdMissionIds.push(polledMissionId);

	// 7. Mission Session + Start Attempt + Anti-leakage + Concurrent Duplicate Submit Idempotency!
	const sessionRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/missions/${missionId}`,
		{ headers: { Authorization: `Bearer ${paidToken}` } },
	);
	assert.equal(sessionRes.status, 200);
	const sessionBody = await sessionRes.json();
	assertNoProtectedAnswerKeys(sessionBody, "GET /missions/:missionId");

	const startRes = await fetch(
		`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/missions/${missionId}/attempts`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${paidToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ mode: "start_or_resume" }),
		},
	);
	assert.equal(startRes.status, 201);
	const startBody = (await startRes.json()) as {
		data: { attempt: { id: string } };
	};
	assertNoProtectedAnswerKeys(startBody, "POST /missions/:id/attempts");
	const attemptId = startBody.data.attempt.id;

	// Build valid responses from DB mission row
	const [missionRow] = await db
		.select()
		.from(questMissions)
		.where(eq(questMissions.id, missionId))
		.limit(1);
	assert.ok(missionRow);
	const submitResponses: Record<string, unknown> = {};
	for (const ch of missionRow.content.challenges) {
		if (ch.responseMode === "single_choice") {
			submitResponses[ch.id] = {
				mode: "single_choice",
				selectedOptionId: ch.correctOptionId ?? "a",
			};
		} else if (ch.responseMode === "multiple_choice") {
			submitResponses[ch.id] = {
				mode: "multiple_choice",
				selectedOptionIds: ch.correctOptionIds ?? ["a"],
			};
		} else {
			submitResponses[ch.id] = {
				mode: "text",
				answerText: `Technical explanation of ${ch.requiredConcepts.join(", ")} with concrete trade-offs.`,
			};
		}
	}

	const submitIdemKey = `concurrent-submit-${suffix}`;
	const makeSubmitFetch = () =>
		fetch(
			`${baseUrl}/api/v1/career-quest/enrollments/${paidEnrollment.id}/attempts/${attemptId}/submit`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${paidToken}`,
					"Content-Type": "application/json",
					"Idempotency-Key": submitIdemKey,
				},
				body: JSON.stringify({
					responses: submitResponses,
					elapsedSeconds: 660,
				}),
			},
		);

	const [subRes1, subRes2] = await Promise.all([
		makeSubmitFetch(),
		makeSubmitFetch(),
	]);
	assert.equal(subRes1.status, 200);
	assert.equal(subRes2.status, 200);

	// Assert EXACTLY 1 score_ledger row for this mission attempt and EXACTLY 1 xp_events row!
	const ledgerRows = await db
		.select()
		.from(scoreLedger)
		.where(
			and(
				eq(scoreLedger.enrollmentId, paidEnrollment.id),
				eq(scoreLedger.missionAttemptId, attemptId),
			),
		);
	assert.equal(ledgerRows.length, 1);

	const xpRows = await db
		.select()
		.from(xpEvents)
		.where(
			and(
				eq(xpEvents.enrollmentId, paidEnrollment.id),
				eq(xpEvents.attemptId, attemptId),
			),
		);
	assert.equal(xpRows.length, 1);

	// 8. Verify all 8 Career Quest & Scoring screens respond 200 cleanly
	const endpointsToCheck = [
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/overview`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/missions?search=Practice&page=1&limit=10`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/skills/${rootSkill.slug}`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/skills/${rootSkill.id}/history`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/chapters/${chapterNode.id}`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/daily-quest`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/review-queue`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/skill-map?status=all`,
		`/api/v1/career-quest/enrollments/${paidEnrollment.id}/career-road`,
		`/api/v1/scoring/enrollments/${paidEnrollment.id}/ledger?eligibility=eligible`,
		`/api/v1/scoring/enrollments/${paidEnrollment.id}/ledger?eligibility=assisted_or_info`,
	];

	for (const ep of endpointsToCheck) {
		const res = await fetch(`${baseUrl}${ep}`, {
			headers: { Authorization: `Bearer ${paidToken}` },
		});
		assert.equal(res.status, 200, `Expected 200 on ${ep}, got ${res.status}`);
		const json = (await res.json()) as { success: boolean };
		assert.equal(json.success, true);
		if (ep.includes("/daily-quest")) {
			const dqMissionId = (json as { data?: { mission?: { id?: string } } })
				.data?.mission?.id;
			if (dqMissionId) {
				createdMissionIds.push(dqMissionId);
			}
		}
	}

	// 9. Admin RBAC & Content Review Workflow + Audit Log verification
	const nonAdminRes = await fetch(
		`${baseUrl}/api/v1/career-quest/admin/missions`,
		{ headers: { Authorization: `Bearer ${paidToken}` } },
	);
	assert.equal(nonAdminRes.status, 403);

	const adminGenRes = await fetch(
		`${baseUrl}/api/v1/career-quest/admin/missions/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${adminToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				careerTrackId: track.id,
				conceptNodeId: conceptNode.id,
				missionType: "standard",
				difficulty: "beginner",
				challengeCount: 2,
				approveImmediately: false,
			}),
		},
	);
	assert.equal(adminGenRes.status, 201);
	const adminGenBody = (await adminGenRes.json()) as {
		data: { mission: { id: string; reviewStatus: string } };
	};
	const adminMissionId = adminGenBody.data.mission.id;
	createdMissionIds.push(adminMissionId);
	assert.equal(adminGenBody.data.mission.reviewStatus, "draft");

	const reviewRes = await fetch(
		`${baseUrl}/api/v1/career-quest/admin/missions/${adminMissionId}/review`,
		{
			method: "PATCH",
			headers: {
				Authorization: `Bearer ${adminToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				reviewStatus: "approved",
				reviewNote: "Verified RKP alignment and scoring criteria.",
			}),
		},
	);
	assert.equal(reviewRes.status, 200);
	const reviewBody = (await reviewRes.json()) as {
		data: { reviewStatus: string; reviewedByUserId: string };
	};
	assert.equal(reviewBody.data.reviewStatus, "approved");
	assert.equal(reviewBody.data.reviewedByUserId, adminUser.id);

	const auditRows = await db
		.select()
		.from(auditLogs)
		.where(
			and(
				eq(auditLogs.actorUserId, adminUser.id),
				eq(auditLogs.targetId, adminMissionId),
				eq(auditLogs.action, "career_quest.mission_reviewed"),
			),
		);
	assert.equal(auditRows.length, 1);
});
