import type { AchievementsJson } from "../../db/schema/enrollment.js";
import type { EffectiveScoreLedgerEntry } from "./score-ledger.service.js";
import type {
	AchievementCatalogItem,
	AchievementDefinition,
	AchievementsEvaluationResult,
	ConsistencyCalculationResult,
	EligibilityGatesResult,
	MasteryCalculationResult,
	MentorScoreCalculationResult,
	PeerScoreCalculationResult,
	ScoringWeightsPayload,
	UnlockThresholdsPayload,
} from "./scoring.types.js";

/**
 * Platform Achievement catalog (Doc §7.14 & §5.11).
 * Achievements are permanent once legitimately earned and never removed.
 * Only applicable verified professional milestones are `passportEligible`.
 */
export const ACHIEVEMENT_CATALOG: readonly AchievementDefinition[] = [
	// Readiness Achievements (Doc §7.14)
	{
		code: "EXPLORER",
		category: "readiness",
		title: "Explorer",
		description: "Reach a Pre-Mentor Score of 40.",
		passportEligible: false,
	},
	{
		code: "BUILDER",
		category: "readiness",
		title: "Builder",
		description: "Reach the maximum Pre-Mentor Score of 60.",
		passportEligible: false,
	},
	{
		code: "INTERVIEW_READY",
		category: "readiness",
		title: "Interview Ready",
		description: "Open the Professional Mock Interview eligibility gate.",
		passportEligible: false,
	},
	{
		code: "VERIFIED",
		category: "readiness",
		title: "Verified",
		description:
			"Complete the required qualifying Professional Mock Interviews milestone.",
		passportEligible: true,
	},
	{
		code: "HIRE_READY",
		category: "readiness",
		title: "Hire Ready",
		description: "Achieve Verified Jobs eligibility.",
		passportEligible: true,
	},

	// Preparation Achievements (Doc §7.14)
	{
		code: "FIRST_CHAPTER_CHECKPOINT",
		category: "preparation",
		title: "First Chapter Checkpoint Passed",
		description: "Pass your first Career Quest Chapter Checkpoint.",
		passportEligible: false,
	},
	{
		code: "CAREER_QUEST_CHAPTER_COMPLETED",
		category: "preparation",
		title: "Career Quest Chapter Completed",
		description:
			"Complete all required Chapter Checkpoints for a Career Track skill.",
		passportEligible: false,
	},
	{
		code: "THIRTY_DAILY_QUESTS",
		category: "preparation",
		title: "Thirty Daily Quests Completed",
		description: "Complete 30 eligible Daily Quest assessments.",
		passportEligible: false,
	},
	{
		code: "SEVEN_ACTIVE_DAYS",
		category: "preparation",
		title: "Seven Active Preparation Days",
		description: "Accumulate 7 active preparation days.",
		passportEligible: false,
	},
	{
		code: "THIRTY_ACTIVE_DAYS",
		category: "preparation",
		title: "Thirty Active Preparation Days",
		description: "Accumulate 30 active preparation days.",
		passportEligible: false,
	},
	{
		code: "HUNDRED_ACTIVE_DAYS",
		category: "preparation",
		title: "One Hundred Active Preparation Days",
		description: "Accumulate 100 active preparation days.",
		passportEligible: false,
	},
	{
		code: "PREPARATION_COMEBACK",
		category: "preparation",
		title: "Preparation Comeback",
		description:
			"Return to active preparation after a break or restore a decayed skill.",
		passportEligible: false,
	},

	// Peer Achievements (Doc §7.14 & §5.11)
	{
		code: "FIRST_PEER_INTERVIEW",
		category: "peer",
		title: "First Peer Interview",
		description: "Complete your first Peer-to-Peer Mock Interview.",
		passportEligible: false,
	},
	{
		code: "TEN_PEER_INTERVIEWS",
		category: "peer",
		title: "Ten Peer Interviews Completed",
		description: "Complete 10 Peer-to-Peer Mock Interviews.",
		passportEligible: false,
	},
	{
		code: "TRUSTED_INTERVIEWER",
		category: "peer",
		title: "Trusted Interviewer",
		description:
			"Submit at least 3 high-quality AI-verified Peer Scorecards as an interviewer.",
		passportEligible: false,
	},
	{
		code: "HELPFUL_FEEDBACK",
		category: "peer",
		title: "Helpful Feedback",
		description:
			"Deliver specific, constructive, and relevant peer interview feedback.",
		passportEligible: false,
	},
	{
		code: "INTERVIEW_COMEBACK",
		category: "peer",
		title: "Interview Comeback",
		description:
			"Demonstrate strong improvement in a subsequent Peer Mock Interview.",
		passportEligible: false,
	},
] as const;

