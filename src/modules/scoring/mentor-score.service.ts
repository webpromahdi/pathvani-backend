import type { Enrollment } from "../../db/schema/enrollment.js";
import type {
	MockInterview,
	MustHaveFlagsJson,
	Scorecard,
	ScorecardCriteriaJson,
} from "../../db/schema/interview.js";
import {
	buildScorecardLedgerOverrides,
	type EffectiveScorecard,
	resolveEffectiveScorecards,
} from "./peer-score.service.js";
import type { EffectiveScoreLedgerEntry } from "./score-ledger.service.js";
import {
	addCalendarMonths,
	clamp,
	type MentorAssessmentLevel,
	type MentorScoreCalculationResult,
	normalizeFloat,
	type ScoringWeightsPayload,
	type UnlockThresholdsPayload,
} from "./scoring.types.js";

/**
 * Published 4-level Scoring Guide normalized scale (Doc §7.8).
 */
export const SCORING_LEVEL_NORMALIZED_MAP: Record<1 | 2 | 3 | 4, number> = {
	1: 0,
	2: 33.33,
	3: 66.67,
	4: 100,
};

export interface CalculateMentorScoreInput {
	enrollment: Enrollment;
	interviews: readonly MockInterview[];
	scorecardsList: readonly Scorecard[];
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[];
	scoringWeights: ScoringWeightsPayload;
	unlockThresholds: UnlockThresholdsPayload;
	asOfDate: Date;
}

export interface MentorScoreDetailedResult
	extends MentorScoreCalculationResult {
	validQualifyingScorecards: EffectiveScorecard[];
}

/**
 * Computes weighted overall normalized score (0–100) from Scorecard criteria (Doc §7.8).
 */
export function calculateScorecardOverallNormalized(
	criteriaScores: ScorecardCriteriaJson,
): number {
	if (criteriaScores.length === 0) {
		return 0;
	}
	let weightedSum = 0;
	let weightTotal = 0;

	for (const criterion of criteriaScores) {
		const score = clamp(criterion.normalizedScore, 0, 100);
		weightedSum += score * criterion.weight;
		weightTotal += criterion.weight;
	}

	if (weightTotal <= 0) {
		return 0;
	}

	return normalizeFloat(clamp(weightedSum / weightTotal, 0, 100));
}

/**
 * Maps a Mentor Score (0–100) to its Professional Assessment Level using
 * dynamically configured thresholds from `unlock_thresholds` (Doc §7.12).
 */
export function determineMentorAssessmentLevel(
	mentorScore: number,
	levels: UnlockThresholdsPayload["mentorAssessmentLevels"],
): MentorAssessmentLevel {
	if (mentorScore < levels.proficientMin) {
		return "developing";
	}
	if (mentorScore < levels.jobReadyMin) {
		return "proficient";
	}
	return "job_ready";
}

/**
 * Computes the Mentor Score (0–100) and Mentor Readiness Points (max `mentorWeight`,
 * default 40) from qualifying professional Mock Interviews (Doc §7.8, §7.12, §7.17).
 *
 * Rules:
 * - Resolves append-only Scorecard Corrections (`supersedesId` and `score_ledger`).
 * - Excludes calibration scorecards, non-completed interviews, and expired scorecards
 *   older than `unlock_thresholds.mentorScoreValidityMonths` (default 12 months).
 * - Remains `pending` (`mentorScore = null`, `mentorPoints = null`) until at least
 *   `scoring_weights.mentorBestOfLast.best` (default 3) valid qualifying interviews exist.
 * - Averages the best `best` (3) of the last `last` (5) valid qualifying interviews.
 */
