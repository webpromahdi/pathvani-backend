import "./helpers/test-env.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import zlib from "node:zlib";
import type {
	RoleKnowledgePack,
	SkillNode,
} from "../db/schema/career-track.js";
import type {
	DiagnosticQuestionFeedbackJson,
	DiagnosticReport,
} from "../db/schema/diagnose.js";
import type {
	QuestChallengeJson,
	QuestMission,
} from "../db/schema/quest-mission.js";
import { closeRedis } from "../lib/redis.js";
import {
	cacheExtractedCvText,
	clearMemoryCvTextCache,
	computeCvTextDigest,
	DefaultCvTextExtractor,
	deleteCachedCvText,
	extractRedactedCvText,
	getCachedCvText,
} from "../lib/storage/cv-text-extractor.js";
import { SandboxStorageAdapter } from "../lib/storage/sandbox-storage.adapter.js";
import { PROMPT_REGISTRY } from "../modules/ai-gateway/prompts/registry.js";
import type { RetrievedPackContext } from "../modules/ai-gateway/rag.service.js";
import {
	findMissingEvaluatedQuestionNumbers,
	matchQuestionEvaluationsToAnsweredQuestions,
} from "../modules/diagnose/diagnose-analysis.service.js";
import {
	assertDiagnosticMissionIntegrity,
	type DiagnosticAssessmentAreaView,
	mapDiagnosticChallenges,
	validateDiagnosticMissionIntegrity,
} from "../modules/diagnose/diagnose-config.service.js";
import {
	buildDiagnosticCvComparison,
	enrichCvComparisonWithCachedText,
	ensureCvComparisonOverview,
	resolveLegacyDiagnosticCvComparison,
} from "../modules/diagnose/diagnose-cv-comparison.service.js";
import { extractGroundedCvDetails } from "../modules/diagnose/diagnose-cv-extractor.service.js";
import {
	buildDiagnosticCvOverviewDeterministic,
	type CvOverviewTrackContext,
	mergeAiCvOverviewWithGuardrails,
} from "../modules/diagnose/diagnose-cv-overview.service.js";
import {
	sanitizeDiagnosticFindings,
	sanitizeQuestionFeedbackNotes,
} from "../modules/diagnose/diagnose-feedback.helper.js";
import {
	rankDiagnosticPriorities,
	resolveDiagnosticPrioritiesView,
	resolveDiagnosticPriorityEmptyReason,
} from "../modules/diagnose/diagnose-priorities.service.js";
import {
	buildDiagnosticSkillMapNodes,
	enrichDiagnosticSkillMapNodes,
} from "../modules/diagnose/diagnose-skill-map.service.js";
import { buildDiagnosticSummaryFromReport } from "../modules/enrollment/diagnostic-summary.helper.js";
import { AppError } from "../utils/app-error.js";

const NOW = new Date("2026-12-22T12:00:00.000Z");

const SKILL_IDS = [
	"10000000-0000-4000-8000-000000000001",
	"10000000-0000-4000-8000-000000000002",
	"10000000-0000-4000-8000-000000000003",
	"10000000-0000-4000-8000-000000000004",
	"10000000-0000-4000-8000-000000000005",
	"10000000-0000-4000-8000-000000000006",
	"10000000-0000-4000-8000-000000000007",
	"10000000-0000-4000-8000-000000000008",
] as const;

function makeRootSkill(
	index: number,
	overrides: Partial<SkillNode> = {},
): SkillNode {
	const id = SKILL_IDS[index] ?? `10000000-0000-4000-8000-00000000001${index}`;
	const slug = `area-${index + 1}`;
	return {
		id,
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		parentId: null,
		nodeType: "skill",
		slug,
		name: `Skill Area ${index + 1}`,
		description: `Core competency for Skill Area ${index + 1}`,
		icon: "code",
		assessmentAreaKey: slug,
		sortOrder: index + 1,
		isMustHave: index < 4 || index === 6,
		isCheckpointRequired: false,
		weight: "12.50",
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

function makeAssessmentAreas(count: number): DiagnosticAssessmentAreaView[] {
	return Array.from({ length: count }, (_, idx) => ({
		id: `area-${idx + 1}`,
		skillNodeId: SKILL_IDS[idx] ?? null,
		title: `Skill Area ${idx + 1}`,
		description: `Coverage for Skill Area ${idx + 1}`,
		icon: "code",
	}));
}

function makeChallenge(
	questionNumber: number,
	skillIndex: number,
	areaId: string,
	overrides: Partial<QuestChallengeJson> = {},
): QuestChallengeJson {
	return {
		id: `q-${questionNumber}`,
		challengeType: "conceptual",
		skillNodeId: SKILL_IDS[skillIndex],
		areaId,
		topic: `Topic ${questionNumber}`,
		format: "short_explanation",
		prompt: `Explain core engineering trade-offs for Topic ${questionNumber}.`,
		responseSpec: {
			type: "text",
			placeholder: "Write your answer here...",
			minWords: 20,
			maxLength: 2000,
		},
		referenceAnswer: `A strong answer explains core principles and edge cases for Topic ${questionNumber}.`,
		requiredConcepts: [
			`principle-${questionNumber}`,
			`tradeoff-${questionNumber}`,
		],
		commonMisconceptions: [`Skipping checks in Topic ${questionNumber}`],
		followUpQuestions: [],
		maxPoints: 12,
		...overrides,
	};
}

function makeMission(
	challenges: QuestChallengeJson[],
	assessmentAreas: DiagnosticAssessmentAreaView[],
): QuestMission {
	return {
		id: "m1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		packId: "p1000000-0000-4000-8000-000000000001",
		skillNodeId: null,
		chapterNodeId: null,
		conceptNodeId: null,
		prerequisiteChapterNodeId: null,
		batchId: null,
		missionType: "diagnostic",
		difficulty: "intermediate",
		title: "Test Career Track Skill Test",
		questDate: null,
		sortOrder: 0,
		estimatedMinutes: 25,
		passThreshold: 70,
		restrictsAssistanceDuringAttempt: false,
		contentVersion: "2.0.0",
		packVersion: "1.0.0",
		scoringGuideRef: "rkp:test-track:v1.0.0",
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
		maxXp: 0,
		generationMetadata: {
			retrievedChunkRefs: [],
			validationIssues: [],
			repairAttempts: 0,
		},
		content: {
			missionBrief: "Baseline diagnostic assessment for test track.",
			estimatedMinutes: 25,
			timeLimitMinutes: null,
			instructions: ["Work on your own."],
			questionFormats: ["short_explanation"],
			assessmentAreas: assessmentAreas.map((area) => ({
				id: area.id,
				title: area.title,
				description: area.description,
				icon: area.icon,
				...(area.skillNodeId ? { skillNodeId: area.skillNodeId } : {}),
			})),
			challenges,
			scoringGuideRef: "rkp:test-track:v1.0.0",
			technicalVersion: "2026.2",
		},
		createdAt: NOW,
		updatedAt: NOW,
	};
}

function makePack(rootSkills: SkillNode[]): RoleKnowledgePack {
	const skillWeights: Record<string, number> = {};
	const mustHaveSkillIds: string[] = [];
	for (const skill of rootSkills) {
		skillWeights[skill.id] = Number(skill.weight);
		if (skill.isMustHave) {
			mustHaveSkillIds.push(skill.id);
		}
	}
	return {
		id: "p1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		version: "1.0.0",
		status: "approved",
		ragIndexRef: "rkp:test-track:v1.0.0",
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
		skillWeights,
		mustHaveSkillIds,
		provenance: [],
		approvedBy: null,
		publishedAt: NOW,
		createdAt: NOW,
		updatedAt: NOW,
	};
}

function makeFeedback(
	questionNumber: number,
	skillIndex: number,
	status: "assessed" | "unassessed",
	score: number | null,
	overrides: Partial<DiagnosticQuestionFeedbackJson> = {},
): DiagnosticQuestionFeedbackJson {
	return {
		questionNumber,
		questionId: `q-${questionNumber}`,
		topic: `Topic ${questionNumber}`,
		skillNodeId: SKILL_IDS[skillIndex] ?? null,
		areaId: `area-${skillIndex + 1}`,
		status,
		score,
		correctlyExplained: status === "assessed" ? ["core concept"] : [],
		missingOrIncorrect: [],
		strengthNote:
			status === "assessed"
				? "Clear explanation."
				: "No response submitted, so this question was not assessed.",
		improvementNote: null,
		communicationNote: status === "assessed" ? "Concise structure." : null,
		referenceExplanation:
			status === "assessed" ? "Reference explanation." : null,
		...overrides,
	};
}

function makePersistedReport(
	overrides: Partial<DiagnosticReport> = {},
): DiagnosticReport {
	return {
		id: "r1000000-0000-4000-8000-000000000001",
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		attemptId: "a1000000-0000-4000-8000-000000000001",
		packId: "p1000000-0000-4000-8000-000000000001",
		packVersion: "1.0.0",
		scoringGuideRef: "rkp:test-track:v1.0.0",
		promptVersion: "2.0.0",
		analysisStatus: "completed",
		analysisStage: "completed",
		analysisAttempts: 1,
		lastErrorCode: null,
		lastErrorMessage: null,
		generatorMode: "live_ai",
		aiProvider: "google-genai",
		aiModel: "gemini-3.5-flash-lite",
		answeredCount: 6,
		totalQuestions: 8,
		skippedQuestionNumbers: [7, 8],
		overallScore: "85.00",
		summary: "Strong baseline across assessed areas.",
		findings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "Skill Area 1",
				detail: "Clear reasoning across answered questions.",
				questionNumbers: [1, 2, 3, 4, 5, 6],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "No major gaps identified",
				detail: "All assessed answers met baseline proficiency.",
				questionNumbers: [],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "No major missing concepts",
				detail: "Core required concepts were covered in submitted answers.",
				questionNumbers: [],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "Clear explanations",
				detail: "Written answers were concise and structured.",
				questionNumbers: [1, 2, 3, 4, 5, 6],
			},
		},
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

// ============================================================================
// Scenario A: 6/8 answers, all assessed areas sufficiently proficient,
// 2 unassessed questions
// ============================================================================
test("Scenario A: 6/8 proficient answers with 2 unassessed questions yields empty priorities, no_priority_gaps, and no false zero-answer copy", () => {
	const rootSkills = Array.from({ length: 8 }, (_, idx) => makeRootSkill(idx));
	const areas = makeAssessmentAreas(8);
	const pack = makePack(rootSkills);
	const challenges = Array.from({ length: 8 }, (_, idx) =>
		makeChallenge(idx + 1, idx, `area-${idx + 1}`),
	);
	const mission = makeMission(challenges, areas);
	const challengeMappings = mapDiagnosticChallenges({
		mission,
		rootSkills,
		assessmentAreas: areas,
	});

	const questionFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 100),
		makeFeedback(2, 1, "assessed", 66.67),
		makeFeedback(3, 2, "assessed", 100),
		makeFeedback(4, 3, "assessed", 80),
		makeFeedback(5, 4, "assessed", 75),
		makeFeedback(6, 5, "assessed", 90),
		makeFeedback(7, 6, "unassessed", null),
		makeFeedback(8, 7, "unassessed", null),
	];

	const answeredIds = new Set(["q-1", "q-2", "q-3", "q-4", "q-5", "q-6"]);
	const skillMapNodes = buildDiagnosticSkillMapNodes({
		assessmentAreas: areas,
		challengeMappings,
		answeredQuestionIds: answeredIds,
		questionFeedback,
	});
	const unassessedAreas = skillMapNodes
		.filter((node) => node.answeredQuestionNumbers.length === 0)
		.map((node) => ({
			areaId: node.areaId,
			areaTitle: node.title,
			skillNodeId: node.skillNodeId,
			questionNumbers: node.unassessedQuestionNumbers,
		}));

	// Even if AI artificially suggests a priority for a proficient skill, ranker must reject it
	const ranked = rankDiagnosticPriorities({
		answeredCount: 6,
		totalQuestions: 8,
		questionFeedback,
		findings: null,
		skillMapNodes,
		unassessedAreas,
		activePack: pack,
		rootSkills,
		aiSuggestedPriorities: [
			{
				skillNodeId: SKILL_IDS[1],
				areaId: "area-2",
				title: "Artificially suggested proficient area",
				whatToImprove: "Minor polish",
				whyItMatters: "Role relevant",
				practiceNext: "Practice more",
				questionNumbers: [2],
			},
		],
	});

	assert.deepEqual(ranked.priorities, []);
	assert.equal(ranked.emptyReason, "no_priority_gaps");
	assert.equal(
		/all questions were left unanswered|no questions were answered/i.test(
			ranked.unassessedRankingNote ?? "",
		),
		false,
	);
	assert.match(
		ranked.unassessedRankingNote ?? "",
		/Skill Area 7 was left out of this ranking because question 7 was unanswered/,
	);
	assert.match(
		ranked.unassessedRankingNote ?? "",
		/Skill Area 8 was left out of this ranking because question 8 was unanswered/,
	);

	// Verify priorities endpoint view model + metadata
	const report = makePersistedReport({
		answeredCount: 6,
		totalQuestions: 8,
		skippedQuestionNumbers: [7, 8],
		questionFeedback,
		skillMapNodes,
		unassessedAreas,
		unassessedRankingNote: ranked.unassessedRankingNote,
		priorities: ranked.priorities,
	});
	const view = resolveDiagnosticPrioritiesView({
		report,
		enrollmentId: report.enrollmentId,
		careerTrack: {
			id: report.careerTrackId,
			slug: "test-track",
			name: "Test Track",
		},
		activePack: pack,
		rootSkills,
	});

	assert.equal(view.answeredCount, 6);
	assert.equal(view.totalQuestions, 8);
	assert.deepEqual(view.priorities, []);
	assert.equal(view.emptyReason, "no_priority_gaps");
	assert.equal(
		/all questions were left unanswered|no questions were answered/i.test(
			view.unassessedRankingNote ?? "",
		),
		false,
	);

	// Verify My Career Track summary line also avoids any false zero-answer message
	const summary = buildDiagnosticSummaryFromReport({
		report,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: 6,
			totalQuestions: 8,
			retryEligible: false,
		},
		trackTitle: "QA Engineer",
	});
	assert.ok(summary);
	assert.equal(
		/no questions were answered/i.test(summary.summaryLines.priorities),
		false,
	);
});

