import type { User } from "../../db/schema/auth.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import type {
	EligibilityGatesResult,
	MasteryCalculationResult,
	MentorScoreCalculationResult,
	UnlockThresholdsPayload,
} from "./scoring.types.js";

export interface EvaluateEligibilityGatesInput {
	enrollment: Enrollment;
	user: Pick<User, "emailVerifiedAt" | "phoneVerifiedAt">;
	preMentorScoreUnrounded: number;
	readinessScoreUnrounded: number;
	mastery: Pick<
		MasteryCalculationResult,
		| "requiredCheckpointsTotal"
		| "requiredCheckpointsPassed"
		| "missingCheckpointTopicIds"
		| "allRequiredCheckpointsPassed"
	>;
	mentor: Pick<
		MentorScoreCalculationResult,
		"status" | "mentorScore" | "qualifyingInterviewsCount"
	>;
	unlockThresholds: UnlockThresholdsPayload;
	asOfDate: Date;
}

/**
 * Evaluates all server-enforced Eligibility Gates using underlying unrounded scores
 * and versioned `unlock_thresholds` configuration (Doc §6.2, §7.10, §7.11, §7.17, §10.2–§10.3).
 */
export function evaluateEligibilityGates(
	input: EvaluateEligibilityGatesInput,
): EligibilityGatesResult {
	const {
		enrollment,
		user,
		preMentorScoreUnrounded,
		readinessScoreUnrounded,
		mastery,
		mentor,
		unlockThresholds,
		asOfDate,
	} = input;

	const isAccountVerified =
		user.emailVerifiedAt !== null || user.phoneVerifiedAt !== null;
	const hasValidMentorScore =
		mentor.status === "final" && mentor.mentorScore !== null;

	// 1. Professional Mock Interviews Gate (Doc §6.2 & §7.11)
	const activePaidPass = hasActivePaidPass(enrollment, asOfDate);
	const mockScoreThresholdMet =
		preMentorScoreUnrounded >= unlockThresholds.mockInterviewMinPreMentorScore;
	const checkpointsMet =
		!unlockThresholds.mockInterviewRequireAllCheckpoints ||
		mastery.allRequiredCheckpointsPassed;

	const mockMissingRequirements: string[] = [];
	if (!mockScoreThresholdMet) {
		mockMissingRequirements.push(
			`Pre-Mentor Score must be at least ${unlockThresholds.mockInterviewMinPreMentorScore}/60.`,
		);
	}
	if (!checkpointsMet) {
		mockMissingRequirements.push(
			`Pass all required Chapter Checkpoints (${mastery.requiredCheckpointsPassed}/${mastery.requiredCheckpointsTotal} passed).`,
		);
	}
	if (!activePaidPass) {
		mockMissingRequirements.push(
			"An active 3-Month Pass is required to unlock professional Mock Interviews.",
		);
	}

	const mockInterviewUnlocked =
		mockScoreThresholdMet && checkpointsMet && activePaidPass;

	// 2. Readiness Passport Gate (Doc §7.11 & §8.1 — human approval still required on issuance)
	const passportInterviewsMet =
		mentor.qualifyingInterviewsCount >=
		unlockThresholds.passportMinQualifyingInterviews;
	const passportMissingRequirements: string[] = [];
	if (!passportInterviewsMet) {
		passportMissingRequirements.push(
			`Complete at least ${unlockThresholds.passportMinQualifyingInterviews} qualifying professional Mock Interviews (${mentor.qualifyingInterviewsCount}/${unlockThresholds.passportMinQualifyingInterviews} completed).`,
		);
	}
	if (!hasValidMentorScore) {
		passportMissingRequirements.push("A valid Mentor Score is required.");
	}
	if (!isAccountVerified) {
		passportMissingRequirements.push(
			"A verified email address or phone number is required.",
		);
	}
	const passportEligibleForApproval =
		passportInterviewsMet && hasValidMentorScore && isAccountVerified;

	// 3. Verified Jobs Gate — Initial (95) vs Continued/Reopening (90), no subscription required (Doc §7.11, §7.17, §10.2–§10.3)
	const alreadyEverUnlocked = enrollment.verifiedJobsEverUnlocked;
	const verifiedJobsMode: "initial" | "continued" = alreadyEverUnlocked
		? "continued"
		: "initial";
	const applicableVerifiedJobsThreshold = alreadyEverUnlocked
		? unlockThresholds.verifiedJobsContinuedReadinessScore
		: unlockThresholds.verifiedJobsInitialReadinessScore;

	const verifiedJobsScoreMet =
		readinessScoreUnrounded >= applicableVerifiedJobsThreshold;
	const verifiedJobsInterviewsMet =
		mentor.qualifyingInterviewsCount >=
		unlockThresholds.verifiedJobsMinQualifyingInterviews;

	const verifiedJobsMissingRequirements: string[] = [];
	if (!verifiedJobsScoreMet) {
		verifiedJobsMissingRequirements.push(
			alreadyEverUnlocked
				? `Restore Readiness Score to at least ${applicableVerifiedJobsThreshold}/100 to maintain or reopen Verified Jobs access.`
				: `Reach an initial Readiness Score of at least ${applicableVerifiedJobsThreshold}/100 to unlock Verified Jobs.`,
		);
	}
	if (!verifiedJobsInterviewsMet) {
		verifiedJobsMissingRequirements.push(
			`Complete at least ${unlockThresholds.verifiedJobsMinQualifyingInterviews} qualifying professional Mock Interviews (${mentor.qualifyingInterviewsCount}/${unlockThresholds.verifiedJobsMinQualifyingInterviews} completed).`,
		);
	}
	if (!hasValidMentorScore) {
		verifiedJobsMissingRequirements.push("A valid Mentor Score is required.");
	}
	if (!isAccountVerified) {
		verifiedJobsMissingRequirements.push(
			"A verified email address or phone number is required.",
		);
	}

	const verifiedJobsUnlocked =
		verifiedJobsScoreMet &&
		verifiedJobsInterviewsMet &&
		hasValidMentorScore &&
		isAccountVerified;
	const verifiedJobsEverUnlocked = alreadyEverUnlocked || verifiedJobsUnlocked;

	return {
		mockInterviewUnlocked,
		verifiedJobsUnlocked,
		verifiedJobsEverUnlocked,
		mockInterviewGate: {
			unlocked: mockInterviewUnlocked,
			preMentorScoreUnrounded,
			requiredPreMentorScore: unlockThresholds.mockInterviewMinPreMentorScore,
			scoreThresholdMet: mockScoreThresholdMet,
			requireAllCheckpoints:
				unlockThresholds.mockInterviewRequireAllCheckpoints,
			requiredCheckpointsTotal: mastery.requiredCheckpointsTotal,
			requiredCheckpointsPassed: mastery.requiredCheckpointsPassed,
			missingCheckpointTopicIds: mastery.missingCheckpointTopicIds,
			checkpointsMet,
			hasActivePaidPass: activePaidPass,
			missingRequirements: mockMissingRequirements,
		},
		readinessPassportGate: {
			eligibleForApproval: passportEligibleForApproval,
			requiresHumanApproval: true,
			qualifyingInterviewsCount: mentor.qualifyingInterviewsCount,
			requiredInterviewsCount: unlockThresholds.passportMinQualifyingInterviews,
			hasValidMentorScore,
			isAccountVerified,
			missingRequirements: passportMissingRequirements,
		},
		verifiedJobsGate: {
			unlocked: verifiedJobsUnlocked,
			everUnlocked: verifiedJobsEverUnlocked,
			mode: verifiedJobsMode,
			readinessScoreUnrounded,
			applicableThreshold: applicableVerifiedJobsThreshold,
			initialThreshold: unlockThresholds.verifiedJobsInitialReadinessScore,
			continuedThreshold: unlockThresholds.verifiedJobsContinuedReadinessScore,
			scoreThresholdMet: verifiedJobsScoreMet,
			qualifyingInterviewsCount: mentor.qualifyingInterviewsCount,
			requiredInterviewsCount:
				unlockThresholds.verifiedJobsMinQualifyingInterviews,
			hasValidMentorScore,
			isAccountVerified,
			activeSubscriptionRequired: false,
			missingRequirements: verifiedJobsMissingRequirements,
		},
	};
}

export const eligibilityGateService = {
	evaluateEligibilityGates,
};
