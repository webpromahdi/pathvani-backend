import type { SkillNode } from "../../db/schema/career-track.js";
import type {
	ChallengeEvaluationDetailJson,
	MissionAttempt,
	QuestChallengeJson,
	QuestChallengeRetryVariantJson,
	QuestMission,
} from "../../db/schema/quest-mission.js";
import type {
	AttemptSummaryView,
	CareerQuestResponseMode,
	LearnerSafeChallenge,
	LearnerSafeChallengeOption,
	LearnerSafeDiscoverStage,
	LearnerSafeMission,
	MissionPlayerStage,
} from "./career-quest.types.js";

const VALID_STAGES: ReadonlySet<string> = new Set([
	"brief",
	"discover",
	"challenge",
	"feedback",
	"summary",
]);

export function normalizePlayerStage(
	stage: string | null | undefined,
): MissionPlayerStage {
	if (stage && VALID_STAGES.has(stage)) {
		return stage as MissionPlayerStage;
	}
	return "brief";
}

export function resolveChallengeResponseMode(
	challenge: QuestChallengeJson,
	override?: QuestChallengeRetryVariantJson | null,
): CareerQuestResponseMode {
	if (override?.responseMode) {
		return override.responseMode;
	}
	if (challenge.responseMode) {
		return challenge.responseMode;
	}
	if (
		(challenge.correctOptionIds && challenge.correctOptionIds.length > 0) ||
		challenge.format === "multiple_choice"
	) {
		return challenge.correctOptionIds && challenge.correctOptionIds.length > 1
			? "multiple_choice"
			: "single_choice";
	}
	if (challenge.correctOptionId || challenge.challengeType === "mcq") {
		return "single_choice";
	}
	if (challenge.codeStarter || challenge.codeLanguage) {
		return "code_response";
	}
	return "text";
}

export function normalizeChoiceOptions(
	challenge: QuestChallengeJson,
	override?: QuestChallengeRetryVariantJson | null,
): LearnerSafeChallengeOption[] {
	const structured = override?.choiceOptions ?? challenge.choiceOptions;
	if (structured && structured.length > 0) {
		return structured.map((opt) => ({
			id: opt.id,
			label: opt.label,
		}));
	}
	if (challenge.options && challenge.options.length > 0) {
		return challenge.options.map((label, idx) => ({
			id: String.fromCharCode(97 + idx),
			label,
		}));
	}
	return [];
}

/**
 * Extracts evaluated per-challenge details from `attempt.savedState.evaluatedChallenges`
 * or finalized `attempt.aiEvaluation.perChallenge`.
 */
export function extractEvaluatedChallengesMap(
	attempt:
		| Pick<MissionAttempt, "savedState" | "aiEvaluation">
		| null
		| undefined,
): Map<string, ChallengeEvaluationDetailJson> {
	const map = new Map<string, ChallengeEvaluationDetailJson>();
	if (!attempt) {
		return map;
	}

	const saved = attempt.savedState?.evaluatedChallenges;
	if (saved && typeof saved === "object" && !Array.isArray(saved)) {
		for (const [challengeId, val] of Object.entries(
			saved as Record<string, unknown>,
		)) {
			if (val && typeof val === "object" && "challengeId" in val) {
				map.set(challengeId, val as ChallengeEvaluationDetailJson);
			}
		}
	}

	for (const detail of attempt.aiEvaluation?.perChallenge ?? []) {
		map.set(detail.challengeId, detail);
	}

	return map;
}

/**
 * Strictly learner-safe Mission serializer.
 * Guarantees that protected answer keys (`correctOptionId`, `correctOptionIds`,
 * `referenceAnswer`, `conceptCriteria`, `requiredConcepts`, `simplerPractice.correctOptionId`,
 * `simplerPractice.explanation`, unrevealed `hint`/`workedExample`, unrevealed `retryVariant`)
 * NEVER appear in learner responses before finalization or explicit assistance reveal.
 */
