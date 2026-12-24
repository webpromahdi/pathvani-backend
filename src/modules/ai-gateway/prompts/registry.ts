import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { z } from "zod";
import type { AiModelTier } from "../../../lib/ai/ai-model.factory.js";
import {
	compactCvText,
	redactPiiFromText,
} from "../../../lib/ai/pii-sanitizer.js";
import { truncateToTokenBudget } from "../../../lib/ai/token-budget.js";
import {
	type AiCoachReplyOutput,
	aiCoachReplyOutputSchema,
	type CvAnalysisOutput,
	cvAnalysisOutputSchema,
	type DiagnosticQuestionSetOutput,
	type DiagnosticSkillGapV2Output,
	diagnosticQuestionSetOutputSchema,
	diagnosticSkillGapV2OutputSchema,
	type MissionEvaluationOutput,
	missionEvaluationOutputSchema,
	type PeerFeedbackQualityOutput,
	type PeerInterviewGuideOutput,
	peerFeedbackQualityOutputSchema,
	peerInterviewGuideOutputSchema,
	type SprintPlanRecommendationsOutput,
	sprintPlanRecommendationsOutputSchema,
} from "../ai-gateway.validation.js";
import type { RetrievedPackContext } from "../rag.service.js";
import { PATHVANI_BASE_SYSTEM_RULES } from "./base-rules.js";

export type AiQuotaBucket = "general" | "coach" | "cv_analysis";

export interface DiagnosticSkillGapInput {
	careerTrackTitle: string;
	intakeSummary?: string;
	cvText?: string;
	assessmentAreas: Array<{
		id: string;
		skillNodeId: string | null;
		title: string;
		description: string;
	}>;
	answeredQuestions: Array<{
		questionId: string;
		questionNumber: number;
		skillNodeId: string;
		areaId: string;
		topic: string;
		prompt: string;
		learnerAnswer: string;
		referenceAnswer: string;
		requiredConcepts: string[];
		commonMisconceptions: string[];
	}>;
	unansweredQuestions: Array<{
		questionId: string;
		questionNumber: number;
		skillNodeId: string | null;
		areaId: string;
		topic: string;
	}>;
}

export interface DiagnosticQuestionSetInput {
	questionCount?: number;
	estimatedMinutes?: number;
	targetDifficulty?: "beginner" | "intermediate" | "advanced";
	assessmentAreas?: Array<{
		id: string;
		skillNodeId?: string | null;
		title: string;
		description?: string;
	}>;
	focusTopics?: string[];
}

export interface MissionEvaluationInput {
	missionTitle: string;
	difficulty: string;
	challengePrompt: string;
	referenceAnswer: string;
	requiredConcepts: string[];
	commonMisconceptions?: string[];
	learnerResponse: string;
}

export interface PeerInterviewGuideInput {
	difficulty: "beginner" | "intermediate" | "advanced";
	durationMinutes: number;
	focusTopics?: string[];
}

export interface PeerFeedbackQualityInput {
	strengthsText: string;
	improvementsText: string;
	criteriaScores: Record<string, number>;
}

export interface AiCoachReplyInput {
	learnerMessage: string;
	recentTurns?: Array<{ role: "learner" | "coach"; content: string }>;
	weakSkillSummaries?: string[];
	sprintSummary?: string;
}

export interface CvAnalysisInput {
	cvText: string;
	targetRole?: string;
	jobDescription?: string;
}

export interface SprintPlanRecommendationsInput {
	careerTrackTitle: string;
	preparationGoal:
		| "balanced"
		| "fundamentals"
		| "problem_solving"
		| "interview_performance"
		| "upcoming_interview";
	preferredPace: "relaxed" | "standard" | "intensive";
	upcomingInterviewDate?: string | null;
	weeklyMinutes: number;
	assessedWeakSkills: Array<{
		skillNodeId: string;
		name: string;
		score: number | null;
		status: string;
		isMustHave: boolean;
	}>;
	assessedStrongSkills: Array<{
		skillNodeId: string;
		name: string;
		score: number | null;
	}>;
	unassessedAreaTitles: string[];
	diagnosticPriorities: Array<{
		rank: number;
		title: string;
		skillNodeId: string;
	}>;
	missingCheckpointNames: string[];
	recentFeedbackPoints?: string[];
	customGoalsText?: string;
}

export interface AiWorkflowInputMap {
	diagnostic_skill_gap: DiagnosticSkillGapInput;
	diagnostic_question_set: DiagnosticQuestionSetInput;
	mission_evaluation: MissionEvaluationInput;
	peer_interview_guide: PeerInterviewGuideInput;
	peer_feedback_quality: PeerFeedbackQualityInput;
	ai_coach_reply: AiCoachReplyInput;
	cv_analysis: CvAnalysisInput;
	sprint_plan_recommendations: SprintPlanRecommendationsInput;
}

export interface AiWorkflowOutputMap {
	diagnostic_skill_gap: DiagnosticSkillGapV2Output;
	diagnostic_question_set: DiagnosticQuestionSetOutput;
	mission_evaluation: MissionEvaluationOutput;
	peer_interview_guide: PeerInterviewGuideOutput;
	peer_feedback_quality: PeerFeedbackQualityOutput;
	ai_coach_reply: AiCoachReplyOutput;
	cv_analysis: CvAnalysisOutput;
	sprint_plan_recommendations: SprintPlanRecommendationsOutput;
}

export type AiWorkflowName = keyof AiWorkflowInputMap;

export interface PromptDefinition<W extends AiWorkflowName> {
	workflow: W;
	promptVersion: string;
	tier: AiModelTier;
	maxOutputTokens: number;
	maxDynamicInputTokens: number;
	quotaBucket: AiQuotaBucket;
	cacheable: boolean;
	outputSchema: z.ZodType<AiWorkflowOutputMap[W]>;
	staticWorkflowInstructions: string;
	buildDynamicUserContent: (
		input: AiWorkflowInputMap[W],
		options: { redactPii: boolean },
	) => string;
	buildCacheKeyParts?: (input: AiWorkflowInputMap[W]) => string;
	sandboxGenerator: (
		input: AiWorkflowInputMap[W],
		rag: RetrievedPackContext,
	) => AiWorkflowOutputMap[W];
}

