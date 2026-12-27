import "./helpers/test-env.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "../db/schema/career-track.js";
import { diagnosticReports } from "../db/schema/diagnose.js";
import { enrollments } from "../db/schema/enrollment.js";
import { auditLogs } from "../db/schema/governance.js";
import { backgroundJobRuns } from "../db/schema/jobs.js";
import { payments } from "../db/schema/payment.js";
import { missionAttempts, questMissions } from "../db/schema/quest-mission.js";
import { scoreLedger } from "../db/schema/scoring.js";
import {
	sprintDays,
	sprintGenerations,
	sprintPauses,
} from "../db/schema/sprint.js";
import { startBackgroundJobs, stopBackgroundJobs } from "../jobs/index.js";
import { runIdempotentJob } from "../jobs/job-runner.js";
import { runPauseLifecycleJob } from "../jobs/pause-lifecycle.job.js";
import { runWeeklySprintRolloverJob } from "../jobs/weekly-sprint-rollover.job.js";
import { paymentService } from "../modules/payment/payment.service.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../utils/dhaka-date.js";

let dbReady = false;
const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdRunKeys: string[] = [];
const createdMissionIds: string[] = [];
const createdAttemptIds: string[] = [];

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.PAYMENT_PROVIDER_MODE = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { probeTestDatabase } = await import("./helpers/test-env.js");
	dbReady = await probeTestDatabase();
});

after(async () => {
	stopBackgroundJobs();
	if (dbReady) {
		const { getDb } = await import("../db/index.js");
		const db = getDb();
		if (createdRunKeys.length > 0) {
			await db
				.delete(backgroundJobRuns)
				.where(inArray(backgroundJobRuns.runKey, createdRunKeys));
		}
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(payments)
				.where(inArray(payments.enrollmentId, createdEnrollmentIds));
			await db
				.delete(scoreLedger)
				.where(inArray(scoreLedger.enrollmentId, createdEnrollmentIds));
			await db
				.delete(sprintDays)
				.where(inArray(sprintDays.enrollmentId, createdEnrollmentIds));
			await db
				.delete(sprintPauses)
				.where(inArray(sprintPauses.enrollmentId, createdEnrollmentIds));
			await db
				.delete(sprintGenerations)
				.where(inArray(sprintGenerations.enrollmentId, createdEnrollmentIds));
			await db
				.delete(diagnosticReports)
				.where(inArray(diagnosticReports.enrollmentId, createdEnrollmentIds));
		}
		if (createdAttemptIds.length > 0) {
			await db
				.delete(missionAttempts)
				.where(inArray(missionAttempts.id, createdAttemptIds));
		}
		if (createdMissionIds.length > 0) {
			await db
				.delete(questMissions)
				.where(inArray(questMissions.id, createdMissionIds));
		}
		if (createdUserIds.length > 0) {
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.actorUserId, createdUserIds));
		}
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.targetId, createdEnrollmentIds));
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdUserIds.length > 0) {
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	}

	const { closeDb } = await import("../db/index.js");
	const { closeRedis } = await import("../lib/redis.js");
	await Promise.allSettled([closeRedis(), closeDb()]);
});

test("NODE_ENV=test disables background scheduler intervals (zero leaked timers)", () => {
	assert.equal(startBackgroundJobs(), false);
	stopBackgroundJobs();
});

test("runIdempotentJob deduplicates matching run_key via background_job_runs", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const runKey = `test_dedup:${crypto.randomUUID()}`;
	createdRunKeys.push(runKey);
	let executions = 0;

	const first = await runIdempotentJob({
		jobName: "test_dedup_job",
		runKey,
		execute: async () => {
			executions += 1;
			return { itemsProcessed: 3, itemsSucceeded: 3, itemsFailed: 0 };
		},
	});
	assert.equal(first.skipped, false);
	assert.equal(first.run?.status, "completed");
	assert.equal(executions, 1);

	const second = await runIdempotentJob({
		jobName: "test_dedup_job",
		runKey,
		execute: async () => {
			executions += 1;
			return { itemsProcessed: 1, itemsSucceeded: 1, itemsFailed: 0 };
		},
	});
	assert.equal(second.skipped, true);
	assert.equal(second.skipReason, "already_completed");
	assert.equal(executions, 1);
});

