import { z } from "zod";
import {
	interviewIssueCategoryEnum,
	peerFormatEnum,
	peerRoomDifficultyEnum,
} from "../../db/schema/interview.js";

const scoringLevelEnum = z.enum([
	"developing",
	"approaching",
	"proficient",
	"strong",
]);

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollmentId"),
	})
	.strict();

export const roomIdParamsSchema = z
	.object({
		roomId: z.uuid("Invalid roomId"),
	})
	.strict();

export const enrollmentRoomParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollmentId"),
		roomId: z.uuid("Invalid roomId"),
	})
	.strict();

export const enrollmentRequestParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollmentId"),
		requestId: z.uuid("Invalid requestId"),
	})
	.strict();

export const roomTurnParamsSchema = z
	.object({
		roomId: z.uuid("Invalid roomId"),
		turnId: z.uuid("Invalid turnId"),
	})
	.strict();

export const enrollmentBookingParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollmentId"),
		interviewId: z.uuid("Invalid interviewId"),
	})
	.strict();

export const mentorSlotParamsSchema = z
	.object({
		slotId: z.uuid("Invalid slotId"),
	})
	.strict();

export const mentorInterviewParamsSchema = z
	.object({
		interviewId: z.uuid("Invalid interviewId"),
	})
	.strict();

export const scorecardIdParamsSchema = z
	.object({
		scorecardId: z.uuid("Invalid scorecardId"),
	})
	.strict();

export const adminUserIdParamsSchema = z
	.object({
		userId: z.uuid("Invalid userId"),
	})
	.strict();

export const adminDisputeParamsSchema = z
	.object({
		reviewRequestId: z.uuid("Invalid reviewRequestId"),
	})
	.strict();

export const joinPeerRoomBodySchema = z
	.object({
		consentedToShared: z.literal(true, {
			message: "Explicit consent to shared observation is required.",
		}),
	})
	.strict();

export const updateLobbyReadinessBodySchema = z
	.object({
		status: z.enum(["ready", "waiting"]),
	})
	.strict();

export const enterPeerRoomBodySchema = z
	.object({
		consentedToUnscored: z.boolean().optional(),
	})
	.strict();

export const createPrivateMatchBodySchema = z
	.object({
		topicSkillNodeId: z.uuid("Invalid topicSkillNodeId"),
		difficulty: z.enum(peerRoomDifficultyEnum.enumValues),
		format: z.enum(peerFormatEnum.enumValues),
		preferredStartAt: z.iso.datetime({ offset: true }),
	})
	.strict();

export const leaveLiveSessionBodySchema = z
	.object({
		deliberate: z.boolean().default(true),
	})
	.strict();

export const saveObserverNotesBodySchema = z
	.object({
		notes: z.string().max(4000),
	})
	.strict();

export const peerScorecardDraftBodySchema = z
	.object({
		overallLevel: scoringLevelEnum,
		technicalAccuracy: scoringLevelEnum,
		conceptualUnderstanding: scoringLevelEnum,
		logicalReasoning: scoringLevelEnum,
		communicationClarity: scoringLevelEnum,
		strength: z.string().max(1000).default(""),
		improvement: z.string().max(1000).default(""),
		note: z.string().max(2000).default(""),
		recommendedConcepts: z.array(z.string().max(120)).max(12).default([]),
	})
	.strict();

export const submitPeerScorecardBodySchema = z
	.object({
		overallLevel: scoringLevelEnum,
		technicalAccuracy: scoringLevelEnum,
		conceptualUnderstanding: scoringLevelEnum,
		logicalReasoning: scoringLevelEnum,
		communicationClarity: scoringLevelEnum,
		strength: z.string().trim().min(2).max(1000),
		improvement: z.string().trim().min(2).max(1000),
		note: z.string().trim().max(2000).default(""),
		recommendedConcepts: z.array(z.string().max(120)).max(12).default([]),
		recommendedTopicIds: z.array(z.uuid()).max(10).default([]),
		idempotencyKey: z.string().trim().min(4).max(160).optional(),
	})
	.strict();

export const reportInterviewIssueBodySchema = z
	.object({
		category: z.enum(interviewIssueCategoryEnum.enumValues),
		description: z.string().trim().min(5).max(2000),
	})
	.strict();

