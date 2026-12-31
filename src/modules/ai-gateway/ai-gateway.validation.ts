import { z } from "zod";
import {
	careerTrackAssessmentAreaJsonSchema,
	rkpChunkSectionTypeEnum,
} from "../../db/schema/career-track.js";
import {
	difficultyEnum,
	discoverConceptCardJsonSchema,
	discoverWorkedExampleJsonSchema,
	questChallengeConceptCriterionJsonSchema,
	questChallengeJsonSchema,
	questChallengeOptionJsonSchema,
	questSimplerPracticeJsonSchema,
} from "../../db/schema/quest-mission.js";

// ============================================================================
// Structured AI Output Schemas (Server-side validation before persistence/scoring)
// ============================================================================

export const diagnosticSkillGapOutputSchema = z.object({
	score: z.number().min(0).max(100),
	correctlyExplained: z.array(z.string().min(1)).max(20),
	missingOrIncorrect: z.array(z.string().min(1)).max(20),
	strength: z.string().min(1).max(600),
	improvementPoint: z.string().min(1).max(600),
	referenceExplanation: z.string().min(1).max(2000),
	recommendedAction: z.string().min(1).max(400).optional(),
	skillGapReport: z.object({
		strengths: z.array(z.string().min(1)).min(1).max(10),
		weakConcepts: z.array(z.string().min(1)).max(12),
		missingKnowledge: z.array(z.string().min(1)).max(12),
		communicationNotes: z.array(z.string().min(1)).max(8),
		recommendedPriorities: z.array(z.string().min(1)).min(1).max(10),
		skillSeedScores: z.record(z.uuid(), z.number().min(0).max(100)),
	}),
});

export const diagnosticFeedbackItemSchema = z.object({
	title: z.string().min(1).max(80),
	detail: z.string().min(1).max(320),
	skillNodeId: z.uuid().nullable().default(null),
	areaId: z.string().min(1).max(80).nullable().default(null),
	questionNumbers: z.array(z.number().int().positive()).default([]),
});

export const diagnosticSkillGapItemSchema = diagnosticFeedbackItemSchema.extend(
	{
		category: z
			.enum([
				"weak_concept",
				"missing_knowledge",
				"incorrect_understanding",
				"practical_gap",
			])
			.default("weak_concept"),
	},
);

export const diagnosticSkillGapV2OutputSchema = z.object({
	overallScore: z.number().min(0).max(100).nullable(),
	summary: z.string().min(1).max(600),
	questionEvaluations: z
		.array(
			z.object({
				questionId: z.string().min(1).max(120),
				questionNumber: z.number().int().positive(),
				skillNodeId: z.uuid(),
				areaId: z.string().min(1).max(80),
				score: z.number().min(0).max(100),
				correctlyExplained: z.array(z.string()).default([]),
				missingOrIncorrect: z.array(z.string()).default([]),
				strengthNote: z.string().nullable().default(null),
				improvementNote: z.string().nullable().default(null),
				communicationNote: z.string().nullable().default(null),
				referenceExplanation: z.string().nullable().default(null),
			}),
		)
		.default([]),
	strengthItems: z.array(diagnosticFeedbackItemSchema).max(6).default([]),
	skillGapItems: z.array(diagnosticSkillGapItemSchema).max(10).default([]),
	findings: z.object({
		strengths: z.object({
			headline: z.string(),
			detail: z.string(),
			questionNumbers: z.array(z.number().int().positive()).default([]),
		}),
		needsImprovement: z.object({
			headline: z.string(),
			detail: z.string(),
			questionNumbers: z.array(z.number().int().positive()).default([]),
		}),
		missingConcept: z.object({
			headline: z.string(),
			detail: z.string(),
			questionNumbers: z.array(z.number().int().positive()).default([]),
		}),
		communication: z.object({
			headline: z.string(),
			detail: z.string(),
			questionNumbers: z.array(z.number().int().positive()).default([]),
		}),
	}),
	priorities: z
		.array(
			z.object({
				skillNodeId: z.uuid(),
				areaId: z.string().min(1).max(80),
				title: z.string().min(1).max(200),
				whatToImprove: z.string().min(1).max(1000),
				whyItMatters: z.string().min(1).max(1000),
				practiceNext: z.string().min(1).max(1000),
				questionNumbers: z.array(z.number().int().positive()).default([]),
			}),
		)
		.max(5)
		.default([]),
	skillSeedScores: z.record(z.uuid(), z.number().min(0).max(100)),
	cvClaimedSkills: z
		.array(
			z.object({
				skill: z.string().min(1).max(120),
				matchedAreaId: z.string().min(1).max(80).nullable().default(null),
				matchedSkillNodeId: z.uuid().nullable().default(null),
			}),
		)
		.max(12)
		.default([]),
	strength: z.string().min(1).max(600).optional(),
	improvementPoint: z.string().min(1).max(600).optional(),
	correctlyExplained: z.array(z.string()).optional(),
	missingOrIncorrect: z.array(z.string()).optional(),
	referenceExplanation: z.string().min(1).max(2000).optional(),
	strengths: z.array(z.string()).optional(),
	weakConcepts: z.array(z.string()).optional(),
	missingKnowledge: z.array(z.string()).optional(),
	communicationNotes: z.array(z.string()).optional(),
	recommendedPriorities: z.array(z.string()).optional(),
});

