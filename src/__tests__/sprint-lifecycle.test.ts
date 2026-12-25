import "dotenv/config";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "../db/schema/career-track.js";
import { diagnosticReports } from "../db/schema/diagnose.js";
import { enrollments } from "../db/schema/enrollment.js";
import { auditLogs, reviewRequests } from "../db/schema/governance.js";
import { mockInterviews } from "../db/schema/interview.js";
import { missionAttempts, questMissions } from "../db/schema/quest-mission.js";
import { scoreLedger } from "../db/schema/scoring.js";
import {
	sprintDays,
	sprintGenerations,
	sprintPauses,
} from "../db/schema/sprint.js";
import { getDhakaWeekBoundsForDate } from "../modules/sprint/sprint.types.js";
import {
	buildDeterministicWeeklySchedule,
	rebalanceRemainingWeekDays,
} from "../modules/sprint/sprint-scheduler.helper.js";
import { deriveSprintDayVisualState } from "../modules/sprint/sprint-week-assembler.helper.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
	getMondayOfDhakaWeek,
} from "../utils/dhaka-date.js";
import { createAccessToken } from "../utils/jwt.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdInterviewIds: string[] = [];
const createdAttemptIds: string[] = [];
const createdMissionIds: string[] = [];

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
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
		if (createdInterviewIds.length > 0) {
			await db
				.delete(mockInterviews)
				.where(inArray(mockInterviews.id, createdInterviewIds));
		}
		if (createdEnrollmentIds.length > 0) {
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
				.delete(reviewRequests)
				.where(inArray(reviewRequests.targetId, createdEnrollmentIds));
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
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdUserIds.length > 0) {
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

test("deterministic scheduler enforces strict per-day minute caps, excludes unassessed areas from weaknesses, and handles midweek & 0-remaining-day weeks", () => {
	const monday = "2026-12-21";
	const thursday = "2026-12-24";
	const weekBounds = getDhakaWeekBoundsForDate(
		{
			passStartedAt: new Date("2026-12-21T00:00:00+06:00"),
			createdAt: new Date("2026-12-21T00:00:00+06:00"),
		},
		monday,
	);

	// Midweek Thursday setup with study days Mon/Wed/Fri (only Friday remains)
	const result = buildDeterministicWeeklySchedule({
		careerTrack: {
			id: "c1000000-0000-4000-8000-000000000001",
			name: "Backend Developer",
			slug: "backend-developer",
		},
		packVersion: "1.0.0",
		weekBounds,
		todayDhaka: thursday,
		passExpiryDate: "2027-03-21",
		batchId: null,
		userId: "u1000000-0000-4000-8000-000000000001",
		preferences: {
			preferredStudyDays: [1, 3, 5],
			dailyMinutes: 30,
			dailyMinuteOverrides: { "5": 45 },
			preferredPace: "standard",
			preparationGoal: "balanced",
			upcomingInterviewDate: null,
		},
		assessedWeakSkills: [
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000001",
				name: "Database Indexing",
				slug: "database-indexing",
				status: "needs_improvement",
				isMustHave: true,
				masteryScore: 35,
				freshnessFactor: 1,
				priorityScore: 90,
			},
		],
		unassessedSkills: [
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000002",
				name: "Distributed Caching",
				slug: "distributed-caching",
				isMustHave: false,
			},
		],
		missingCheckpoints: [],
		reviewTargets: [],
		approvedMissions: [],
		rootSkillByNodeId: new Map(),
		passedMissionIds: new Set(),
		scheduledInterviewsInWeek: [],
		activePausedDates: new Set(),
		lockedDates: new Set(["2026-12-21", "2026-12-22", "2026-12-23"]),
		peerPracticeEnabled: false,
		professionalMockInterviewUnlocked: false,
		preMentorThreshold: 51,
		aiRecommendations: {
			whyThisSprint: {
				summary:
					"Distributed Caching is a major weakness so we focus on it first.",
				reasons: ["Distributed Caching weakness detected."],
				evidenceSources: ["Diagnostic"],
			},
			recommendedFocusOrder: [],
		},
	});

	// Friday budget = 45 min; sum of Friday tasks MUST be <= 45 min
	const friday = result.days.find((d) => d.calendarDate === "2026-12-25");
	assert.ok(friday);
	assert.equal(friday.dayType, "planned");
	assert.equal(friday.plannedBudgetMinutes, 45);
	const fridaySum = friday.plannedTasks.reduce(
		(s, t) => s + (t.estimatedMinutes ?? 0),
		0,
	);
	assert.ok(fridaySum <= 45, `Friday tasks (${fridaySum}) exceeded 45 min cap`);
	assert.ok(friday.plannedTasks.length >= 1);
	// Every deferred task explicitly sets availableInCurrentPhase: false
	for (const task of friday.plannedTasks) {
		if (task.taskType !== "diagnostic_review") {
			assert.equal(task.availableInCurrentPhase, false);
			assert.ok(task.destinationRef);
			assert.ok(task.availabilityNote);
		}
	}

	// Guard rejected AI rationale that mislabeled unassessed Distributed Caching as weakness
	assert.equal(
		result.whyThisSprint.summary.toLowerCase().includes("distributed caching"),
		false,
	);
	assert.ok(result.whyThisSprint.summary.includes("Database Indexing"));

	// Saturday setup with study days Mon/Tue/Wed -> 0 remaining study days this week
	const zeroRemaining = buildDeterministicWeeklySchedule({
		careerTrack: {
			id: "c1000000-0000-4000-8000-000000000001",
			name: "Backend Developer",
			slug: "backend-developer",
		},
		packVersion: "1.0.0",
		weekBounds,
		todayDhaka: "2026-12-26",
		passExpiryDate: "2027-03-21",
		batchId: null,
		userId: "u1000000-0000-4000-8000-000000000001",
		preferences: {
			preferredStudyDays: [1, 2, 3],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
			preparationGoal: "balanced",
			upcomingInterviewDate: null,
		},
		assessedWeakSkills: [],
		unassessedSkills: [
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000002",
				name: "Distributed Caching",
				slug: "distributed-caching",
				isMustHave: false,
			},
		],
		missingCheckpoints: [],
		reviewTargets: [],
		approvedMissions: [],
		rootSkillByNodeId: new Map(),
		passedMissionIds: new Set(),
		scheduledInterviewsInWeek: [],
		activePausedDates: new Set(),
		lockedDates: new Set([
			"2026-12-21",
			"2026-12-22",
			"2026-12-23",
			"2026-12-24",
			"2026-12-25",
		]),
		peerPracticeEnabled: false,
		professionalMockInterviewUnlocked: false,
		preMentorThreshold: 51,
	});
	assert.equal(zeroRemaining.nextAvailablePreparationDate, "2026-12-28");
	assert.equal(
		zeroRemaining.days.every((d) => d.plannedTasks.length === 0),
		true,
	);
});

