import { eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { skillNodes } from "../../db/schema/career-track.js";
import type {
	AiQualityCheckJson,
	InterviewQuestionBankItemJson,
	InterviewQuestionBankJson,
} from "../../db/schema/interview.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";

const DEFAULT_RUBRIC: InterviewQuestionBankItemJson["scoringGuide"] = [
	{
		level: "developing",
		label: "Developing",
		description:
			"Recalls terms vaguely, misses key trade-offs, or confuses core definitions.",
	},
	{
		level: "approaching",
		label: "Approaching",
		description:
			"Explains the main concept correctly but needs prompting on edge cases or practical impact.",
	},
	{
		level: "proficient",
		label: "Proficient",
		description:
			"Clearly explains the concept, connects it to real user/business cost, and handles follow-ups well.",
	},
	{
		level: "strong",
		label: "Strong",
		description:
			"Articulates clear trade-offs, quantifies choices, and anticipates failure modes.",
	},
];

function mapPackScoringGuideToRubric(
	packLevels?: ReadonlyArray<{
		level: 1 | 2 | 3 | 4;
		label: string;
		description: string;
	}>,
): InterviewQuestionBankItemJson["scoringGuide"] {
	if (packLevels?.length !== 4) {
		return DEFAULT_RUBRIC;
	}
	const levelKeyMap: Record<
		1 | 2 | 3 | 4,
		"developing" | "approaching" | "proficient" | "strong"
	> = {
		1: "developing",
		2: "approaching",
		3: "proficient",
		4: "strong",
	};
	return packLevels.map((lvl) => ({
		level: levelKeyMap[lvl.level],
		label: lvl.label,
		description: lvl.description,
	}));
}

function buildFallbackQuestionBank(params: {
	topicName: string;
	scoringGuide: InterviewQuestionBankItemJson["scoringGuide"];
}): InterviewQuestionBankItemJson[] {
	const { topicName, scoringGuide } = params;
	return [
		{
			id: "q-1",
			difficulty: "Core",
			prompt: `Explain the core trade-offs involved in ${topicName} when shipping to real users.`,
			referenceAnswer: `Define the primary goal of ${topicName}, contrast at least two design options, and tie the decision to observable user/business cost.`,
			requiredConcepts: [
				"Clear problem definition",
				"Concrete trade-off comparison",
			],
			commonMisconceptions: ["Memorizing definitions without trade-offs"],
			followUpQuestions: [
				"How would you validate that your chosen approach works in production?",
			],
			scoringGuide,
		},
		{
			id: "q-2",
			difficulty: "Core",
			prompt: `What assumptions in ${topicName} can silently break when inputs shift or skew?`,
			referenceAnswer: `Inspect data distribution shifts, minority slices, and hidden leakage or missingness assumptions before trusting headline summaries.`,
			requiredConcepts: ["Distribution shift awareness", "Sliced diagnostics"],
			commonMisconceptions: ["Relying on aggregate averages alone"],
			followUpQuestions: [
				"Which early warning signal would you monitor first?",
			],
			scoringGuide,
		},
		{
			id: "q-3",
			difficulty: "Applied",
			prompt: `Walk through how you prevent evaluation leakage or invalid testing in ${topicName}.`,
			referenceAnswer: `Scope stateful transforms to training splits only and use grouped or temporal validation boundaries when records correlate.`,
			requiredConcepts: ["Leakage-free pipelines", "Appropriate split design"],
			commonMisconceptions: ["Fitting preprocessors on the full dataset"],
			followUpQuestions: ["What happens when records share time or user IDs?"],
			scoringGuide,
		},
		{
			id: "q-4",
			difficulty: "Applied",
			prompt: `How would you diagnose a mismatch between offline results and online outcomes for ${topicName}?`,
			referenceAnswer: `Compare feature computation paths, inspect freshness/skew, review proxy metric alignment, and verify latency/error-rate guardrails.`,
			requiredConcepts: ["Training-serving skew", "Proxy vs business KPI"],
			commonMisconceptions: ["Blindly retraining before root-cause triage"],
			followUpQuestions: ["When would you roll back immediately?"],
			scoringGuide,
		},
		{
			id: "q-5",
			difficulty: "Scenario",
			prompt: `Your team must halve latency on a workflow using ${topicName} without losing reliability. Where do you start?`,
			referenceAnswer: `Profile bottlenecks first, separate fast retrieval/filtering from heavy computation, cache stable intermediates, and verify quality guardrails.`,
			requiredConcepts: ["Bottleneck profiling", "Quality-latency trade-off"],
			commonMisconceptions: ["Optimizing unmeasured paths blindly"],
			followUpQuestions: ["What fallback would you ship if budgets spike?"],
			scoringGuide,
		},
		{
			id: "q-6",
			difficulty: "Scenario",
			prompt: `How do you communicate a limitation or failure mode in ${topicName} to a non-technical stakeholder?`,
			referenceAnswer: `Frame the technical risk in terms of user impact, likelihood, concrete mitigation, and measurable thresholds for escalation.`,
			requiredConcepts: ["Clear stakeholder framing", "Measurable mitigation"],
			commonMisconceptions: ["Hiding uncertainty behind jargon"],
			followUpQuestions: ["What metric would earn stakeholder sign-off?"],
			scoringGuide,
		},
	];
}

export async function generateTopicInterviewQuestionBank(input: {
	actorUserId: string;
	careerTrackId: string;
	topicSkillNodeId: string;
	difficulty: "beginner" | "intermediate" | "advanced";
	durationMinutes?: number;
}): Promise<InterviewQuestionBankJson> {
	const db = getDb();
	const { activePack } = await getActiveTrackWithPack(input.careerTrackId);
	const [node] = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.id, input.topicSkillNodeId))
		.limit(1);

	const topicName = node?.name ?? "Core technical fundamentals";
	const scoringGuide = mapPackScoringGuideToRubric(
		activePack.scoringGuide?.levels,
	);

	try {
		const aiResult = await aiGatewayService.executeWorkflow({
			workflow: "peer_interview_guide",
			actorUserId: input.actorUserId,
			careerTrackId: input.careerTrackId,
			ragOptions: {
				skillNodeIds: [input.topicSkillNodeId],
			},
			input: {
				difficulty: input.difficulty,
				durationMinutes: input.durationMinutes ?? 30,
				focusTopics: [topicName],
			},
		});

		const generatedBank = aiResult.data.questionBank;
		if (generatedBank && generatedBank.length > 0) {
			return {
				packId: activePack.id,
				packVersion: activePack.version,
				topicName,
				questions: generatedBank.map((q) => ({
					...q,
					scoringGuide,
				})),
			};
		}
	} catch {
		// Fall back cleanly to deterministic RKP-scoped rubric bank so live rooms never start empty.
	}

	return {
		packId: activePack.id,
		packVersion: activePack.version,
		topicName,
		questions: buildFallbackQuestionBank({ topicName, scoringGuide }),
	};
}

export async function evaluatePeerScorecardFeedbackQuality(input: {
	actorUserId: string;
	careerTrackId: string;
	criteriaScores: Record<string, number>;
	strength: string;
	improvementPoint: string;
	assessmentNote?: string;
}): Promise<AiQualityCheckJson> {
	const aiResult = await aiGatewayService.executeWorkflow({
		workflow: "peer_feedback_quality",
		actorUserId: input.actorUserId,
		careerTrackId: input.careerTrackId,
		input: {
			criteriaScores: input.criteriaScores,
			strengthsText: input.strength,
			improvementsText: input.improvementPoint,
		},
	});

	return {
		isSpecific: aiResult.data.isSpecific,
		isConstructive: aiResult.data.isConstructive,
		isRelevant: aiResult.data.isRelevant,
		contributionScore: aiResult.data.contributionScore,
		...(aiResult.data.flaggedReason
			? { flaggedReason: aiResult.data.flaggedReason }
			: {}),
	};
}

export const interviewAiService = {
	generateTopicInterviewQuestionBank,
	evaluatePeerScorecardFeedbackQuality,
};