export interface EvaluateAchievementsInput {
	existingAchievements: AchievementsJson;
	preMentorScoreUnrounded: number;
	scoringWeights: ScoringWeightsPayload;
	unlockThresholds: UnlockThresholdsPayload;
	mastery: MasteryCalculationResult;
	consistency: ConsistencyCalculationResult;
	peer: PeerScoreCalculationResult;
	mentor: MentorScoreCalculationResult;
	gates: EligibilityGatesResult;
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[];
	preparationComebackQualified: boolean;
	asOfDate: Date;
}

/**
 * Evaluates permanent achievements monotonically:
 * - Preserves every previously earned achievement forever (Doc §7.14).
 * - Appends any newly qualified achievements with `earnedAt = asOfDate.toISOString()`.
 */
export function evaluateAchievements(
	input: EvaluateAchievementsInput,
): AchievementsEvaluationResult {
	const {
		existingAchievements,
		preMentorScoreUnrounded,
		scoringWeights,
		unlockThresholds,
		mastery,
		consistency,
		peer,
		mentor,
		gates,
		effectiveLedgerEntries,
		preparationComebackQualified,
		asOfDate,
	} = input;

	const earnedByCode = new Map<string, AchievementsJson[number]>();
	for (const existing of existingAchievements) {
		if (!earnedByCode.has(existing.code)) {
			earnedByCode.set(existing.code, existing);
		}
	}

	const dailyQuestsCompletedCount = effectiveLedgerEntries.filter(
		(entry) => entry.originalEntry.eventType === "daily_quest",
	).length;

	const preMentorMax =
		scoringWeights.practiceWeight + scoringWeights.peerWeight;
	const hasCompletedSkillChapter = mastery.skills.some(
		(skill) =>
			skill.requiredCheckpointTopicsCount > 0 && skill.checkpointPassed,
	);

	const qualifiedCodes: Record<string, boolean> = {
		// Readiness
		EXPLORER: preMentorScoreUnrounded >= 40,
		BUILDER: preMentorScoreUnrounded >= preMentorMax,
		INTERVIEW_READY: gates.mockInterviewUnlocked,
		VERIFIED:
			mentor.status === "final" &&
			mentor.mentorScore !== null &&
			mentor.qualifyingInterviewsCount >=
				unlockThresholds.passportMinQualifyingInterviews,
		HIRE_READY: gates.verifiedJobsUnlocked || gates.verifiedJobsEverUnlocked,

		// Preparation
		FIRST_CHAPTER_CHECKPOINT: mastery.totalPassedCheckpointsCount >= 1,
		CAREER_QUEST_CHAPTER_COMPLETED:
			hasCompletedSkillChapter || mastery.completedChaptersCount >= 1,
		THIRTY_DAILY_QUESTS: dailyQuestsCompletedCount >= 30,
		SEVEN_ACTIVE_DAYS: consistency.totalLifetimeActiveDays >= 7,
		THIRTY_ACTIVE_DAYS: consistency.totalLifetimeActiveDays >= 30,
		HUNDRED_ACTIVE_DAYS: consistency.totalLifetimeActiveDays >= 100,
		PREPARATION_COMEBACK: preparationComebackQualified,

		// Peer
		FIRST_PEER_INTERVIEW: peer.totalCompletedPeerInterviewsCount >= 1,
		TEN_PEER_INTERVIEWS: peer.totalCompletedPeerInterviewsCount >= 10,
		TRUSTED_INTERVIEWER: peer.trustedInterviewerQualified,
		HELPFUL_FEEDBACK: peer.helpfulFeedbackQualified,
		INTERVIEW_COMEBACK: peer.interviewComebackQualified,
	};

	const newlyEarned: AchievementsJson = [];
	const earnedTimestamp = asOfDate.toISOString();

	for (const def of ACHIEVEMENT_CATALOG) {
		if (earnedByCode.has(def.code)) {
			continue;
		}
		if (qualifiedCodes[def.code]) {
			const entry: AchievementsJson[number] = {
				code: def.code,
				category: def.category,
				title: def.title,
				earnedAt: earnedTimestamp,
				passportEligible: def.passportEligible,
			};
			earnedByCode.set(def.code, entry);
			newlyEarned.push(entry);
		}
	}

	const earned: AchievementsJson = Array.from(earnedByCode.values());
	const catalog: AchievementCatalogItem[] = ACHIEVEMENT_CATALOG.map((def) => {
		const earnedEntry = earnedByCode.get(def.code);
		return {
			...def,
			earned: Boolean(earnedEntry),
			earnedAt: earnedEntry?.earnedAt ?? null,
		};
	});

	return {
		earned,
		newlyEarned,
		catalog,
	};
}

export const achievementsService = {
	ACHIEVEMENT_CATALOG,
	evaluateAchievements,
};