// ============================================================================
// Scenario B: 6/8 answers with an actual weakness in question 7 or 8
// ============================================================================
test("Scenario B: 6/8 answers with weakness in question 7 or 8 never disappears from priority ranking (including legacy 6-node reports)", () => {
	const rootSkills = Array.from({ length: 8 }, (_, idx) => makeRootSkill(idx));
	const areas = makeAssessmentAreas(8);
	const pack = makePack(rootSkills);
	const challenges = Array.from({ length: 8 }, (_, idx) =>
		makeChallenge(idx + 1, idx, `area-${idx + 1}`),
	);
	const mission = makeMission(challenges, areas);
	const challengeMappings = mapDiagnosticChallenges({
		mission,
		rootSkills,
		assessmentAreas: areas,
	});

	// Q1..Q4 answered proficiently, Q5 & Q6 skipped, Q7 & Q8 answered with actual weakness in Q7 & Q8
	const questionFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 100),
		makeFeedback(2, 1, "assessed", 90),
		makeFeedback(3, 2, "assessed", 85),
		makeFeedback(4, 3, "assessed", 75),
		makeFeedback(5, 4, "unassessed", null),
		makeFeedback(6, 5, "unassessed", null),
		makeFeedback(7, 6, "assessed", 33.33, {
			topic: "ACID Transactions & Locking",
			missingOrIncorrect: [
				"row-level locking with FOR UPDATE",
				"unique constraint enforcement",
			],
			improvementNote:
				"Explain how transactions and row locks prevent duplicate writes.",
		}),
		makeFeedback(8, 7, "assessed", 0, {
			topic: "Cache Invalidation & Idempotency",
			missingOrIncorrect: ["TTL safety bound", "idempotent retry handling"],
			improvementNote:
				"Describe write invalidation and idempotent job retries.",
		}),
	];

	const answeredIds = new Set(["q-1", "q-2", "q-3", "q-4", "q-7", "q-8"]);
	const fullSkillMapNodes = buildDiagnosticSkillMapNodes({
		assessmentAreas: areas,
		challengeMappings,
		answeredQuestionIds: answeredIds,
		questionFeedback,
	});

	// All 8 configured assessment areas are preserved (no `.slice(0, 6)` drop)
	assert.equal(fullSkillMapNodes.length, 8);
	assert.deepEqual(fullSkillMapNodes[6]?.answeredQuestionNumbers, [7]);
	assert.equal(fullSkillMapNodes[6]?.estimate, 33.33);
	assert.deepEqual(fullSkillMapNodes[7]?.answeredQuestionNumbers, [8]);
	assert.equal(fullSkillMapNodes[7]?.estimate, 0);

	const unassessedAreas = fullSkillMapNodes
		.filter((node) => node.answeredQuestionNumbers.length === 0)
		.map((node) => ({
			areaId: node.areaId,
			areaTitle: node.title,
			skillNodeId: node.skillNodeId,
			questionNumbers: node.unassessedQuestionNumbers,
		}));

	// Even when skillMapNodes only contains the first 6 areas AND AI omitted Q7/Q8 priorities,
	// rankDiagnosticPriorities MUST still rank Q7 & Q8 from persisted questionFeedback.
	const rankedWithOnlySixNodes = rankDiagnosticPriorities({
		answeredCount: 6,
		totalQuestions: 8,
		questionFeedback,
		findings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "Skill Area 1",
				detail: "Strong answers on Q1-Q4.",
				questionNumbers: [1, 2, 3, 4],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "Transactions and caching",
				detail: "Strengthen Q7 and Q8.",
				questionNumbers: [7, 8],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "Locking and idempotency",
				detail: "Missing key mechanisms in Q7 and Q8.",
				questionNumbers: [7, 8],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "Be more specific",
				detail: "Use concrete failure scenarios.",
				questionNumbers: [7, 8],
			},
		},
		skillMapNodes: fullSkillMapNodes.slice(0, 6),
		unassessedAreas,
		activePack: pack,
		rootSkills,
		aiSuggestedPriorities: [],
	});

	assert.equal(rankedWithOnlySixNodes.emptyReason, "none");
	assert.equal(rankedWithOnlySixNodes.priorities.length, 2);
	const rankedAreaIds = rankedWithOnlySixNodes.priorities.map((p) => p.areaId);
	assert.equal(rankedAreaIds.includes("area-7"), true);
	assert.equal(rankedAreaIds.includes("area-8"), true);
	// Q7 (must-have) and Q8 (score 0) carry their real question numbers and missing concepts
	const q7Priority = rankedWithOnlySixNodes.priorities.find(
		(p) => p.areaId === "area-7",
	);
	const q8Priority = rankedWithOnlySixNodes.priorities.find(
		(p) => p.areaId === "area-8",
	);
	assert.deepEqual(q7Priority?.questionNumbers, [7]);
	assert.equal(q7Priority?.isMustHave, true);
	assert.match(q7Priority?.whatToImprove ?? "", /row-level locking/);
	assert.deepEqual(q8Priority?.questionNumbers, [8]);
	assert.match(q8Priority?.whatToImprove ?? "", /TTL safety bound/);

	// Verify old persisted report recovery without needing a new diagnostic attempt:
	// Suppose an old report stored `priorities: []` and truncated `skillMapNodes` to 6.
	const legacyBrokenReport = makePersistedReport({
		answeredCount: 6,
		totalQuestions: 8,
		skippedQuestionNumbers: [5, 6],
		questionFeedback,
		skillMapNodes: fullSkillMapNodes.slice(0, 6),
		unassessedAreas,
		priorities: [],
	});
	const recoveredView = resolveDiagnosticPrioritiesView({
		report: legacyBrokenReport,
		enrollmentId: legacyBrokenReport.enrollmentId,
		careerTrack: {
			id: legacyBrokenReport.careerTrackId,
			slug: "test-track",
			name: "Test Track",
		},
		activePack: pack,
		rootSkills,
	});
	assert.equal(recoveredView.answeredCount, 6);
	assert.equal(recoveredView.totalQuestions, 8);
	assert.equal(recoveredView.emptyReason, "none");
	assert.equal(recoveredView.priorities.length, 2);
	assert.equal(
		recoveredView.priorities.some((p) => p.questionNumbers.includes(7)),
		true,
	);
	assert.equal(
		recoveredView.priorities.some((p) => p.questionNumbers.includes(8)),
		true,
	);
});

// ============================================================================
// Scenario C: Zero answered questions
// ============================================================================
test("Scenario C: Zero answered questions returns empty priorities and emptyReason=no_answers", () => {
	const rootSkills = Array.from({ length: 6 }, (_, idx) => makeRootSkill(idx));
	const pack = makePack(rootSkills);
	const questionFeedback = Array.from({ length: 8 }, (_, idx) =>
		makeFeedback(idx + 1, idx % 6, "unassessed", null),
	);

	const ranked = rankDiagnosticPriorities({
		answeredCount: 0,
		totalQuestions: 8,
		questionFeedback,
		findings: null,
		skillMapNodes: [],
		unassessedAreas: [],
		activePack: pack,
		rootSkills,
		aiSuggestedPriorities: [],
	});

	assert.deepEqual(ranked.priorities, []);
	assert.equal(ranked.emptyReason, "no_answers");
	assert.match(ranked.unassessedRankingNote ?? "", /all questions/i);

	const report = makePersistedReport({
		answeredCount: 0,
		totalQuestions: 8,
		skippedQuestionNumbers: [1, 2, 3, 4, 5, 6, 7, 8],
		overallScore: null,
		questionFeedback,
		priorities: [],
		unassessedRankingNote: ranked.unassessedRankingNote,
	});
	const view = resolveDiagnosticPrioritiesView({
		report,
		enrollmentId: report.enrollmentId,
		careerTrack: {
			id: report.careerTrackId,
			slug: "test-track",
			name: "Test Track",
		},
		activePack: pack,
		rootSkills,
	});

	assert.equal(view.answeredCount, 0);
	assert.equal(view.totalQuestions, 8);
	assert.deepEqual(view.priorities, []);
	assert.equal(view.emptyReason, "no_answers");
});