export const diagnosticQuestionSetOutputSchema = z.object({
	missionBrief: z.string().min(10).max(1000),
	estimatedMinutes: z.number().int().min(5).max(120).default(25),
	timeLimitMinutes: z.number().int().positive().nullable().default(null),
	instructions: z.array(z.string().min(1).max(300)).min(1).max(8),
	questionFormats: z.array(z.string().min(1).max(80)).min(1).max(8),
	assessmentAreas: z.array(careerTrackAssessmentAreaJsonSchema).optional(),
	challenges: z.array(questChallengeJsonSchema).min(1).max(15),
	scoringGuideRef: z.string().max(160).optional(),
	technicalVersion: z.string().max(40).optional(),
});

export const missionEvaluationOutputSchema = z.object({
	score: z.number().min(0).max(100),
	correctlyExplained: z.array(z.string().min(1)).max(15),
	missingOrIncorrect: z.array(z.string().min(1)).max(15),
	strength: z.string().min(1).max(500),
	improvementPoint: z.string().min(1).max(500),
	referenceExplanation: z.string().min(1).max(1800),
	recommendedAction: z.string().min(1).max(400).optional(),
});

export const peerInterviewQuestionBankItemSchema = z.object({
	id: z.string().min(1).max(80),
	difficulty: z.enum(["Core", "Applied", "Scenario"]),
	prompt: z.string().min(5).max(800),
	referenceAnswer: z.string().min(5).max(2000),
	requiredConcepts: z.array(z.string().min(1)).min(1).max(8),
	commonMisconceptions: z.array(z.string().min(1)).max(6).default([]),
	followUpQuestions: z.array(z.string().min(1)).min(1).max(6),
});

export const peerInterviewGuideOutputSchema = z.object({
	openingPrompt: z.string().min(1).max(400),
	coreQuestions: z
		.array(
			z.object({
				question: z.string().min(1).max(500),
				targetSkill: z.string().min(1).max(160),
				expectedPoints: z.array(z.string().min(1)).min(1).max(6),
				followUps: z.array(z.string().min(1)).min(1).max(4),
				commonPitfalls: z.array(z.string().min(1)).max(4),
				timeAllocationMinutes: z.number().int().min(1).max(10),
			}),
		)
		.min(2)
		.max(6),
	scoringChecklist: z.array(z.string().min(1)).min(2).max(8),
	questionBank: z
		.array(peerInterviewQuestionBankItemSchema)
		.min(6)
		.max(10)
		.optional(),
});

