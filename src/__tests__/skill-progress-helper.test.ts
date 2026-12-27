import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkillNode } from "../db/schema/career-track.js";
import type { DiagnosticReport } from "../db/schema/diagnose.js";
import type {
	MissionAttempt,
	QuestMission,
	TargetedReviewItem,
} from "../db/schema/quest-mission.js";
import type { ScoreLedgerEntry } from "../db/schema/scoring.js";
import type { SkillMapNodeEnrichedView } from "../modules/career-quest/career-quest.types.js";
import {
	computeSkillProgressSummary,
	computeTopicProgressMetrics,
	deriveTopicActionType,
	selectRecommendedNextAction,
} from "../modules/career-quest/skill-progress.helper.js";

const NOW = new Date("2026-12-27T10:00:00.000Z");
const TODAY = "2026-12-27";

function makeNode(
	overrides: Partial<SkillNode> &
		Pick<SkillNode, "id" | "nodeType" | "name" | "slug">,
): SkillNode {
	return {
		careerTrackId: "track-1",
		parentId: null,
		description: null,
		weight: "1",
		icon: null,
		assessmentAreaKey: null,
		isMustHave: false,
		isCheckpointRequired: false,
		sortOrder: 0,
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeMission(
	overrides: Partial<QuestMission> &
		Pick<QuestMission, "id" | "missionType" | "title">,
): QuestMission {
	return {
		careerTrackId: "track-1",
		packId: "pack-1",
		packVersion: "1.0.0",
		contentVersion: "1.0",
		scoringGuideRef: null,
		skillNodeId: null,
		chapterNodeId: null,
		conceptNodeId: null,
		prerequisiteChapterNodeId: null,
		difficulty: "beginner",
		content: {
			missionBrief: "Brief",
			challenges: [],
		},
		estimatedMinutes: 15,
		passThreshold: 70,
		maxPoints: "100.00",
		maxXp: 50,
		restrictsAssistanceDuringAttempt: false,
		reviewStatus: "approved",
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
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeAttempt(
	overrides: Partial<MissionAttempt> &
		Pick<MissionAttempt, "id" | "missionId" | "status">,
): MissionAttempt {
	return {
		enrollmentId: "enroll-1",
		userId: "user-1",
		attemptNumber: 1,
		currentStage: "summary",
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
		score: null,
		passed: false,
		xpAwarded: 0,
		xpCapNote: null,
		packId: "pack-1",
		packVersion: "1.0.0",
		contentVersion: "1.0",
		scoringConfigId: null,
		submissionIdempotencyKey: null,
		aiEvaluation: null,
		startedAt: NOW,
		submittedAt: NOW,
		lastSavedAt: NOW,
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeReviewItem(
	overrides: Partial<TargetedReviewItem> &
		Pick<TargetedReviewItem, "id" | "skillNodeId" | "status" | "scheduledFor">,
): TargetedReviewItem {
	return {
		enrollmentId: "enroll-1",
		userId: "user-1",
		careerTrackId: "track-1",
		chapterNodeId: null,
		conceptNodeId: null,
		missionId: null,
		source: "quest_mission",
		priority: 70,
		reason: "Needs revision",
		intervalDays: 1,
		consecutivePasses: 0,
		lastReviewedAt: null,
		history: [],
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeLedgerEntry(
	overrides: Partial<ScoreLedgerEntry> &
		Pick<
			ScoreLedgerEntry,
			"id" | "eventType" | "normalizedScore" | "skillNodeId"
		>,
): ScoreLedgerEntry {
	return {
		enrollmentId: "enroll-1",
		userId: "user-1",
		careerTrackId: "track-1",
		configId: "cfg-1",
		packId: "pack-1",
		missionAttemptId: null,
		scorecardId: null,
		sprintDayId: null,
		correctsEntryId: null,
		pointsDelta: "0",
		evidence: {},
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeDiagnosticReport(
	overrides: Partial<DiagnosticReport>,
): DiagnosticReport {
	return {
		id: "diag-1",
		enrollmentId: "enroll-1",
		userId: "user-1",
		careerTrackId: "track-1",
		attemptId: "att-diag",
		packId: "pack-1",
		packVersion: "1.0.0",
		scoringGuideRef: null,
		promptVersion: "v1",
		analysisStatus: "completed",
		analysisStage: "completed",
		analysisAttempts: 1,
		lastErrorCode: null,
		lastErrorMessage: null,
		generatorMode: "dev_deterministic_adapter",
		aiProvider: "sandbox",
		aiModel: "sandbox",
		answeredCount: 5,
		totalQuestions: 5,
		skippedQuestionNumbers: [],
		overallScore: "80",
		summary: null,
		findings: null,
		questionFeedback: [],
		skillAssessments: [],
		skillMapNodes: [],
		unassessedAreas: [],
		unassessedReportNote: null,
		unassessedRankingNote: null,
		priorities: [],
		cvComparison: null,
		legacySkillGapReport: null,
		ledgerSeededAt: NOW,
		analysisStartedAt: NOW,
		analysisCompletedAt: NOW,
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeEnrichedSkill(
	overrides: Partial<SkillMapNodeEnrichedView> &
		Pick<SkillMapNodeEnrichedView, "skillNodeId" | "name" | "status">,
): SkillMapNodeEnrichedView {
	return {
		slug: overrides.name.toLowerCase().replace(/\s+/g, "-"),
		weight: 20,
		isMustHave: false,
		masteryScore: 0,
		masteryPercent: overrides.status === "not_assessed" ? null : 0,
		baseMastery: 0,
		bestScore: 0,
		freshnessFactor: 1,
		freshnessStatus: "fresh",
		effectiveFreshnessStatus:
			overrides.status === "not_assessed" ? null : "fresh",
		decayDays: 0,
		lastPracticedAt: null,
		assessmentsCount: overrides.status === "not_assessed" ? 0 : 1,
		checkpointPassed: false,
		requiredCheckpointTopicsCount: 1,
		passedCheckpointTopicsCount: 0,
		completedMissions: 0,
		totalMissions: 1,
		weakConcepts: [],
		unassessedConcepts: [],
		recommendedMission: null,
		dueReviewsCount: 0,
		chapters: [],
		...overrides,
	};
}

test("deriveTopicActionType classifies review, explore, and practice deterministically", () => {
	assert.equal(
		deriveTopicActionType({
			status: "developing",
			hasDueReview: true,
			parentFreshnessStatus: "fresh",
		}),
		"review",
	);
	assert.equal(
		deriveTopicActionType({
			status: "proficient",
			hasDueReview: false,
			parentFreshnessStatus: "decayed",
		}),
		"review",
	);
	assert.equal(
		deriveTopicActionType({
			status: "needs_improvement",
			hasDueReview: false,
			parentFreshnessStatus: "fresh",
		}),
		"review",
	);
	assert.equal(
		deriveTopicActionType({
			status: "not_assessed",
			hasDueReview: false,
			parentFreshnessStatus: "fresh",
		}),
		"explore",
	);
	assert.equal(
		deriveTopicActionType({
			status: "developing",
			hasDueReview: false,
			parentFreshnessStatus: "fresh",
		}),
		"practice",
	);
	assert.equal(
		deriveTopicActionType({
			status: "mastered",
			hasDueReview: false,
			parentFreshnessStatus: "cooling",
		}),
		"practice",
	);
});

test("Task 1.1 (1): unassessed topic with zero attempts/diagnostic returns not_assessed, null masteryPercent, and explore action", () => {
	const skill = makeNode({
		id: "skill-1",
		nodeType: "skill",
		name: "Node.js",
		slug: "nodejs",
	});
	const topic = makeNode({
		id: "topic-1",
		parentId: "skill-1",
		nodeType: "topic",
		name: "Event Loop",
		slug: "event-loop",
	});
	const mission = makeMission({
		id: "m-1",
		skillNodeId: "skill-1",
		chapterNodeId: "topic-1",
		missionType: "standard",
		title: "Trace Event Loop",
		estimatedMinutes: 12,
	});

	const metrics = computeTopicProgressMetrics({
		trackNodes: [skill, topic],
		approvedMissions: [mission],
		attempts: [],
		reviewItems: [],
		diagnosticReport: null,
		scoreLedgerEntries: [],
		skillFreshnessBySkillId: new Map([["skill-1", "fresh"]]),
		todayDhaka: TODAY,
	});

	const t1 = metrics.get("topic-1");
	assert.ok(t1);
	assert.equal(t1.status, "not_assessed");
	assert.equal(t1.masteryPercent, null);
	assert.equal(t1.lastPracticedAt, null);
	assert.equal(t1.actionType, "explore");
	assert.equal(t1.missionId, "m-1");
	assert.equal(t1.estimatedMinutes, 12);
	assert.equal(t1.requiresGeneration, false);
});

test("Task 1.1 (2): diagnostic-only 95% caps topic at proficient while sibling topic remains not_assessed", () => {
	const skill = makeNode({
		id: "skill-1",
		nodeType: "skill",
		name: "SQL",
		slug: "sql",
	});
	const assessedTopic = makeNode({
		id: "topic-a",
		parentId: "skill-1",
		nodeType: "topic",
		name: "Joins and Aggregations",
		slug: "joins",
		sortOrder: 1,
	});
	const siblingTopic = makeNode({
		id: "topic-b",
		parentId: "skill-1",
		nodeType: "topic",
		name: "Query Indexing",
		slug: "indexing",
		sortOrder: 2,
	});

	const report = makeDiagnosticReport({
		questionFeedback: [
			{
				questionNumber: 1,
				questionId: "dq-1",
				topic: "joins and aggregations",
				skillNodeId: "skill-1",
				areaId: "sql",
				status: "assessed",
				score: 95,
				correctlyExplained: ["INNER vs LEFT JOIN"],
				missingOrIncorrect: [],
				strengthNote: null,
				improvementNote: null,
				communicationNote: null,
				referenceExplanation: null,
			},
		],
	});

	const metrics = computeTopicProgressMetrics({
		trackNodes: [skill, assessedTopic, siblingTopic],
		approvedMissions: [],
		attempts: [],
		reviewItems: [],
		diagnosticReport: report,
		scoreLedgerEntries: [
			// Root-skill diagnostic entry must NOT spill onto sibling topic-b
			makeLedgerEntry({
				id: "led-root-diag",
				eventType: "diagnostic",
				skillNodeId: "skill-1",
				normalizedScore: "95",
			}),
		],
		skillFreshnessBySkillId: new Map([["skill-1", "fresh"]]),
		todayDhaka: TODAY,
	});

	const ta = metrics.get("topic-a");
	const tb = metrics.get("topic-b");
	assert.ok(ta && tb);
	assert.equal(ta.masteryPercent, 95);
	assert.equal(ta.status, "proficient"); // Never "mastered" from diagnostic only
	assert.equal(tb.status, "not_assessed");
	assert.equal(tb.masteryPercent, null);
	assert.equal(tb.requiresGeneration, true);
});

test("Task 1.1 (3): independent eligible attempts use best-3-of-last-5 and promote to mastered; assisted attempts excluded", () => {
	const skill = makeNode({
		id: "skill-1",
		nodeType: "skill",
		name: "API Design",
		slug: "api-design",
	});
	const topic = makeNode({
		id: "topic-1",
		parentId: "skill-1",
		nodeType: "topic",
		name: "REST Pagination",
		slug: "rest-pagination",
	});
	const concept = makeNode({
		id: "concept-1",
		parentId: "topic-1",
		nodeType: "concept",
		name: "Cursor Pagination",
		slug: "cursor-pagination",
	});
	const mission = makeMission({
		id: "m-1",
		skillNodeId: "skill-1",
		chapterNodeId: "topic-1",
		conceptNodeId: "concept-1",
		missionType: "standard",
		title: "Cursor API",
	});

	const t0 = new Date("2026-12-20T10:00:00Z");
	const scores = [50, 60, 82, 88, 90, 40]; // Last 5: [60,82,88,90,40] -> best 3: [90,88,82] -> avg 86.67 -> 87%
	const attempts: MissionAttempt[] = scores.map((s, idx) =>
		makeAttempt({
			id: `att-${idx}`,
			missionId: "m-1",
			attemptNumber: idx + 1,
			status: "evaluated",
			score: s.toFixed(2),
			passed: s >= 70,
			isIndependent: true,
			isScoringEligible: true,
			submittedAt: new Date(t0.getTime() + idx * 86_400_000),
		}),
	);
	// Assisted attempt with score 10 must be excluded
	attempts.push(
		makeAttempt({
			id: "att-assisted",
			missionId: "m-1",
			attemptNumber: 7,
			status: "evaluated",
			score: "10.00",
			passed: false,
			isIndependent: false,
			isScoringEligible: false,
			usedHint: true,
			submittedAt: new Date(t0.getTime() + 7 * 86_400_000),
		}),
	);

	const metrics = computeTopicProgressMetrics({
		trackNodes: [skill, topic, concept],
		approvedMissions: [mission],
		attempts,
		reviewItems: [],
		diagnosticReport: null,
		scoreLedgerEntries: [],
		skillFreshnessBySkillId: new Map([["skill-1", "fresh"]]),
		masteryBestOfLast: { best: 3, last: 5 },
		todayDhaka: TODAY,
	});

	const t1 = metrics.get("topic-1");
	assert.ok(t1);
	assert.equal(t1.status, "mastered");
	assert.equal(t1.masteryPercent, 87);
	assert.equal(t1.actionType, "practice");
	assert.equal(
		t1.lastPracticedAt,
		new Date(t0.getTime() + 5 * 86_400_000).toISOString(),
	);
});

test("Task 1.1 (4): upcoming review scheduled for today promotes in memory to due and forces review actionType", () => {
	const skill = makeNode({
		id: "skill-1",
		nodeType: "skill",
		name: "Security",
		slug: "security",
	});
	const topic = makeNode({
		id: "topic-1",
		parentId: "skill-1",
		nodeType: "topic",
		name: "JWT Validation",
		slug: "jwt-validation",
	});
	const concept = makeNode({
		id: "concept-1",
		parentId: "topic-1",
		nodeType: "concept",
		name: "Token Rotation",
		slug: "token-rotation",
	});
	const stdMission = makeMission({
		id: "m-std",
		skillNodeId: "skill-1",
		chapterNodeId: "topic-1",
		missionType: "standard",
		title: "JWT Practice",
	});
	const revMission = makeMission({
		id: "m-rev",
		skillNodeId: "skill-1",
		chapterNodeId: "topic-1",
		conceptNodeId: "concept-1",
		missionType: "review",
		title: "Refresh Rotation Review",
		estimatedMinutes: 8,
	});

	const metrics = computeTopicProgressMetrics({
		trackNodes: [skill, topic, concept],
		approvedMissions: [stdMission, revMission],
		attempts: [
			makeAttempt({
				id: "att-1",
				missionId: "m-std",
				status: "evaluated",
				score: "75.00",
				passed: true,
			}),
		],
		reviewItems: [
			makeReviewItem({
				id: "rev-1",
				skillNodeId: "skill-1",
				chapterNodeId: "topic-1",
				conceptNodeId: "concept-1",
				missionId: "m-rev",
				status: "upcoming",
				scheduledFor: TODAY,
				priority: 85,
				reason: "Review token reuse detection",
			}),
		],
		diagnosticReport: null,
		scoreLedgerEntries: [],
		skillFreshnessBySkillId: new Map([["skill-1", "fresh"]]),
		todayDhaka: TODAY,
	});

	const t1 = metrics.get("topic-1");
	assert.ok(t1);
	assert.equal(t1.status, "proficient");
	assert.equal(t1.actionType, "review");
	assert.equal(t1.dueReviewsCount, 1);
	assert.equal(t1.missionId, "m-rev");
	assert.equal(t1.reviewItemId, "rev-1");
	assert.equal(t1.estimatedMinutes, 8);
	assert.deepEqual(t1.weakConceptNames, ["Token Rotation"]);
});

test("Task 1.1 (5): selectRecommendedNextAction prioritizes deterministically across all 6 tiers and computes summary counts", () => {
	const baseChapter = (
		id: string,
		name: string,
		status: SkillMapNodeEnrichedView["status"],
		actionType: "review" | "practice" | "explore",
		extras?: Partial<SkillMapNodeEnrichedView["chapters"][number]>,
	): SkillMapNodeEnrichedView["chapters"][number] => ({
		chapterNodeId: id,
		name,
		slug: id,
		isCheckpointRequired: false,
		checkpointPassed: false,
		conceptCount: 2,
		completedMissions: 0,
		totalMissions: 1,
		status,
		masteryPercent: status === "not_assessed" ? null : 50,
		lastPracticedAt: null,
		actionType,
		missionId: `mission-${id}`,
		reviewItemId: null,
		estimatedMinutes: 10,
		dueReviewsCount: 0,
		weakConceptNames: [],
		requiresGeneration: false,
		...extras,
	});

	// Tier 1: Due targeted review wins over decayed / weak / developing / unassessed
	const withDueReview = [
		makeEnrichedSkill({
			skillNodeId: "s-decayed",
			name: "Decayed Skill",
			status: "developing",
			isMustHave: true,
			masteryScore: 55,
			masteryPercent: 55,
			freshnessStatus: "decayed",
			effectiveFreshnessStatus: "decayed",
			chapters: [
				baseChapter("t-decayed", "Decayed Topic", "developing", "review"),
			],
		}),
		makeEnrichedSkill({
			skillNodeId: "s-rev",
			name: "Review Skill",
			status: "needs_improvement",
			isMustHave: true,
			masteryScore: 30,
			masteryPercent: 30,
			dueReviewsCount: 1,
			chapters: [
				baseChapter("t-rev", "Review Topic", "needs_improvement", "review", {
					dueReviewsCount: 1,
					reviewItemId: "rev-item-1",
					weakConceptNames: ["SQL Indexes"],
				}),
			],
		}),
	];

	const summary = computeSkillProgressSummary(withDueReview);
	assert.equal(summary.totalSkillsCount, 2);
	assert.equal(summary.assessedSkillsCount, 2);
	assert.equal(summary.needsImprovementCount, 1);
	assert.equal(summary.developingCount, 1);
	assert.equal(summary.dueReviewsCount, 1);
	assert.equal(summary.decayedSkillsCount, 1);

	const rec1 = selectRecommendedNextAction({
		skills: withDueReview,
		diagnosticPrioritySkillIds: new Set(),
		dueReviewPriorityByTopicId: new Map([["t-rev", 92]]),
	});
	assert.ok(rec1);
	assert.equal(rec1.reasonSource, "targeted_review");
	assert.equal(rec1.topicNodeId, "t-rev");
	assert.equal(rec1.ctaLabel, "Start review");
	assert.equal(rec1.reviewItemId, "rev-item-1");

	// Tier 2: Decayed must-have skill wins when no due review
	const decayedOnly = [
		makeEnrichedSkill({
			skillNodeId: "s-weak",
			name: "Weak Skill",
			status: "needs_improvement",
			masteryScore: 25,
			masteryPercent: 25,
			chapters: [
				baseChapter("t-weak", "Weak Topic", "needs_improvement", "review"),
			],
		}),
		makeEnrichedSkill({
			skillNodeId: "s-decayed",
			name: "Decayed Must-Have",
			status: "proficient",
			isMustHave: true,
			masteryScore: 70,
			masteryPercent: 70,
			freshnessStatus: "decayed",
			effectiveFreshnessStatus: "decayed",
			chapters: [
				baseChapter("t-decayed", "Decayed Topic", "proficient", "review"),
			],
		}),
	];
	const rec2 = selectRecommendedNextAction({
		skills: decayedOnly,
		diagnosticPrioritySkillIds: new Set(),
		dueReviewPriorityByTopicId: new Map(),
	});
	assert.equal(rec2?.reasonSource, "freshness_decay");
	assert.equal(rec2?.topicNodeId, "t-decayed");
	assert.equal(rec2?.ctaLabel, "Start review");

	// Tier 3: Diagnostic priority on needs_improvement topic
	const diagWeak = [
		makeEnrichedSkill({
			skillNodeId: "s-diag",
			name: "Diagnostics Priority Skill",
			status: "needs_improvement",
			masteryScore: 32,
			masteryPercent: 32,
			chapters: [
				baseChapter(
					"t-diag",
					"Weak Diag Topic",
					"needs_improvement",
					"review",
					{
						masteryPercent: 32,
					},
				),
			],
		}),
	];
	const rec3 = selectRecommendedNextAction({
		skills: diagWeak,
		diagnosticPrioritySkillIds: new Set(["s-diag"]),
		dueReviewPriorityByTopicId: new Map(),
	});
	assert.equal(rec3?.reasonSource, "diagnostic_priority");
	assert.equal(rec3?.ctaLabel, "Start review");

	// Tier 4: Developing topic -> practice
	const developingOnly = [
		makeEnrichedSkill({
			skillNodeId: "s-dev",
			name: "Dev Skill",
			status: "developing",
			masteryScore: 48,
			masteryPercent: 48,
			chapters: [
				baseChapter("t-dev", "Dev Topic", "developing", "practice", {
					masteryPercent: 48,
				}),
			],
		}),
	];
	const rec4 = selectRecommendedNextAction({
		skills: developingOnly,
		diagnosticPrioritySkillIds: new Set(),
		dueReviewPriorityByTopicId: new Map(),
	});
	assert.equal(rec4?.reasonSource, "weak_skill");
	assert.equal(rec4?.actionType, "practice");
	assert.equal(rec4?.ctaLabel, "Start practice");

	// Tier 5: Unassessed topic -> explore
	const unassessedOnly = [
		makeEnrichedSkill({
			skillNodeId: "s-new",
			name: "New Skill",
			status: "not_assessed",
			chapters: [baseChapter("t-new", "New Topic", "not_assessed", "explore")],
		}),
	];
	const rec5 = selectRecommendedNextAction({
		skills: unassessedOnly,
		diagnosticPrioritySkillIds: new Set(),
		dueReviewPriorityByTopicId: new Map(),
	});
	assert.equal(rec5?.reasonSource, "next_unassessed");
	assert.equal(rec5?.actionType, "explore");
	assert.equal(rec5?.ctaLabel, "Explore topic");

	// Tier 6: Mastered/proficient reinforcement
	const proficientOnly = [
		makeEnrichedSkill({
			skillNodeId: "s-pro",
			name: "Pro Skill",
			status: "proficient",
			masteryScore: 76,
			masteryPercent: 76,
			chapters: [
				baseChapter("t-pro", "Pro Topic", "proficient", "practice", {
					masteryPercent: 76,
				}),
			],
		}),
	];
	const rec6 = selectRecommendedNextAction({
		skills: proficientOnly,
		diagnosticPrioritySkillIds: new Set(),
		dueReviewPriorityByTopicId: new Map(),
	});
	assert.equal(rec6?.reasonSource, "reinforcement");
	assert.equal(rec6?.actionType, "practice");
	assert.equal(rec6?.ctaLabel, "Start practice");

	// Empty track returns null
	assert.equal(
		selectRecommendedNextAction({
			skills: [],
			diagnosticPrioritySkillIds: new Set(),
			dueReviewPriorityByTopicId: new Map(),
		}),
		null,
	);
});
