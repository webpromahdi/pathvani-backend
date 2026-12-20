import assert from "node:assert/strict";
import { test } from "node:test";
import { rankDiagnosticPriorities } from "../modules/diagnose/diagnose-priorities.service.js";
import { mapMasteryScoreToStatus } from "../modules/scoring/mastery.service.js";

test("diagnostic-only mastery never awards mastered", () => {
	assert.equal(
		mapMasteryScoreToStatus(92, 1, {
			hasNonDiagnosticEvidence: false,
		}),
		"proficient",
	);
	assert.equal(
		mapMasteryScoreToStatus(92, 1, {
			hasNonDiagnosticEvidence: true,
		}),
		"mastered",
	);
});

test("zero-answer submission produces no ranked priorities", () => {
	const result = rankDiagnosticPriorities({
		answeredCount: 0,
		questionFeedback: [],
		findings: null,
		skillMapNodes: [],
		unassessedAreas: [],
		activePack: null,
		rootSkills: [],
		aiSuggestedPriorities: [],
	});
	assert.deepEqual(result.priorities, []);
	assert.match(result.unassessedRankingNote ?? "", /all questions/i);
});

test("unassessed areas are excluded and note is generated", () => {
	const result = rankDiagnosticPriorities({
		answeredCount: 1,
		questionFeedback: [
			{
				questionNumber: 1,
				questionId: "be-q1",
				topic: "Node.js",
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				areaId: "nodejs-and-typescript",
				status: "assessed",
				score: 40,
				correctlyExplained: [],
				missingOrIncorrect: ["event loop"],
				strengthNote: null,
				improvementNote: "Explain event loop blocking",
				communicationNote: null,
				referenceExplanation: null,
			},
		],
		findings: null,
		skillMapNodes: [
			{
				areaId: "nodejs-and-typescript",
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				title: "Node.js",
				icon: "code",
				proficiency: "needs_improvement",
				estimate: 40,
				questionNumbers: [1],
				answeredQuestionNumbers: [1],
				unassessedQuestionNumbers: [],
			},
		],
		unassessedAreas: [
			{
				areaId: "postgresql-and-sql",
				areaTitle: "PostgreSQL & SQL",
				questionNumbers: [4, 7],
			},
		],
		activePack: null,
		rootSkills: [],
		aiSuggestedPriorities: [
			{
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				areaId: "nodejs-and-typescript",
				title: "Event loop",
				whatToImprove: "Explain blocking work",
				whyItMatters: "Prevents API timeouts",
				practiceNext: "Write a worked example",
				questionNumbers: [1],
			},
		],
	});
	assert.equal(result.priorities.length, 1);
	assert.equal(result.priorities[0]?.areaId, "nodejs-and-typescript");
	assert.match(result.unassessedRankingNote ?? "", /PostgreSQL & SQL/);
});