export const peerFeedbackQualityOutputSchema = z.object({
	isSpecific: z.boolean().default(true),
	isConstructive: z.boolean(),
	isRelevant: z.boolean().default(true),
	specificityScore: z.number().min(0).max(100),
	contributionScore: z.number().min(0).max(100).default(70),
	flags: z.array(z.string().min(1)).max(8),
	improvementHint: z.string().min(1).max(400),
	flaggedReason: z.string().max(400).optional(),
});

export const aiCoachReplyOutputSchema = z.object({
	reply: z.string().min(1).max(2000),
	referencedSkillNodeIds: z.array(z.uuid()).max(8),
	suggestedNextActions: z.array(z.string().min(1)).min(1).max(5),
	proposedSprintAdjustment: z
		.object({
			recommended: z.boolean(),
			summary: z.string().max(400),
			focusSkillNodeIds: z.array(z.uuid()).max(5),
		})
		.optional(),
});

export const cvAnalysisOutputSchema = z.object({
	extractedSkills: z.array(z.string().min(1)).max(30),
	strengths: z.array(z.string().min(1)).min(1).max(8),
	gapsAgainstTrack: z.array(z.string().min(1)).max(10),
	improvementSuggestions: z.array(z.string().min(1)).min(1).max(10),
	atsCompatibilityNotes: z.array(z.string().min(1)).max(8),
	groundingCheckPassed: z.boolean(),
});

export const diagnosticCvOverviewOutputSchema = z.object({
	documentStatus: z.enum([
		"processed",
		"insufficient_info",
		"incorrect_document",
	]),
	alignmentLevel: z.enum([
		"strong_alignment",
		"partial_overlap",
		"limited_overlap",
		"unrelated_background",
		"early_stage",
		"unable_to_assess",
	]),
	professionalBackground: z.string().min(1).max(140).nullable().default(null),
	alignmentExplanation: z.string().min(1).max(450),
	isCareerTransition: z.boolean().default(false),
	isFreshGraduate: z.boolean().default(false),
	relevantSkills: z.array(z.string().min(1).max(100)).max(25).default([]),
	transferableSkills: z.array(z.string().min(1).max(100)).max(25).default([]),
	otherSkills: z.array(z.string().min(1).max(100)).max(25).default([]),
	skillsToExplore: z.array(z.string().min(1).max(100)).max(10).default([]),
	education: z.array(z.string().min(1).max(200)).max(6).default([]),
	experience: z.array(z.string().min(1).max(200)).max(6).default([]),
	projects: z.array(z.string().min(1).max(200)).max(6).default([]),
	certifications: z.array(z.string().min(1).max(200)).max(6).default([]),
});

export const sprintPlanRecommendationsOutputSchema = z.object({
	whyThisSprint: z.object({
		summary: z.string().min(10).max(500),
		reasons: z.array(z.string().min(5).max(300)).min(1).max(6),
		evidenceSources: z.array(z.string().min(2).max(160)).min(1).max(6),
	}),
	recommendedFocusOrder: z
		.array(
			z.object({
				skillNodeId: z.uuid(),
				priorityRank: z.number().int().min(1).max(12),
				focusHint: z.string().min(5).max(240),
				recommendedActivityType: z
					.enum([
						"quest_mission",
						"independent_challenge",
						"targeted_review",
						"chapter_checkpoint",
					])
					.default("quest_mission"),
			}),
		)
		.max(10),
});

export const careerQuestDiscoverOutputSchema = z.object({
	title: z.string().min(6).max(180),
	briefHeadline: z.string().min(6).max(180),
	missionBrief: z.string().min(20).max(900),
	workplaceContext: z.string().min(20).max(1100),
	expectedOutcome: z.string().min(15).max(500),
	learningOutcomes: z.array(z.string().min(8).max(260)).min(2).max(5),
	discoverStage: z.object({
		definition: z.string().min(20).max(950),
		conceptCards: z
			.array(discoverConceptCardJsonSchema)
			.min(2)
			.max(3)
			.optional(),
		workedExample: discoverWorkedExampleJsonSchema,
		keyPrinciples: z.array(z.string().min(10).max(320)).min(2).max(6),
		terminologyItems: z
			.array(
				z.object({
					term: z.string().min(1).max(120),
					meaning: z.string().min(8).max(360),
				}),
			)
			.min(1)
			.max(6),
		example: z.string().min(10).max(700).optional(),
		codeExample: z
			.object({
				language: z.string().min(1).max(40),
				content: z.string().min(5).max(3000),
			})
			.optional(),
		commonMisconceptions: z.array(z.string().min(10).max(320)).min(1).max(5),
		whenUsed: z.string().min(10).max(500),
		interviewAngle: z.string().min(10).max(500),
		recommendedResources: z
			.array(z.object({ title: z.string().min(2).max(180), url: z.url() }))
			.max(4)
			.default([]),
	}),
	sourceChunkCodes: z.array(z.string().min(1).max(80)).max(12).default([]),
});

