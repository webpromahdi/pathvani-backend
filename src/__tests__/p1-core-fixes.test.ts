import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb } from "../db/index.js";
import type { SkillNode } from "../db/schema/career-track.js";
import { auditLogCategoryEnum } from "../db/schema/governance.js";
import type { QuestMission } from "../db/schema/quest-mission.js";
import { buildAdminPaymentSearchClause } from "../modules/payment/payment.service.js";
import { deriveSkillMapWeaknesses } from "../modules/scoring/scoring.service.js";
import { getDhakaWeekBoundsForDate } from "../modules/sprint/sprint.types.js";
import { buildDeterministicWeeklySchedule } from "../modules/sprint/sprint-scheduler.helper.js";

test("F-12: buildAdminPaymentSearchClause uses correlated SQL EXISTS with bounded parameters (zero user-ID IN arrays)", () => {
	const db = getDb();
	const clause = buildAdminPaymentSearchClause(db, "@gmail.com");
	assert.ok(clause);

	const dialect = new PgDialect();
	const compiled = dialect.sqlToQuery(clause);
	assert.match(compiled.sql.toLowerCase(), /exists\s*\(/);
	assert.equal(compiled.sql.toLowerCase().includes(" in ("), false);
	assert.ok(
		compiled.params.length <= 4,
		`Expected bounded params (<=4), got ${compiled.params.length}`,
	);
});

test("F-29: deriveSkillMapWeaknesses excludes not_assessed skills so confirmed gaps rank first", () => {
	const weaknesses = deriveSkillMapWeaknesses([
		{
			skillNodeId: "s-unassessed",
			name: "Kubernetes",
			status: "not_assessed",
			isMustHave: true,
			effectiveMastery: 0,
			freshnessFactor: 1,
		},
		{
			skillNodeId: "s-weak",
			name: "SQL Optimization",
			status: "needs_improvement",
			isMustHave: true,
			effectiveMastery: 28,
			freshnessFactor: 1,
		},
		{
			skillNodeId: "s-developing",
			name: "Caching",
			status: "developing",
			isMustHave: false,
			effectiveMastery: 55,
			freshnessFactor: 0.9,
		},
		{
			skillNodeId: "s-proficient",
			name: "REST APIs",
			status: "proficient",
			isMustHave: true,
			effectiveMastery: 80,
			freshnessFactor: 1,
		},
	]);

	assert.deepEqual(
		weaknesses.map((w) => w.skillNodeId),
		["s-weak", "s-developing"],
	);
	assert.equal(
		weaknesses.some((w) => w.status === "not_assessed"),
		false,
	);
});

test("F-21: zero-answer foundational Sprint tasks link approved Career Quest missions with availableInCurrentPhase=true", () => {
	const skillId = "a1000000-0000-4000-8000-000000000011";
	const missionId = "b1000000-0000-4000-8000-000000000001";
	const now = new Date("2026-12-21T00:00:00.000Z");
	const rootSkillNode: SkillNode = {
		id: skillId,
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		parentId: null,
		nodeType: "skill",
		slug: "database-indexing",
		name: "Database Indexing",
		description: null,
		icon: "database",
		assessmentAreaKey: "database-indexing",
		weight: "50.00",
		isMustHave: true,
		isCheckpointRequired: false,
		sortOrder: 1,
		createdAt: now,
		updatedAt: now,
	};
	const approvedMission: QuestMission = {
		id: missionId,
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		packId: "a1000000-0000-4000-8000-000000000099",
		batchId: null,
		skillNodeId: skillId,
		chapterNodeId: null,
		conceptNodeId: null,
		prerequisiteChapterNodeId: null,
		missionType: "standard",
		difficulty: "beginner",
		title: "PostgreSQL Index Basics",
		questDate: null,
		sortOrder: 1,
		estimatedMinutes: 20,
		passThreshold: 70,
		restrictsAssistanceDuringAttempt: false,
		contentVersion: "1.0.0",
		packVersion: "1.0.0",
		scoringGuideRef: null,
		promptVersion: null,
		aiProvider: null,
		aiModel: null,
		validationStatus: "passed",
		reviewStatus: "approved",
		generatedByUserId: null,
		reviewedByUserId: null,
		reviewedAt: null,
		reviewNote: null,
		maxPoints: "100.00",
		maxXp: 40,
		content: { missionBrief: "Learn B-tree indexes.", challenges: [] },
		generationMetadata: {
			retrievedChunkRefs: [],
			validationIssues: [],
			repairAttempts: 0,
		},
		createdAt: now,
		updatedAt: now,
	};

	const plan = buildDeterministicWeeklySchedule({
		careerTrack: {
			id: "c1000000-0000-4000-8000-000000000001",
			name: "Backend Developer",
			slug: "backend-developer",
		},
		packVersion: "1.0.0",
		weekBounds: getDhakaWeekBoundsForDate(
			{
				passStartedAt: new Date("2026-12-21T00:00:00+06:00"),
				createdAt: new Date("2026-12-21T00:00:00+06:00"),
			},
			"2026-12-21",
		),
		todayDhaka: "2026-12-21",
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
		reviewTargets: [],
		unassessedSkills: [
			{
				skillNodeId: skillId,
				name: "Database Indexing",
				slug: "database-indexing",
				isMustHave: true,
			},
		],
		missingCheckpoints: [],
		approvedMissions: [approvedMission],
		rootSkillByNodeId: new Map([[skillId, rootSkillNode]]),
		passedMissionIds: new Set(),
		scheduledInterviewsInWeek: [],
		activePausedDates: new Set(),
		lockedDates: new Set(),
		peerPracticeEnabled: false,
		professionalMockInterviewUnlocked: false,
		preMentorThreshold: 51,
		aiRecommendations: null,
	});

	const foundationalPractice = plan.days
		.flatMap((d) => d.plannedTasks)
		.find(
			(t) =>
				t.taskType === "quest_mission" ||
				t.taskType === "independent_challenge",
		);
	assert.ok(
		foundationalPractice,
		"Expected at least one foundational practice task",
	);
	assert.equal(foundationalPractice.availableInCurrentPhase, true);
	assert.equal(foundationalPractice.referenceId, missionId);
	assert.ok(
		foundationalPractice.destinationRef?.includes(missionId),
		`Expected destinationRef to include missionId, got ${foundationalPractice.destinationRef}`,
	);
});

test("F-30: auditLogCategoryEnum includes learner_activity so routine learner actions do not pollute admin_action", () => {
	assert.ok(
		(auditLogCategoryEnum.enumValues as readonly string[]).includes(
			"learner_activity",
		),
	);
});