test("preparation pace controls intensity while preparation goals meaningfully shape activity prioritization and insufficient evidence falls back to foundational prep", () => {
	const monday = "2026-12-21";
	const weekBounds = getDhakaWeekBoundsForDate(
		{
			passStartedAt: new Date("2026-12-21T00:00:00+06:00"),
			createdAt: new Date("2026-12-21T00:00:00+06:00"),
		},
		monday,
	);

	const baseInput = {
		careerTrack: {
			id: "c1000000-0000-4000-8000-000000000001",
			name: "Machine Learning Engineer",
			slug: "machine-learning-engineer",
		},
		packVersion: "1.0.0",
		weekBounds,
		todayDhaka: monday,
		passExpiryDate: "2027-03-21",
		batchId: null,
		userId: "u1000000-0000-4000-8000-000000000001",
		assessedWeakSkills: [
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000001",
				name: "Model Evaluation",
				slug: "model-evaluation",
				status: "needs_improvement",
				isMustHave: true,
				masteryScore: 30,
				freshnessFactor: 1,
				priorityScore: 85,
			},
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000002",
				name: "Feature Engineering",
				slug: "feature-engineering",
				status: "developing",
				isMustHave: true,
				masteryScore: 55,
				freshnessFactor: 1,
				priorityScore: 70,
			},
		],
		unassessedSkills: [],
		missingCheckpoints: [],
		reviewTargets: [
			{
				nodeId: "a1000000-0000-4000-8000-000000000001",
				skillName: "Model Evaluation",
				title: "Targeted Review: Model Evaluation",
				source: "diagnostic_priority",
				priority: 75,
			},
		],
		approvedMissions: [],
		rootSkillByNodeId: new Map(),
		passedMissionIds: new Set<string>(),
		scheduledInterviewsInWeek: [],
		activePausedDates: new Set<string>(),
		lockedDates: new Set<string>(),
		peerPracticeEnabled: true,
		professionalMockInterviewUnlocked: false,
		preMentorThreshold: 51,
	};

	const lightBalanced = buildDeterministicWeeklySchedule({
		...baseInput,
		preferences: {
			preferredStudyDays: [1, 2, 3, 4, 5],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "relaxed",
			preparationGoal: "balanced",
			upcomingInterviewDate: null,
		},
	});
	const intensiveBalanced = buildDeterministicWeeklySchedule({
		...baseInput,
		preferences: {
			preferredStudyDays: [1, 2, 3, 4, 5],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "intensive",
			preparationGoal: "balanced",
			upcomingInterviewDate: null,
		},
	});
	const lightTasks = lightBalanced.days.flatMap((d) => d.plannedTasks);
	const intensiveTasks = intensiveBalanced.days.flatMap((d) => d.plannedTasks);

	// Light has zero daily quests & zero independent challenges on balanced, while Intensive includes both
	assert.equal(
		lightTasks.filter((t) => t.taskType === "daily_quest").length,
		0,
	);
	assert.equal(
		lightTasks.filter((t) => t.taskType === "independent_challenge").length,
		0,
	);
	assert.ok(
		intensiveTasks.filter((t) => t.taskType === "independent_challenge")
			.length > 0,
	);
	assert.ok(
		intensiveTasks.filter((t) => t.taskType === "daily_quest").length > 0,
	);
	// All days strictly stay within their 45 min cap
	for (const day of [...lightBalanced.days, ...intensiveBalanced.days]) {
		const sum = day.plannedTasks.reduce(
			(acc, t) => acc + (t.estimatedMinutes ?? 0),
			0,
		);
		assert.ok(sum <= day.plannedBudgetMinutes);
	}

	// Goal comparison on identical Standard pace & 45-min daily budget
	const weakAreasPlan = buildDeterministicWeeklySchedule({
		...baseInput,
		preferences: {
			preferredStudyDays: [1, 2, 3, 4, 5],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
			preparationGoal: "weak_areas",
			upcomingInterviewDate: null,
		},
	});
	const interviewPlan = buildDeterministicWeeklySchedule({
		...baseInput,
		preferences: {
			preferredStudyDays: [1, 2, 3, 4, 5],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
			preparationGoal: "interview_performance",
			upcomingInterviewDate: null,
		},
	});
	const problemSolvingPlan = buildDeterministicWeeklySchedule({
		...baseInput,
		preferences: {
			preferredStudyDays: [1, 2, 3, 4, 5],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
			preparationGoal: "problem_solving",
			upcomingInterviewDate: null,
		},
	});

	const weakTasks = weakAreasPlan.days.flatMap((d) => d.plannedTasks);
	const interviewTasks = interviewPlan.days.flatMap((d) => d.plannedTasks);
	const problemTasks = problemSolvingPlan.days.flatMap((d) => d.plannedTasks);

	assert.ok(
		weakTasks.some((t) => t.taskType === "targeted_review"),
		"Improve weak areas should prioritize targeted review for diagnostic gaps",
	);
	assert.equal(
		weakTasks.some((t) => t.taskType === "peer_interview"),
		false,
		"Improve weak areas should not auto-add optional peer interviews over weak-area remediation",
	);
	assert.ok(
		interviewTasks.some((t) => t.taskType === "peer_interview"),
		"Interview preparation should prioritize peer mock interview when enabled",
	);
	assert.equal(
		interviewTasks.some((t) => t.taskType === "mentor_interview"),
		false,
		"Professional mock interview must remain gated when not unlocked",
	);
	assert.ok(
		problemTasks.filter((t) => t.taskType === "independent_challenge").length >
			weakTasks.filter((t) => t.taskType === "independent_challenge").length,
		"Practical problem solving should schedule more independent hands-on challenges than weak areas",
	);

	// Insufficient assessment evidence -> foundational preparation without mislabeling unassessed skills as weaknesses
	const foundationalPlan = buildDeterministicWeeklySchedule({
		...baseInput,
		assessedWeakSkills: [],
		reviewTargets: [],
		unassessedSkills: [
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000010",
				name: "Optional MLOps",
				slug: "optional-mlops",
				isMustHave: false,
			},
			{
				skillNodeId: "a1000000-0000-4000-8000-000000000011",
				name: "Core Supervised Learning",
				slug: "core-supervised-learning",
				isMustHave: true,
			},
		],
		preferences: {
			preferredStudyDays: [1, 2, 3],
			dailyMinutes: 45,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
			preparationGoal: "weak_areas",
			upcomingInterviewDate: null,
		},
	});
	const foundationalTasks = foundationalPlan.days.flatMap(
		(d) => d.plannedTasks,
	);
	assert.ok(
		foundationalTasks.some((t) => t.taskType === "diagnostic_review"),
		"Foundational plan should start with diagnostic skill map review",
	);
	assert.ok(
		foundationalTasks.some((t) => t.skillName === "Core Supervised Learning"),
		"Foundational plan should prioritize must-have core skills first",
	);
	assert.equal(
		foundationalPlan.whyThisSprint.summary.toLowerCase().includes("weakness"),
		false,
	);
});