// ============================================================================
// Scenario D: Unassessed questions must never become zero-score weakness entries
// ============================================================================
test("Scenario D: Unassessed questions remain not_assessed with null estimate and never enter priorities as zero-score weaknesses", () => {
	const rootSkills = Array.from({ length: 6 }, (_, idx) => makeRootSkill(idx));
	const areas = makeAssessmentAreas(6);
	const pack = makePack(rootSkills);
	// 8 questions distributed across 6 configured assessment areas (preserves 6-area model)
	const challenges = [
		makeChallenge(1, 0, "area-1"),
		makeChallenge(2, 1, "area-2"),
		makeChallenge(3, 2, "area-3"),
		makeChallenge(4, 3, "area-4"),
		makeChallenge(5, 4, "area-5"),
		makeChallenge(6, 5, "area-6"),
		makeChallenge(7, 0, "area-1"),
		makeChallenge(8, 3, "area-4"),
	];
	const mission = makeMission(challenges, areas);
	const challengeMappings = mapDiagnosticChallenges({
		mission,
		rootSkills,
		assessmentAreas: areas,
	});

	// Q1, Q2, Q3, Q4 answered; Q5, Q6, Q7, Q8 unassessed (areas 5 and 6 completely unassessed)
	const questionFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 80),
		makeFeedback(2, 1, "assessed", 40, {
			missingOrIncorrect: ["closure retention"],
			improvementNote: "Explain lexical scope retention.",
		}),
		makeFeedback(3, 2, "assessed", 90),
		makeFeedback(4, 3, "assessed", 85),
		makeFeedback(5, 4, "unassessed", null),
		makeFeedback(6, 5, "unassessed", null),
		makeFeedback(7, 0, "unassessed", null),
		makeFeedback(8, 3, "unassessed", null),
	];
	const answeredIds = new Set(["q-1", "q-2", "q-3", "q-4"]);
	const skillMapNodes = buildDiagnosticSkillMapNodes({
		assessmentAreas: areas,
		challengeMappings,
		answeredQuestionIds: answeredIds,
		questionFeedback,
	});

	// Configured 6-area model is preserved without arbitrary expansion
	assert.equal(skillMapNodes.length, 6);
	// Area 1 has Q1 assessed (80) and Q7 unassessed -> estimate is 80 (not diluted by Q7 as 0!)
	assert.deepEqual(skillMapNodes[0]?.questionNumbers, [1, 7]);
	assert.deepEqual(skillMapNodes[0]?.answeredQuestionNumbers, [1]);
	assert.deepEqual(skillMapNodes[0]?.unassessedQuestionNumbers, [7]);
	assert.equal(skillMapNodes[0]?.estimate, 80);
	assert.equal(skillMapNodes[0]?.proficiency, "proficient");

	// Area 5 & Area 6 are completely unassessed -> estimate is null (NEVER 0) & status not_assessed
	assert.equal(skillMapNodes[4]?.estimate, null);
	assert.equal(skillMapNodes[4]?.proficiency, "not_assessed");
	assert.equal(skillMapNodes[5]?.estimate, null);
	assert.equal(skillMapNodes[5]?.proficiency, "not_assessed");

	const unassessedAreas = skillMapNodes
		.filter((node) => node.answeredQuestionNumbers.length === 0)
		.map((node) => ({
			areaId: node.areaId,
			areaTitle: node.title,
			skillNodeId: node.skillNodeId,
			questionNumbers: node.unassessedQuestionNumbers,
		}));

	// Even if AI hallucinates priorities for unassessed areas 5 & 6, they must be strictly excluded
	const ranked = rankDiagnosticPriorities({
		answeredCount: 4,
		totalQuestions: 8,
		questionFeedback,
		findings: null,
		skillMapNodes,
		unassessedAreas,
		activePack: pack,
		rootSkills,
		aiSuggestedPriorities: [
			{
				skillNodeId: SKILL_IDS[4],
				areaId: "area-5",
				title: "Hallucinated unassessed weakness 5",
				whatToImprove: "Unassessed",
				whyItMatters: "Should not appear",
				practiceNext: "Should not appear",
				questionNumbers: [5],
			},
			{
				skillNodeId: SKILL_IDS[5],
				areaId: "area-6",
				title: "Hallucinated unassessed weakness 6",
				whatToImprove: "Unassessed",
				whyItMatters: "Should not appear",
				practiceNext: "Should not appear",
				questionNumbers: [6],
			},
		],
	});

	assert.equal(ranked.emptyReason, "none");
	assert.equal(ranked.priorities.length, 1);
	assert.equal(ranked.priorities[0]?.areaId, "area-2");
	assert.deepEqual(ranked.priorities[0]?.questionNumbers, [2]);
	assert.equal(
		ranked.priorities.some(
			(p) => p.areaId === "area-5" || p.areaId === "area-6",
		),
		false,
	);
});