export const careerQuestGeneratedChallengeSchema = z.object({
	id: z.string().min(2).max(80),
	shortTitle: z.string().min(4).max(110),
	challengeType: questChallengeJsonSchema.shape.challengeType,
	responseMode: z.enum([
		"single_choice",
		"multiple_choice",
		"text",
		"code_response",
	]),
	prompt: z.string().min(15).max(1500),
	scenario: z.string().max(1100).optional(),
	code: z
		.object({
			language: z.string().min(1).max(40),
			content: z.string().min(5).max(3000),
		})
		.optional(),
	codeStarter: z.string().max(3000).optional(),
	codeLanguage: z.string().max(40).optional(),
	choiceOptions: z
		.array(questChallengeOptionJsonSchema)
		.min(3)
		.max(6)
		.optional(),
	correctOptionId: z.string().min(1).max(32).optional(),
	correctOptionIds: z.array(z.string().min(1).max(32)).min(1).max(5).optional(),
	placeholder: z.string().max(220).optional(),
	minWords: z.number().int().min(8).max(120).optional(),
	referenceAnswer: z.string().min(15).max(2000),
	keyFormula: z.string().max(260).optional(),
	takeawayTip: z.string().min(10).max(360),
	requiredConcepts: z.array(z.string().min(2).max(200)).min(1).max(6),
	conceptCriteria: z
		.array(questChallengeConceptCriterionJsonSchema)
		.min(1)
		.max(5),
	commonMisconceptions: z.array(z.string().min(5).max(300)).max(4).default([]),
	hint: z.string().min(10).max(400),
	workedExample: z.string().min(15).max(900),
	simplerPractice: questSimplerPracticeJsonSchema.optional(),
	followUpQuestions: z.array(z.string().min(8).max(300)).max(3).default([]),
	sourceChunkCodes: z.array(z.string().min(1).max(80)).max(8).default([]),
	maxPoints: z.number().positive().max(100),
});

export const careerQuestChallengesOutputSchema = z.object({
	challenges: z.array(careerQuestGeneratedChallengeSchema).min(1).max(6),
	scoringGuideRef: z.string().max(160).optional(),
	technicalVersion: z.string().max(40).optional(),
});

export const careerQuestRetryVariantOutputSchema = z.object({
	prompt: z.string().min(15).max(1500),
	scenario: z.string().max(1100).optional(),
	code: z
		.object({
			language: z.string().min(1).max(40),
			content: z.string().min(5).max(3000),
		})
		.optional(),
	responseMode: z.enum([
		"single_choice",
		"multiple_choice",
		"text",
		"code_response",
	]),
	choiceOptions: z
		.array(questChallengeOptionJsonSchema)
		.min(3)
		.max(6)
		.optional(),
	correctOptionId: z.string().min(1).max(32).optional(),
	correctOptionIds: z.array(z.string().min(1).max(32)).min(1).max(5).optional(),
	referenceAnswer: z.string().min(15).max(2000),
	requiredConcepts: z.array(z.string().min(2).max(200)).min(1).max(6),
	conceptCriteria: z
		.array(questChallengeConceptCriterionJsonSchema)
		.min(1)
		.max(5),
});