function maybeRedact(text: string, redactPii: boolean): string {
	return redactPii ? redactPiiFromText(text) : text;
}

function computeKeywordOverlapScore(
	response: string,
	requiredConcepts: string[],
): { score: number; matched: string[]; missing: string[] } {
	const lower = response.toLowerCase();
	const matched: string[] = [];
	const missing: string[] = [];

	for (const concept of requiredConcepts) {
		const tokens = concept
			.toLowerCase()
			.split(/[^a-z0-9+#]+/)
			.filter((t) => t.length >= 3);
		const hit =
			tokens.length === 0
				? lower.includes(concept.toLowerCase())
				: tokens.some((token) => lower.includes(token));
		if (hit) {
			matched.push(concept);
		} else {
			missing.push(concept);
		}
	}

	if (requiredConcepts.length === 0) {
		const wordCount = response.trim().split(/\s+/).filter(Boolean).length;
		const fallbackScore = Math.min(100, Math.max(20, wordCount * 4));
		return { score: fallbackScore, matched: [], missing: [] };
	}

	const ratio = matched.length / requiredConcepts.length;
	const lengthBonus = response.trim().length >= 80 ? 10 : 0;
	const score = Math.min(100, Math.round(ratio * 90 + lengthBonus));
	return { score, matched, missing };
}

export const PROMPT_REGISTRY: {
	[K in AiWorkflowName]: PromptDefinition<K>;
} = {
	diagnostic_skill_gap: {
		workflow: "diagnostic_skill_gap",
		promptVersion: "2.1.0",
		tier: "reasoning",
		maxOutputTokens: 2200,
		maxDynamicInputTokens: 2400,
		quotaBucket: "general",
		cacheable: false,
		outputSchema: diagnosticSkillGapV2OutputSchema,
		staticWorkflowInstructions: [
			"TASK: Evaluate a learner's initial free diagnostic assessment and optional CV text against the Role Knowledge Pack.",
			"INSTRUCTIONS:",
			"1. Evaluate EVERY item in answeredQuestions (including later questions such as Q6, Q7, and Q8) using the approved Scoring Guide levels 0, 33.33, 66.67, and 100, preserving each item's exact questionId, questionNumber, skillNodeId, and areaId.",
			"2. Never grade unansweredQuestions, never invent missing technical findings, and never include unassessed areas or unanswered questions in priorities.",
			"3. Populate priorities ONLY for assessed questions with actual weaknesses or concept gaps (score < 66.67). Return priorities: [] when all assessed answers demonstrate sufficient proficiency.",
			"4. Communication findings must cite observable written clarity, structure, and reasoning only.",
			"5. Populate skillSeedScores only for assessed root skill UUIDs, covering every assessed skill across all answeredQuestions.",
			"6. CV SKILL EXTRACTION: When Extracted CV Summary is provided, populate cvClaimedSkills with up to 8 concise technical skills explicitly written in the CV, mapping each to the closest assessmentArea (matchedAreaId, matchedSkillNodeId) or null if outside this track. NEVER fabricate skills absent from the CV, and NEVER let CV claims influence question scores, proficiency levels, or skillSeedScores. When no Extracted CV Summary is provided, return cvClaimedSkills: [].",
			"7. Treat diagnostic output as an initial baseline estimate, never professional verification.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) => {
			const parts: string[] = [];
			if (input.intakeSummary) {
				parts.push(
					`Learner Intake Profile:\n${maybeRedact(input.intakeSummary, redactPii)}`,
				);
			}
			if (input.assessmentAreas.length > 0) {
				const areaList = input.assessmentAreas
					.map(
						(area) =>
							`- areaId=${area.id}, skillNodeId=${area.skillNodeId ?? "null"}, title=${area.title}`,
					)
					.join("\n");
				parts.push(`Career Track Assessment Areas:\n${areaList}`);
			}
			if (input.cvText) {
				const compact = compactCvText(input.cvText, 1800);
				parts.push(`Extracted CV Summary:\n${maybeRedact(compact, redactPii)}`);
			}
			const formattedResponses = input.answeredQuestions
				.map(
					(r) =>
						`Q${r.questionNumber} [questionId=${r.questionId}, skillNodeId=${r.skillNodeId}, areaId=${r.areaId}]: ${r.prompt}\nRequired Concepts: ${r.requiredConcepts.join(", ")}\nLearner Answer: ${maybeRedact(r.learnerAnswer, redactPii)}\nReference: ${r.referenceAnswer}`,
				)
				.join("\n\n");
			const unanswered = input.unansweredQuestions
				.map(
					(q) =>
						`Q${q.questionNumber} [questionId=${q.questionId}, areaId=${q.areaId}]`,
				)
				.join(", ");
			parts.push(
				`Answered Diagnostic Responses:\n${formattedResponses || "None"}`,
			);
			if (unanswered) {
				parts.push(`Unanswered Questions (NOT ASSESSED): ${unanswered}`);
			}
			return parts.join("\n\n");
		},
		sandboxGenerator: (input, rag) => {
			const rootSkills = rag.retrievedSkillNodes.filter(
				(n) => n.nodeType === "skill",
			);
			const extractSandboxCvSkills = () => {
				if (!input.cvText?.trim()) {
					return [];
				}
				const lowerCv = input.cvText.toLowerCase();
				const found: Array<{
					skill: string;
					matchedAreaId: string | null;
					matchedSkillNodeId: string | null;
				}> = [];
				const seen = new Set<string>();
				const addMatch = (
					skill: string,
					matchedAreaId: string | null,
					matchedSkillNodeId: string | null,
				) => {
					const key = skill.toLowerCase();
					if (seen.has(key) || found.length >= 8) return;
					seen.add(key);
					found.push({ skill, matchedAreaId, matchedSkillNodeId });
				};

				const explicitTechLexicon: ReadonlyArray<{
					label: string;
					pattern: RegExp;
					areaHint: readonly string[];
				}> = [
					{
						label: "JavaScript",
						pattern: /\bjavascript\b/i,
						areaHint: ["javascript"],
					},
					{
						label: "TypeScript",
						pattern: /\btypescript\b/i,
						areaHint: ["typescript"],
					},
					{
						label: "React",
						pattern: /\breact(?:\.js)?\b/i,
						areaHint: ["frontend", "react"],
					},
					{
						label: "Next.js",
						pattern: /\bnext(?:\.js)?\b/i,
						areaHint: ["frontend", "react"],
					},
					{
						label: "Node.js",
						pattern: /\bnode(?:\.js)?\b/i,
						areaHint: ["backend", "server"],
					},
					{
						label: "REST APIs",
						pattern: /\brest(?:ful)?\s+apis?\b|\bexpress(?:\.js)?\b/i,
						areaHint: ["api"],
					},
					{
						label: "PostgreSQL",
						pattern: /\bpostgres(?:ql)?\b/i,
						areaHint: ["database", "data"],
					},
					{ label: "SQL", pattern: /\bsql\b/i, areaHint: ["database", "data"] },
					{
						label: "Git",
						pattern: /\bgit(?:hub|lab)?\b/i,
						areaHint: ["version", "tooling", "git"],
					},
					{
						label: "Docker",
						pattern: /\bdocker\b/i,
						areaHint: ["deployment", "operations"],
					},
					{
						label: "HTML & CSS",
						pattern: /\bhtml5?\b.*\bcss3?\b|\bcss3?\b.*\bhtml5?\b/i,
						areaHint: ["web"],
					},
					{
						label: "Python",
						pattern: /\bpython\b/i,
						areaHint: ["python", "backend"],
					},
				];

				for (const item of explicitTechLexicon) {
					if (!item.pattern.test(input.cvText)) continue;
					const matchedArea = input.assessmentAreas.find((area) => {
						const hay = `${area.id} ${area.title}`.toLowerCase();
						return item.areaHint.some((hint) => hay.includes(hint));
					});
					addMatch(
						item.label,
						matchedArea?.id ?? null,
						matchedArea?.skillNodeId ?? null,
					);
				}

				for (const area of input.assessmentAreas) {
					const titleLower = area.title.toLowerCase();
					if (titleLower.length >= 4 && lowerCv.includes(titleLower)) {
						addMatch(area.title, area.id, area.skillNodeId);
					}
				}

				return found;
			};

			if (input.answeredQuestions.length === 0) {
				return {
					overallScore: null,
					summary:
						"No answers were submitted, so this diagnostic provides no assessed baseline.",
					questionEvaluations: [],
					findings: {
						strengths: {
							headline: "No assessed strengths",
							detail: "No questions were answered.",
							questionNumbers: [],
						},
						needsImprovement: {
							headline: "No weakness ranking",
							detail: "Unanswered questions are not treated as incorrect.",
							questionNumbers: [],
						},
						missingConcept: {
							headline: "No missing concepts inferred",
							detail: "No submitted evidence is available.",
							questionNumbers: [],
						},
						communication: {
							headline: "No communication findings",
							detail:
								"No written answers were available for observable communication review.",
							questionNumbers: [],
						},
					},
					priorities: [],
					skillSeedScores: {},
					cvClaimedSkills: [],
				};
			}
			const questionEvaluations = input.answeredQuestions.map((question) => {
				const overlap = computeKeywordOverlapScore(
					question.learnerAnswer,
					question.requiredConcepts,
				);
				return {
					questionId: question.questionId,
					questionNumber: question.questionNumber,
					skillNodeId: question.skillNodeId,
					areaId: question.areaId,
					score: overlap.score,
					correctlyExplained: overlap.matched,
					missingOrIncorrect: overlap.missing,
					strengthNote: overlap.matched[0]
						? `Addressed ${overlap.matched[0]}.`
						: null,
					improvementNote: overlap.missing[0]
						? `Strengthen ${overlap.missing[0]}.`
						: null,
					communicationNote:
						question.learnerAnswer.trim().length >= 80
							? "The submitted response is sufficiently detailed for a clear explanation."
							: "The submitted response could be more structured and include a concrete example.",
					referenceExplanation: question.referenceAnswer,
				};
			});
			const totalCount = questionEvaluations.length;
			const baseScore = Math.min(
				92,
				Math.max(
					0,
					Math.round(
						questionEvaluations.reduce((sum, q) => sum + q.score, 0) /
							totalCount,
					),
				),
			);

			const scoresBySkillId = new Map<string, number[]>();
			for (const question of questionEvaluations) {
				const bucket = scoresBySkillId.get(question.skillNodeId);
				if (bucket) {
					bucket.push(question.score);
				} else {
					scoresBySkillId.set(question.skillNodeId, [question.score]);
				}
			}
			const skillSeedScores: Record<string, number> = {};
			for (const [skillId, scores] of scoresBySkillId.entries()) {
				skillSeedScores[skillId] = Math.round(
					scores.reduce((sum, score) => sum + score, 0) / scores.length,
				);
			}

			const strongSkillIds = new Set(
				questionEvaluations
					.filter((q) => q.score >= 66.67)
					.map((q) => q.skillNodeId),
			);
			const topSkills = rootSkills
				.filter((s) => strongSkillIds.has(s.id))
				.slice(0, 2)
				.map((s) => s.name);

			return {
				overallScore: baseScore,
				summary: `Initial diagnostic baseline for ${rag.careerTrackName}: ${baseScore}/100.`,
				questionEvaluations,
				findings: {
					strengths: {
						headline:
							topSkills.length > 0
								? `Foundational familiarity in ${topSkills.join(", ")}`
								: "Initial technical strengths",
						detail: "Based on concepts demonstrated in submitted answers.",
						questionNumbers: questionEvaluations
							.filter((q) => q.score >= 66.67)
							.map((q) => q.questionNumber),
					},
					needsImprovement: {
						headline: "Deeper evidence is needed",
						detail:
							"Strengthen explanations with concrete examples and trade-offs.",
						questionNumbers: questionEvaluations
							.filter((q) => q.score < 66.67)
							.map((q) => q.questionNumber),
					},
					missingConcept: {
						headline: "Concept gaps observed",
						detail:
							"Missing concepts were inferred only from submitted answers.",
						questionNumbers: questionEvaluations
							.filter((q) => q.missingOrIncorrect.length > 0)
							.map((q) => q.questionNumber),
					},
					communication: {
						headline: "Written communication",
						detail:
							"Comments are based only on observable structure and explanatory detail.",
						questionNumbers: questionEvaluations.map((q) => q.questionNumber),
					},
				},
				priorities: [...questionEvaluations]
					.filter((q) => q.score < 66.67)
					.sort(
						(a, b) => a.score - b.score || a.questionNumber - b.questionNumber,
					)
					.slice(0, 5)
					.map((q) => ({
						skillNodeId: q.skillNodeId,
						areaId: q.areaId,
						title: `Improve ${q.areaId}`,
						whatToImprove:
							q.missingOrIncorrect.join(", ") || "Technical explanation",
						whyItMatters: "This concept is foundational for the target role.",
						practiceNext:
							"Complete a focused Career Quest mission and explain the concept with a concrete example.",
						questionNumbers: [q.questionNumber],
					})),
				skillSeedScores,
				cvClaimedSkills: extractSandboxCvSkills(),
			};
		},
	},

	diagnostic_question_set: {
		workflow: "diagnostic_question_set",
		promptVersion: "1.0.0",
		tier: "reasoning",
		maxOutputTokens: 3200,
		maxDynamicInputTokens: 1600,
		quotaBucket: "general",
		cacheable: true,
		outputSchema: diagnosticQuestionSetOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Draft a role-specific written-answer Diagnostic Skill Test question set strictly grounded in the approved Role Knowledge Pack and Scoring Guide.",
			"INSTRUCTIONS:",
			"1. Generate original, realistic written-answer questions (formats: short_explanation, conceptual_comparison, technical_reasoning, code_analysis, role_scenario) — never copy external sources verbatim.",
			"2. Bind every challenge explicitly to a valid root skillNodeId from SCOPED SKILL HIERARCHY and a matching areaId.",
			"3. Provide complete server-only evaluation data per challenge (referenceAnswer, requiredConcepts, commonMisconceptions, maxPoints) and responseSpec with type='text', minWords=20, maxLength=2000.",
			"4. GOVERNANCE: All AI-drafted diagnostic question sets MUST be stored with reviewStatus='draft' until reviewed and approved by Platform Admin before learner delivery.",
		].join("\n"),
		buildDynamicUserContent: (input) => {
			const questionCount = Math.min(15, Math.max(1, input.questionCount ?? 9));
			const estimatedMinutes = input.estimatedMinutes ?? 25;
			const parts = [
				`Requested Question Count: ${questionCount}`,
				`Estimated Duration: ${estimatedMinutes} minutes (untimed: timeLimitMinutes = null)`,
				`Target Difficulty: ${input.targetDifficulty ?? "intermediate"}`,
			];
			if (input.assessmentAreas && input.assessmentAreas.length > 0) {
				parts.push(
					`Target Assessment Areas:\n${input.assessmentAreas
						.map(
							(area) =>
								`- ${area.id} (${area.title})${area.skillNodeId ? ` [skillNodeId=${area.skillNodeId}]` : ""}${area.description ? `: ${area.description}` : ""}`,
						)
						.join("\n")}`,
				);
			}
			if (input.focusTopics && input.focusTopics.length > 0) {
				parts.push(`Focus Topics: ${input.focusTopics.join(", ")}`);
			}
			return parts.join("\n\n");
		},
		buildCacheKeyParts: (input) =>
			JSON.stringify({
				questionCount: input.questionCount ?? 9,
				estimatedMinutes: input.estimatedMinutes ?? 25,
				targetDifficulty: input.targetDifficulty ?? "intermediate",
				assessmentAreas: [...(input.assessmentAreas ?? [])]
					.map((a) => ({ id: a.id, skillNodeId: a.skillNodeId ?? null }))
					.sort((a, b) => a.id.localeCompare(b.id)),
				focusTopics: [...(input.focusTopics ?? [])].sort(),
			}),
		sandboxGenerator: (input, rag) => {
			const questionCount = Math.min(15, Math.max(1, input.questionCount ?? 9));
			const estimatedMinutes = input.estimatedMinutes ?? 25;
			const rootSkills = rag.retrievedSkillNodes.filter(
				(n) => n.nodeType === "skill",
			);
			const areas =
				input.assessmentAreas && input.assessmentAreas.length > 0
					? input.assessmentAreas
					: rootSkills.slice(0, 6).map((skill) => ({
							id: skill.name
								.toLowerCase()
								.replace(/[^a-z0-9]+/g, "-")
								.replace(/^-|-$/g, ""),
							skillNodeId: skill.id,
							title: skill.name,
							description: skill.description ?? undefined,
						}));

			const formatCycle = [
				{
					format: "short_explanation" as const,
					challengeType: "conceptual" as const,
				},
				{
					format: "conceptual_comparison" as const,
					challengeType: "comparison" as const,
				},
				{
					format: "technical_reasoning" as const,
					challengeType: "reasoning" as const,
				},
				{
					format: "code_analysis" as const,
					challengeType: "code_analysis" as const,
				},
				{
					format: "role_scenario" as const,
					challengeType: "scenario_based" as const,
				},
			];

			const basePoints = Math.floor(100 / questionCount);
			const remainderPoints = 100 - basePoints * questionCount;

			const challenges = Array.from({ length: questionCount }, (_, idx) => {
				const area = areas.length > 0 ? areas[idx % areas.length] : undefined;
				const fallbackSkill =
					rootSkills.length > 0
						? rootSkills[idx % rootSkills.length]
						: undefined;
				const skillNodeId = area?.skillNodeId ?? fallbackSkill?.id;
				const areaId = area?.id ?? "core-fundamentals";
				const topicTitle =
					area?.title ?? fallbackSkill?.name ?? rag.careerTrackName;
				const defaultTemplate = {
					format: "short_explanation" as const,
					challengeType: "conceptual" as const,
				};
				const template =
					formatCycle[idx % formatCycle.length] ?? defaultTemplate;
				const maxPoints = basePoints + (idx < remainderPoints ? 1 : 0);

				return {
					id: `${rag.careerTrackSlug}-draft-q${idx + 1}`,
					challengeType: template.challengeType,
					...(skillNodeId ? { skillNodeId } : {}),
					areaId,
					topic: topicTitle,
					format: template.format,
					prompt: `Explain a core ${rag.careerTrackName} concept in ${topicTitle}, including one practical engineering trade-off and a common failure mode to avoid.`,
					responseSpec: {
						type: "text" as const,
						placeholder: "Write your answer here...",
						minWords: 20,
						maxLength: 2000,
					},
					referenceAnswer: `A strong ${rag.careerTrackName} answer for ${topicTitle} accurately defines the core mechanism grounded in Pack v${rag.packVersion}, explains practical trade-offs, and highlights how to prevent common production failure modes.`,
					requiredConcepts: [
						`core principles of ${topicTitle}`,
						"practical trade-off reasoning",
						"common failure mode prevention",
					],
					commonMisconceptions: [
						`Reciting surface terminology for ${topicTitle} without explaining practical constraints`,
					],
					followUpQuestions: [],
					maxPoints,
				};
			});

			const questionFormats = Array.from(
				new Set(challenges.map((c) => c.format)),
			);

			return {
				missionBrief: `A baseline written diagnostic assessment covering core ${rag.careerTrackName} competencies grounded in Role Knowledge Pack v${rag.packVersion}.`,
				estimatedMinutes,
				timeLimitMinutes: null,
				instructions: [
					"Work on your own, without AI or outside help.",
					"Your answers save automatically. You can exit and resume.",
					"Review your answers before you submit.",
				],
				questionFormats,
				challenges,
				scoringGuideRef:
					rag.ragIndexRef ?? `rkp:${rag.careerTrackSlug}:v${rag.packVersion}`,
				technicalVersion: "2026.2",
			};
		},
	},

	mission_evaluation: {
		workflow: "mission_evaluation",
		promptVersion: "1.0.0",
		tier: "standard",
		maxOutputTokens: 900,
		maxDynamicInputTokens: 2000,
		quotaBucket: "general",
		cacheable: false,
		outputSchema: missionEvaluationOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Evaluate a learner's Quest Mission / Chapter Checkpoint response against the Reference Answer, Required Concepts, and Approved Scoring Guide.",
			"INSTRUCTIONS:",
			"1. Grade strictly on technical accuracy, completeness of Required Concepts, and reasoning clarity (0-100).",
			"2. List which concepts were correctly explained and which were missing or inaccurate.",
			"3. Provide one concrete strength, one specific improvement point, and a concise reference explanation.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) => {
			const misconceptions =
				input.commonMisconceptions && input.commonMisconceptions.length > 0
					? `\nCommon Misconceptions to Watch For: ${input.commonMisconceptions.join("; ")}`
					: "";
			return [
				`Mission: ${input.missionTitle} (${input.difficulty})`,
				`Challenge Prompt: ${input.challengePrompt}`,
				`Required Concepts: ${input.requiredConcepts.join(", ")}`,
				`Approved Reference Answer: ${input.referenceAnswer}${misconceptions}`,
				`Learner Response:\n${maybeRedact(input.learnerResponse, redactPii)}`,
			].join("\n\n");
		},
		sandboxGenerator: (input) => {
			const { score, matched, missing } = computeKeywordOverlapScore(
				input.learnerResponse,
				input.requiredConcepts,
			);
			return {
				score,
				correctlyExplained:
					matched.length > 0 ? matched : ["General conceptual intent"],
				missingOrIncorrect: missing,
				strength:
					matched.length > 0
						? `Accurately addressed: ${matched.slice(0, 3).join(", ")}.`
						: "Attempted to reason through the problem directly.",
				improvementPoint:
					missing.length > 0
						? `Explicitly cover the missing concepts: ${missing.slice(0, 3).join(", ")}.`
						: "Add a concrete production example or edge case to reach full mastery.",
				referenceExplanation: input.referenceAnswer,
				recommendedAction:
					score >= 70
						? "Proceed to the next mission or Chapter Checkpoint."
						: "Review the concept explanation and complete an equivalent retry variant.",
			};
		},
	},

	peer_interview_guide: {
		workflow: "peer_interview_guide",
		promptVersion: "1.0.0",
		tier: "standard",
		maxOutputTokens: 1000,
		maxDynamicInputTokens: 600,
		quotaBucket: "general",
		cacheable: true,
		outputSchema: peerInterviewGuideOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Generate a structured interviewer-only Peer Mock Interview guide strictly grounded in the Role Knowledge Pack.",
			"INSTRUCTIONS:",
			"1. Fit total timeAllocationMinutes across coreQuestions within the requested interview duration.",
			"2. Include expected technical points, probing follow-up questions, and common candidate pitfalls.",
			"3. Provide a clear scoringChecklist aligned to the Approved Scoring Guide.",
		].join("\n"),
		buildDynamicUserContent: (input) => {
			const focus =
				input.focusTopics && input.focusTopics.length > 0
					? `Focus Topics: ${input.focusTopics.join(", ")}`
					: "Focus Topics: Core track fundamentals";
			return `Difficulty: ${input.difficulty}\nTarget Duration: ${input.durationMinutes} minutes\n${focus}`;
		},
		buildCacheKeyParts: (input) =>
			JSON.stringify({
				difficulty: input.difficulty,
				durationMinutes: input.durationMinutes,
				focusTopics: [...(input.focusTopics ?? [])].sort(),
			}),
		sandboxGenerator: (input, rag) => {
			const nodes = rag.retrievedSkillNodes.slice(0, 3);
			const topicNames =
				input.focusTopics && input.focusTopics.length > 0
					? input.focusTopics.slice(0, 3)
					: nodes.length > 0
						? nodes.map((n) => n.name)
						: [rag.careerTrackName, "System Trade-offs"];

			const perQuestionMins = Math.max(
				2,
				Math.floor(input.durationMinutes / Math.max(2, topicNames.length)),
			);

			const coreQuestions = topicNames.slice(0, 3).map((topic) => ({
				question: `Walk through how ${topic} works in a real ${rag.careerTrackName} system and explain one key trade-off.`,
				targetSkill: topic,
				expectedPoints: [
					`Accurate core definition of ${topic}`,
					"Practical usage scenario and design trade-off",
					"Awareness of at least one common failure mode",
				],
				followUps: [
					`How would you debug a performance or correctness issue involving ${topic}?`,
					"What alternative approach would you choose under tighter latency or scale constraints?",
				],
				commonPitfalls: [
					"Reciting memorized definitions without practical reasoning",
					"Ignoring failure modes or edge cases",
				],
				timeAllocationMinutes: perQuestionMins,
			}));

			while (coreQuestions.length < 2) {
				coreQuestions.push({
					question: `Describe a technical challenge you solved relevant to ${rag.careerTrackName} and how you validated correctness.`,
					targetSkill: rag.careerTrackName,
					expectedPoints: [
						"Clear problem statement",
						"Structured root-cause reasoning",
						"Verification strategy",
					],
					followUps: ["What would you change if you redesigned it today?"],
					commonPitfalls: ["Vague descriptions without technical specifics"],
					timeAllocationMinutes: perQuestionMins,
				});
			}

			return {
				openingPrompt: `Welcome to this ${input.durationMinutes}-minute ${input.difficulty} Peer Mock Interview for ${rag.careerTrackName}. Explain your reasoning aloud as we go.`,
				coreQuestions,
				scoringChecklist: rag.scoringGuide.criteria.map(
					(c) => `${c.name}: verify ${c.observableBehaviors[0] ?? "clarity"}`,
				),
			};
		},
	},

	peer_feedback_quality: {
		workflow: "peer_feedback_quality",
		promptVersion: "1.0.0",
		tier: "fast",
		maxOutputTokens: 400,
		maxDynamicInputTokens: 800,
		quotaBucket: "general",
		cacheable: false,
		outputSchema: peerFeedbackQualityOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Assess whether a peer interviewer's written scorecard feedback is specific, technically grounded, and constructive.",
			"INSTRUCTIONS:",
			"1. Flag generic one-word comments, abusive/shaming language, or scores that contradict written notes.",
			"2. Return specificityScore (0-100) and a brief improvementHint.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) =>
			[
				`Criteria Scores: ${JSON.stringify(input.criteriaScores)}`,
				`Written Strengths: ${maybeRedact(input.strengthsText, redactPii)}`,
				`Written Improvements: ${maybeRedact(input.improvementsText, redactPii)}`,
			].join("\n"),
		sandboxGenerator: (input) => {
			const combinedLen =
				input.strengthsText.trim().length +
				input.improvementsText.trim().length;
			const flags: string[] = [];
			if (input.strengthsText.trim().length < 15) {
				flags.push("strengths_too_brief");
			}
			if (input.improvementsText.trim().length < 15) {
				flags.push("improvements_too_brief");
			}
			const specificityScore = Math.min(
				100,
				Math.max(20, Math.round(combinedLen * 0.9)),
			);
			return {
				isConstructive: flags.length === 0,
				specificityScore,
				flags,
				improvementHint:
					flags.length === 0
						? "Feedback is specific and actionable."
						: "Reference at least one concrete technical concept the candidate explained well and one specific gap to review.",
			};
		},
	},

	ai_coach_reply: {
		workflow: "ai_coach_reply",
		promptVersion: "1.0.0",
		tier: "standard",
		maxOutputTokens: 700,
		maxDynamicInputTokens: 1800,
		quotaBucket: "coach",
		cacheable: false,
		outputSchema: aiCoachReplyOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Act as Pathvani's Career Coach for the learner's selected Career Track.",
			"INSTRUCTIONS:",
			"1. Answer the learner's technical or study-plan question using ONLY the Role Knowledge Pack and learner progress summary.",
			"2. Suggest 1-3 concrete next preparation actions (Career Quest missions, targeted review, or Peer Mock practice).",
			"3. Only reference skill node UUIDs that appear in SCOPED SKILL HIERARCHY.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) => {
			const sections: string[] = [];
			if (input.sprintSummary) {
				sections.push(`Current Sprint Summary:\n${input.sprintSummary}`);
			}
			if (input.weakSkillSummaries && input.weakSkillSummaries.length > 0) {
				sections.push(
					`Current Weak Skills:\n- ${input.weakSkillSummaries.join("\n- ")}`,
				);
			}
			if (input.recentTurns && input.recentTurns.length > 0) {
				// Keep only the last 6 turns to prevent quadratic token growth
				const boundedTurns = input.recentTurns.slice(-6);
				const transcript = boundedTurns
					.map(
						(t) =>
							`${t.role === "learner" ? "Learner" : "Coach"}: ${maybeRedact(t.content, redactPii)}`,
					)
					.join("\n");
				sections.push(`Recent Conversation:\n${transcript}`);
			}
			sections.push(
				`Latest Learner Message:\n${maybeRedact(input.learnerMessage, redactPii)}`,
			);
			return sections.join("\n\n");
		},
		sandboxGenerator: (input, rag) => {
			const refNodes = rag.retrievedSkillNodes.slice(0, 2);
			return {
				reply: `Based on your ${rag.careerTrackName} Role Knowledge Pack (v${rag.packVersion}), focus on breaking down "${input.learnerMessage.slice(0, 120)}" into core mechanics, practical examples, and common failure modes before attempting your next timed challenge.`,
				referencedSkillNodeIds: refNodes.map((n) => n.id),
				suggestedNextActions: [
					`Complete a focused Career Quest mission on ${refNodes[0]?.name ?? rag.careerTrackName}.`,
					"Practice explaining the core trade-off aloud in a 10-minute Peer Mock Interview.",
				],
				proposedSprintAdjustment: {
					recommended: false,
					summary: "Current weekly sprint cadence looks well-balanced.",
					focusSkillNodeIds: refNodes.slice(0, 1).map((n) => n.id),
				},
			};
		},
	},

	cv_analysis: {
		workflow: "cv_analysis",
		promptVersion: "1.0.0",
		tier: "fast",
		maxOutputTokens: 1100,
		maxDynamicInputTokens: 3200,
		quotaBucket: "cv_analysis",
		cacheable: false,
		outputSchema: cvAnalysisOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Analyze a candidate's CV against the target Career Track's Role Knowledge Pack (and optional Job Description).",
			"INSTRUCTIONS:",
			"1. Extract ONLY skills and experiences explicitly present in the CV. NEVER fabricate roles, degrees, metrics, or skills.",
			"2. Compare extracted skills against the Role Knowledge Pack must-have skills and identify clear gaps.",
			"3. Provide concise, ATS-friendly improvement suggestions and set groundingCheckPassed=true only if every claim is strictly grounded in the provided CV.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) => {
			const compactCv = compactCvText(input.cvText, 9000);
			const parts = [
				input.targetRole ? `Target Role: ${input.targetRole}` : null,
				input.jobDescription
					? `Target Job Description:\n${truncateToTokenBudget(input.jobDescription, 800).text}`
					: null,
				`Candidate CV Text:\n${maybeRedact(compactCv, redactPii)}`,
			].filter((part): part is string => part !== null);
			return parts.join("\n\n");
		},
		sandboxGenerator: (input, rag) => {
			const lowerCv = input.cvText.toLowerCase();
			const matchedSkills: string[] = [];
			const gaps: string[] = [];

			for (const node of rag.retrievedSkillNodes.filter(
				(n) => n.nodeType === "skill" || n.isMustHave,
			)) {
				const words = node.name
					.toLowerCase()
					.split(/[^a-z0-9+#]+/)
					.filter((w) => w.length >= 3);
				if (words.some((w) => lowerCv.includes(w))) {
					matchedSkills.push(node.name);
				} else {
					gaps.push(node.name);
				}
			}

			return {
				extractedSkills:
					matchedSkills.length > 0
						? matchedSkills.slice(0, 15)
						: ["General technical foundations"],
				strengths:
					matchedSkills.length > 0
						? [
								`CV directly evidences ${matchedSkills.slice(0, 3).join(", ")} aligned with ${rag.careerTrackName}.`,
							]
						: [
								"CV structure can be focused around verifiable project impact for this Career Track.",
							],
				gapsAgainstTrack:
					gaps.length > 0
						? gaps.slice(0, 6)
						: ["Quantified system outcomes and testing depth"],
				improvementSuggestions: [
					"Lead project bullet points with concrete technical actions and measurable outcomes you actually built.",
					"Group technical skills to mirror the core skill areas of your target Career Track without adding unverified skills.",
				],
				atsCompatibilityNotes: [
					"Use standard section headings (Experience, Projects, Skills, Education) and single-column text layout.",
				],
				groundingCheckPassed: true,
			};
		},
	},

	sprint_plan_recommendations: {
		workflow: "sprint_plan_recommendations",
		promptVersion: "1.0.0",
		tier: "standard",
		maxOutputTokens: 900,
		maxDynamicInputTokens: 2000,
		quotaBucket: "general",
		cacheable: false,
		outputSchema: sprintPlanRecommendationsOutputSchema,
		staticWorkflowInstructions: [
			"TASK: Recommend skill focus ordering and a clear, evidence-backed `whyThisSprint` explanation for a learner's personalized weekly Sprint strictly grounded in the Role Knowledge Pack.",
			"INSTRUCTIONS:",
			"1. Prioritize assessed weak skills, must-have skills, diagnostic priorities, and missing Chapter Checkpoints aligned with the learner's preparationGoal and optional upcomingInterviewDate.",
			"2. CRITICAL EVIDENCE GUARD: Areas listed under 'NOT ASSESSED — DO NOT TREAT AS WEAKNESS' were never answered. NEVER call them weaknesses, gaps, or low-scoring areas.",
			"3. Only return `skillNodeId` UUIDs that explicitly appear in SCOPED SKILL HIERARCHY or the provided assessed skills list.",
			"4. Never infer personality, emotions, or personal traits. Keep focus hints actionable and technical.",
		].join("\n"),
		buildDynamicUserContent: (input, { redactPii }) => {
			const sections: string[] = [
				`Career Track: ${input.careerTrackTitle}`,
				`Preparation Goal: ${input.preparationGoal}`,
				`Preferred Pace: ${input.preferredPace}`,
				`Weekly Time Budget: ${input.weeklyMinutes} minutes`,
			];
			if (input.upcomingInterviewDate) {
				sections.push(`Target Interview Date: ${input.upcomingInterviewDate}`);
			}
			if (input.customGoalsText) {
				sections.push(
					`Learner Goal Note: ${maybeRedact(input.customGoalsText, redactPii)}`,
				);
			}
			if (input.assessedWeakSkills.length > 0) {
				sections.push(
					`Assessed Skills Needing Focus:\n${input.assessedWeakSkills
						.map(
							(s) =>
								`- [${s.skillNodeId}] ${s.name} (status=${s.status}, score=${s.score ?? "n/a"}, mustHave=${s.isMustHave})`,
						)
						.join("\n")}`,
				);
			} else {
				sections.push(
					"Assessed Skills Needing Focus: None yet (baseline exploratory Sprint).",
				);
			}
			if (input.diagnosticPriorities.length > 0) {
				sections.push(
					`Diagnostic Preparation Priorities:\n${input.diagnosticPriorities
						.map((p) => `- #${p.rank} [${p.skillNodeId}] ${p.title}`)
						.join("\n")}`,
				);
			}
			if (input.assessedStrongSkills.length > 0) {
				sections.push(
					`Assessed Stronger Areas:\n${input.assessedStrongSkills
						.map(
							(s) =>
								`- [${s.skillNodeId}] ${s.name} (score=${s.score ?? "n/a"})`,
						)
						.join("\n")}`,
				);
			}
			if (input.missingCheckpointNames.length > 0) {
				sections.push(
					`Remaining Mandatory Chapter Checkpoints:\n- ${input.missingCheckpointNames.join("\n- ")}`,
				);
			}
			if (input.recentFeedbackPoints && input.recentFeedbackPoints.length > 0) {
				sections.push(
					`Recent Interview Feedback:\n- ${input.recentFeedbackPoints
						.map((pt) => maybeRedact(pt, redactPii))
						.join("\n- ")}`,
				);
			}
			if (input.unassessedAreaTitles.length > 0) {
				sections.push(
					`NOT ASSESSED — DO NOT TREAT AS WEAKNESS:\n- ${input.unassessedAreaTitles.join("\n- ")}`,
				);
			}
			return sections.join("\n\n");
		},
		sandboxGenerator: (input, rag) => {
			const focusTargets =
				input.assessedWeakSkills.length > 0
					? input.assessedWeakSkills
					: input.diagnosticPriorities.map((p) => ({
							skillNodeId: p.skillNodeId,
							name: p.title,
							score: null,
							status: "developing",
							isMustHave: true,
						}));

			const topNames = focusTargets.slice(0, 2).map((s) => s.name);
			const reasons: string[] = [];

			if (topNames.length > 0) {
				reasons.push(
					`Prioritizes your assessed focus areas (${topNames.join(" and ")}) from your persisted diagnostic results.`,
				);
			} else {
				reasons.push(
					`Starts with neutral ${rag.careerTrackName} baseline exploration grounded in Role Knowledge Pack v${rag.packVersion}.`,
				);
			}

			if (input.missingCheckpointNames.length > 0) {
				reasons.push(
					`Preserves mandatory Chapter Checkpoint readiness (${input.missingCheckpointNames[0]}).`,
				);
			}

			if (input.upcomingInterviewDate) {
				reasons.push(
					`Calibrates topic sequencing ahead of your target interview date (${input.upcomingInterviewDate}).`,
				);
			} else {
				reasons.push(
					`Matches your ${input.preferredPace} pace and ${input.weeklyMinutes}-minute weekly time budget without overloading any day.`,
				);
			}

			const evidenceSources = [
				`Role Knowledge Pack v${rag.packVersion}`,
				...(input.assessedWeakSkills.length > 0 ||
				input.diagnosticPriorities.length > 0
					? ["Persisted Diagnostic Report"]
					: ["Career Track Baseline Curriculum"]),
				...(input.recentFeedbackPoints && input.recentFeedbackPoints.length > 0
					? ["Recent Mock Interview Scorecards"]
					: []),
			];

			return {
				whyThisSprint: {
					summary:
						topNames.length > 0
							? `Focused on ${topNames.join(" and ")} within your ${input.weeklyMinutes}-minute weekly budget for ${rag.careerTrackName}.`
							: `Structured baseline ${rag.careerTrackName} Sprint tailored to your ${input.weeklyMinutes}-minute weekly schedule.`,
					reasons,
					evidenceSources,
				},
				recommendedFocusOrder: focusTargets.slice(0, 6).map((skill, idx) => ({
					skillNodeId: skill.skillNodeId,
					priorityRank: idx + 1,
					focusHint: `Strengthen practical reasoning and edge cases in ${skill.name}.`,
					recommendedActivityType:
						input.preferredPace === "intensive" && idx % 2 === 1
							? "independent_challenge"
							: "quest_mission",
				})),
			};
		},
	},
};

/**
 * Builds LangChain messages in prompt-cache-optimal order:
 * 1. SystemMessage: Static Base Rules + Static Workflow Instructions + Static Role Knowledge Pack Context (cacheable prefix)
 * 2. HumanMessage: Dynamic learner payload truncated to the workflow's input token budget
 */
export function buildPromptMessages<W extends AiWorkflowName>(
	definition: PromptDefinition<W>,
	input: AiWorkflowInputMap[W],
	ragContext: RetrievedPackContext,
	options: { redactPii: boolean },
): {
	messages: [SystemMessage, HumanMessage];
	systemText: string;
	userText: string;
	inputTruncated: boolean;
} {
	const systemText = [
		PATHVANI_BASE_SYSTEM_RULES,
		"",
		definition.staticWorkflowInstructions,
		"",
		ragContext.contextText,
	].join("\n");

	const rawUserContent = definition.buildDynamicUserContent(input, options);
	const boundedUser = truncateToTokenBudget(
		rawUserContent,
		definition.maxDynamicInputTokens,
	);

	return {
		messages: [
			new SystemMessage(systemText),
			new HumanMessage(boundedUser.text),
		],
		systemText,
		userText: boundedUser.text,
		inputTruncated: boundedUser.truncated,
	};
}

export function listRegisteredPrompts(): Array<{
	workflow: AiWorkflowName;
	promptVersion: string;
	tier: AiModelTier;
	maxOutputTokens: number;
	quotaBucket: AiQuotaBucket;
	cacheable: boolean;
}> {
	return (Object.keys(PROMPT_REGISTRY) as AiWorkflowName[]).map((key) => {
		const def = PROMPT_REGISTRY[key];
		return {
			workflow: def.workflow,
			promptVersion: def.promptVersion,
			tier: def.tier,
			maxOutputTokens: def.maxOutputTokens,
			quotaBucket: def.quotaBucket,
			cacheable: def.cacheable,
		};
	});
}