export const paginationQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const bookProfessionalInterviewBodySchema = z
	.object({
		slotId: z.uuid("Invalid slotId"),
		focusCriteria: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
	})
	.strict();

export const createMentorSlotBodySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		slotStartAt: z.iso.datetime({ offset: true }),
		durationMinutes: z.number().int().min(10).max(60).optional(),
	})
	.strict();

export const mentorScorecardCriterionSchema = z
	.object({
		criterionKey: z.string().trim().min(1).max(80),
		criterionName: z.string().trim().min(1).max(120),
		level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
		weight: z.number().positive().max(10),
		skillNodeId: z.uuid().optional(),
	})
	.strict();

export const submitMentorScorecardBodySchema = z
	.object({
		criteriaScores: z.array(mentorScorecardCriterionSchema).min(3).max(4),
		strength: z.string().trim().min(5).max(1500),
		improvementPoint: z.string().trim().min(5).max(1500),
		assessmentNote: z.string().trim().min(5).max(2500),
		mustHaveFlags: z
			.array(
				z
					.object({
						skillNodeId: z.uuid(),
						skillName: z.string().trim().min(1).max(160),
						level: z.literal(1),
						note: z.string().max(500).optional(),
					})
					.strict(),
			)
			.max(10)
			.default([]),
		recommendedTopicIds: z.array(z.uuid()).max(12).default([]),
		privateDeliveryFeedback: z.string().trim().max(2000).optional(),
	})
	.strict();

export const submitScorecardDisputeBodySchema = z
	.object({
		reason: z.string().trim().min(10).max(2000),
	})
	.strict();

export const createAdminPeerRoomsBodySchema = z
	.object({
		careerTrackId: z.uuid(),
		batchId: z.uuid().optional(),
		squadId: z.uuid().optional(),
		topicSkillNodeId: z.uuid(),
		difficulty: z
			.enum(peerRoomDifficultyEnum.enumValues)
			.default("intermediate"),
		rooms: z
			.array(
				z
					.object({
						roomLabel: z.string().trim().min(2).max(80),
						scheduledStartAt: z.iso.datetime({ offset: true }),
						cutoffLeadMinutes: z.number().int().min(0).max(30).default(2),
						capacity: z.number().int().min(2).max(6).default(6),
					})
					.strict(),
			)
			.min(1)
			.max(20),
	})
	.strict();

export const upsertMentorProfileAdminBodySchema = z
	.object({
		approvedTrackIds: z.array(z.uuid()).min(1).max(20),
		headline: z.string().trim().max(200).optional(),
		credentials: z.string().trim().max(1000).optional(),
		title: z.string().trim().max(120).optional(),
		company: z.string().trim().max(120).optional(),
		avatarUrl: z.url().max(500).optional(),
		bio: z.string().trim().max(2000).optional(),
		focusCriteria: z
			.array(z.string().trim().min(1).max(120))
			.max(10)
			.optional(),
		weeklyCapacity: z.number().int().min(1).max(40).default(5),
		isActive: z.boolean().default(true),
	})
	.strict();

export const recordMentorCalibrationBodySchema = z
	.object({
		careerTrackId: z.uuid(),
		isCalibrated: z.boolean(),
		validityMonths: z.number().int().min(1).max(24).default(6),
		criteriaScores: z.array(mentorScorecardCriterionSchema).min(1).max(4),
		assessmentNote: z.string().trim().min(5).max(2000),
	})
	.strict();

export const resolveDisputeBodySchema = z
	.object({
		decision: z.enum(["dismiss", "correct"]),
		resolutionNote: z.string().trim().min(5).max(2000),
		correctedCriteriaScores: z
			.array(mentorScorecardCriterionSchema)
			.min(3)
			.max(4)
			.optional(),
		correctedStrength: z.string().trim().min(5).max(1500).optional(),
		correctedImprovementPoint: z.string().trim().min(5).max(1500).optional(),
		correctedAssessmentNote: z.string().trim().min(5).max(2500).optional(),
	})
	.strict();

export const issueRedoBodySchema = z
	.object({
		reason: z.string().trim().min(5).max(1000),
	})
	.strict();
