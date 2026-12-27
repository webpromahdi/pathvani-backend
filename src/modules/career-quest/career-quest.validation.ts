import { z } from "zod";
import {
	contentReviewStatusEnum,
	difficultyEnum,
	missionTypeEnum,
	reviewQueueSourceEnum,
	reviewQueueStatusEnum,
} from "../../db/schema/quest-mission.js";

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const skillRefParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		skillRef: z.string().trim().min(1).max(160),
	})
	.strict();

export const chapterIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		chapterId: z.uuid("Invalid chapter ID"),
	})
	.strict();

export const topicNodeParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		topicNodeId: z.uuid("Invalid topicNodeId"),
	})
	.strict();

export const missionIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		missionId: z.uuid("Invalid mission ID"),
	})
	.strict();

export const attemptIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		attemptId: z.uuid("Invalid attempt ID"),
	})
	.strict();

export const attemptChallengeParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		attemptId: z.uuid("Invalid attempt ID"),
		challengeId: z.string().trim().min(1).max(120),
	})
	.strict();

export const reviewItemIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		reviewItemId: z.uuid("Invalid review item ID"),
	})
	.strict();

export const generationIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		generationId: z.uuid("Invalid generation ID"),
	})
	.strict();

export const adminMissionIdParamsSchema = z
	.object({
		missionId: z.uuid("Invalid mission ID"),
	})
	.strict();

// Strongly typed discriminated challenge response schema covering all 4 frontend answer formats
export const challengeResponsePayloadSchema = z.discriminatedUnion("mode", [
	z
		.object({
			mode: z.literal("single_choice"),
			selectedOptionId: z.string().trim().min(1).max(32),
		})
		.strict(),
	z
		.object({
			mode: z.literal("multiple_choice"),
			selectedOptionIds: z
				.array(z.string().trim().min(1).max(32))
				.min(1)
				.max(10),
		})
		.strict(),
	z
		.object({
			mode: z.literal("text"),
			answerText: z.string().trim().min(1).max(6000),
		})
		.strict(),
	z
		.object({
			mode: z.literal("code_response"),
			code: z.string().trim().min(1).max(12000),
			explanation: z.string().trim().max(4000).optional(),
		})
		.strict(),
]);

export type ChallengeResponsePayload = z.infer<
	typeof challengeResponsePayloadSchema
>;

// Permissive draft response entry (allows partial/in-progress answers while strictly validating types)
export const draftResponseEntrySchema = z.union([
	z.string().max(12000),
	z.array(z.string().max(32)).max(10),
	z
		.object({
			mode: z.enum([
				"single_choice",
				"multiple_choice",
				"text",
				"code_response",
			]),
			selectedOptionId: z.string().max(32).optional(),
			selectedOptionIds: z.array(z.string().max(32)).max(10).optional(),
			answerText: z.string().max(6000).optional(),
			code: z.string().max(12000).optional(),
			explanation: z.string().max(4000).optional(),
		})
		.strict(),
]);

export const listMissionsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		search: z.string().trim().max(120).optional(),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		chapterNodeId: z.uuid("Invalid chapterNodeId").optional(),
		missionType: z
			.enum(["standard", "chapter_checkpoint", "daily_quest", "review"])
			.optional(),
		difficulty: z.enum(difficultyEnum.enumValues).optional(),
		status: z
			.enum(["all", "available", "in_progress", "completed", "locked"])
			.default("all"),
	})
	.strict();

export const skillHistoryQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const skillMapQuerySchema = z
	.object({
		status: z
			.enum([
				"all",
				"not_assessed",
				"needs_improvement",
				"developing",
				"proficient",
				"mastered",
			])
			.default("all"),
		search: z.string().trim().max(120).optional(),
	})
	.strict();

export const reviewQueueQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(25),
		status: z.enum(["all", ...reviewQueueStatusEnum.enumValues]).default("all"),
		source: z.enum(reviewQueueSourceEnum.enumValues).optional(),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
	})
	.strict();

export const generateMissionBodySchema = z
	.object({
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		chapterNodeId: z.uuid("Invalid chapterNodeId").optional(),
		conceptNodeId: z.uuid("Invalid conceptNodeId").optional(),
		missionType: z
			.enum(["standard", "chapter_checkpoint", "daily_quest", "review"])
			.default("standard"),
		difficulty: z.enum(difficultyEnum.enumValues).optional(),
		challengeCount: z.number().int().min(1).max(6).optional(),
		idempotencyKey: z.string().trim().min(4).max(160).optional(),
		forceNew: z.boolean().default(false),
		async: z.boolean().default(false),
	})
	.strict();