// ============================================================================
// Scenario E: Incomplete or invalid question-to-skill / area mappings
// must not silently discard assessment evidence
// ============================================================================
test("Scenario E: Serve-time integrity validator rejects invalid skill/area mappings and structural errors before silent evidence loss", () => {
	const rootSkills = Array.from({ length: 6 }, (_, idx) => makeRootSkill(idx));
	const areas = makeAssessmentAreas(6);

	// 1) Valid mission across 6 configured areas passes cleanly
	const validChallenges = [
		makeChallenge(1, 0, "area-1"),
		makeChallenge(2, 1, "area-2"),
		makeChallenge(3, 2, "area-3"),
		makeChallenge(4, 3, "area-4"),
		makeChallenge(5, 4, "area-5"),
		makeChallenge(6, 5, "area-6"),
		makeChallenge(7, 0, "area-1"),
		makeChallenge(8, 3, "area-4"),
	];
	const validMission = makeMission(validChallenges, areas);
	const validCheck = validateDiagnosticMissionIntegrity({
		mission: validMission,
		rootSkills,
		assessmentAreas: areas,
	});
	assert.equal(validCheck.valid, true);
	assert.deepEqual(validCheck.issues, []);

	// 2) Challenge with unknown/foreign skillNodeId must be rejected (never silently dropped)
	const invalidSkillChallenges = [
		...validChallenges.slice(0, 7),
		makeChallenge(8, 3, "area-4", {
			skillNodeId: "99999999-9999-4000-8000-000000000099",
		}),
	];
	const invalidSkillMission = makeMission(invalidSkillChallenges, areas);
	assert.throws(
		() =>
			assertDiagnosticMissionIntegrity({
				mission: invalidSkillMission,
				rootSkills,
				assessmentAreas: areas,
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "DIAGNOSTIC_CONTENT_INVALID" &&
			Boolean(
				err.details?.some(
					(detail) => detail.path === "challenges[7].skillNodeId",
				),
			),
	);

	// 3) Challenge with areaId outside configured assessmentAreas must be rejected
	const invalidAreaChallenges = [
		...validChallenges.slice(0, 6),
		makeChallenge(7, 0, "unconfigured-orphan-area"),
		validChallenges[7] as QuestChallengeJson,
	];
	const invalidAreaMission = makeMission(invalidAreaChallenges, areas);
	const invalidAreaCheck = validateDiagnosticMissionIntegrity({
		mission: invalidAreaMission,
		rootSkills,
		assessmentAreas: areas,
	});
	assert.equal(invalidAreaCheck.valid, false);
	assert.equal(
		invalidAreaCheck.issues.some(
			(issue) => issue.path === "challenges[6].areaId",
		),
		true,
	);

	// 4) Duplicate challenge IDs or MCQ with < 2 options must be rejected
	const brokenStructChallenges = [
		makeChallenge(1, 0, "area-1", { id: "dup-id" }),
		makeChallenge(2, 1, "area-2", {
			id: "dup-id",
			challengeType: "mcq",
			format: "multiple_choice",
			options: ["Only one option"],
			responseSpec: { type: "single_choice" },
		}),
	];
	const brokenStructMission = makeMission(brokenStructChallenges, areas);
	const brokenStructCheck = validateDiagnosticMissionIntegrity({
		mission: brokenStructMission,
		rootSkills,
		assessmentAreas: areas,
	});
	assert.equal(brokenStructCheck.valid, false);
	assert.equal(
		brokenStructCheck.issues.some((issue) => issue.path === "challenges[1].id"),
		true,
	);
	assert.equal(
		brokenStructCheck.issues.some(
			(issue) => issue.path === "challenges[1].options",
		),
		true,
	);
});

// ============================================================================
// Additional integrity checks: no_rankable_evidence & sandbox priority ordering
// ============================================================================
test("resolveDiagnosticPriorityEmptyReason returns no_rankable_evidence (never no_priority_gaps) when persisted evidence is missing, incomplete, or unmappable", () => {
	// 1) Old report with answeredCount=6, priorities=[], and empty questionFeedback/skillMapNodes
	assert.equal(
		resolveDiagnosticPriorityEmptyReason({
			answeredCount: 6,
			priorities: [],
			questionFeedback: [],
			skillAssessments: [],
			skillMapNodes: [],
		}),
		"no_rankable_evidence",
	);

	// 2) Only 4 of 6 answered questions have persisted evaluation scores
	assert.equal(
		resolveDiagnosticPriorityEmptyReason({
			answeredCount: 6,
			priorities: [],
			questionFeedback: [
				makeFeedback(1, 0, "assessed", 90),
				makeFeedback(2, 1, "assessed", 85),
				makeFeedback(3, 2, "assessed", 80),
				makeFeedback(4, 3, "assessed", 95),
			],
		}),
		"no_rankable_evidence",
	);

	// 3) Weak assessed question with null skillNodeId (cannot produce UUID-keyed priority)
	assert.equal(
		resolveDiagnosticPriorityEmptyReason({
			answeredCount: 1,
			priorities: [],
			questionFeedback: [
				makeFeedback(1, 0, "assessed", 33.33, {
					skillNodeId: null,
					missingOrIncorrect: ["missing concept"],
				}),
			],
		}),
		"no_rankable_evidence",
	);
});

test("sandbox diagnostic_skill_gap prioritizes weakest answers even when they occur in questions 7 and 8", () => {
	const rootSkills = Array.from({ length: 8 }, (_, idx) => makeRootSkill(idx));
	const rag: RetrievedPackContext = {
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		careerTrackName: "Backend Developer",
		careerTrackSlug: "backend-developer",
		careerTrackCategory: "Software Engineering",
		packId: "p1000000-0000-4000-8000-000000000001",
		packVersion: "1.0.0",
		ragIndexRef: "rkp:backend-developer:v1.0.0",
		scoringGuide: { levels: [], criteria: [], feedbackRequirements: [] },
		mustHaveSkillIds: [SKILL_IDS[0], SKILL_IDS[6]],
		contextText: "Scoped pack context",
		estimatedTokens: 100,
		truncated: false,
		retrievedSkillNodes: rootSkills.map((s) => ({
			id: s.id,
			parentId: null,
			name: s.name,
			nodeType: "skill",
			description: s.description,
			isMustHave: s.isMustHave,
			isCheckpointRequired: false,
			weight: s.weight,
		})),
		retrievedMissionIds: [],
		retrievedChunks: [],
	};

	// Q1..Q6 match 1 of 2 concepts (~45-55), Q7 & Q8 match 0 of 2 concepts (0-10, weakest!)
	const answeredQuestions = Array.from({ length: 8 }, (_, idx) => ({
		questionId: `q-${idx + 1}`,
		questionNumber: idx + 1,
		skillNodeId: SKILL_IDS[idx] ?? SKILL_IDS[0],
		areaId: `area-${idx + 1}`,
		topic: `Topic ${idx + 1}`,
		prompt: `Explain Topic ${idx + 1}`,
		learnerAnswer:
			idx < 6
				? `Covers alpha${idx + 1} briefly`
				: "Unrelated text with no matching terms",
		referenceAnswer: `Reference for Topic ${idx + 1}`,
		requiredConcepts: [`alpha${idx + 1}`, `beta${idx + 1}`],
		commonMisconceptions: [],
	}));

	const output = PROMPT_REGISTRY.diagnostic_skill_gap.sandboxGenerator(
		{
			careerTrackTitle: "Backend Developer",
			assessmentAreas: makeAssessmentAreas(8).map((a) => ({
				id: a.id,
				skillNodeId: a.skillNodeId,
				title: a.title,
				description: a.description,
			})),
			answeredQuestions,
			unansweredQuestions: [],
		},
		rag,
	);

	assert.equal(output.questionEvaluations.length, 8);
	// Q7 and Q8 scored lowest (0) and MUST be at the top of sandbox priorities (not sliced off!)
	const priorityQNums = output.priorities.flatMap((p) => p.questionNumbers);
	assert.equal(priorityQNums.includes(7), true);
	assert.equal(priorityQNums.includes(8), true);
	assert.deepEqual(output.cvClaimedSkills, []);
});

test("DefaultCvTextExtractor decodes FlateDecode PDF ToUnicode CMap hex TJ streams and rejects encrypted PDFs", async () => {
	const extractor = new DefaultCvTextExtractor();
	const cmapSource = [
		"beginbfchar",
		"<0001> <0054>", // T
		"<0002> <0079>", // y
		"<0003> <0070>", // p
		"<0004> <0065>", // e
		"<0005> <0053>", // S
		"<0006> <0063>", // c
		"<0007> <0072>", // r
		"<0008> <0069>", // i
		"<0009> <0074>", // t
		"<000A> <0020>", // space
		"<000B> <0052>", // R
		"<000C> <0061>", // a
		"endbfchar",
	].join("\n");
	const contentSource =
		"BT /F1 12 Tf [<0001000200030004000500060007000800030009> -180 <000B0004000C00060009>] TJ ET";

	const cmapCompressed = zlib.deflateSync(Buffer.from(cmapSource, "latin1"));
	const contentCompressed = zlib.deflateSync(
		Buffer.from(contentSource, "latin1"),
	);

	const pdfBuffer = Buffer.concat([
		Buffer.from(
			"%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
			"latin1",
		),
		cmapCompressed,
		Buffer.from(
			"\nendstream\nendobj\n2 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
			"latin1",
		),
		contentCompressed,
		Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
	]);

	const extracted = await extractor.extractText(pdfBuffer, "application/pdf");
	assert.ok(extracted);
	assert.match(extracted, /TypeScript\s+React/);

	const encryptedBuffer = Buffer.from(
		"%PDF-1.7\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF",
		"latin1",
	);
	assert.equal(
		await extractor.extractText(encryptedBuffer, "application/pdf"),
		null,
	);
});

test("buildDiagnosticCvComparison maps CV skills against Skill Test results without letting CV claims set proficiency", () => {
	const skillMapNodes = [
		{
			areaId: "javascript",
			skillNodeId: SKILL_IDS[0],
			title: "JavaScript",
			icon: "code",
			proficiency: "proficient" as const,
			estimate: 85,
			questionNumbers: [2],
			answeredQuestionNumbers: [2],
			unassessedQuestionNumbers: [],
		},
		{
			areaId: "api-development",
			skillNodeId: SKILL_IDS[1],
			title: "API development",
			icon: "globe",
			proficiency: "needs_improvement" as const,
			estimate: 33.33,
			questionNumbers: [6],
			answeredQuestionNumbers: [6],
			unassessedQuestionNumbers: [],
		},
		{
			areaId: "database-management",
			skillNodeId: SKILL_IDS[2],
			title: "Database management",
			icon: "database",
			proficiency: "not_assessed" as const,
			estimate: null,
			questionNumbers: [7],
			answeredQuestionNumbers: [],
			unassessedQuestionNumbers: [7],
		},
		{
			areaId: "version-control",
			skillNodeId: SKILL_IDS[3],
			title: "Version control and tooling",
			icon: "git-branch",
			proficiency: "not_assessed" as const,
			estimate: null,
			questionNumbers: [],
			answeredQuestionNumbers: [],
			unassessedQuestionNumbers: [],
		},
	];

	const compared = buildDiagnosticCvComparison({
		cvAsset: {
			cloudinaryPublicId: "cv/1",
			url: "https://example.com/cv.pdf",
			fileName: "resume.pdf",
			extractionStatus: "extracted",
			uploadedAt: NOW.toISOString(),
			expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
		},
		cvTextAvailable: true,
		cvUsedInAnalysis: true,
		aiClaimedSkills: [
			{
				skill: "JavaScript",
				matchedAreaId: "javascript",
				matchedSkillNodeId: SKILL_IDS[0],
			},
			{ skill: "REST APIs", matchedAreaId: null, matchedSkillNodeId: null },
			{ skill: "PostgreSQL", matchedAreaId: null, matchedSkillNodeId: null },
			{ skill: "Git", matchedAreaId: null, matchedSkillNodeId: null },
		],
		skillMapNodes,
	});

	assert.equal(compared.status, "compared");
	assert.equal(compared.cvTextExtracted, true);
	assert.equal(compared.cvUsedInAnalysis, true);
	assert.equal(compared.items.length, 4);
	assert.equal(compared.items[0]?.testResult, "proficient");
	assert.equal(compared.items[1]?.testResult, "needs_improvement");
	assert.equal(compared.items[2]?.testResult, "skipped");
	assert.equal(compared.items[3]?.testResult, "not_tested");

	const unavailable = buildDiagnosticCvComparison({
		cvAsset: {
			cloudinaryPublicId: "cv/2",
			url: "https://example.com/scan.pdf",
			fileName: "scan.pdf",
			extractionStatus: "unavailable",
			uploadedAt: NOW.toISOString(),
			expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
		},
		cvTextAvailable: false,
		cvUsedInAnalysis: false,
		aiClaimedSkills: [],
		skillMapNodes,
	});
	assert.equal(unavailable.status, "cv_text_unavailable");
	assert.equal(unavailable.cvTextExtracted, false);
	assert.equal(unavailable.cvUsedInAnalysis, false);
	assert.equal(unavailable.items.length, 0);

	const legacy = resolveLegacyDiagnosticCvComparison({ cvAsset: null });
	assert.equal(legacy.status, "legacy_unconfirmed");
	assert.equal(legacy.items.length, 0);
});

test("matchQuestionEvaluationsToAnsweredQuestions recovers Q6/Q8 on questionId drift and detects missing evaluations", () => {
	const answered = [
		{ questionId: "diag:web", questionNumber: 1 },
		{ questionId: "diag:api-development", questionNumber: 6 },
		{ questionId: "diag:auth-security", questionNumber: 8 },
	];
	// Simulate LLM returning drifted IDs "Q6" and "8" while keeping accurate questionNumber
	const aiEvals = [
		{ questionId: "diag:web", questionNumber: 1 },
		{ questionId: "Q6", questionNumber: 6 },
		{ questionId: "8", questionNumber: 8 },
	];

	const matched = matchQuestionEvaluationsToAnsweredQuestions(
		answered,
		aiEvals,
	);
	assert.equal(matched.size, 3);
	assert.equal(matched.get("diag:api-development")?.questionNumber, 6);
	assert.equal(matched.get("diag:auth-security")?.questionNumber, 8);

	const missing = findMissingEvaluatedQuestionNumbers({
		attemptResponses: {
			"q-1": { questionId: "q-1", type: "text", text: "Answered Q1" },
			"q-6": { questionId: "q-6", type: "text", text: "Answered Q6" },
			"q-8": { questionId: "q-8", type: "text", text: "Answered Q8" },
		},
		challengeIdsInOrder: [
			"q-1",
			"q-2",
			"q-3",
			"q-4",
			"q-5",
			"q-6",
			"q-7",
			"q-8",
		],
		questionFeedback: [
			{ questionId: "q-1", questionNumber: 1, status: "assessed", score: 85 },
			{
				questionId: "q-5",
				questionNumber: 5,
				status: "unassessed",
				score: null,
			},
			{
				questionId: "q-6",
				questionNumber: 6,
				status: "unassessed",
				score: null,
			},
			{
				questionId: "q-7",
				questionNumber: 7,
				status: "unassessed",
				score: null,
			},
			{
				questionId: "q-8",
				questionNumber: 8,
				status: "unassessed",
				score: null,
			},
		],
	});
	// Only Q6 and Q8 were answered without evaluation; skipped Q5 and Q7 are NOT missing evaluations
	assert.deepEqual(missing, [6, 8]);
});

test("DefaultCvTextExtractor resolves per-font ToUnicode CMaps and Tm positioning without cross-font collisions", async () => {
	const extractor = new DefaultCvTextExtractor();

	// Font F1 maps <0001..0004> -> "Java", Font F2 maps <0001..0006> -> "Python"
	// Without per-font CMap resolution, F2 would overwrite F1's <0001..0004> glyphs!
	const cmap1 = zlib.deflateSync(
		Buffer.from(
			[
				"beginbfchar",
				"<0001> <004A>", // J
				"<0002> <0061>", // a
				"<0003> <0076>", // v
				"<0004> <0053>", // S
				"<0005> <0063>", // c
				"<0006> <0072>", // r
				"<0007> <0069>", // i
				"<0008> <0070>", // p
				"<0009> <0074>", // t
				"endbfchar",
			].join("\n"),
			"latin1",
		),
	);
	const cmap2 = zlib.deflateSync(
		Buffer.from(
			[
				"beginbfchar",
				"<0001> <0050>", // P
				"<0002> <0079>", // y
				"<0003> <0074>", // t
				"<0004> <0068>", // h
				"<0005> <006F>", // o
				"<0006> <006E>", // n
				"endbfchar",
			].join("\n"),
			"latin1",
		),
	);
	const contentStream = zlib.deflateSync(
		Buffer.from(
			[
				"BT",
				"/F1 12 Tf 1 0 0 1 72 720 Tm <0001000200030002000400050006000700080009> Tj",
				"/F2 12 Tf 1 0 0 1 72 700 Tm <000100020003000400050006> Tj",
				"ET",
			].join("\n"),
			"latin1",
		),
	);

	const pdfBuffer = Buffer.concat([
		Buffer.from(
			"%PDF-1.7\n1 0 obj\n<< /Type /Page /Resources << /Font << /F1 2 0 R /F2 3 0 R >> >> >>\nendobj\n",
			"latin1",
		),
		Buffer.from(
			"2 0 obj\n<< /Type /Font /ToUnicode 4 0 R >>\nendobj\n",
			"latin1",
		),
		Buffer.from(
			"3 0 obj\n<< /Type /Font /ToUnicode 5 0 R >>\nendobj\n",
			"latin1",
		),
		Buffer.from("4 0 obj\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
		cmap1,
		Buffer.from(
			"\nendstream\nendobj\n5 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
			"latin1",
		),
		cmap2,
		Buffer.from(
			"\nendstream\nendobj\n6 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
			"latin1",
		),
		contentStream,
		Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
	]);

	const extracted = await extractor.extractText(pdfBuffer, "application/pdf");
	assert.ok(extracted);
	assert.match(extracted, /JavaScript/);
	assert.match(extracted, /Python/);
});

test("extractGroundedCvDetails and buildDiagnosticCvComparison extract accurate CV details and keep CV skills distinct from test proficiency", () => {
	const cvText = [
		"Technical Skills",
		"JavaScript, TypeScript, React.js, Next.js, Tailwind CSS",
		"Education",
		"B.Sc. in Computer Science and Engineering, Dhaka University",
		"Experience",
		"Frontend Developer Intern at Acme Labs (2025 - Present)",
		"Projects",
		"Built a real-time analytics dashboard with Next.js and Tailwind CSS",
	].join("\n");

	const details = extractGroundedCvDetails(cvText);
	assert.deepEqual(details.skills, [
		"JavaScript",
		"TypeScript",
		"React.js",
		"Next.js",
		"Tailwind CSS",
	]);
	assert.equal(details.education.length, 1);
	assert.match(details.education[0] ?? "", /Computer Science/);
	assert.equal(details.experience.length, 1);
	assert.equal(details.projects.length, 1);

	// Track is Machine Learning Engineer: none of the frontend CV skills were assessed in the test
	const mlNodes = [
		{
			areaId: "checking-predictions",
			skillNodeId: SKILL_IDS[0],
			title: "Checking predictions",
			icon: "code",
			proficiency: "developing" as const,
			estimate: 45,
			questionNumbers: [1],
			answeredQuestionNumbers: [1],
			unassessedQuestionNumbers: [],
		},
		{
			areaId: "python-programming",
			skillNodeId: SKILL_IDS[1],
			title: "Python programming",
			icon: "code",
			proficiency: "not_assessed" as const,
			estimate: null,
			questionNumbers: [2],
			answeredQuestionNumbers: [],
			unassessedQuestionNumbers: [2],
		},
	];

	const comparison = buildDiagnosticCvComparison({
		cvAsset: {
			cloudinaryPublicId: "cv/ml",
			url: "https://example.com/cv.pdf",
			fileName: "mahdi_cv.pdf",
			extractionStatus: "extracted",
			uploadedAt: NOW.toISOString(),
			expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
		},
		cvTextAvailable: true,
		cvUsedInAnalysis: true,
		cvText,
		aiClaimedSkills: [],
		skillMapNodes: mlNodes,
	});

	assert.equal(comparison.status, "compared");
	assert.equal(comparison.items.length, 5);
	assert.equal(
		comparison.items.every((item) => item.testResult === "not_tested"),
		true,
	);
	assert.equal(comparison.extractedDetails?.skills.length, 5);
	assert.equal(comparison.extractedDetails?.education.length, 1);

	// Read-time enrichment recovers details when cached CV text exists on older reports
	const enriched = enrichCvComparisonWithCachedText({
		comparison: {
			status: "legacy_unconfirmed",
			cvTextExtracted: true,
			cvUsedInAnalysis: null,
			items: [],
			note: "Legacy report",
		},
		cachedCvText: cvText,
		skillMapNodes: mlNodes,
	});
	assert.equal(enriched.status, "compared");
	assert.equal(enriched.items.length, 5);
	assert.equal(enriched.extractedDetails?.skills.length, 5);
});

// ============================================================================
// Feature 2 Step 4: Feedback Quality Guardrails Across All Scenarios & Tracks
// ============================================================================
test("Feedback Quality — Incorrect answer strips 'Prompt Responsiveness' and returns empty strengths with specific You-addressed skill gap", () => {
	const rawFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 0, {
			topic: "ML Problem Framing",
			correctlyExplained: [],
			missingOrIncorrect: [
				"target variable definition",
				"evaluation metric selection",
			],
			strengthNote: "Provided direct responses to the diagnostic prompt.",
			improvementNote:
				"You relied only on manual inspection without defining a target variable or evaluation metrics.",
			communicationNote: null,
		}),
		makeFeedback(2, 1, "unassessed", null),
		makeFeedback(3, 2, "unassessed", null),
	];

	const sanitizedFeedback = sanitizeQuestionFeedbackNotes(rawFeedback);
	assert.equal(sanitizedFeedback[0]?.strengthNote, null);
	assert.deepEqual(sanitizedFeedback[0]?.correctlyExplained, []);

	const findings = sanitizeDiagnosticFindings({
		answeredCount: 1,
		questionFeedback: sanitizedFeedback,
		rawFindings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "Prompt Responsiveness",
				detail: "Provided direct responses to the diagnostic prompt.",
				questionNumbers: [1],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "ML Problem Framing",
				detail:
					"You relied only on manual inspection without defining a target variable or evaluation metrics.",
				questionNumbers: [1],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "Target and Metrics",
				detail:
					"You did not define the prediction target or evaluation metric.",
				questionNumbers: [1],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "No communication review",
				detail: "Not enough written detail.",
				questionNumbers: [],
			},
		},
		rawStrengthItems: [
			{
				title: "Prompt Responsiveness",
				detail: "Provided direct responses to the diagnostic prompt.",
				questionNumbers: [1],
			},
		],
		rawSkillGapItems: [
			{
				title: "ML Problem Framing",
				detail:
					"You relied only on manual inspection without defining a target variable or evaluation metrics.",
				category: "practical_gap",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [1],
			},
			// Attempted skipped question injection must be filtered out
			{
				title: "Python & NumPy",
				detail: "You skipped this question.",
				category: "missing_knowledge",
				skillNodeId: SKILL_IDS[1],
				areaId: "area-2",
				questionNumbers: [2],
			},
		],
	});

	assert.deepEqual(findings.strengthItems, []);
	assert.equal(findings.strengths.headline, "No assessed strengths yet");
	assert.deepEqual(findings.strengths.questionNumbers, []);
	assert.equal(findings.skillGapItems?.length, 1);
	assert.equal(findings.skillGapItems?.[0]?.title, "ML Problem Framing");
	assert.match(findings.skillGapItems?.[0]?.detail ?? "", /^You\b/);
	assert.deepEqual(findings.skillGapItems?.[0]?.questionNumbers, [1]);

	// Summary helper must never surface "Prompt Responsiveness"
	const summary = buildDiagnosticSummaryFromReport({
		report: makePersistedReport({
			answeredCount: 1,
			totalQuestions: 3,
			skippedQuestionNumbers: [2, 3],
			findings,
			questionFeedback: sanitizedFeedback,
			skillMapNodes: [
				{
					areaId: "area-1",
					skillNodeId: SKILL_IDS[0],
					title: "ML Problem Framing",
					icon: "code",
					proficiency: "needs_improvement",
					estimate: 0,
					questionNumbers: [1],
					answeredQuestionNumbers: [1],
					unassessedQuestionNumbers: [],
				},
			],
		}),
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: 1,
			totalQuestions: 3,
			retryEligible: false,
		},
		trackTitle: "Machine Learning Engineer",
	});
	assert.equal(summary?.strongestSkill, null);
});