test("rebalanceRemainingWeekDays preserves completed tasks, pauses, and dayVisualState classifies all variants", () => {
	assert.equal(
		deriveSprintDayVisualState(
			{
				calendarDate: "2026-12-21",
				dayType: "rest",
				pauseStatus: "none",
				persisted: false,
				totalTasksCount: 0,
				completedTasksCount: 0,
				isActiveDay: false,
			},
			"2026-12-23",
		),
		"past_unenrolled",
	);
	assert.equal(
		deriveSprintDayVisualState(
			{
				calendarDate: "2026-12-22",
				dayType: "planned",
				pauseStatus: "none",
				persisted: true,
				totalTasksCount: 2,
				completedTasksCount: 0,
				isActiveDay: false,
			},
			"2026-12-23",
		),
		"missed",
	);
	assert.equal(
		deriveSprintDayVisualState(
			{
				calendarDate: "2026-12-23",
				dayType: "exam_pause",
				pauseStatus: "self_declared",
				persisted: true,
				totalTasksCount: 0,
				completedTasksCount: 0,
				isActiveDay: false,
			},
			"2026-12-23",
		),
		"paused",
	);

	const weekBounds = getDhakaWeekBoundsForDate(
		{
			passStartedAt: new Date("2026-12-21T00:00:00+06:00"),
			createdAt: new Date("2026-12-21T00:00:00+06:00"),
		},
		"2026-12-21",
	);
	const now = new Date();
	const tuesdayCompletedTask = {
		id: "task-done-1",
		taskType: "quest_mission" as const,
		title: "Completed SQL Mission",
		completed: true,
		estimatedMinutes: 25,
		status: "completed" as const,
	};
	const tuesdayUnstartedTask = {
		id: "task-move-2",
		taskType: "quest_mission" as const,
		title: "Unstarted Auth Mission",
		completed: false,
		estimatedMinutes: 25,
		status: "planned" as const,
	};

	const rebalanced = rebalanceRemainingWeekDays({
		currentDays: [
			{
				id: "d1",
				enrollmentId: "e1",
				userId: "u1",
				calendarDate: "2026-12-22",
				sprintWeekNumber: 1,
				dayType: "planned",
				pauseStatus: "none",
				pauseReviewRequestId: null,
				pauseRecordId: null,
				plannedBudgetMinutes: 60,
				daySummary: "SQL",
				resumedEarly: false,
				note: null,
				plannedTasks: [tuesdayCompletedTask, tuesdayUnstartedTask],
				focusedMinutes: 25,
				isActiveDay: true,
				scoreConfigId: null,
				dailyScoreSnapshot: null,
				createdAt: now,
				updatedAt: now,
			},
		],
		weekBounds,
		todayDhaka: "2026-12-22",
		passExpiryDate: "2027-03-21",
		newPreferences: {
			preferredStudyDays: [4, 6], // Tuesday switched to rest!
			dailyMinutes: 30,
			dailyMinuteOverrides: {},
			preferredPace: "standard",
		},
		pausedDates: new Set(["2026-12-26"]),
	});

	// Tuesday keeps completed task; unstarted task moves to Thursday (2026-12-24); paused Saturday untouched
	const tue = rebalanced.updatedDays.find(
		(d) => d.calendarDate === "2026-12-22",
	);
	const thu = rebalanced.updatedDays.find(
		(d) => d.calendarDate === "2026-12-24",
	);
	const sat = rebalanced.updatedDays.find(
		(d) => d.calendarDate === "2026-12-26",
	);
	assert.ok(tue);
	assert.ok(thu);
	assert.equal(sat, undefined);
	assert.equal(tue.plannedTasks.length, 1);
	assert.equal(tue.plannedTasks[0]?.id, "task-done-1");
	assert.ok(thu.plannedTasks.some((t) => t.id === "task-move-2"));
});

