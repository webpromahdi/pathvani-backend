import type { Enrollment } from "../../db/schema/enrollment.js";
import type { MockInterview, Scorecard } from "../../db/schema/interview.js";
import { isPassExpired } from "../../middleware/require-enrollment.js";
import { computeConsistencyWeight } from "./consistency.service.js";
import type { EffectiveScoreLedgerEntry } from "./score-ledger.service.js";
import {
	addCalendarDays,
	clamp,
	diffCalendarDays,
	normalizeFloat,
	type PeerScoreCalculationResult,
	type PracticeCreditsPayload,
	parseNumeric,
	type ScoringWeightsPayload,
	toDhakaDateString,
} from "./scoring.types.js";

export interface EffectiveScorecard {
	scorecard: Scorecard;
	rootScorecardId: string;
	effectiveSubmittedAt: Date;
	effectiveScore: number;
}

export interface CalculatePeerScoreInput {
	enrollment: Enrollment;
	interviews: readonly MockInterview[];
	scorecardsList: readonly Scorecard[];
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[];
	scoringWeights: ScoringWeightsPayload;
	practiceCredits: PracticeCreditsPayload;
	asOfDate: Date;
}

/**
 * Builds a map of scorecardId -> corrected normalizedScore from any append-only
 * `scorecard_correction` ledger entries that superseded a scorecard's ledger entry.
 */
export function buildScorecardLedgerOverrides(
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[],
	targetEventType: "peer_scorecard" | "mentor_scorecard",
): Map<string, number> {
	const overrides = new Map<string, number>();

	for (const entry of effectiveLedgerEntries) {
		if (entry.originalEntry.eventType !== targetEventType) {
			continue;
		}
		if (!entry.latestCorrection) {
			continue;
		}
		if (entry.originalEntry.scorecardId) {
			overrides.set(
				entry.originalEntry.scorecardId,
				entry.effectiveNormalizedScore,
			);
		}
		const inputs = entry.latestCorrection.evidence.calculationInputs;
		if (inputs && typeof inputs.supersedingScorecardId === "string") {
			overrides.set(
				inputs.supersedingScorecardId,
				entry.effectiveNormalizedScore,
			);
		}
	}

	return overrides;
}

/**
 * Resolves append-only Scorecard Correction chains (`supersedesId`) while preserving
 * each scorecard's original chronological submission timestamp (`rootSubmittedAt`)
 * and applying any Score Ledger correction overrides.
 */
export function resolveEffectiveScorecards(
	scorecardsList: readonly Scorecard[],
	ledgerOverrides: ReadonlyMap<string, number> = new Map(),
): EffectiveScorecard[] {
	const byId = new Map<string, Scorecard>(
		scorecardsList.map((sc) => [sc.id, sc]),
	);
	const supersededIds = new Set<string>();
	for (const sc of scorecardsList) {
		if (sc.supersedesId) {
			supersededIds.add(sc.supersedesId);
		}
	}

	const resolved: EffectiveScorecard[] = [];
	for (const sc of scorecardsList) {
		if (supersededIds.has(sc.id)) {
			continue;
		}

		// Walk back to root scorecard to preserve original chronological position
		let root = sc;
		const visited = new Set<string>([sc.id]);
		while (root.supersedesId && byId.has(root.supersedesId)) {
			if (visited.has(root.supersedesId)) {
				break;
			}
			visited.add(root.supersedesId);
			const parent = byId.get(root.supersedesId);
			if (!parent) {
				break;
			}
			root = parent;
		}

		const overrideScore =
			ledgerOverrides.get(sc.id) ?? ledgerOverrides.get(root.id);
		const effectiveScore = clamp(
			overrideScore ?? parseNumeric(sc.overallNormalized),
			0,
			100,
		);

		resolved.push({
			scorecard: sc,
			rootScorecardId: root.id,
			effectiveSubmittedAt: root.submittedAt,
			effectiveScore: normalizeFloat(effectiveScore),
		});
	}

	resolved.sort(
		(a, b) =>
			a.effectiveSubmittedAt.getTime() - b.effectiveSubmittedAt.getTime() ||
			a.scorecard.id.localeCompare(b.scorecard.id),
	);

	return resolved;
}

