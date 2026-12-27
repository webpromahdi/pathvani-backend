import { getDb } from "../../db/index.js";
import type {
	RoleKnowledgePack,
	SkillNode,
} from "../../db/schema/career-track.js";
import type {
	AchievementsJson,
	Enrollment,
	SkillMapJson,
} from "../../db/schema/enrollment.js";
import type { MustHaveFlagsJson } from "../../db/schema/interview.js";
import type { DailyScoreSnapshotJson } from "../../db/schema/sprint.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import {
	getActiveConfiguration,
	type TypedConfiguration,
} from "../configuration/configuration.service.js";
import type { ConfigurationPayloadMap } from "../configuration/configuration.validation.js";

export const DHAKA_TIMEZONE = "Asia/Dhaka";
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type ScoringWeightsPayload = ConfigurationPayloadMap["scoring_weights"];
export type UnlockThresholdsPayload =
	ConfigurationPayloadMap["unlock_thresholds"];
export type FreshnessRulesPayload = ConfigurationPayloadMap["freshness_rules"];
export type PracticeCreditsPayload =
	ConfigurationPayloadMap["practice_credits"];

export interface ScoringConfigBundle {
	scoringWeightsConfig: TypedConfiguration<"scoring_weights">;
	unlockThresholdsConfig: TypedConfiguration<"unlock_thresholds">;
	freshnessRulesConfig: TypedConfiguration<"freshness_rules">;
	practiceCreditsConfig: TypedConfiguration<"practice_credits">;
}

export type SkillMapStatus =
	| "not_assessed"
	| "needs_improvement"
	| "developing"
	| "proficient"
	| "mastered";

export type MentorAssessmentLevel = "developing" | "proficient" | "job_ready";

export async function loadScoringConfigBundle(
	careerTrackId: string,
	dbOrTx?: DbOrTx,
): Promise<ScoringConfigBundle> {
	if (dbOrTx && dbOrTx !== getDb()) {
		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			careerTrackId,
			dbOrTx,
		);
		const unlockThresholdsConfig = await getActiveConfiguration(
			"unlock_thresholds",
			careerTrackId,
			dbOrTx,
		);
		const freshnessRulesConfig = await getActiveConfiguration(
			"freshness_rules",
			careerTrackId,
			dbOrTx,
		);
		const practiceCreditsConfig = await getActiveConfiguration(
			"practice_credits",
			careerTrackId,
			dbOrTx,
		);
		return {
			scoringWeightsConfig,
			unlockThresholdsConfig,
			freshnessRulesConfig,
			practiceCreditsConfig,
		};
	}

	const [
		scoringWeightsConfig,
		unlockThresholdsConfig,
		freshnessRulesConfig,
		practiceCreditsConfig,
	] = await Promise.all([
		getActiveConfiguration("scoring_weights", careerTrackId, dbOrTx),
		getActiveConfiguration("unlock_thresholds", careerTrackId, dbOrTx),
		getActiveConfiguration("freshness_rules", careerTrackId, dbOrTx),
		getActiveConfiguration("practice_credits", careerTrackId, dbOrTx),
	]);

	return {
		scoringWeightsConfig,
		unlockThresholdsConfig,
		freshnessRulesConfig,
		practiceCreditsConfig,
	};
}

/**
 * Stabilizes tiny IEEE-754 floating-point noise (1e-15) while preserving
 * full underlying unrounded precision for eligibility comparisons (Doc §7.10).
 */
export function normalizeFloat(value: number): number {
	if (!Number.isFinite(value)) {
		return 0;
	}
	return Math.round(value * 1e9) / 1e9;
}

/**
 * Display rounding to 2 decimal places (used only for display and numeric(5,2) caches).
 * Eligibility checks MUST use unrounded values before calling this helper.
 */
export function roundTo2(value: number): number {
	if (!Number.isFinite(value)) {
		return 0;
	}
	return Math.round((normalizeFloat(value) + Number.EPSILON) * 100) / 100;
}

export function clamp(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) {
		return min;
	}
	return Math.min(max, Math.max(min, value));
}