export function serializeMissionForLearner(params: {
	mission: QuestMission;
	activeOrViewedAttempt?: MissionAttempt | null;
	nodeById?: ReadonlyMap<string, SkillNode>;
}): LearnerSafeMission {
	const { mission, activeOrViewedAttempt, nodeById } = params;
	const content = mission.content;

	const attempt = activeOrViewedAttempt ?? null;
	const isFinalized =
		attempt !== null &&
		(attempt.status === "submitted" || attempt.status === "evaluated");
	const evaluatedMap = extractEvaluatedChallengesMap(attempt);

	const revealedHints = new Set<string>();
	const revealedWorkedExamples = new Set<string>();
	const revealedSimplerPractice = new Set<string>();

	for (const event of attempt?.assistanceEvents ?? []) {
		const targetKey = event.challengeId ?? "*";
		if (event.type === "hint") {
			revealedHints.add(targetKey);
		} else if (event.type === "worked_example") {
			revealedWorkedExamples.add(targetKey);
		} else if (event.type === "simpler_practice") {
			revealedSimplerPractice.add(targetKey);
		}
	}

	const retryOverrides = attempt?.retryChallengeOverrides ?? {};

	const challenges: LearnerSafeChallenge[] = content.challenges.map(
		(challenge, idx) => {
			const override = retryOverrides[challenge.id] ?? null;
			const responseMode = resolveChallengeResponseMode(challenge, override);
			const options = normalizeChoiceOptions(challenge, override);
			const evaluatedDetail = evaluatedMap.get(challenge.id) ?? null;
			const canRevealFeedback = isFinalized || evaluatedDetail !== null;

			const hintUnlocked =
				!mission.restrictsAssistanceDuringAttempt &&
				(revealedHints.has(challenge.id) || revealedHints.has("*"));
			const workedExampleUnlocked =
				!mission.restrictsAssistanceDuringAttempt &&
				(revealedWorkedExamples.has(challenge.id) ||
					revealedWorkedExamples.has("*"));
			const simplerPracticeUnlocked =
				!mission.restrictsAssistanceDuringAttempt &&
				(revealedSimplerPractice.has(challenge.id) ||
					revealedSimplerPractice.has("*"));

			return {
				id: challenge.id,
				shortTitle: challenge.shortTitle ?? `Challenge ${idx + 1}`,
				challengeType: challenge.challengeType,
				responseMode,
				prompt: override?.prompt ?? challenge.prompt,
				scenario: override?.scenario ?? challenge.scenario ?? null,
				code: override?.code ?? challenge.code ?? null,
				codeStarter:
					override?.code?.content ??
					challenge.codeStarter ??
					challenge.code?.content ??
					null,
				codeLanguage:
					override?.code?.language ??
					challenge.codeLanguage ??
					challenge.code?.language ??
					null,
				options,
				placeholder:
					challenge.placeholder ?? challenge.responseSpec?.placeholder ?? null,
				minWords:
					challenge.minWords ?? challenge.responseSpec?.minWords ?? null,
				maxLength:
					challenge.maxLength ?? challenge.responseSpec?.maxLength ?? null,
				maxPoints: challenge.maxPoints,
				hasHint:
					!mission.restrictsAssistanceDuringAttempt && Boolean(challenge.hint),
				hasWorkedExample:
					!mission.restrictsAssistanceDuringAttempt &&
					Boolean(challenge.workedExample),
				hasSimplerPractice:
					!mission.restrictsAssistanceDuringAttempt &&
					Boolean(challenge.simplerPractice),
				revealedHint: hintUnlocked ? (challenge.hint ?? null) : null,
				revealedWorkedExample: workedExampleUnlocked
					? (challenge.workedExample ?? null)
					: null,
				revealedSimplerPractice:
					simplerPracticeUnlocked && challenge.simplerPractice
						? {
								prompt: challenge.simplerPractice.prompt,
								options: challenge.simplerPractice.options.map((opt) => ({
									id: opt.id,
									label: opt.label,
								})),
							}
						: null,
				isRetryVariant: override !== null,
				isEvaluated: evaluatedDetail !== null,
				evaluation: canRevealFeedback ? evaluatedDetail : null,
				followUpQuestions: canRevealFeedback
					? (challenge.followUpQuestions ?? [])
					: [],
			};
		},
	);

	const rawDiscover = content.discoverStage;
	const discoverStage: LearnerSafeDiscoverStage | null = rawDiscover
		? {
				definition: rawDiscover.definition,
				conceptCards: rawDiscover.conceptCards ?? [],
				workedExample: rawDiscover.workedExample ?? null,
				keyPrinciples: rawDiscover.keyPrinciples ?? [],
				terminology:
					rawDiscover.terminologyItems &&
					rawDiscover.terminologyItems.length > 0
						? rawDiscover.terminologyItems
						: (rawDiscover.terminology ?? []).map((entry) => {
								const sep = entry.indexOf(":");
								if (sep > 0) {
									return {
										term: entry.slice(0, sep).trim(),
										meaning: entry.slice(sep + 1).trim(),
									};
								}
								return { term: entry, meaning: entry };
							}),
				example: rawDiscover.example ?? null,
				codeExample: rawDiscover.codeExample ?? null,
				commonMisconceptions: rawDiscover.commonMisconceptions ?? [],
				whenUsed: rawDiscover.whenUsed ?? null,
				interviewAngle: rawDiscover.interviewAngle ?? null,
				recommendedResources: rawDiscover.recommendedResources ?? [],
			}
		: null;

	const skillNode = mission.skillNodeId
		? nodeById?.get(mission.skillNodeId)
		: undefined;
	const chapterNode = mission.chapterNodeId
		? nodeById?.get(mission.chapterNodeId)
		: undefined;
	const conceptNode = mission.conceptNodeId
		? nodeById?.get(mission.conceptNodeId)
		: undefined;

	return {
		id: mission.id,
		careerTrackId: mission.careerTrackId,
		packId: mission.packId,
		packVersion: mission.packVersion ?? null,
		contentVersion: mission.contentVersion,
		scoringGuideRef: mission.scoringGuideRef ?? content.scoringGuideRef ?? null,
		skillNodeId: mission.skillNodeId,
		skillName: skillNode?.name ?? null,
		skillSlug: skillNode?.slug ?? null,
		chapterNodeId: mission.chapterNodeId,
		chapterName: chapterNode?.name ?? null,
		conceptNodeId: mission.conceptNodeId,
		conceptName: conceptNode?.name ?? null,
		missionType: mission.missionType,
		difficulty: mission.difficulty,
		title: mission.title,
		briefHeadline: content.briefHeadline ?? mission.title,
		missionBrief: content.missionBrief,
		workplaceContext: content.workplaceContext ?? null,
		expectedOutcome: content.expectedOutcome ?? null,
		learningOutcomes: content.learningOutcomes ?? [],
		estimatedMinutes:
			mission.estimatedMinutes ?? content.estimatedMinutes ?? 10,
		passThreshold: mission.passThreshold,
		maxPoints: Number(mission.maxPoints),
		maxXp: mission.maxXp,
		challengeCount: challenges.length,
		restrictsAssistanceDuringAttempt: mission.restrictsAssistanceDuringAttempt,
		isScoringEligibleMission:
			mission.reviewStatus === "approved" &&
			mission.validationStatus === "passed",
		reviewStatus: mission.reviewStatus,
		validationStatus: mission.validationStatus,
		questDate: mission.questDate ?? null,
		sortOrder: mission.sortOrder,
		discoverStage,
		challenges,
	};
}