test("Feedback Quality — Complete assessment combines related multi-answer findings without repetition across Career Tracks", () => {
	const questionFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 100, {
			topic: "Data Cleaning",
			correctlyExplained: ["missing value handling", "duplicate removal"],
			strengthNote:
				"You correctly explained how to identify missing values and remove duplicate records.",
		}),
		makeFeedback(2, 0, "assessed", 85, {
			topic: "Data Cleaning",
			correctlyExplained: ["outlier inspection"],
			strengthNote: "You explained how to inspect outliers before training.",
		}),
		makeFeedback(3, 1, "assessed", 33.33, {
			topic: "Model Evaluation",
			correctlyExplained: [],
			missingOrIncorrect: ["precision and recall", "class imbalance"],
			strengthNote: null,
			improvementNote:
				"You relied only on accuracy without considering other metrics that could help evaluate your model.",
		}),
		makeFeedback(4, 1, "assessed", 33.33, {
			topic: "Model Evaluation",
			correctlyExplained: [],
			missingOrIncorrect: ["F1 score"],
			strengthNote: null,
			improvementNote: "You did not mention F1 score for imbalanced datasets.",
		}),
	];

	const findings = sanitizeDiagnosticFindings({
		answeredCount: 4,
		questionFeedback,
		rawFindings: null,
		rawStrengthItems: [
			{
				title: "Data Cleaning",
				detail:
					"You correctly explained how to identify missing values and remove duplicate records.",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [1],
			},
			{
				title: "Data Cleaning",
				detail: "You also handled outliers cleanly.",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [2],
			},
		],
		rawSkillGapItems: [
			{
				title: "Model Evaluation",
				detail:
					"You relied only on accuracy without considering other metrics that could help evaluate your model.",
				category: "weak_concept",
				skillNodeId: SKILL_IDS[1],
				areaId: "area-2",
				questionNumbers: [3, 4],
			},
		],
	});

	// Deduplicated into 1 combined strength and 1 combined skill gap
	assert.equal(findings.strengthItems?.length, 1);
	assert.equal(findings.strengthItems?.[0]?.title, "Data Cleaning");
	assert.deepEqual(findings.strengthItems?.[0]?.questionNumbers, [1, 2]);
	assert.equal(findings.skillGapItems?.length, 1);
	assert.equal(findings.skillGapItems?.[0]?.title, "Model Evaluation");
	assert.deepEqual(findings.skillGapItems?.[0]?.questionNumbers, [3, 4]);
});

test("Feedback Quality — Insufficient evidence (0 answers) & sandbox CV separation never treat CV skills as demonstrated proficiency", () => {
	const rag: RetrievedPackContext = {
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		careerTrackName: "Frontend Developer",
		careerTrackSlug: "frontend-developer",
		careerTrackCategory: "engineering",
		packId: "p1000000-0000-4000-8000-000000000001",
		packVersion: "1.0.0",
		ragIndexRef: "rkp:frontend-developer:v1.0.0",
		scoringGuide: { levels: [], criteria: [], feedbackRequirements: [] },
		mustHaveSkillIds: [SKILL_IDS[0]],
		retrievedSkillNodes: [
			{
				id: SKILL_IDS[0],
				parentId: null,
				nodeType: "skill",
				name: "React",
				description: "React fundamentals",
				isMustHave: true,
				isCheckpointRequired: true,
				weight: "30",
			},
		],
		retrievedMissionIds: [],
		retrievedChunks: [],
		contextText: "",
		estimatedTokens: 100,
		truncated: false,
	};

	// Zero answers -> empty states
	const zeroOutput = PROMPT_REGISTRY.diagnostic_skill_gap.sandboxGenerator(
		{
			careerTrackTitle: "Frontend Developer",
			cvText: "Skills: React, TypeScript, Next.js",
			assessmentAreas: [
				{
					id: "react",
					skillNodeId: SKILL_IDS[0],
					title: "React",
					description: "Components & Hooks",
				},
			],
			answeredQuestions: [],
			unansweredQuestions: [
				{
					questionId: "q1",
					questionNumber: 1,
					skillNodeId: SKILL_IDS[0],
					areaId: "react",
					topic: "React Hooks",
				},
			],
		},
		rag,
	);
	assert.deepEqual(zeroOutput.strengthItems, []);
	assert.deepEqual(zeroOutput.skillGapItems, []);
	assert.deepEqual(zeroOutput.priorities, []);

	// Wrong/vague answer with React on CV -> CV skill never turns into a strength
	const wrongOutput = PROMPT_REGISTRY.diagnostic_skill_gap.sandboxGenerator(
		{
			careerTrackTitle: "Frontend Developer",
			cvText: "Skills: React, TypeScript, Next.js",
			assessmentAreas: [
				{
					id: "react",
					skillNodeId: SKILL_IDS[0],
					title: "React",
					description: "Components & Hooks",
				},
			],
			answeredQuestions: [
				{
					questionId: "q1",
					questionNumber: 1,
					skillNodeId: SKILL_IDS[0],
					areaId: "react",
					topic: "React State Management",
					prompt: "Explain why mutating state directly causes bugs in React.",
					learnerAnswer: "Not sure.",
					referenceAnswer:
						"Direct mutation skips reference equality checks so React does not re-render.",
					requiredConcepts: [
						"immutability",
						"reference equality",
						"re-render trigger",
					],
					commonMisconceptions: ["Assuming React deeply diffs mutated objects"],
				},
			],
			unansweredQuestions: [],
		},
		rag,
	);
	assert.deepEqual(wrongOutput.strengthItems, []);
	assert.equal(wrongOutput.skillGapItems.length, 3);
	assert.equal(wrongOutput.skillGapItems[0]?.title, "Immutability");
	assert.match(wrongOutput.skillGapItems[0]?.detail ?? "", /^You\b/);
	assert.equal(wrongOutput.questionEvaluations[0]?.strengthNote, null);
});

test("Concept-Level Skill Gaps — Single answer reveals multiple distinct gaps, combines duplicates across answers, and upgrades legacy saved reports", () => {
	// 1. Single weak answer producing 3 distinct concept-level gaps under the same skillNodeId
	const mlQuestionFeedback: DiagnosticQuestionFeedbackJson[] = [
		makeFeedback(1, 0, "assessed", 0, {
			topic: "ML Problem Framing and Engineering Lifecycle",
			correctlyExplained: [],
			missingOrIncorrect: [
				"Relies solely on ad-hoc manual inspection",
				"Missing systematic verification and scope definition",
			],
			strengthNote: null,
			improvementNote: null,
		}),
		makeFeedback(2, 1, "assessed", 33.33, {
			topic: "Model Evaluation",
			correctlyExplained: [],
			missingOrIncorrect: [
				"Missing systematic verification and scope definition",
			],
			strengthNote: null,
			improvementNote: null,
		}),
	];

	const multiGapFindings = sanitizeDiagnosticFindings({
		answeredCount: 2,
		questionFeedback: mlQuestionFeedback,
		rawFindings: null,
		rawSkillGapItems: [
			{
				title: "Defining an ML Problem",
				detail:
					"You didn't clearly explain what your model should predict or what problem it should solve.",
				category: "missing_knowledge",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [1],
			},
			{
				title: "Selecting Evaluation Metrics",
				detail:
					"You didn't specify how you would measure the performance of your model.",
				category: "missing_knowledge",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [1],
			},
			{
				title: "Validating Model Results",
				detail:
					"You relied on manual inspection without explaining how you would systematically verify the results.",
				category: "practical_gap",
				skillNodeId: SKILL_IDS[0],
				areaId: "area-1",
				questionNumbers: [1],
			},
			// Duplicate concept from Q2 should merge into Q1+Q2 instead of repeating
			{
				title: "Validating Model Results",
				detail:
					"You didn't explain a systematic validation workflow across splits.",
				category: "practical_gap",
				skillNodeId: SKILL_IDS[1],
				areaId: "area-2",
				questionNumbers: [2],
			},
		],
	});

	assert.equal(multiGapFindings.skillGapItems?.length, 3);
	assert.deepEqual(
		multiGapFindings.skillGapItems?.map((g) => g.title),
		[
			"Defining an ML Problem",
			"Selecting Evaluation Metrics",
			"Validating Model Results",
		],
	);
	assert.deepEqual(
		multiGapFindings.skillGapItems?.[2]?.questionNumbers,
		[1, 2],
	);

	// 2. Legacy saved report (no persisted skillGapItems) converts raw rubric phrases into separate grammatical You-sentences
	const legacyUpgraded = sanitizeDiagnosticFindings({
		answeredCount: 2,
		questionFeedback: mlQuestionFeedback,
		rawFindings: null,
		rawSkillGapItems: undefined,
	});

	assert.equal(legacyUpgraded.skillGapItems?.length, 2);
	assert.equal(legacyUpgraded.skillGapItems?.[0]?.title, "Validating Results");
	assert.equal(
		legacyUpgraded.skillGapItems?.[0]?.detail,
		"You relied only on ad-hoc manual inspection without explaining a more systematic approach.",
	);
	assert.equal(
		legacyUpgraded.skillGapItems?.[1]?.title,
		"Verification and Scope Definition",
	);
	assert.equal(
		legacyUpgraded.skillGapItems?.[1]?.detail,
		"You didn't explain systematic verification and scope definition in your answer.",
	);
	assert.deepEqual(legacyUpgraded.skillGapItems?.[1]?.questionNumbers, [1, 2]);
});