export const launchSkillProgressTopicBodySchema = z
	.object({
		actionType: z.enum(["review", "practice", "explore"]),
		reviewItemId: z.uuid("Invalid reviewItemId").optional(),
		async: z.boolean().default(false),
		idempotencyKey: z.string().trim().min(4).max(160).optional(),
	})
	.strict();

export const startAttemptBodySchema = z
	.object({
		mode: z
			.enum(["start_or_resume", "equivalent_retry"])
			.default("start_or_resume"),
		parentAttemptId: z.uuid("Invalid parentAttemptId").optional(),
	})
	.strict();

export const saveDraftBodySchema = z
	.object({
		expectedVersion: z.number().int().positive().optional(),
		currentStage: z
			.enum(["brief", "discover", "challenge", "feedback"])
			.optional(),
		currentQuestionIndex: z.number().int().min(0).max(20).optional(),
		responses: z
			.record(z.string().min(1).max(120), draftResponseEntrySchema)
			.optional(),
		flaggedQuestionIds: z.array(z.string().min(1).max(120)).max(20).optional(),
		savedState: z
			.object({
				elapsedSeconds: z.number().int().min(0).max(14400).optional(),
				activeChallengeId: z.string().max(120).optional(),
			})
			.strict()
			.optional(),
	})
	.strict();

export const recordAssistanceBodySchema = z
	.object({
		type: z.enum([
			"back_to_discover",
			"hint",
			"review",
			"worked_example",
			"simpler_practice",
		]),
		challengeId: z.string().trim().min(1).max(120).optional(),
	})
	.strict();

export const checkSimplerPracticeBodySchema = z
	.object({
		challengeId: z.string().trim().min(1).max(120),
		selectedOptionId: z.string().trim().min(1).max(32),
	})
	.strict();

export const evaluateChallengeBodySchema = z
	.object({
		response: challengeResponsePayloadSchema,
	})
	.strict();

export const submitAttemptBodySchema = z
	.object({
		responses: z
			.record(z.string().min(1).max(120), challengeResponsePayloadSchema)
			.optional(),
		elapsedSeconds: z.number().int().min(0).max(14400).optional(),
		idempotencyKey: z.string().trim().min(4).max(160).optional(),
	})
	.strict();

export const adminListMissionsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		missionType: z.enum(missionTypeEnum.enumValues).optional(),
		reviewStatus: z.enum(contentReviewStatusEnum.enumValues).optional(),
		validationStatus: z.enum(["passed", "failed", "needs_review"]).optional(),
	})
	.strict();

export const adminReviewMissionBodySchema = z
	.object({
		reviewStatus: z.enum(["reviewed", "approved", "archived"]),
		reviewNote: z.string().trim().min(3).max(1000).optional(),
	})
	.strict();

export const adminGenerateMissionBodySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		chapterNodeId: z.uuid("Invalid chapterNodeId").optional(),
		conceptNodeId: z.uuid("Invalid conceptNodeId").optional(),
		missionType: z
			.enum(["standard", "chapter_checkpoint", "daily_quest", "review"])
			.default("standard"),
		difficulty: z.enum(difficultyEnum.enumValues).default("beginner"),
		challengeCount: z.number().int().min(1).max(6).optional(),
		approveImmediately: z.boolean().default(false),
	})
	.strict();

export type ListMissionsQuery = z.infer<typeof listMissionsQuerySchema>;
export type SkillHistoryQuery = z.infer<typeof skillHistoryQuerySchema>;
export type SkillMapQuery = z.infer<typeof skillMapQuerySchema>;
export type ReviewQueueQuery = z.infer<typeof reviewQueueQuerySchema>;
export type GenerateMissionBody = z.infer<typeof generateMissionBodySchema>;
export type LaunchSkillProgressTopicBody = z.infer<
	typeof launchSkillProgressTopicBodySchema
>;
export type StartAttemptBody = z.infer<typeof startAttemptBodySchema>;
export type SaveDraftBody = z.infer<typeof saveDraftBodySchema>;
export type RecordAssistanceBody = z.infer<typeof recordAssistanceBodySchema>;
export type CheckSimplerPracticeBody = z.infer<
	typeof checkSimplerPracticeBodySchema
>;
export type EvaluateChallengeBody = z.infer<typeof evaluateChallengeBodySchema>;
export type SubmitAttemptBody = z.infer<typeof submitAttemptBodySchema>;
export type AdminListMissionsQuery = z.infer<
	typeof adminListMissionsQuerySchema
>;
export type AdminReviewMissionBody = z.infer<
	typeof adminReviewMissionBodySchema
>;
export type AdminGenerateMissionBody = z.infer<
	typeof adminGenerateMissionBodySchema
>;
