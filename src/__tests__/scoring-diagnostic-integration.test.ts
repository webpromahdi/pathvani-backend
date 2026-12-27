import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkillNode } from "../db/schema/career-track.js";
import type { Enrollment } from "../db/schema/enrollment.js";
import type { ScoreLedgerEntry } from "../db/schema/scoring.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import {
	calculateMasteryAndFreshness,
	computeBestOfLastAverage,
	computeFreshnessInterval,
	mapMasteryScoreToStatus,
} from "../modules/scoring/mastery.service.js";
import type { EffectiveScoreLedgerEntry } from "../modules/scoring/score-ledger.service.js";

function makeSkill(id: string, slug: string, name: string): SkillNode {
	const now = new Date("2026-12-01T00:00:00.000Z");
	return {
		id,
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		parentId: null,
		nodeType: "skill",
		slug,
		name,
		description: null,
		icon: "code",
		assessmentAreaKey: slug,
		weight: "50.00",
		isMustHave: true,
		isCheckpointRequired: false,
		sortOrder: 1,
		createdAt: now,
		updatedAt: now,
	};
}

function makeEffectiveEntry(
	id: string,
	skillNodeId: string,
	eventType: ScoreLedgerEntry["eventType"],
	score: number,
	createdAt: Date,
	missionAttemptId: string | null = null,
): EffectiveScoreLedgerEntry {
	return {
		originalEntry: {
			id,
			enrollmentId: "e1000000-0000-4000-8000-000000000001",
			userId: "u1000000-0000-4000-8000-000000000001",
			careerTrackId: "c1000000-0000-4000-8000-000000000001",
			configId: "cfg10000-0000-4000-8000-000000000001",
			packId: "p1000000-0000-4000-8000-000000000001",
			skillNodeId,
			eventType,
			missionAttemptId,
			scorecardId: null,
			sprintDayId: null,
			correctsEntryId: null,
			normalizedScore: score.toFixed(3),
			pointsDelta: "0.000",
			evidence: {},
			createdAt,
			updatedAt: createdAt,
		},
		latestCorrection: null,
		effectiveNormalizedScore: score,
		effectiveSkillNodeId: skillNodeId,
		correctionCount: 0,
	};
}

test("official status mapping covers all 5 mastery states", () => {
	assert.equal(mapMasteryScoreToStatus(0, 0), "not_assessed");
	assert.equal(mapMasteryScoreToStatus(30, 1), "needs_improvement");
	assert.equal(mapMasteryScoreToStatus(55, 1), "developing");
	assert.equal(mapMasteryScoreToStatus(75, 1), "proficient");
	assert.equal(
		mapMasteryScoreToStatus(90, 1, { hasNonDiagnosticEvidence: true }),
		"mastered",
	);
});

test("diagnostic score with no non-diagnostic evidence remains below mastered", () => {
	assert.equal(
		mapMasteryScoreToStatus(100, 1, {
			hasNonDiagnosticEvidence: false,
		}),
		"proficient",
	);
});

test("calculateMasteryAndFreshness seeds assessed skills, caps diagnostic at proficient, leaves skipped skills not_assessed, and excludes non-independent attempts", () => {
	const skillA = "10000000-0000-4000-8000-000000000001";
	const skillB = "10000000-0000-4000-8000-000000000002";
	const now = new Date("2026-12-20T10:00:00.000Z");
	const enrollment = {
		id: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		accessTier: "free",
		status: "active",
		passStartedAt: null,
		passExpiresAt: null,
		skillMap: {},
	} as unknown as Enrollment;

	const diagnosticOnly = calculateMasteryAndFreshness({
		enrollment,
		trackNodes: [
			makeSkill(skillA, "nodejs", "Node.js"),
			makeSkill(skillB, "sql", "PostgreSQL"),
		],
		activePack: null,
		effectiveLedgerEntries: [
			makeEffectiveEntry("l1", skillA, "diagnostic", 92, now, "att-diag"),
			// Non-independent quest attempt (hint used) MUST NOT count toward mastery or mastered status
			makeEffectiveEntry("l2", skillA, "quest_mission", 95, now, "att-hint"),
		],
		missionAttemptsById: new Map([
			[
				"att-diag",
				{
					id: "att-diag",
					isIndependent: true,
					isScoringEligible: true,
					passed: true,
					status: "evaluated",
					skillNodeId: skillA,
				},
			],
			[
				"att-hint",
				{
					id: "att-hint",
					isIndependent: false,
					isScoringEligible: false,
					passed: true,
					status: "evaluated",
					skillNodeId: skillA,
				},
			],
		]),
		sprintDaysList: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		freshnessRules: DEFAULT_CONFIGURATION_PAYLOADS.freshness_rules,
		asOfDate: now,
	});

	const nodeA = diagnosticOnly.skills.find((s) => s.skillNodeId === skillA);
	const nodeB = diagnosticOnly.skills.find((s) => s.skillNodeId === skillB);
	assert.equal(nodeA?.effectiveMastery, 92);
	assert.equal(nodeA?.assessmentsCount, 1);
	assert.equal(nodeA?.status, "proficient");
	assert.equal(nodeB?.status, "not_assessed");
	assert.equal(nodeB?.assessmentsCount, 0);
	assert.equal(nodeB?.effectiveMastery, 0);

	// Adding an eligible independent quest_mission upgrades skillA to mastered
	const withPractice = calculateMasteryAndFreshness({
		enrollment,
		trackNodes: [
			makeSkill(skillA, "nodejs", "Node.js"),
			makeSkill(skillB, "sql", "PostgreSQL"),
		],
		activePack: null,
		effectiveLedgerEntries: [
			makeEffectiveEntry("l1", skillA, "diagnostic", 92, now, "att-diag"),
			makeEffectiveEntry("l3", skillA, "quest_mission", 88, now, "att-indep"),
		],
		missionAttemptsById: new Map([
			[
				"att-diag",
				{
					id: "att-diag",
					isIndependent: true,
					isScoringEligible: true,
					passed: true,
					status: "evaluated",
					skillNodeId: skillA,
				},
			],
			[
				"att-indep",
				{
					id: "att-indep",
					isIndependent: true,
					isScoringEligible: true,
					passed: true,
					status: "evaluated",
					skillNodeId: skillA,
				},
			],
		]),
		sprintDaysList: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		freshnessRules: DEFAULT_CONFIGURATION_PAYLOADS.freshness_rules,
		asOfDate: now,
	});
	const upgradedA = withPractice.skills.find((s) => s.skillNodeId === skillA);
	assert.equal(upgradedA?.status, "mastered");
});

test("best-of-last average and freshness decay/pause calculations follow configured rules", () => {
	const bestOfLast = computeBestOfLastAverage([40, 60, 80, 90, 70, 85], 3, 5);
	// Last 5 = [60, 80, 90, 70, 85]; best 3 = [90, 85, 80] => avg 85
	assert.equal(bestOfLast.average, 85);

	const freshnessWithPause = computeFreshnessInterval({
		lastPracticedDate: "2026-12-01",
		asOfDateStr: "2026-12-11",
		decayCutoffDate: null,
		suspendAllDecay: false,
		pauseDates: new Set(["2026-12-05", "2026-12-06"]),
		freshnessRules: DEFAULT_CONFIGURATION_PAYLOADS.freshness_rules,
	});
	assert.equal(freshnessWithPause.rawElapsedDays, 10);
	assert.equal(freshnessWithPause.pausedDays, 2);
	assert.equal(freshnessWithPause.effectiveInactiveDays, 8);
});