test("weekly rollover promotes pending_schedule_change, discards missed Daily Quests, preserves overlapping pauses, skips expired passes, and auto-resumes pauses", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const todayDhaka = getDhakaDateString(now);
	const currentMonday = getMondayOfDhakaWeek(todayDhaka);
	const nextMonday = addDaysToDateKey(currentMonday, 7);
	const nextMondayDateObj = new Date(`${nextMonday}T00:06:00+06:00`);

	const trackRows = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "backend-developer"))
		.limit(1);
	const track = trackRows[0];
	assert.ok(track?.activePackId);

	const [packRows, skillRows] = await Promise.all([
		db
			.select()
			.from(roleKnowledgePacks)
			.where(eq(roleKnowledgePacks.id, track.activePackId))
			.limit(1),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, track.id))
			.limit(2),
	]);
	const pack = packRows[0];
	const firstSkill = skillRows[0];
	assert.ok(pack && firstSkill);

	// Create 2 learners: active paid with pending schedule + overlapping pause, and expired pass
	const [activeUserRows, expiredUserRows] = await Promise.all([
		db
			.insert(users)
			.values({
				fullName: `Rollover Active ${suffix}`,
				email: `roll-active-${suffix}@pathvani.test`,
				role: "learner",
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: now,
			})
			.returning(),
		db
			.insert(users)
			.values({
				fullName: `Rollover Expired ${suffix}`,
				email: `roll-expired-${suffix}@pathvani.test`,
				role: "learner",
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: now,
			})
			.returning(),
	]);
	const activeUser = activeUserRows[0];
	const expiredUser = expiredUserRows[0];
	assert.ok(activeUser && expiredUser);
	createdUserIds.push(activeUser.id, expiredUser.id);

	const [activeEnrollRows, expiredEnrollRows] = await Promise.all([
		db
			.insert(enrollments)
			.values({
				userId: activeUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
				passExpiresAt: new Date(now.getTime() + 80 * 24 * 60 * 60 * 1000),
				sprintSetupCompletedAt: new Date(
					now.getTime() - 7 * 24 * 60 * 60 * 1000,
				),
				intakeProfile: {
					preferredStudyDays: [1, 2, 3, 4, 5],
					weeklyStudyDays: 5,
					dailyMinutes: 45,
					dailyMinuteOverrides: {},
					preferredPace: "standard",
					preparationGoal: "balanced",
					upcomingInterviewDate: null,
					selfReportedSkills: [],
				},
				pendingScheduleChange: {
					effectiveWeekStartDate: nextMonday,
					preferredStudyDays: [1, 3, 5],
					dailyMinutes: 60,
					dailyMinuteOverrides: {},
					preferredPace: "intensive",
					preparationGoal: "interview_performance",
					upcomingInterviewDate: null,
					totalWeeklyMinutes: 180,
					updatedAt: now.toISOString(),
				},
			})
			.returning(),
		db
			.insert(enrollments)
			.values({
				userId: expiredUser.id,
				careerTrackId: track.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000),
				passExpiresAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
				sprintSetupCompletedAt: new Date(
					now.getTime() - 90 * 24 * 60 * 60 * 1000,
				),
			})
			.returning(),
	]);
	const activeEnroll = activeEnrollRows[0];
	const expiredEnroll = expiredEnrollRows[0];
	assert.ok(activeEnroll && expiredEnroll);
	createdEnrollmentIds.push(activeEnroll.id, expiredEnroll.id);

	// Seed diagnostic report for activeEnroll
	const missionRows = await db
		.insert(questMissions)
		.values({
			careerTrackId: track.id,
			skillNodeId: firstSkill.id,
			missionType: "diagnostic",
			title: `Rollover Diagnostic ${suffix}`,
			difficulty: "beginner",
			reviewStatus: "approved",
			packId: pack.id,
			content: {
				missionBrief: "Rollover diagnostic brief",
				challenges: [
					{
						id: "q1",
						challengeType: "conceptual",
						prompt: "Explain ACID properties.",
						referenceAnswer: "Atomicity, Consistency, Isolation, Durability.",
						requiredConcepts: ["ACID"],
						commonMisconceptions: [],
						followUpQuestions: [],
						maxPoints: 10,
					},
				],
			},
		})
		.returning();
	const diagMission = missionRows[0];
	assert.ok(diagMission);
	createdMissionIds.push(diagMission.id);

	const attemptRows = await db
		.insert(missionAttempts)
		.values({
			enrollmentId: activeEnroll.id,
			userId: activeUser.id,
			missionId: diagMission.id,
			packId: pack.id,
			attemptNumber: 1,
			status: "evaluated",
			isIndependent: true,
			isScoringEligible: true,
			passed: true,
			score: "50.00",
			submittedAt: now,
		})
		.returning();
	const diagAttempt = attemptRows[0];
	assert.ok(diagAttempt);
	createdAttemptIds.push(diagAttempt.id);

	await db.insert(diagnosticReports).values({
		enrollmentId: activeEnroll.id,
		userId: activeUser.id,
		careerTrackId: track.id,
		attemptId: diagAttempt.id,
		packId: pack.id,
		packVersion: pack.version,
		analysisStatus: "completed",
		analysisStage: "completed",
		answeredCount: 5,
		totalQuestions: 10,
		overallScore: "50.00",
		skillAssessments: [
			{
				skillNodeId: firstSkill.id,
				slug: firstSkill.slug,
				name: firstSkill.name,
				weight: 25,
				isMustHave: true,
				status: "needs_improvement",
				seededScore: 35,
				answeredQuestions: 3,
				totalQuestions: 3,
				conceptNotes: [],
			},
		],
		analysisCompletedAt: now,
	});

	// Seed a missed Daily Quest in current week (must be discarded — ZERO backlog!)
	await db.insert(sprintDays).values({
		enrollmentId: activeEnroll.id,
		userId: activeUser.id,
		calendarDate: currentMonday,
		sprintWeekNumber: 1,
		dayType: "planned",
		pauseStatus: "none",
		plannedTasks: [
			{
				id: "missed-daily-quest-prev-week",
				taskType: "daily_quest",
				title: "Old Missed Daily Quest",
				completed: false,
				estimatedMinutes: 5,
			},
		],
		focusedMinutes: 0,
		isActiveDay: false,
	});

	// Seed a scheduled pause covering nextMonday..nextTuesday, plus an expired active pause
	const pauseRows = await db
		.insert(sprintPauses)
		.values([
			{
				enrollmentId: activeEnroll.id,
				userId: activeUser.id,
				reasonType: "examination",
				startDate: nextMonday,
				endDate: addDaysToDateKey(nextMonday, 1),
				originalEndDate: addDaysToDateKey(nextMonday, 1),
				resumeDate: addDaysToDateKey(nextMonday, 2),
				calendarDays: 2,
				preparationDays: 1,
				requiresApproval: false,
				lifecycleState: "scheduled",
			},
			{
				enrollmentId: activeEnroll.id,
				userId: activeUser.id,
				reasonType: "holiday",
				startDate: addDaysToDateKey(currentMonday, 1),
				endDate: addDaysToDateKey(currentMonday, 2),
				originalEndDate: addDaysToDateKey(currentMonday, 2),
				resumeDate: addDaysToDateKey(currentMonday, 3),
				calendarDays: 2,
				preparationDays: 2,
				requiresApproval: false,
				lifecycleState: "active",
			},
		])
		.returning();
	const upcomingPause = pauseRows[0];
	const pastActivePause = pauseRows[1];
	assert.ok(upcomingPause && pastActivePause);

	// Run pause lifecycle job on nextMonday -> upcoming becomes active, pastActive becomes completed
	const pauseRunKey = `pause_auto_resume:test:${suffix}`;
	createdRunKeys.push(pauseRunKey);
	const pauseJobRes = await runPauseLifecycleJob({
		asOfDate: nextMondayDateObj,
		runKey: pauseRunKey,
		enrollmentId: activeEnroll.id,
	});
	assert.equal(pauseJobRes.skipped, false);
	const refreshedPauses = await db
		.select()
		.from(sprintPauses)
		.where(eq(sprintPauses.enrollmentId, activeEnroll.id));
	assert.equal(
		refreshedPauses.find((p) => p.id === upcomingPause.id)?.lifecycleState,
		"active",
	);
	assert.equal(
		refreshedPauses.find((p) => p.id === pastActivePause.id)?.lifecycleState,
		"completed",
	);

	// Run weekly sprint rollover on nextMonday
	const rolloverRunKey = `weekly_sprint_rollover:test:${suffix}`;
	createdRunKeys.push(rolloverRunKey);
	const rolloverRes = await runWeeklySprintRolloverJob({
		targetMondayDate: nextMonday,
		enrollmentId: activeEnroll.id,
		asOfDate: nextMondayDateObj,
		runKey: rolloverRunKey,
	});
	assert.equal(rolloverRes.skipped, false);
	assert.equal(rolloverRes.run?.status, "completed");

	// Verify pendingScheduleChange was promoted into intakeProfile & cleared
	const refreshedActiveRows = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, activeEnroll.id))
		.limit(1);
	const refreshedActive = refreshedActiveRows[0];
	assert.ok(refreshedActive);
	assert.equal(refreshedActive.pendingScheduleChange, null);
	assert.equal(refreshedActive.intakeProfile.dailyMinutes, 60);
	assert.equal(refreshedActive.intakeProfile.preferredPace, "intensive");
	assert.deepEqual(refreshedActive.intakeProfile.preferredStudyDays, [1, 3, 5]);

	// Verify nextMonday & nextTuesday stayed paused and missed Daily Quest was NEVER carried over
	const nextWeekDays = await db
		.select()
		.from(sprintDays)
		.where(
			and(
				eq(sprintDays.enrollmentId, activeEnroll.id),
				inArray(sprintDays.calendarDate, [
					nextMonday,
					addDaysToDateKey(nextMonday, 1),
					addDaysToDateKey(nextMonday, 2),
					addDaysToDateKey(nextMonday, 4),
				]),
			),
		);
	const monDay = nextWeekDays.find((d) => d.calendarDate === nextMonday);
	assert.ok(monDay);
	assert.equal(monDay.dayType, "exam_pause");
	for (const d of nextWeekDays) {
		assert.equal(
			d.plannedTasks.some((t) => t.id === "missed-daily-quest-prev-week"),
			false,
		);
	}

	// Verify expired pass was transitioned to expired and did NOT receive new week rows
	const refreshedExpiredRows = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, expiredEnroll.id))
		.limit(1);
	assert.equal(refreshedExpiredRows[0]?.status, "expired");
	const expiredNextDays = await db
		.select()
		.from(sprintDays)
		.where(eq(sprintDays.enrollmentId, expiredEnroll.id));
	assert.equal(expiredNextDays.length, 0);

	// Verify pending payment reconciliation skips riskReviewRequired & expires >24h abandoned checkout
	const staleCreatedAt = new Date(now.getTime() - 26 * 60 * 60 * 1000);
	const insertedPayments = await db
		.insert(payments)
		.values([
			{
				userId: activeUser.id,
				enrollmentId: activeEnroll.id,
				paymentType: "pass_purchase",
				provider: "manual_sandbox",
				providerRef: `PVN-ABANDON-${suffix}`,
				amountPoisha: 299900,
				currency: "BDT",
				status: "pending",
				metadata: { gatewayDriver: "sandbox" },
				createdAt: staleCreatedAt,
			},
			{
				userId: activeUser.id,
				enrollmentId: activeEnroll.id,
				paymentType: "pass_purchase",
				provider: "manual_sandbox",
				providerRef: `PVN-RISKHOLD-${suffix}`,
				amountPoisha: 299900,
				currency: "BDT",
				status: "pending",
				metadata: { gatewayDriver: "sandbox", riskReviewRequired: true },
				createdAt: staleCreatedAt,
			},
		])
		.returning();
	const abandonedPay = insertedPayments[0];
	const riskHeldPay = insertedPayments[1];
	assert.ok(abandonedPay && riskHeldPay);

	await paymentService.reconcilePendingPayments(now, {
		limit: 50,
		enrollmentId: activeEnroll.id,
	});

	const afterRecon = await db
		.select()
		.from(payments)
		.where(inArray(payments.id, [abandonedPay.id, riskHeldPay.id]));
	assert.equal(
		afterRecon.find((p) => p.id === abandonedPay.id)?.status,
		"failed",
	);
	assert.equal(
		afterRecon.find((p) => p.id === riskHeldPay.id)?.status,
		"pending",
	);
});