test("Your CV Overview: handles career transition, relevant, partial, unrelated, fresh grad, insufficient, incorrect doc, parsing failure, expired files, and AI guardrails", () => {
	const mlTrackContext: CvOverviewTrackContext = {
		careerTrack: {
			id: "c2000000-0000-4000-8000-000000000001",
			name: "Machine Learning Engineer",
			slug: "machine-learning-engineer",
			category: "AI & Data",
			description:
				"Build, train, evaluate, and deploy machine learning models using Python, NumPy, Pandas, Statistics, and Scikit-learn.",
			metadata: {
				technicalSkills: [
					"Python",
					"NumPy",
					"Pandas",
					"Statistics",
					"Machine Learning",
					"Scikit-learn",
				],
			},
		},
		activePack: {
			id: "p2000000-0000-4000-8000-000000000001",
			version: "1.0.0",
			mustHaveSkillIds: [SKILL_IDS[0], SKILL_IDS[1]],
		},
		rootSkills: [
			makeRootSkill(0, {
				slug: "python-data-processing",
				name: "Python & Data Processing",
				description: "Python, NumPy, Pandas data preparation",
			}),
			makeRootSkill(1, {
				slug: "machine-learning-modeling",
				name: "Machine Learning",
				description: "Supervised learning, Statistics, Scikit-learn evaluation",
			}),
		],
	};

	const frontendTrackContext: CvOverviewTrackContext = {
		careerTrack: {
			id: "c2000000-0000-4000-8000-000000000002",
			name: "Frontend Developer",
			slug: "frontend-developer",
			category: "Software Engineering",
			description:
				"Build accessible web UIs with React, Next.js, and TypeScript.",
			metadata: {
				technicalSkills: [
					"HTML & CSS",
					"JavaScript",
					"React",
					"Next.js",
					"TypeScript",
					"REST APIs & HTTP",
					"Git & GitHub",
				],
			},
		},
		activePack: {
			id: "p2000000-0000-4000-8000-000000000002",
			version: "1.0.0",
			mustHaveSkillIds: [SKILL_IDS[0]],
		},
		rootSkills: [
			makeRootSkill(0, { slug: "javascript", name: "JavaScript" }),
			makeRootSkill(1, { slug: "react", name: "React" }),
		],
	};

	const backendTrackContext: CvOverviewTrackContext = {
		careerTrack: {
			id: "c2000000-0000-4000-8000-000000000003",
			name: "Backend Developer",
			slug: "backend-developer",
			category: "Software Engineering",
			description: "Build Node.js APIs and PostgreSQL databases.",
			metadata: {
				technicalSkills: [
					"Node.js",
					"Express.js",
					"TypeScript",
					"REST APIs",
					"PostgreSQL",
					"Docker",
				],
			},
		},
		activePack: {
			id: "p2000000-0000-4000-8000-000000000003",
			version: "1.0.0",
			mustHaveSkillIds: [SKILL_IDS[0]],
		},
		rootSkills: [
			makeRootSkill(0, { slug: "nodejs", name: "Node.js" }),
			makeRootSkill(1, { slug: "postgresql", name: "PostgreSQL" }),
		],
	};

	const activeCvAsset = {
		cloudinaryPublicId: "cv-1",
		url: "https://example.com/cv.pdf",
		fileName: "Mahdi_Al_Hasan_Frontend_Developer_Resume.pdf",
		fileSize: 120000,
		mimeType: "application/pdf",
		accessMode: "sandbox" as const,
		extractionStatus: "extracted" as const,
		uploadedAt: "2026-12-20T10:00:00.000Z",
		expiresAt: "2026-12-28T10:00:00.000Z",
	};

	const frontendCvText = [
		"Mahdi Al Hasan",
		"Frontend Developer",
		"Skills",
		"JavaScript, TypeScript, React.js, Next.js, Tailwind CSS",
		"Experience",
		"Frontend Developer at Acme Web Studio (2024 - Present)",
		"Education",
		"B.Sc. in Computer Science, BRAC University (2024)",
		"Projects",
		"Pathvani UI Dashboard - Built responsive dashboards with Next.js and Tailwind CSS",
		"Certifications",
		"Meta Front-End Developer Professional Certificate",
	].join("\n");

	// 1. Career transition: Frontend CV -> Machine Learning Engineer
	const transitionResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: frontendCvText,
		trackContext: mlTrackContext,
		now: NOW,
	});
	assert.equal(transitionResult.overview.documentStatus, "processed");
	assert.equal(transitionResult.overview.alignmentLevel, "limited_overlap");
	assert.equal(transitionResult.overview.alignmentLabel, "Limited overlap");
	assert.equal(
		transitionResult.overview.professionalBackground,
		"Frontend Development",
	);
	assert.equal(transitionResult.overview.isCareerTransition, true);
	assert.deepEqual(transitionResult.overview.skillCategories.relevant, []);
	assert.deepEqual(transitionResult.overview.skillCategories.transferable, [
		"JavaScript",
		"TypeScript",
	]);
	assert.deepEqual(transitionResult.overview.skillCategories.other, [
		"React.js",
		"Next.js",
		"Tailwind CSS",
	]);
	assert.ok(transitionResult.overview.skillsToExplore.includes("Python"));
	assert.ok(transitionResult.overview.skillsToExplore.includes("NumPy"));
	assert.ok(transitionResult.overview.skillsToExplore.includes("Pandas"));
	assert.ok(transitionResult.overview.skillsToExplore.includes("Statistics"));
	assert.ok(
		transitionResult.overview.skillsToExplore.includes("Machine Learning"),
	);
	assert.equal(
		/\d+\s*%/.test(transitionResult.overview.alignmentExplanation),
		false,
	);
	assert.equal(transitionResult.extractedDetails.education.length, 1);
	assert.equal(transitionResult.extractedDetails.experience.length, 1);
	assert.equal(transitionResult.extractedDetails.projects.length, 1);
	assert.equal(transitionResult.extractedDetails.certifications.length, 1);

	// 2. Relevant CV: Frontend CV -> Frontend Developer
	const relevantResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: frontendCvText,
		trackContext: frontendTrackContext,
		now: NOW,
	});
	assert.equal(relevantResult.overview.alignmentLevel, "strong_alignment");
	assert.ok(
		relevantResult.overview.skillCategories.relevant.includes("React.js"),
	);
	assert.ok(
		relevantResult.overview.skillCategories.relevant.includes("TypeScript"),
	);
	assert.equal(
		relevantResult.overview.skillsToExplore.includes("JavaScript"),
		false,
	);

	// 3. Partially relevant CV: Data Analyst -> Machine Learning Engineer
	const partialCvText = [
		"Nadia Islam",
		"Data Analyst",
		"Skills",
		"Python, SQL, Power BI, Tableau",
		"Experience",
		"Data Analyst at FinMetrics (2023 - Present)",
	].join("\n");
	const partialResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: partialCvText,
		trackContext: mlTrackContext,
		now: NOW,
	});
	assert.equal(partialResult.overview.documentStatus, "processed");
	assert.equal(partialResult.overview.alignmentLevel, "partial_overlap");
	assert.ok(partialResult.overview.skillCategories.relevant.includes("Python"));
	assert.ok(
		partialResult.overview.skillsToExplore.includes("Machine Learning"),
	);

	// 4. Unrelated CV: Accountant -> Backend Developer (MUST NOT be treated as incorrect_document!)
	const accountingCvText = [
		"Tanvir Ahmed",
		"Junior Accountant",
		"Education",
		"BBA in Accounting and Finance, Dhaka University (2022)",
		"Experience",
		"Junior Accountant at Metro Trading Ltd (2022 - 2025) - Managed financial reporting and bookkeeping",
		"Skills",
		"Accounting, QuickBooks, Microsoft Excel",
	].join("\n");
	const unrelatedResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: accountingCvText,
		trackContext: backendTrackContext,
		now: NOW,
	});
	assert.equal(unrelatedResult.overview.documentStatus, "processed");
	assert.equal(unrelatedResult.overview.alignmentLevel, "unrelated_background");
	assert.equal(
		unrelatedResult.overview.professionalBackground,
		"Accounting & Finance",
	);
	assert.equal(unrelatedResult.overview.isCareerTransition, true);

	// 5. Fresh graduate CV
	const freshGradCvText = [
		"Sadia Rahman",
		"Final Year Computer Science Student",
		"Education",
		"B.Sc. in Computer Science, North South University (Expected Graduation 2026, CGPA 3.7)",
		"Projects",
		"Library Management API built with Node.js and SQL",
		"Skills",
		"JavaScript, SQL, Git",
	].join("\n");
	const freshGradResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: freshGradCvText,
		trackContext: backendTrackContext,
		now: NOW,
	});
	assert.equal(freshGradResult.overview.documentStatus, "processed");
	assert.equal(freshGradResult.overview.isFreshGraduate, true);
	assert.equal(freshGradResult.extractedDetails.experience.length, 0);
	assert.equal(freshGradResult.extractedDetails.education.length, 1);
	assert.equal(freshGradResult.extractedDetails.projects.length, 1);

	// 6. Insufficient information CV
	const insufficientResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: "Alex Rahman\nAspiring professional looking for opportunities.",
		trackContext: backendTrackContext,
		now: NOW,
	});
	assert.equal(insufficientResult.overview.documentStatus, "insufficient_info");
	assert.equal(insufficientResult.overview.alignmentLevel, "unable_to_assess");
	assert.equal(insufficientResult.overview.professionalBackground, null);

	// 7. Incorrect document (invoice)
	const invoiceText = [
		"TAX INVOICE #INV-2026-0091",
		"Bill To: Pathvani Corp",
		"Shipping Address: Dhaka 1212",
		"Qty 2 | Unit Price $200 | Subtotal: $400",
		"VAT: $40 | Total Due: $440",
		"Payment Receipt attached.",
	].join("\n");
	const incorrectResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: activeCvAsset,
		cvText: invoiceText,
		trackContext: backendTrackContext,
		now: NOW,
	});
	assert.equal(incorrectResult.overview.documentStatus, "incorrect_document");
	assert.equal(incorrectResult.overview.alignmentLevel, "unable_to_assess");
	assert.deepEqual(incorrectResult.overview.skillsToExplore, []);
	assert.equal(incorrectResult.overview.totalSkillsCount, 0);

	// 8. Parsing failure
	const parsingFailedResult = buildDiagnosticCvOverviewDeterministic({
		cvAsset: {
			...activeCvAsset,
			extractionStatus: "unavailable",
		},
		cvText: null,
		trackContext: backendTrackContext,
		now: NOW,
	});
	assert.equal(parsingFailedResult.overview.documentStatus, "parsing_failed");
	assert.equal(parsingFailedResult.overview.alignmentLevel, "unable_to_assess");
	assert.deepEqual(parsingFailedResult.overview.skillsToExplore, []);

	// 9a. Expired file WITH persisted details still preserves processed overview
	const expiredAsset = {
		...activeCvAsset,
		expiresAt: "2026-12-21T10:00:00.000Z",
	};
	const expiredWithPersisted = buildDiagnosticCvOverviewDeterministic({
		cvAsset: expiredAsset,
		cvText: null,
		persistedDetails: transitionResult.extractedDetails,
		persistedSkills: transitionResult.extractedDetails.skills,
		trackContext: mlTrackContext,
		now: NOW,
	});
	assert.equal(expiredWithPersisted.overview.documentStatus, "processed");
	assert.equal(expiredWithPersisted.overview.totalSkillsCount, 5);
	assert.equal(
		expiredWithPersisted.sourceFile?.fileName,
		activeCvAsset.fileName,
	);

	// 9b. Expired file WITHOUT persisted details reports expired cleanly
	const expiredWithoutPersisted = buildDiagnosticCvOverviewDeterministic({
		cvAsset: expiredAsset,
		cvText: null,
		persistedDetails: null,
		persistedSkills: [],
		trackContext: mlTrackContext,
		now: NOW,
	});
	assert.equal(expiredWithoutPersisted.overview.documentStatus, "expired");
	assert.equal(
		expiredWithoutPersisted.overview.alignmentLevel,
		"unable_to_assess",
	);

	// 10. AI Guardrails: drops hallucinated skills, strips numeric percentages, prevents false incorrect_document
	const guarded = mergeAiCvOverviewWithGuardrails({
		aiOutput: {
			documentStatus: "incorrect_document",
			alignmentLevel: "unrelated_background",
			professionalBackground: "Accounting & Finance",
			alignmentExplanation: "Your CV has a 12% match with Backend Developer.",
			isCareerTransition: true,
			isFreshGraduate: false,
			relevantSkills: ["Kubernetes", "Go"], // hallucinated! not in accountingCvText
			transferableSkills: [],
			otherSkills: ["Accounting", "QuickBooks"],
			skillsToExplore: ["Node.js", "PostgreSQL"],
			education: [],
			experience: [],
			projects: [],
			certifications: [],
		},
		deterministic: unrelatedResult,
		cvText: accountingCvText,
		trackContext: backendTrackContext,
	});
	assert.equal(guarded.overview.documentStatus, "processed");
	assert.deepEqual(guarded.overview.skillCategories.relevant, []);
	assert.deepEqual(guarded.overview.skillCategories.other, [
		"Accounting",
		"QuickBooks",
		"Microsoft Excel",
	]);
	assert.equal(/\d+\s*%/.test(guarded.overview.alignmentExplanation), false);

	// 11. Legacy report read-time enrichment populates overview via ensureCvComparisonOverview
	const legacyComparison = buildDiagnosticCvComparison({
		cvAsset: activeCvAsset,
		cvTextAvailable: true,
		cvUsedInAnalysis: true,
		cvText: frontendCvText,
		aiClaimedSkills: [],
		skillMapNodes: [],
	});
	const withOverview = ensureCvComparisonOverview({
		comparison: legacyComparison,
		cvAsset: expiredAsset,
		cachedCvText: null,
		trackContext: mlTrackContext,
		now: NOW,
	});
	assert.equal(withOverview.overview?.documentStatus, "processed");
	assert.equal(withOverview.overview?.alignmentLevel, "limited_overlap");
	assert.equal(withOverview.sourceFile?.fileName, activeCvAsset.fileName);
});