export function calculateMentorScore(
	input: CalculateMentorScoreInput,
): MentorScoreDetailedResult {
	const {
		enrollment,
		interviews,
		scorecardsList,
		effectiveLedgerEntries,
		scoringWeights,
		unlockThresholds,
		asOfDate,
	} = input;

	const userId = enrollment.userId;
	const trackId = enrollment.careerTrackId;
	const { best, last } = scoringWeights.mentorBestOfLast;
	const maxMentorPoints = scoringWeights.mentorWeight;
	const validityMonths = unlockThresholds.mentorScoreValidityMonths;

	const interviewById = new Map<string, MockInterview>(
		interviews.map((interview) => [interview.id, interview]),
	);

	const mentorLedgerOverrides = buildScorecardLedgerOverrides(
		effectiveLedgerEntries,
		"mentor_scorecard",
	);

	const professionalScorecardsRaw = scorecardsList.filter(
		(sc) =>
			sc.scorecardType === "professional" &&
			sc.candidateUserId === userId &&
			sc.careerTrackId === trackId &&
			sc.interviewId !== null,
	);

	const effectiveAll = resolveEffectiveScorecards(
		professionalScorecardsRaw,
		mentorLedgerOverrides,
	).filter((item) => {
		const interviewId = item.scorecard.interviewId;
		if (!interviewId) {
			return false;
		}
		const interview = interviewById.get(interviewId);
		if (!interview) {
			return false;
		}
		return (
			interview.interviewType === "professional" &&
			interview.status === "completed"
		);
	});

	const validityCutoff = addCalendarMonths(asOfDate, -validityMonths);
	const validQualifyingScorecards: EffectiveScorecard[] = [];
	let expiredInterviewsCount = 0;

	for (const item of effectiveAll) {
		if (item.effectiveSubmittedAt.getTime() < validityCutoff.getTime()) {
			expiredInterviewsCount += 1;
			continue;
		}
		validQualifyingScorecards.push(item);
	}

	// Collect visible must-have Level 1 weakness flags from recent valid scorecards (Doc §7.12)
	const recentWindow = validQualifyingScorecards.slice(-last);
	const mustHaveFlagBySkillId = new Map<string, MustHaveFlagsJson[number]>();
	for (const item of recentWindow) {
		for (const flag of item.scorecard.mustHaveFlags ?? []) {
			mustHaveFlagBySkillId.set(flag.skillNodeId, flag);
		}
	}
	const mustHaveFlags: MustHaveFlagsJson = Array.from(
		mustHaveFlagBySkillId.values(),
	);

	const qualifyingInterviewsCount = validQualifyingScorecards.length;
	const requiredInterviewsCount = best;

	if (qualifyingInterviewsCount < requiredInterviewsCount) {
		return {
			status: "pending",
			mentorScore: null,
			mentorPoints: null,
			maxMentorPoints,
			assessmentLevel: null,
			qualifyingInterviewsCount,
			requiredInterviewsCount,
			expiredInterviewsCount,
			validUntil: null,
			usedScorecardIds: [],
			usedScores: [],
			mustHaveFlags,
			validQualifyingScorecards,
		};
	}

	// Average of best `best` of last `last` valid qualifying professional Mock Interviews
	const sortedByScoreDesc = [...recentWindow].sort(
		(a, b) => b.effectiveScore - a.effectiveScore,
	);
	const selected = sortedByScoreDesc.slice(0, best);
	const scoreSum = selected.reduce((acc, item) => acc + item.effectiveScore, 0);
	const mentorScore = normalizeFloat(clamp(scoreSum / selected.length, 0, 100));
	const mentorPoints = normalizeFloat(
		clamp((mentorScore * maxMentorPoints) / 100, 0, maxMentorPoints),
	);
	const assessmentLevel = determineMentorAssessmentLevel(
		mentorScore,
		unlockThresholds.mentorAssessmentLevels,
	);

	// The mentor score stays valid until fewer than `best` valid scorecards remain within validity window
	const newestFirst = [...validQualifyingScorecards].sort(
		(a, b) =>
			b.effectiveSubmittedAt.getTime() - a.effectiveSubmittedAt.getTime(),
	);
	const anchorCard = newestFirst[requiredInterviewsCount - 1];
	const validUntil = anchorCard
		? addCalendarMonths(
				anchorCard.effectiveSubmittedAt,
				validityMonths,
			).toISOString()
		: null;

	return {
		status: "final",
		mentorScore,
		mentorPoints,
		maxMentorPoints,
		assessmentLevel,
		qualifyingInterviewsCount,
		requiredInterviewsCount,
		expiredInterviewsCount,
		validUntil,
		usedScorecardIds: selected.map((item) => item.scorecard.id),
		usedScores: selected.map((item) => item.effectiveScore),
		mustHaveFlags,
		validQualifyingScorecards,
	};
}

export const mentorScoreService = {
	SCORING_LEVEL_NORMALIZED_MAP,
	calculateScorecardOverallNormalized,
	determineMentorAssessmentLevel,
	calculateMentorScore,
};