/**
 * Computes a trimmed average of the last `lastCount` assessments (Doc §5.8):
 * - 0 observations -> 0
 * - 1–2 observations (provisional initialization) -> arithmetic mean
 * - >= 3 observations -> drops 1 lowest and 1 highest, averages the remaining middle scores
 */
export function computeTrimmedAverage(
	scores: readonly number[],
	lastCount: number,
): number {
	if (scores.length === 0) {
		return 0;
	}
	const recent = scores.slice(-lastCount);
	if (recent.length < 3) {
		const sum = recent.reduce((acc, value) => acc + value, 0);
		return normalizeFloat(clamp(sum / recent.length, 0, 100));
	}
	const sortedAsc = [...recent].sort((a, b) => a - b);
	const trimmed = sortedAsc.slice(1, sortedAsc.length - 1);
	const sum = trimmed.reduce((acc, value) => acc + value, 0);
	return normalizeFloat(clamp(sum / trimmed.length, 0, 100));
}

/**
 * Computes the 3-component Peer Score (Participation 40%, Performance 45%,
 * Contribution 15%) and resulting Peer Readiness Points (Doc §5.8, §5.9, §7.7).
 */
export function calculatePeerScore(
	input: CalculatePeerScoreInput,
): PeerScoreCalculationResult {
	const {
		enrollment,
		interviews,
		scorecardsList,
		effectiveLedgerEntries,
		scoringWeights,
		practiceCredits,
		asOfDate,
	} = input;

	const userId = enrollment.userId;
	const trackId = enrollment.careerTrackId;

	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";
	const rawAsOfDateStr = toDhakaDateString(asOfDate);
	let effectiveAsOfDateStr = rawAsOfDateStr;
	if (passExpired && enrollment.passExpiresAt !== null) {
		const expiryStr = toDhakaDateString(enrollment.passExpiresAt);
		if (expiryStr < rawAsOfDateStr) {
			effectiveAsOfDateStr = expiryStr;
		}
	}

	const peerInterviews = interviews.filter(
		(interview) =>
			interview.interviewType === "peer" &&
			interview.careerTrackId === trackId &&
			interview.status === "completed" &&
			interview.isScored !== false &&
			(interview.candidateUserId === userId ||
				interview.interviewerUserId === userId),
	);

	const interviewById = new Map<string, MockInterview>(
		interviews.map((interview) => [interview.id, interview]),
	);

	// Only credit interviewer participation when the evaluator actually submitted a Peer Scorecard (F-36)
	const evaluatedPeerInterviewIds = new Set<string>(
		scorecardsList
			.filter(
				(sc) =>
					sc.scorecardType === "peer" &&
					sc.evaluatorUserId === userId &&
					sc.interviewId !== null,
			)
			.map((sc) => sc.interviewId as string),
	);

	// 1. Participation (4 rolling weeks, recent weeks weighted higher via half-life)
	const weeklyParticipation: PeerScoreCalculationResult["weeklyParticipation"] =
		[];
	let weightedParticipationSum = 0;
	let participationWeightTotal = 0;

	for (let weekIndex = 0; weekIndex < 4; weekIndex += 1) {
		const endDate = addCalendarDays(effectiveAsOfDateStr, -(weekIndex * 7));
		const startDate = addCalendarDays(endDate, -6);
		const weight = computeConsistencyWeight(
			weekIndex * 7,
			scoringWeights.consistencyHalfLifeDays,
		);

		let candidateCount = 0;
		let interviewerCount = 0;

		for (const interview of peerInterviews) {
			const interviewDate = toDhakaDateString(interview.scheduledStartAt);
			if (interviewDate < startDate || interviewDate > endDate) {
				continue;
			}
			const submittedScorecard = evaluatedPeerInterviewIds.has(interview.id);
			// Completed role-swap satisfies candidate target, and interviewer target once scorecard is submitted (Doc §5.8, F-36)
			if (interview.peerFormat === "role_swap") {
				candidateCount += 1;
				if (submittedScorecard) {
					interviewerCount += 1;
				}
			} else {
				if (interview.candidateUserId === userId) {
					candidateCount += 1;
				}
				if (interview.interviewerUserId === userId && submittedScorecard) {
					interviewerCount += 1;
				}
			}
		}

		// Target: 1 candidate + 1 interviewer per week (2 role participations)
		const attainment = Math.min(
			1,
			(Math.min(1, candidateCount) + Math.min(1, interviewerCount)) / 2,
		);

		weightedParticipationSum += attainment * weight;
		participationWeightTotal += weight;

		weeklyParticipation.push({
			weekIndex,
			startDate,
			endDate,
			candidateCount,
			interviewerCount,
			attainment: normalizeFloat(attainment),
			weight: normalizeFloat(weight),
		});
	}

	const participationScore =
		participationWeightTotal > 0
			? normalizeFloat(
					clamp(
						(100 * weightedParticipationSum) / participationWeightTotal,
						0,
						100,
					),
				)
			: 0;

	// 2. Performance (candidate peer scorecards, trimmed mean of last N, anti-collusion cap)
	const peerLedgerOverrides = buildScorecardLedgerOverrides(
		effectiveLedgerEntries,
		"peer_scorecard",
	);

	const candidatePeerScorecardsRaw = scorecardsList.filter(
		(sc) =>
			sc.scorecardType === "peer" &&
			sc.candidateUserId === userId &&
			sc.careerTrackId === trackId,
	);
	const effectiveCandidateScorecards = resolveEffectiveScorecards(
		candidatePeerScorecardsRaw,
		peerLedgerOverrides,
	).filter((item) => {
		if (!item.scorecard.interviewId) {
			return true;
		}
		const interview = interviewById.get(item.scorecard.interviewId);
		return (
			!interview ||
			(interview.status === "completed" && interview.isScored !== false)
		);
	});

	// Enforce anti-collusion rule: max N scored interviews with same partner in 28-day window (Doc §5.9)
	const samePartnerLimit =
		practiceCredits.maxScoredInterviewsSamePartnerIn28Days;
	const partnerWindowDays = scoringWeights.consistencyWindowDays;
	const acceptedDatesByPartner = new Map<string, string[]>();
	const eligiblePerformanceScorecards: EffectiveScorecard[] = [];
	let excludedSamePartnerAssessmentsCount = 0;

	for (const item of effectiveCandidateScorecards) {
		const evaluatorId = item.scorecard.evaluatorUserId;
		const itemDate = toDhakaDateString(item.effectiveSubmittedAt);
		const priorDates = acceptedDatesByPartner.get(evaluatorId) ?? [];
		const recentWithSamePartner = priorDates.filter(
			(prevDate) =>
				diffCalendarDays(prevDate, itemDate) >= 0 &&
				diffCalendarDays(prevDate, itemDate) < partnerWindowDays,
		);

		if (recentWithSamePartner.length >= samePartnerLimit) {
			excludedSamePartnerAssessmentsCount += 1;
			continue;
		}

		priorDates.push(itemDate);
		acceptedDatesByPartner.set(evaluatorId, priorDates);
		eligiblePerformanceScorecards.push(item);
	}

	const distinctEvaluators = new Set(
		eligiblePerformanceScorecards.map((item) => item.scorecard.evaluatorUserId),
	);
	const distinctEvaluatorsCount = distinctEvaluators.size;
	const isPerformanceProvisional =
		distinctEvaluatorsCount < scoringWeights.peerMinDistinctEvaluators ||
		eligiblePerformanceScorecards.length < 3;

	const performanceScore = computeTrimmedAverage(
		eligiblePerformanceScorecards.map((item) => item.effectiveScore),
		scoringWeights.peerTrimmedLast,
	);

	// Interview Comeback signal: score < 60 followed later by score >= 75
	let sawLowPeerScore = false;
	let interviewComebackQualified = false;
	for (const item of eligiblePerformanceScorecards) {
		if (item.effectiveScore < 60) {
			sawLowPeerScore = true;
		} else if (sawLowPeerScore && item.effectiveScore >= 75) {
			interviewComebackQualified = true;
		}
	}

	// 3. Contribution (as interviewer, based on AI feedback quality check scores)
	const interviewerPeerScorecardsRaw = scorecardsList.filter(
		(sc) =>
			sc.scorecardType === "peer" &&
			sc.evaluatorUserId === userId &&
			sc.careerTrackId === trackId,
	);
	const effectiveInterviewerScorecards = resolveEffectiveScorecards(
		interviewerPeerScorecardsRaw,
		new Map(),
	).filter((item) => {
		if (!item.scorecard.interviewId) {
			return true;
		}
		const interview = interviewById.get(item.scorecard.interviewId);
		return (
			!interview ||
			(interview.status === "completed" && interview.isScored !== false)
		);
	});

	const recentContributionScorecards = effectiveInterviewerScorecards.slice(
		-scoringWeights.peerTrimmedLast,
	);

	const contributionScores: number[] = recentContributionScorecards.map(
		(item) => {
			const quality = item.scorecard.aiQualityCheck;
			if (quality) {
				return clamp(quality.contributionScore, 0, 100);
			}
			const hasStructuredFeedback =
				item.scorecard.strength.trim().length > 0 &&
				item.scorecard.improvementPoint.trim().length > 0 &&
				item.scorecard.assessmentNote.trim().length > 0;
			return hasStructuredFeedback ? 50 : 0;
		},
	);

	const contributionScore =
		contributionScores.length > 0
			? normalizeFloat(
					clamp(
						contributionScores.reduce((acc, value) => acc + value, 0) /
							contributionScores.length,
						0,
						100,
					),
				)
			: 0;

	const qualityPassedInterviewerCards = effectiveInterviewerScorecards.filter(
		(item) => {
			const q = item.scorecard.aiQualityCheck;
			return Boolean(q?.isSpecific && q.isConstructive && q.isRelevant);
		},
	);

	const trustedInterviewerAvg =
		qualityPassedInterviewerCards.length > 0
			? qualityPassedInterviewerCards.reduce(
					(acc, item) =>
						acc + (item.scorecard.aiQualityCheck?.contributionScore ?? 0),
					0,
				) / qualityPassedInterviewerCards.length
			: 0;

	const trustedInterviewerQualified =
		qualityPassedInterviewerCards.length >= 3 && trustedInterviewerAvg >= 80;

	const helpfulFeedbackQualified = qualityPassedInterviewerCards.some(
		(item) => (item.scorecard.aiQualityCheck?.contributionScore ?? 0) >= 85,
	);

	// 4. Composite & Peer Points (Doc §7.7)
	const { participation, performance, contribution } =
		scoringWeights.peerInternal;
	const compositeScore = normalizeFloat(
		clamp(
			participation * participationScore +
				performance * performanceScore +
				contribution * contributionScore,
			0,
			100,
		),
	);

	const maxPeerPoints = scoringWeights.peerWeight;
	const peerPoints = normalizeFloat(
		clamp((compositeScore * maxPeerPoints) / 100, 0, maxPeerPoints),
	);

	return {
		participationScore,
		performanceScore,
		contributionScore,
		compositeScore,
		peerPoints,
		maxPeerPoints,
		isPerformanceProvisional,
		distinctEvaluatorsCount,
		minDistinctEvaluators: scoringWeights.peerMinDistinctEvaluators,
		eligiblePerformanceAssessmentsCount: eligiblePerformanceScorecards.length,
		excludedSamePartnerAssessmentsCount,
		evaluatedContributionScorecardsCount: recentContributionScorecards.length,
		totalCompletedPeerInterviewsCount: peerInterviews.length,
		weeklyParticipation,
		trustedInterviewerQualified,
		helpfulFeedbackQualified,
		interviewComebackQualified,
	};
}

export const peerScoreService = {
	buildScorecardLedgerOverrides,
	resolveEffectiveScorecards,
	computeTrimmedAverage,
	calculatePeerScore,
};