test("DefaultCvTextExtractor reconstructs Skia/Google Docs glyph-positioned PDFs without inter-letter spaces, normalizes ligatures, and redacts PII", async () => {
	// Simulates Skia/Google Docs PDF output: flipped Y CTM, per-line q/cm/Q, per-word BT/ET,
	// per-glyph tx 0 Td advances matching CIDFont /W widths, explicit space glyph <0003>, and ligatures.
	const cmapSource = [
		"beginbfchar",
		"<0003> <0020>", // space
		"<0010> <0052>", // R
		"<0011> <0065>", // e
		"<0012> <006E>", // n
		"<0013> <0074>", // t
		"<0014> <006F>", // o
		"<0015> <0076>", // v
		"<0016> <0072>", // r
		"<0017> <0077>", // w
		"<0018> <006B>", // k
		"<0019> <FB02>", // fl ligature
		"<0020> <0061>", // a
		"<0021> <0040>", // @
		"<0022> <0062>", // b
		"<0023> <002E>", // .
		"<0024> <0063>", // c
		"<0025> <006D>", // m
		"endbfchar",
	].join("\n");

	// Line 1: "RentRover workflow" (each glyph shifted by ~fontSize * width/1000 via tx 0 Td)
	// Line 2: "a@b.com" (must reconstruct contiguously so PII redactor catches it)
	const contentSource = [
		"1 0 0 -1 0 842 cm",
		"q",
		".75 0 0 .75 36 36 cm",
		"BT /F4 20 Tf 1 0 0 -1 0 0 Tm",
		"0 -19 Td <0010> Tj",
		"13 0 Td <0011> Tj",
		"11 0 Td <0012> Tj",
		"11 0 Td <0013> Tj",
		"6.5 0 Td <0010> Tj",
		"13 0 Td <0014> Tj",
		"11 0 Td <0015> Tj",
		"10 0 Td <0011> Tj",
		"11 0 Td <0016> Tj",
		"ET",
		"BT /F4 20 Tf 1 0 0 -1 0 0 Tm 94 -19 Td <0003> Tj ET",
		"BT /F4 20 Tf 1 0 0 -1 0 0 Tm",
		"100 -19 Td <0017> Tj",
		"15 0 Td <0014> Tj",
		"11 0 Td <0016> Tj",
		"7 0 Td <0018> Tj",
		"10.5 0 Td <0019> Tj",
		"11 0 Td <0014> Tj",
		"11 0 Td <0017> Tj",
		"ET",
		"Q",
		"q",
		".75 0 0 .75 36 68 cm",
		"BT /F4 14 Tf 1 0 0 -1 0 0 Tm",
		"0 -13 Td <0020> Tj",
		"7.5 0 Td <0021> Tj",
		"11.5 0 Td <0022> Tj",
		"8 0 Td <0023> Tj",
		"4 0 Td <0024> Tj",
		"7.5 0 Td <0014> Tj",
		"8 0 Td <0025> Tj",
		"ET",
		"Q",
	].join("\n");

	const cmapCompressed = zlib.deflateSync(Buffer.from(cmapSource, "latin1"));
	const contentCompressed = zlib.deflateSync(
		Buffer.from(contentSource, "latin1"),
	);

	const pdfBuffer = Buffer.concat([
		Buffer.from(
			"%PDF-1.4\n1 0 obj\n<< /Type /Page /Resources << /Font << /F4 2 0 R >> >> >>\nendobj\n",
			"latin1",
		),
		Buffer.from(
			"2 0 obj\n<< /Type /Font /Subtype /Type0 /DescendantFonts [3 0 R] /ToUnicode 4 0 R >>\nendobj\n",
			"latin1",
		),
		Buffer.from(
			"3 0 obj\n<< /Type /Font /Subtype /CIDFontType2 /W [3 [278] 16 [650 550 550 325 550 500 350 750 525 550] 32 [535 820 570 285 535 820]] /DW 550 >>\nendobj\n",
			"latin1",
		),
		Buffer.from("4 0 obj\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
		cmapCompressed,
		Buffer.from(
			"\nendstream\nendobj\n5 0 obj\n<< /Filter /FlateDecode >>\nstream\n",
			"latin1",
		),
		contentCompressed,
		Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
	]);

	const redacted = await extractRedactedCvText(pdfBuffer, "application/pdf");
	assert.ok(redacted);
	assert.match(redacted, /RentRover workflow/);
	assert.equal(redacted.includes("R e n t R o v e r"), false);
	assert.equal(redacted.includes("a@b.com"), false);
	assert.match(redacted, /\[REDACTED_EMAIL\]/);
});

test("extractGroundedCvDetails preserves multi-line projects across inline Technologies sub-fields, multi-line education, and AI guardrail merge deduplicates without dropping items", () => {
	const richResumeText = [
		"Mahdi Al Hasan",
		"Frontend Developer Intern",
		"Technical Skills",
		"Frontend: JavaScript (ES6+) | TypeScript | React.js | Next.js | HTML5 | CSS3 | Tailwind CSS | shadcn/ui | Framer Motion",
		"State & Data Fetching: TanStack Query (React Query) | TanStack Form | Context API",
		"Backend Familiarity: Node.js | Express.js | MongoDB | REST APIs | PostgreSQL | Prisma ORM",
		"Projects",
		"1. RentRover - Sports and Outdoor Gear Rental Platform Live Link | Client | Server",
		"Description: A full-stack gear rental marketplace connecting customers and providers.",
		"Technologies: Next.js | TypeScript | Node.js | Express.js | PostgreSQL | Prisma ORM | Stripe | Tailwind CSS | shadcn/ui | TanStack Query | JWT",
		"Key Features:",
		"● Inventory Availability: Used Prisma aggregations to calculate true availability.",
		"2. BloodConnect - Real Time Blood Donation Management System Live Link | Client | Server",
		"Description: A multi-role web application connecting blood donors, hospitals, seekers, and admins.",
		"Technologies: React 19 | TypeScript | Tailwind CSS v4 | Vite | React Router | Chart.js | PHP 8 REST API",
		"Key Features:",
		"● Role-Based Portals: Built four distinct dashboards.",
		"Education",
		"Bachelor of Science in Computer Science and Engineering Nov 2027 (Expected)",
		"United International University, Dhaka, Bangladesh",
	].join("\n");

	const details = extractGroundedCvDetails(richResumeText);
	assert.equal(details.projects.length, 2);
	assert.ok(details.projects[0]?.includes("RentRover"));
	assert.ok(details.projects[1]?.includes("BloodConnect"));
	assert.equal(details.education.length, 1);
	assert.ok(details.education[0]?.includes("United International University"));
	for (const skill of [
		"JavaScript",
		"TypeScript",
		"React.js",
		"Next.js",
		"Tailwind CSS",
		"shadcn/ui",
		"Framer Motion",
		"TanStack Query",
		"TanStack Form",
		"Context API",
		"Node.js",
		"Express.js",
		"MongoDB",
		"PostgreSQL",
		"Prisma",
		"Vite",
		"React Router",
		"Chart.js",
		"PHP",
		"Stripe",
		"JWT & OAuth",
	]) {
		assert.ok(details.skills.includes(skill), `Missing skill: ${skill}`);
	}

	const trackContext: CvOverviewTrackContext = {
		careerTrack: {
			id: "c2000000-0000-4000-8000-000000000099",
			name: "Frontend Developer",
			slug: "frontend-developer",
			category: "Software Engineering",
			description: "Build accessible web apps with React and TypeScript.",
			metadata: {
				technicalSkills: [
					"JavaScript",
					"TypeScript",
					"React.js",
					"Next.js",
					"Tailwind CSS",
				],
			},
		},
		activePack: null,
		rootSkills: [],
	};
	const det = buildDiagnosticCvOverviewDeterministic({
		cvAsset: null,
		cvText: richResumeText,
		trackContext,
		now: NOW,
	});
	const merged = mergeAiCvOverviewWithGuardrails({
		aiOutput: {
			documentStatus: "processed",
			alignmentLevel: "strong_alignment",
			professionalBackground: "Frontend Development",
			alignmentExplanation: "Your CV aligns strongly with Frontend Developer.",
			isCareerTransition: false,
			isFreshGraduate: true,
			relevantSkills: ["JavaScript", "React.js"],
			transferableSkills: ["TypeScript"],
			otherSkills: ["FabricatedSkill"],
			skillsToExplore: [],
			education: [
				"Bachelor of Science in Computer Science and Engineering — United International University",
			],
			experience: ["Intern at Pathvani Labs"],
			projects: ["RentRover - Sports and Outdoor Gear Rental Platform"],
			certifications: [],
		},
		deterministic: det,
		cvText: richResumeText,
		trackContext,
	});

	assert.equal(
		merged.extractedDetails.skills.includes("FabricatedSkill"),
		false,
	);
	assert.equal(merged.extractedDetails.experience.length, 0);
	// Deduplicates RentRover (no duplicate title+summary) while keeping BloodConnect!
	assert.equal(merged.extractedDetails.projects.length, 2);
	assert.ok(
		merged.extractedDetails.projects.some((p) => p.includes("RentRover")),
	);
	assert.ok(
		merged.extractedDetails.projects.some((p) => p.includes("BloodConnect")),
	);
	assert.ok(merged.overview.totalSkillsCount >= 20);
});

test("CV text cache rejects stale entries on digest mismatch and SandboxStorageAdapter preserves exact bytes and SHA-256", async () => {
	clearMemoryCvTextCache();
	const enrollmentId = "99999999-0000-4000-8000-000000000001";
	const oldText = "Old CV text from previous upload";
	const newText = "Replacement CV text with RentRover and BloodConnect";
	const expiresAt = new Date(Date.now() + 3_600_000);

	const oldCached = await cacheExtractedCvText(
		enrollmentId,
		oldText,
		expiresAt,
	);
	try {
		if (oldCached.cached) {
			const wrongDigest = computeCvTextDigest(newText);
			const staleResult = await getCachedCvText(
				enrollmentId,
				oldCached.cacheKey,
				wrongDigest,
			);
			assert.equal(staleResult, null);
			const afterEvict = await getCachedCvText(
				enrollmentId,
				oldCached.cacheKey,
			);
			assert.equal(afterEvict, null);
		}
	} finally {
		await deleteCachedCvText(enrollmentId, oldCached.cacheKey);
		await closeRedis();
	}

	const sandbox = new SandboxStorageAdapter();
	const originalBytes = Buffer.from(
		"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n",
		"ascii",
	);
	const expectedSha = crypto
		.createHash("sha256")
		.update(originalBytes)
		.digest("hex");
	const uploaded = await sandbox.uploadCv({
		buffer: originalBytes,
		fileSha256: expectedSha,
		sanitizedFileName: "resume.pdf",
		mimeType: "application/pdf",
		publicId: "sha_integrity_test",
		folder: "pathvani/cvs",
		purpose: "diagnostic_temp",
		uploadedAt: NOW,
		expiresAt,
	});
	assert.equal(uploaded.fileSize, originalBytes.byteLength);
	assert.equal(uploaded.fileSha256, expectedSha);
	const stored = sandbox.getStoredBuffer(uploaded.cloudinaryPublicId);
	assert.ok(stored);
	assert.equal(stored.byteLength, originalBytes.byteLength);
	assert.equal(
		crypto.createHash("sha256").update(stored).digest("hex"),
		expectedSha,
	);
	await sandbox.deleteFile(uploaded.cloudinaryPublicId);
});

test("Skill Map enrichment distinguishes assessed, skipped, outside_test_coverage, and insufficient_evidence while preserving curriculum identity and clamping Mastered", () => {
	const trackId = "c1000000-0000-4000-8000-000000000001";
	const topicId1 = "20000000-0000-4000-8000-000000000001";
	const topicId2 = "20000000-0000-4000-8000-000000000002";

	const allNodes: SkillNode[] = [
		makeRootSkill(0, {
			slug: "s01-ml-problem-framing-and-engineering-lifecycle",
			name: "ML Problem Framing and Engineering Lifecycle",
			description:
				"Translate a product need into a feasible ML task and success criteria.",
			assessmentAreaKey: "s01-ml-problem-framing-and-engineering-lifecycle",
			isMustHave: true,
		}),
		makeRootSkill(1, {
			slug: "s02-python-numpy-mathematics-and-probability",
			name: "Python, NumPy, Mathematics and Probability",
			description: "Python, NumPy, linear algebra, probability, gradients.",
			assessmentAreaKey: "s02-python-numpy-mathematics-and-probability",
			isMustHave: true,
		}),
		makeRootSkill(2, {
			slug: "s03-threat-landscape-mitre",
			name: "Threat Landscape, MITRE ATT\\&CK and Threat Intelligence",
			description:
				"Interpret threat indicators. Work domains: Phishing, malware, ATT\\&CK tactics, IOCs.",
			assessmentAreaKey: "s03-threat-landscape-mitre",
			isMustHave: false,
		}),
		makeRootSkill(3, {
			slug: "s04-model-evaluation-validation-and-optimization",
			name: "Model Evaluation, Validation and Optimization",
			description: "Measure generalization, choose thresholds and tune safely.",
			assessmentAreaKey: "s04-model-evaluation-validation-and-optimization",
			isMustHave: false,
		}),
		makeRootSkill(4, {
			slug: "s05-deep-learning-and-pytorch",
			name: "Deep Learning and PyTorch",
			description: "Implement a small neural network and diagnose training.",
			assessmentAreaKey: "s05-deep-learning-and-pytorch",
			isMustHave: false,
		}),
		{
			id: topicId1,
			careerTrackId: trackId,
			parentId: SKILL_IDS[0],
			nodeType: "topic",
			slug: "s01-core",
			name: "ML Problem Framing and Engineering Lifecycle — Core Chapter",
			description: null,
			icon: null,
			assessmentAreaKey: null,
			sortOrder: 1,
			isMustHave: true,
			isCheckpointRequired: true,
			weight: "0.00",
			createdAt: NOW,
			updatedAt: NOW,
		},
		{
			id: "30000000-0000-4000-8000-000000000001",
			careerTrackId: trackId,
			parentId: topicId1,
			nodeType: "concept",
			slug: "target-variables",
			name: "Target variables and prediction horizon",
			description: null,
			icon: null,
			assessmentAreaKey: null,
			sortOrder: 1,
			isMustHave: true,
			isCheckpointRequired: false,
			weight: "0.00",
			createdAt: NOW,
			updatedAt: NOW,
		},
		{
			id: "30000000-0000-4000-8000-000000000002",
			careerTrackId: trackId,
			parentId: topicId1,
			nodeType: "concept",
			slug: "success-criteria",
			name: "Success criteria",
			description: null,
			icon: null,
			assessmentAreaKey: null,
			sortOrder: 2,
			isMustHave: true,
			isCheckpointRequired: false,
			weight: "0.00",
			createdAt: NOW,
			updatedAt: NOW,
		},
		{
			id: topicId2,
			careerTrackId: trackId,
			parentId: SKILL_IDS[4],
			nodeType: "topic",
			slug: "s05-core",
			name: "Deep Learning and PyTorch — Core Chapter",
			description: null,
			icon: null,
			assessmentAreaKey: null,
			sortOrder: 1,
			isMustHave: false,
			isCheckpointRequired: false,
			weight: "0.00",
			createdAt: NOW,
			updatedAt: NOW,
		},
		{
			id: "30000000-0000-4000-8000-000000000003",
			careerTrackId: trackId,
			parentId: topicId2,
			nodeType: "concept",
			slug: "autograd",
			name: "Backpropagation and autograd",
			description: null,
			icon: null,
			assessmentAreaKey: null,
			sortOrder: 1,
			isMustHave: false,
			isCheckpointRequired: false,
			weight: "0.00",
			createdAt: NOW,
			updatedAt: NOW,
		},
	];

	const enriched = enrichDiagnosticSkillMapNodes({
		nodes: [
			{
				areaId: "s01-ml-problem-framing-and-engineering-lifecycle",
				skillNodeId: SKILL_IDS[0],
				title: "ML Problem Framing and Engineering Lifecycle",
				icon: "code",
				proficiency: "needs_improvement",
				estimate: 20,
				questionNumbers: [1],
				answeredQuestionNumbers: [1],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "s02-python-numpy-mathematics-and-probability",
				skillNodeId: SKILL_IDS[1],
				title: "Python, NumPy, Mathematics and Probability",
				icon: "code",
				proficiency: "not_assessed",
				estimate: null,
				questionNumbers: [2],
				answeredQuestionNumbers: [],
				unassessedQuestionNumbers: [2],
			},
			{
				areaId: "s03-threat-landscape-mitre",
				skillNodeId: SKILL_IDS[2],
				title: "Threat Landscape, MITRE ATT\\&CK and Threat Intelligence",
				icon: "shield",
				proficiency: "mastered", // Must be clamped to proficient
				estimate: 92,
				questionNumbers: [3],
				answeredQuestionNumbers: [3],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "s04-model-evaluation-validation-and-optimization",
				skillNodeId: SKILL_IDS[3],
				title: "Model Evaluation, Validation and Optimization",
				icon: "code",
				proficiency: "not_assessed",
				estimate: null,
				questionNumbers: [4],
				answeredQuestionNumbers: [4], // Answered, yet no evaluation score -> insufficient_evidence
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "s05-deep-learning-and-pytorch",
				skillNodeId: SKILL_IDS[4],
				title: "Deep Learning and PyTorch",
				icon: "code",
				proficiency: "not_assessed",
				estimate: 0, // Must be sanitized to null for unassessed!
				questionNumbers: [],
				answeredQuestionNumbers: [],
				unassessedQuestionNumbers: [],
			},
		],
		assessmentAreas: [],
		allTrackSkillNodes: allNodes,
		rkpChunks: [
			{
				sectionType: "proficiency_expectation",
				skillCode: "S02",
				skillNodeId: SKILL_IDS[1],
				content:
					"Beginner: Use Python, NumPy arrays, and basic probability. Intermediate: Debug vectorized operations.",
			},
		],
		questionFeedback: [
			makeFeedback(1, 0, "assessed", 20, {
				areaId: "s01-ml-problem-framing-and-engineering-lifecycle",
				correctlyExplained: [],
				missingOrIncorrect: [
					"Relies solely on ad-hoc manual checks",
					"Missing target variable and success metric",
				],
				strengthNote: null,
				improvementNote: null,
				referenceExplanation: "SECRET_REFERENCE_ANSWER_NEVER_EXPOSE",
			}),
			makeFeedback(3, 2, "assessed", 92, {
				areaId: "s03-threat-landscape-mitre",
				correctlyExplained: ["ATT&CK tactics", "behavioral indicators"],
				strengthNote:
					"You accurately connected ATT&CK tactics to behavioral detection.",
				improvementNote: null,
				referenceExplanation: "SECRET_REFERENCE_ANSWER_2",
			}),
		],
	});

	assert.equal(enriched.length, 5);

	// 1. Assessed needs_improvement: concise display name, original identity intact, evidence feedback without reference answer
	const mlNode = enriched[0];
	assert.equal(
		mlNode?.areaId,
		"s01-ml-problem-framing-and-engineering-lifecycle",
	);
	assert.equal(mlNode?.skillNodeId, SKILL_IDS[0]);
	assert.equal(mlNode?.displayName, "ML Problem Framing");
	assert.equal(mlNode?.assessmentStatus, "assessed");
	assert.equal(mlNode?.proficiency, "needs_improvement");
	assert.equal(mlNode?.unassessedReason, null);
	assert.ok(mlNode?.feedback && /manual checks/i.test(mlNode.feedback));
	assert.equal(mlNode?.feedback?.includes("SECRET_REFERENCE_ANSWER"), false);
	assert.ok((mlNode?.keyTopics?.length ?? 0) >= 2);

	// 2. Skipped question: RKP proficiency fallback replaces raw keyword list description
	const pyNode = enriched[1];
	assert.equal(pyNode?.displayName, "Python, NumPy & Mathematics");
	assert.equal(pyNode?.assessmentStatus, "skipped");
	assert.equal(pyNode?.estimate, null);
	assert.equal(pyNode?.feedback, null);
	assert.equal(
		pyNode?.unassessedReason,
		"You skipped the question for this area.",
	);
	assert.match(pyNode?.description ?? "", /Use Python, NumPy arrays/i);
	assert.ok((pyNode?.keyTopics ?? []).some((t) => /NumPy/i.test(t)));

	// 3. Mastered clamped to proficient; markdown escape cleaned (uses "and" to avoid double ampersand with ATT&CK)
	const threatNode = enriched[2];
	assert.equal(threatNode?.displayName, "Threat Landscape and MITRE ATT&CK");
	assert.equal(threatNode?.assessmentStatus, "assessed");
	assert.equal(threatNode?.proficiency, "proficient");
	assert.match(threatNode?.feedback ?? "", /ATT&CK tactics/);

	// 4. Answered without evaluation -> insufficient_evidence
	const evalNode = enriched[3];
	assert.equal(evalNode?.assessmentStatus, "insufficient_evidence");
	assert.equal(evalNode?.proficiency, "not_assessed");
	assert.equal(evalNode?.estimate, null);
	assert.equal(evalNode?.feedback, null);
	assert.match(evalNode?.unassessedReason ?? "", /enough assessment evidence/i);

	// 5. Outside test coverage -> never gets estimate 0
	const dlNode = enriched[4];
	assert.equal(dlNode?.displayName, "Deep Learning & PyTorch");
	assert.equal(dlNode?.assessmentStatus, "outside_test_coverage");
	assert.equal(dlNode?.proficiency, "not_assessed");
	assert.equal(dlNode?.estimate, null);
	assert.equal(dlNode?.feedback, null);
	assert.match(dlNode?.unassessedReason ?? "", /wasn't covered/i);
});