export const careerQuestChallengeEvaluationOutputSchema = z.object({
	score: z.number().min(0).max(100),
	resultStatus: z.enum(["correct", "partial", "incorrect"]),
	correctlyExplained: z.array(z.string().min(2).max(220)).max(10),
	missingOrIncorrect: z.array(z.string().min(2).max(220)).max(10),
	strength: z.string().min(10).max(450),
	improvementPoint: z.string().min(10).max(450),
	referenceExplanation: z.string().min(15).max(1600),
	recommendedAction: z.string().min(10).max(360),
	takeawayTip: z.string().min(10).max(360),
});

export type CareerQuestDiscoverOutput = z.infer<
	typeof careerQuestDiscoverOutputSchema
>;
export type CareerQuestGeneratedChallenge = z.infer<
	typeof careerQuestGeneratedChallengeSchema
>;
export type CareerQuestChallengesOutput = z.infer<
	typeof careerQuestChallengesOutputSchema
>;
export type CareerQuestRetryVariantOutput = z.infer<
	typeof careerQuestRetryVariantOutputSchema
>;
export type CareerQuestChallengeEvaluationOutput = z.infer<
	typeof careerQuestChallengeEvaluationOutputSchema
>;

export const mentorScorecardNoteDraftOutputSchema = z.object({
	draftAssessmentNote: z.string().min(40).max(2400),
	suggestedStrength: z.string().min(10).max(800).optional(),
	suggestedImprovementPoint: z.string().min(10).max(800).optional(),
	highlightedFocusAreas: z.array(z.string().min(1).max(160)).max(6).default([]),
});

export type MentorScorecardNoteDraftOutput = z.infer<
	typeof mentorScorecardNoteDraftOutputSchema
>;

export type DiagnosticSkillGapOutput = z.infer<
	typeof diagnosticSkillGapOutputSchema
>;
export type DiagnosticSkillGapV2Output = z.infer<
	typeof diagnosticSkillGapV2OutputSchema
>;
export type DiagnosticQuestionSetOutput = z.infer<
	typeof diagnosticQuestionSetOutputSchema
>;
export type MissionEvaluationOutput = z.infer<
	typeof missionEvaluationOutputSchema
>;
export type PeerInterviewGuideOutput = z.infer<
	typeof peerInterviewGuideOutputSchema
>;
export type PeerFeedbackQualityOutput = z.infer<
	typeof peerFeedbackQualityOutputSchema
>;
export type AiCoachReplyOutput = z.infer<typeof aiCoachReplyOutputSchema>;
export type CvAnalysisOutput = z.infer<typeof cvAnalysisOutputSchema>;
export type DiagnosticCvOverviewOutput = z.infer<
	typeof diagnosticCvOverviewOutputSchema
>;
export type SprintPlanRecommendationsOutput = z.infer<
	typeof sprintPlanRecommendationsOutputSchema
>;

// ============================================================================
// HTTP Request Validation Schemas for /api/v1/ai-gateway
// ============================================================================

export const getAiUsageQuerySchema = z
	.object({
		careerTrackId: z.uuid("Invalid career track ID").optional(),
	})
	.strict();

export const ragPreviewBodySchema = z
	.object({
		careerTrackId: z.uuid("Invalid career track ID"),
		skillNodeIds: z.array(z.uuid("Invalid skill node ID")).max(20).optional(),
		difficulty: z.enum(difficultyEnum.enumValues).optional(),
		queryText: z.string().trim().min(1).max(500).optional(),
		sectionTypes: z
			.array(z.enum(rkpChunkSectionTypeEnum.enumValues))
			.max(17)
			.optional(),
		maxSkillNodes: z.number().int().min(1).max(50).optional(),
		maxMissions: z.number().int().min(0).max(15).optional(),
		maxChunks: z.number().int().min(0).max(20).optional(),
		maxContextTokens: z.number().int().min(200).max(4000).optional(),
		excludeAnswerKeys: z.boolean().optional(),
	})
	.strict();

export type GetAiUsageQuery = z.infer<typeof getAiUsageQuerySchema>;
export type RagPreviewBody = z.infer<typeof ragPreviewBodySchema>;