test("end-to-end Sprint HTTP lifecycle: 409 diagnostic guard, generation + idempotency, deferred activity 409, schedule edits + conflicts, self/extended pauses, admin review, and early resume", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const todayDhaka = getDhakaDateString(now);
	const passExpiresAt = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

	const [learnerRows, adminRows, trackRows] = await Promise.all([
		db
			.insert(users)
			.values({
				fullName: `Sprint Learner ${suffix}`,
				email: `sprint-learner-${suffix}@pathvani.test`,
				role: "learner",
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: now,
			})
			.returning(),
		db
			.insert(users)
			.values({
				fullName: `Sprint Admin ${suffix}`,
				email: `sprint-admin-${suffix}@pathvani.test`,
				role: "platform_admin",
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: now,
			})
			.returning(),
		db
			.select()
			.from(careerTracks)
			.where(eq(careerTracks.slug, "backend-developer"))
			.limit(1),
	]);

	const learner = learnerRows[0];
	const admin = adminRows[0];
	const track = trackRows[0];
	assert.ok(learner && admin && track);
	createdUserIds.push(learner.id, admin.id);

	const learnerToken = createAccessToken({
		userId: learner.id,
		role: "learner",
	});
	const adminToken = createAccessToken({
		userId: admin.id,
		role: "platform_admin",
	});

	const enrollRows = await db
		.insert(enrollments)
		.values({
			userId: learner.id,
			careerTrackId: track.id,
			accessTier: "paid_pass",
			status: "active",
			passStartedAt: now,
			passExpiresAt,
		})
		.returning();
	const enrollment = enrollRows[0];
	assert.ok(enrollment);
	createdEnrollmentIds.push(enrollment.id);

	// 1. Pre-setup GET /current returns 200 OK with setupCompleted: false, hasGeneratedPlan: false, days: []
	const preSetupRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/current`,
		{ headers: { Authorization: `Bearer ${learnerToken}` } },
	);
	assert.equal(preSetupRes.status, 200);
	const preSetupBody = (await preSetupRes.json()) as {
		data: {
			setupCompleted: boolean;
			hasGeneratedPlan: boolean;
			days: unknown[];
		};
	};
	assert.equal(preSetupBody.data.setupCompleted, false);
	assert.equal(preSetupBody.data.hasGeneratedPlan, false);
	assert.equal(preSetupBody.data.days.length, 0);

	// 2. POST /generate before completing diagnostic returns 409 DIAGNOSTIC_REQUIRED
	const noDiagRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				preferredStudyDays: [1, 2, 3, 4, 5, 6, 7],
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
			}),
		},
	);
	assert.equal(noDiagRes.status, 409);
	const noDiagBody = (await noDiagRes.json()) as { error: { code: string } };
	assert.equal(noDiagBody.error.code, "DIAGNOSTIC_REQUIRED");

	// Seed a completed diagnostic_reports record for this enrollment
	const [packRows, rootSkillRows] = await Promise.all([
		track.activePackId
			? db
					.select()
					.from(roleKnowledgePacks)
					.where(eq(roleKnowledgePacks.id, track.activePackId))
					.limit(1)
			: Promise.resolve([]),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, track.id))
			.limit(3),
	]);
	const pack = packRows[0];
	const firstSkill = rootSkillRows[0];
	assert.ok(pack && firstSkill);

	const missionRows = await db
		.insert(questMissions)
		.values({
			careerTrackId: track.id,
			skillNodeId: firstSkill.id,
			missionType: "diagnostic",
			title: `Test Diagnostic ${suffix}`,
			difficulty: "beginner",
			reviewStatus: "approved",
			packId: pack.id,
			content: {
				missionBrief: "Test diagnostic brief",
				challenges: [
					{
						id: "q1",
						challengeType: "conceptual",
						prompt: "Explain database indexing.",
						referenceAnswer: "Indexes speed up lookup using B-trees.",
						requiredConcepts: ["B-tree"],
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
			enrollmentId: enrollment.id,
			userId: learner.id,
			missionId: diagMission.id,
			packId: pack.id,
			attemptNumber: 1,
			status: "evaluated",
			isIndependent: true,
			isScoringEligible: true,
			passed: true,
			score: "55.00",
			submittedAt: now,
		})
		.returning();
	const diagAttempt = attemptRows[0];
	assert.ok(diagAttempt);
	createdAttemptIds.push(diagAttempt.id);

	await db.insert(diagnosticReports).values({
		enrollmentId: enrollment.id,
		userId: learner.id,
		careerTrackId: track.id,
		attemptId: diagAttempt.id,
		packId: pack.id,
		packVersion: pack.version,
		analysisStatus: "completed",
		analysisStage: "completed",
		answeredCount: 6,
		totalQuestions: 10,
		overallScore: "55.00",
		skillAssessments: [
			{
				skillNodeId: firstSkill.id,
				slug: firstSkill.slug,
				name: firstSkill.name,
				weight: 25,
				isMustHave: true,
				status: "needs_improvement",
				seededScore: 38,
				answeredQuestions: 3,
				totalQuestions: 3,
				conceptNotes: [],
			},
		],
		analysisCompletedAt: now,
	});

	// 3. Generate Sprint with idempotencyKey -> 201 + sprint_generations provenance
	const genKey = `gen-key-${suffix}`;
	const genRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				preferredStudyDays: [1, 2, 3, 4, 5, 6, 7],
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
				idempotencyKey: genKey,
			}),
		},
	);
	assert.equal(genRes.status, 201);
	const genBody = (await genRes.json()) as {
		data: {
			setupCompleted: boolean;
			hasGeneratedPlan: boolean;
			generation: {
				id: string;
				status: string;
				packId: string | null;
				packVersion: string | null;
			};
			days: Array<{
				calendarDate: string;
				plannedTasks: Array<{
					id: string;
					availableInCurrentPhase?: boolean;
				}>;
			}>;
		};
	};
	assert.equal(genBody.data.setupCompleted, true);
	assert.equal(genBody.data.hasGeneratedPlan, true);
	assert.equal(genBody.data.generation.status, "completed");
	assert.equal(genBody.data.generation.packId, pack.id);
	assert.equal(genBody.data.generation.packVersion, pack.version);

	// 4. Replay with same idempotencyKey returns 200 without duplicating generation
	const genReplayRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/generate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				preferredStudyDays: [1, 2, 3, 4, 5, 6, 7],
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
				idempotencyKey: genKey,
			}),
		},
	);
	assert.equal(genReplayRes.status, 200);

	// 5. GET .../generations/latest & .../generations/:generationId
	const latestGenRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/generations/latest`,
		{ headers: { Authorization: `Bearer ${learnerToken}` } },
	);
	assert.equal(latestGenRes.status, 200);
	const latestGenBody = (await latestGenRes.json()) as {
		data: { generation: { id: string } };
	};
	assert.equal(latestGenBody.data.generation.id, genBody.data.generation.id);

	const byIdGenRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/generations/${genBody.data.generation.id}`,
		{ headers: { Authorization: `Bearer ${learnerToken}` } },
	);
	assert.equal(byIdGenRes.status, 200);

	// 6. POST .../activity rejects direct client completion of deferred task with 409 ACTIVITY_MODULE_NOT_AVAILABLE
	const todayDay = genBody.data.days.find((d) => d.calendarDate === todayDhaka);
	const deferredTask = todayDay?.plannedTasks.find(
		(task) => task.availableInCurrentPhase === false,
	);
	assert.ok(deferredTask);
	const forgedActivityRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/activity`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				calendarDate: todayDhaka,
				completedTaskId: deferredTask.id,
			}),
		},
	);
	assert.equal(forgedActivityRes.status, 409);
	const forgedActivityBody = (await forgedActivityRes.json()) as {
		error: { code: string };
	};
	assert.equal(forgedActivityBody.error.code, "ACTIVITY_MODULE_NOT_AVAILABLE");

	// 7. Edit Schedule -> Next week persists pendingNextWeekSchedule without touching current week
	const nextWeekEditRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/schedule`,
		{
			method: "PATCH",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				preferredStudyDays: [1, 3, 5],
				dailyMinutes: 60,
				preferredPace: "intensive",
				preparationGoal: "interview_performance",
				applyToCurrentWeek: false,
				applyToNextWeek: true,
			}),
		},
	);
	assert.equal(nextWeekEditRes.status, 200);
	const nextWeekEditBody = (await nextWeekEditRes.json()) as {
		data: {
			scopeApplied: string;
			currentWeekUpdated: boolean;
			pendingNextWeekSchedule: {
				effectiveWeekStartDate: string;
				dailyMinutes: number;
			} | null;
		};
	};
	assert.equal(nextWeekEditBody.data.scopeApplied, "next_week");
	assert.equal(nextWeekEditBody.data.currentWeekUpdated, false);
	assert.equal(nextWeekEditBody.data.pendingNextWeekSchedule?.dailyMinutes, 60);
	assert.equal(
		nextWeekEditBody.data.pendingNextWeekSchedule?.effectiveWeekStartDate,
		addDaysToDateKey(getMondayOfDhakaWeek(todayDhaka), 7),
	);

	// 8. Edit Schedule -> Rest of this week detects confirmed mock_interview conflict & clears pending change
	const todayIsoDow = getIsoWeekdayOfDateKey(todayDhaka);
	const otherWeekdays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== todayIsoDow);
	const interviewStart = new Date(`${todayDhaka}T15:00:00+06:00`);
	const interviewEnd = new Date(interviewStart.getTime() + 10 * 60 * 1000);
	const insertedInterview = await db
		.insert(mockInterviews)
		.values({
			careerTrackId: track.id,
			interviewType: "professional",
			status: "scheduled",
			candidateUserId: learner.id,
			interviewerUserId: admin.id,
			scheduledStartAt: interviewStart,
			scheduledEndAt: interviewEnd,
			weekStartDate: getMondayOfDhakaWeek(todayDhaka),
		})
		.returning();
	if (insertedInterview[0]) {
		createdInterviewIds.push(insertedInterview[0].id);
	}

	const restOfWeekRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/schedule`,
		{
			method: "PATCH",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				preferredStudyDays: otherWeekdays.slice(0, 4),
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
				applyToCurrentWeek: true,
				applyToNextWeek: false,
			}),
		},
	);
	assert.equal(restOfWeekRes.status, 200);
	const restOfWeekBody = (await restOfWeekRes.json()) as {
		data: {
			scopeApplied: string;
			pendingNextWeekSchedule: null;
			passExpiresAtUnchanged: boolean;
			conflicts: Array<{ reason: string; interviewId: string }>;
		};
	};
	assert.equal(restOfWeekBody.data.scopeApplied, "rest_of_week");
	assert.equal(restOfWeekBody.data.pendingNextWeekSchedule, null);
	assert.equal(restOfWeekBody.data.passExpiresAtUnchanged, true);
	assert.ok(
		restOfWeekBody.data.conflicts.some(
			(c) =>
				c.reason === "DAY_MARKED_REST" &&
				c.interviewId === insertedInterview[0]?.id,
		),
	);

	// 9. Self pause (>7 days rejected with 422 EXTENDED_PAUSE_APPROVAL_REQUIRED)
	const tooLongPauseRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/pauses`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				reasonType: "examination",
				startDate: addDaysToDateKey(todayDhaka, 1),
				endDate: addDaysToDateKey(todayDhaka, 10),
			}),
		},
	);
	assert.equal(tooLongPauseRes.status, 422);
	const tooLongPauseBody = (await tooLongPauseRes.json()) as {
		error: { code: string };
	};
	assert.equal(tooLongPauseBody.error.code, "EXTENDED_PAUSE_APPROVAL_REQUIRED");

	// 10. Valid active self pause + overlap rejection (409 PAUSE_OVERLAP) + early resume
	const selfPauseStart = todayDhaka;
	const selfPauseEnd = addDaysToDateKey(todayDhaka, 2);
	const selfPauseRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/pauses`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				reasonType: "examination",
				startDate: selfPauseStart,
				endDate: selfPauseEnd,
				note: "Midterm exam week",
			}),
		},
	);
	assert.equal(selfPauseRes.status, 200);
	const selfPauseBody = (await selfPauseRes.json()) as {
		data: {
			calendarDays: number;
			resumeDate: string;
			passExpiresAtUnchanged: boolean;
			passExpiresAt: string;
			pauseRecord: { id: string; lifecycleState: string };
		};
	};
	assert.equal(selfPauseBody.data.calendarDays, 3);
	assert.equal(
		selfPauseBody.data.resumeDate,
		addDaysToDateKey(selfPauseEnd, 1),
	);
	assert.equal(selfPauseBody.data.passExpiresAtUnchanged, true);
	assert.equal(
		new Date(selfPauseBody.data.passExpiresAt).toISOString(),
		passExpiresAt.toISOString(),
	);

	// Overlapping pause rejects with 409 PAUSE_OVERLAP
	const overlapPauseRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/pauses`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				reasonType: "holiday",
				startDate: addDaysToDateKey(todayDhaka, 1),
				endDate: addDaysToDateKey(todayDhaka, 3),
			}),
		},
	);
	assert.equal(overlapPauseRes.status, 409);
	const overlapPauseBody = (await overlapPauseRes.json()) as {
		error: { code: string };
	};
	assert.equal(overlapPauseBody.error.code, "PAUSE_OVERLAP");

	// Early resume restores today..endDate and preserves passExpiresAt
	const resumeRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/pauses/${selfPauseBody.data.pauseRecord.id}/resume`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		},
	);
	assert.equal(resumeRes.status, 200);
	const resumeBody = (await resumeRes.json()) as {
		data: {
			resumedOnDate: string;
			restoredDates: string[];
			passExpiresAtUnchanged: boolean;
			pauseRecord: { lifecycleState: string };
		};
	};
	assert.equal(resumeBody.data.resumedOnDate, todayDhaka);
	assert.equal(resumeBody.data.restoredDates.length, 3);
	assert.equal(resumeBody.data.passExpiresAtUnchanged, true);
	assert.equal(resumeBody.data.pauseRecord.lifecycleState, "resumed_early");

	// 11. Extended pause request -> stays approval_pending -> Admin approves -> sprint_pauses updated & passExpiresAt unchanged
	const extStart = addDaysToDateKey(todayDhaka, 5);
	const extEnd = addDaysToDateKey(todayDhaka, 14);
	const extReqRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/extended-pauses`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				startDate: extStart,
				endDate: extEnd,
				pauseCategory: "exam",
				explanation: "University final examinations across two weeks.",
			}),
		},
	);
	assert.equal(extReqRes.status, 201);
	const extReqBody = (await extReqRes.json()) as {
		data: {
			reviewRequest: { id: string; status: string };
			pauseRecord: { id: string; lifecycleState: string };
		};
	};
	assert.equal(extReqBody.data.reviewRequest.status, "open");
	assert.equal(extReqBody.data.pauseRecord.lifecycleState, "approval_pending");

	const approveExtRes = await fetch(
		`${baseUrl}/api/v1/sprints/admin/extended-pauses/${extReqBody.data.reviewRequest.id}/review`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${adminToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				decision: "approved",
				resolutionNote: "Verified university exam schedule.",
			}),
		},
	);
	assert.equal(approveExtRes.status, 200);
	const approveExtBody = (await approveExtRes.json()) as {
		data: {
			decision: string;
			passExpiresAtUnchanged: boolean;
			passExpiresAt: string;
			pauseRecord: { lifecycleState: string } | null;
		};
	};
	assert.equal(approveExtBody.data.decision, "approved");
	assert.equal(approveExtBody.data.passExpiresAtUnchanged, true);
	assert.equal(approveExtBody.data.pauseRecord?.lifecycleState, "approved");
	assert.equal(
		new Date(approveExtBody.data.passExpiresAt).toISOString(),
		passExpiresAt.toISOString(),
	);

	// Future approved pause can be cancelled via /resume refunding cleanly
	const cancelFutureRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${enrollment.id}/pauses/${extReqBody.data.pauseRecord.id}/resume`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		},
	);
	assert.equal(cancelFutureRes.status, 200);
	const cancelFutureBody = (await cancelFutureRes.json()) as {
		data: { pauseRecord: { lifecycleState: string } };
	};
	assert.equal(cancelFutureBody.data.pauseRecord.lifecycleState, "cancelled");
});