export function serializeAttemptForLearner(
	attempt: MissionAttempt,
): AttemptSummaryView {
	const evaluatedMap = extractEvaluatedChallengesMap(attempt);
	const isFinalized =
		attempt.status === "submitted" || attempt.status === "evaluated";

	return {
		id: attempt.id,
		missionId: attempt.missionId,
		attemptNumber: attempt.attemptNumber,
		status: attempt.status,
		currentStage: normalizePlayerStage(attempt.currentStage),
		currentQuestionIndex: attempt.currentQuestionIndex,
		version: attempt.version,
		isIndependent: attempt.isIndependent,
		isScoringEligible: attempt.isScoringEligible,
		isEquivalentRetry: attempt.isEquivalentRetry,
		parentAttemptId: attempt.parentAttemptId,
		usedHint: attempt.usedHint,
		usedWorkedExample: attempt.usedWorkedExample,
		usedReview: attempt.usedReview,
		usedSimplerPractice: attempt.usedSimplerPractice,
		assistanceEvents: attempt.assistanceEvents ?? [],
		responses: attempt.responses ?? {},
		evaluatedChallengeIds: Array.from(evaluatedMap.keys()),
		score: attempt.score !== null ? Number(attempt.score) : null,
		passed: attempt.passed,
		xpAwarded: attempt.xpAwarded,
		xpCapNote: attempt.xpCapNote ?? null,
		packId: attempt.packId,
		packVersion: attempt.packVersion ?? null,
		contentVersion: attempt.contentVersion ?? null,
		startedAt: attempt.startedAt.toISOString(),
		submittedAt: attempt.submittedAt ? attempt.submittedAt.toISOString() : null,
		lastSavedAt: attempt.lastSavedAt ? attempt.lastSavedAt.toISOString() : null,
		evaluation: isFinalized ? (attempt.aiEvaluation ?? null) : null,
	};
}