export function parseNumeric(
	value: string | number | null | undefined,
): number {
	if (value === null || value === undefined) {
		return 0;
	}
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Converts a Date to a YYYY-MM-DD calendar date string in Asia/Dhaka (UTC+6, no DST).
 */
export function toDhakaDateString(date: Date): string {
	const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
	const year = shifted.getUTCFullYear();
	const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
	const day = String(shifted.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/**
 * Parses a YYYY-MM-DD calendar date string into a UTC midnight day-number
 * for exact, timezone-safe calendar-day arithmetic.
 */
export function parseCalendarDateToUtcMs(dateStr: string): number {
	const parts = dateStr.split("-");
	const year = Number(parts[0]);
	const month = Number(parts[1]);
	const day = Number(parts[2]);
	return Date.UTC(year, month - 1, day);
}

/**
 * Exact calendar day difference: endDate - startDate (positive when endDate > startDate).
 */
export function diffCalendarDays(startDate: string, endDate: string): number {
	return Math.round(
		(parseCalendarDateToUtcMs(endDate) - parseCalendarDateToUtcMs(startDate)) /
			MS_PER_DAY,
	);
}

/**
 * Adds a signed integer number of calendar days to a YYYY-MM-DD date string.
 */
export function addCalendarDays(dateStr: string, days: number): string {
	const ms = parseCalendarDateToUtcMs(dateStr) + days * MS_PER_DAY;
	const date = new Date(ms);
	const year = date.getUTCFullYear();
	const month = String(date.getUTCMonth() + 1).padStart(2, "0");
	const day = String(date.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/**
 * Adds calendar months in UTC, preserving end-of-month clamping.
 */
export function addCalendarMonths(date: Date, months: number): Date {
	const result = new Date(date.getTime());
	const originalDay = result.getUTCDate();
	result.setUTCDate(1);
	result.setUTCMonth(result.getUTCMonth() + months);
	const daysInTargetMonth = new Date(
		Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
	).getUTCDate();
	result.setUTCDate(Math.min(originalDay, daysInTargetMonth));
	return result;
}

export interface SkillMasteryBreakdown {
	skillNodeId: string;
	name: string;
	slug: string;
	weight: number;
	isMustHave: boolean;
	status: SkillMapStatus;
	baseMastery: number;
	bestScore: number;
	freshnessFactor: number;
	effectiveMastery: number;
	rawElapsedDays: number;
	pausedDays: number;
	expiredSuspensionDays: number;
	effectiveInactiveDays: number;
	decayDays: number;
	decaySuspended: boolean;
	lastPracticedAt: string | null;
	assessmentsCount: number;
	windowScoresUsed: number[];
	checkpointPassed: boolean;
	requiredCheckpointTopicsCount: number;
	passedCheckpointTopicsCount: number;
}

export interface TopicCheckpointStatus {
	topicNodeId: string;
	parentSkillNodeId: string | null;
	name: string;
	slug: string;
	isCheckpointRequired: boolean;
	checkpointPassed: boolean;
}

export interface MasteryCalculationResult {
	overallMastery: number;
	assessedSkillsCount: number;
	totalSkillsCount: number;
	totalWeight: number;
	skills: SkillMasteryBreakdown[];
	skillMap: SkillMapJson;
	topicCheckpoints: TopicCheckpointStatus[];
	requiredCheckpointsTotal: number;
	requiredCheckpointsPassed: number;
	missingCheckpointTopicIds: string[];
	allRequiredCheckpointsPassed: boolean;
	totalPassedCheckpointsCount: number;
	completedChaptersCount: number;
	decaySuspendedByPassExpiry: boolean;
}

export interface ConsistencyCalculationResult {
	consistencyScore: number;
	windowDays: number;
	halfLifeDays: number;
	activeDayMinMinutes: number;
	windowStartDate: string;
	windowEndDate: string;
	effectiveAsOfDate: string;
	plannedDaysCount: number;
	activeDaysInWindowCount: number;
	excludedDaysCount: number;
	totalLifetimeActiveDays: number;
	weightedActiveSum: number;
	weightedPlannedSum: number;
	ruleApplied: "weighted" | "pause_preserved" | "initialized";
	frozenByPassExpiry: boolean;
}

export interface PeerScoreCalculationResult {
	participationScore: number;
	performanceScore: number;
	contributionScore: number;
	compositeScore: number;
	peerPoints: number;
	maxPeerPoints: number;
	isPerformanceProvisional: boolean;
	distinctEvaluatorsCount: number;
	minDistinctEvaluators: number;
	eligiblePerformanceAssessmentsCount: number;
	excludedSamePartnerAssessmentsCount: number;
	evaluatedContributionScorecardsCount: number;
	totalCompletedPeerInterviewsCount: number;
	weeklyParticipation: Array<{
		weekIndex: number;
		startDate: string;
		endDate: string;
		candidateCount: number;
		interviewerCount: number;
		attainment: number;
		weight: number;
	}>;
	trustedInterviewerQualified: boolean;
	helpfulFeedbackQualified: boolean;
	interviewComebackQualified: boolean;
}

export interface MentorScoreCalculationResult {
	status: "pending" | "final";
	mentorScore: number | null;
	mentorPoints: number | null;
	maxMentorPoints: number;
	assessmentLevel: MentorAssessmentLevel | null;
	qualifyingInterviewsCount: number;
	requiredInterviewsCount: number;
	expiredInterviewsCount: number;
	validUntil: string | null;
	usedScorecardIds: string[];
	usedScores: number[];
	mustHaveFlags: MustHaveFlagsJson;
}

export interface EligibilityGatesResult {
	mockInterviewUnlocked: boolean;
	verifiedJobsUnlocked: boolean;
	verifiedJobsEverUnlocked: boolean;
	mockInterviewGate: {
		unlocked: boolean;
		preMentorScoreUnrounded: number;
		requiredPreMentorScore: number;
		scoreThresholdMet: boolean;
		requireAllCheckpoints: boolean;
		requiredCheckpointsTotal: number;
		requiredCheckpointsPassed: number;
		missingCheckpointTopicIds: string[];
		checkpointsMet: boolean;
		hasActivePaidPass: boolean;
		missingRequirements: string[];
	};
	readinessPassportGate: {
		eligibleForApproval: boolean;
		requiresHumanApproval: true;
		qualifyingInterviewsCount: number;
		requiredInterviewsCount: number;
		hasValidMentorScore: boolean;
		isAccountVerified: boolean;
		missingRequirements: string[];
	};
	verifiedJobsGate: {
		unlocked: boolean;
		everUnlocked: boolean;
		mode: "initial" | "continued";
		readinessScoreUnrounded: number;
		applicableThreshold: number;
		initialThreshold: number;
		continuedThreshold: number;
		scoreThresholdMet: boolean;
		qualifyingInterviewsCount: number;
		requiredInterviewsCount: number;
		hasValidMentorScore: boolean;
		isAccountVerified: boolean;
		activeSubscriptionRequired: false;
		missingRequirements: string[];
	};
}

export interface AchievementDefinition {
	code: string;
	category: "readiness" | "preparation" | "peer";
	title: string;
	description: string;
	passportEligible: boolean;
}

export interface AchievementCatalogItem extends AchievementDefinition {
	earned: boolean;
	earnedAt: string | null;
}

export interface AchievementsEvaluationResult {
	earned: AchievementsJson;
	newlyEarned: AchievementsJson;
	catalog: AchievementCatalogItem[];
}

export interface ScoringCalculationSnapshot {
	asOfDate: string;
	enrollmentId: string;
	userId: string;
	careerTrackId: string;
	configs: {
		scoringWeights: {
			id: string;
			version: number;
			mode: ScoringWeightsPayload["mode"];
			practiceWeight: number;
			peerWeight: number;
			mentorWeight: number;
		};
		unlockThresholds: {
			id: string;
			version: number;
		};
		freshnessRules: {
			id: string;
			version: number;
		};
		practiceCredits: {
			id: string;
			version: number;
		};
	};
	scores: {
		practicePointsUnrounded: number;
		practicePoints: number;
		practiceMaxPoints: number;
		peerPointsUnrounded: number;
		peerPoints: number;
		peerMaxPoints: number;
		preMentorScoreUnrounded: number;
		preMentorScore: number;
		preMentorMaxPoints: number;
		mentorScoreUnrounded: number | null;
		mentorScore: number | null;
		mentorPointsUnrounded: number | null;
		mentorPoints: number | null;
		mentorMaxPoints: number;
		readinessScoreUnrounded: number;
		readinessScore: number;
		readinessMaxPoints: number;
		isCompleteReadinessScore: boolean;
	};
	mastery: MasteryCalculationResult;
	consistency: ConsistencyCalculationResult;
	peer: PeerScoreCalculationResult;
	mentor: MentorScoreCalculationResult;
	gates: EligibilityGatesResult;
	achievements: AchievementsEvaluationResult;
	dailyScoreSnapshot: DailyScoreSnapshotJson;
	passState: {
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		hasActivePaidPass: boolean;
		isPassExpired: boolean;
		passStartedAt: Date | null;
		passExpiresAt: Date | null;
		decaySuspended: boolean;
	};
	xpAndEngagement: {
		xpTotal: number;
		practiceCredits: number;
		currentStreak: number;
		longestStreak: number;
	};
}

export interface TrackScoringContext {
	trackNodes: SkillNode[];
	activePack: RoleKnowledgePack | null;
}
