import { z } from "zod";
import { userStatusEnum } from "../../db/schema/auth.js";
import {
	rkpChunkDifficultyEnum,
	rkpRoleRelevanceEnum,
	scoringGuideJsonSchema,
	skillWeightsJsonSchema,
} from "../../db/schema/career-track.js";
import { enrollmentStatusEnum } from "../../db/schema/enrollment.js";
import {
	adminNotificationSeverityEnum,
	reviewRequestStatusEnum,
	reviewRequestTypeEnum,
} from "../../db/schema/governance.js";
import {
	interviewIssueCategoryEnum,
	interviewIssueStatusEnum,
	interviewStatusEnum,
	peerMissingRoleEnum,
	peerRoomDifficultyEnum,
	peerRoomModeEnum,
	peerRoomStatusEnum,
	squadStatusEnum,
} from "../../db/schema/interview.js";
import { passportStatusEnum } from "../../db/schema/passport.js";
import {
	paymentProviderEnum,
	paymentStatusEnum,
} from "../../db/schema/payment.js";
import {
	missionGenerationStatusEnum,
	missionTypeEnum,
} from "../../db/schema/quest-mission.js";
import { configTypeEnum } from "../../db/schema/scoring.js";
import {
	adminNotificationRulesPayloadSchema,
	aiLimitsPayloadSchema,
	careerQuestRulesPayloadSchema,
	freshnessRulesPayloadSchema,
	mentorCompensationPayloadSchema,
	pauseLimitsPayloadSchema,
	practiceCreditsPayloadSchema,
	scoringWeightsPayloadSchema,
	subscriptionPlansPayloadSchema,
	unlockThresholdsPayloadSchema,
	xpCapsPayloadSchema,
} from "../configuration/configuration.validation.js";

export const adminUserIdParamsSchema = z
	.object({
		userId: z.uuid("Invalid userId"),
	})
	.strict();

export const enrollmentTrendsQuerySchema = z
	.object({
		days: z.coerce.number().int().min(7).max(180).default(30),
		granularity: z.enum(["day", "week"]).default("day"),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const todaysInterviewsQuerySchema = z
	.object({
		date: z
			.string()
			.trim()
			.regex(/^\d{4}-\d{2}-\d{2}$/, "date must be in YYYY-MM-DD format")
			.optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const pendingReviewsOverviewQuerySchema = z
	.object({
		limit: z.coerce.number().int().min(1).max(50).default(10),
	})
	.strict();

export const listAdminMentorsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		screeningStatus: z
			.enum(["pending", "in_review", "approved", "rejected", "suspended"])
			.optional(),
		calibrationStatus: z
			.enum(["uncalibrated", "calibrated", "recalibration_required", "expired"])
			.optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		isActive: z
			.enum(["true", "false"])
			.transform((v) => v === "true")
			.optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const updateMentorScreeningSchema = z
	.object({
		screeningStatus: z.enum([
			"pending",
			"in_review",
			"approved",
			"rejected",
			"suspended",
		]),
		note: z.string().trim().min(5).max(1000),
		approvedTrackIds: z.array(z.uuid("Invalid Career Track ID")).optional(),
		weeklyCapacity: z.number().int().min(1).max(40).optional(),
		credentialsSummary: z.string().trim().max(1000).optional(),
	})
	.strict();

export const listAdminsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(userStatusEnum.enumValues).optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const revokeSessionsBodySchema = z
	.object({
		reason: z.string().trim().min(5).max(500),
	})
	.strict();

// ============================================================================
// Screen 3: Batches Analytics
// ============================================================================
export const adminBatchIdParamsSchema = z
	.object({
		batchId: z.uuid("Invalid batchId"),
	})
	.strict();

export const listBatchMembersQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(enrollmentStatusEnum.enumValues).optional(),
		squadId: z.uuid("Invalid squadId").optional(),
		search: z.string().trim().min(1).max(160).optional(),
		sortBy: z
			.enum(["readinessScore", "preMentorScore", "currentStreak", "joinedAt"])
			.default("readinessScore"),
		sortOrder: z.enum(["asc", "desc"]).default("desc"),
	})
	.strict();

export const listSupportLearnersQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		reasonCode: z
			.enum([
				"LOW_STREAK_INACTIVE",
				"CHECKPOINT_REPEATED_FAILURE",
				"OVERDUE_REVIEWS",
				"LOW_PRACTICE_CREDITS",
				"PRE_MENTOR_STALLED",
				"PASS_EXPIRING_SOON",
			])
			.optional(),
	})
	.strict();

// ============================================================================
// Screen 4: Interviews & Squads
// ============================================================================
export const adminSquadIdParamsSchema = z
	.object({
		squadId: z.uuid("Invalid squadId"),
	})
	.strict();

export const adminRoomIdParamsSchema = z
	.object({
		roomId: z.uuid("Invalid roomId"),
	})
	.strict();

export const adminInterviewIdParamsSchema = z
	.object({
		interviewId: z.uuid("Invalid interviewId"),
	})
	.strict();

export const adminIssueReportIdParamsSchema = z
	.object({
		issueReportId: z.uuid("Invalid issueReportId"),
	})
	.strict();

export const listAdminSquadsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		batchId: z.uuid("Invalid batchId").optional(),
		status: z.enum(squadStatusEnum.enumValues).optional(),
	})
	.strict();

export const createSquadAdminSchema = z
	.object({
		batchId: z.uuid("Invalid batchId"),
		name: z.string().trim().min(2).max(120),
		maxMembers: z.number().int().min(2).max(6).default(6),
	})
	.strict();

export const updateSquadAdminSchema = z
	.object({
		name: z.string().trim().min(2).max(120).optional(),
		maxMembers: z.number().int().min(2).max(6).optional(),
		status: z.enum(squadStatusEnum.enumValues).optional(),
	})
	.strict()
	.refine(
		(d) =>
			d.name !== undefined ||
			d.maxMembers !== undefined ||
			d.status !== undefined,
		{ message: "Provide at least one field to update" },
	);

const isoDateTimeField = z.iso.datetime({ offset: true }).or(z.iso.datetime());

export const assignCalibrationAssessmentSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		title: z.string().trim().min(5).max(200),
		sampleTranscript: z.string().trim().min(20).max(12000),
		referenceCriteriaScores: z
			.array(
				z
					.object({
						criterionKey: z.string().trim().min(1).max(80),
						criterionName: z.string().trim().min(1).max(120),
						level: z.union([
							z.literal(1),
							z.literal(2),
							z.literal(3),
							z.literal(4),
						]),
						weight: z.number().positive().max(10),
						skillNodeId: z.uuid().optional(),
					})
					.strict(),
			)
			.min(3)
			.max(4),
		referenceRationale: z.string().trim().min(10).max(3000),
		agreementThresholdPercent: z.number().min(50).max(100).default(80),
		dueAt: isoDateTimeField.optional(),
	})
	.strict();

export type AssignCalibrationAssessmentInput = z.infer<
	typeof assignCalibrationAssessmentSchema
>;

export const listAdminPeerRoomsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		batchId: z.uuid("Invalid batchId").optional(),
		squadId: z.uuid("Invalid squadId").optional(),
		mode: z.enum(peerRoomModeEnum.enumValues).optional(),
		status: z.enum(peerRoomStatusEnum.enumValues).optional(),
		from: isoDateTimeField.optional(),
		to: isoDateTimeField.optional(),
	})
	.strict();

export const bulkSchedulePeerRoomsSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		batchId: z.uuid("Invalid batchId").optional(),
		squadId: z.uuid("Invalid squadId").optional(),
		topicSkillNodeId: z.uuid("Invalid topicSkillNodeId"),
		difficulty: z
			.enum(peerRoomDifficultyEnum.enumValues)
			.default("intermediate"),
		startAt: z.iso.datetime({ offset: true }),
		roomCount: z.number().int().min(1).max(20),
		intervalMinutes: z.number().int().min(15).max(1440).default(60),
		cutoffLeadMinutes: z.number().int().min(0).max(30).default(2),
		capacity: z.number().int().min(2).max(6).default(6),
		roomLabelPrefix: z.string().trim().min(2).max(60).default("Squad Room"),
	})
	.strict();

export const updatePeerRoomAdminSchema = z
	.object({
		roomLabel: z.string().trim().min(2).max(80).optional(),
		status: z.enum(["open", "cancelled", "closed_unused"]).optional(),
		scheduledStartAt: isoDateTimeField.optional(),
		announcement: z.string().trim().max(1000).nullable().optional(),
		reason: z.string().trim().min(5).max(500).optional(),
	})
	.strict()
	.refine(
		(d) =>
			d.roomLabel !== undefined ||
			d.status !== undefined ||
			d.scheduledStartAt !== undefined ||
			d.announcement !== undefined,
		{ message: "Provide at least one field to update" },
	);

export const recordProInterviewNoShowSchema = z
	.object({
		party: z.enum(["candidate", "interviewer"]),
		reason: z.string().trim().min(5).max(1000),
	})
	.strict();

export const listAdminProInterviewsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		batchId: z.uuid("Invalid batchId").optional(),
		mentorUserId: z.uuid("Invalid mentorUserId").optional(),
		candidateUserId: z.uuid("Invalid candidateUserId").optional(),
		status: z.enum(interviewStatusEnum.enumValues).optional(),
		from: isoDateTimeField.optional(),
		to: isoDateTimeField.optional(),
	})
	.strict();

export const issueTechnicalRedoBodySchema = z
	.object({
		reason: z.string().trim().min(5).max(1000),
		peerMissingRole: z
			.enum(peerMissingRoleEnum.enumValues)
			.default("candidate"),
		makeupExpiryDays: z.number().int().min(1).max(30).default(14),
	})
	.strict();

export const peerParticipationAnalyticsQuerySchema = z
	.object({
		days: z.coerce.number().int().min(7).max(180).default(28),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		batchId: z.uuid("Invalid batchId").optional(),
	})
	.strict();

export const mentorCapacityAnalyticsQuerySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		weekStartDate: z
			.string()
			.trim()
			.regex(/^\d{4}-\d{2}-\d{2}$/, "weekStartDate must be YYYY-MM-DD")
			.optional(),
	})
	.strict();

// ============================================================================
// Screen 5: Tracks, RKP, Question Bank & Scoring Guides
// ============================================================================
export const adminTrackIdParamsSchema = z
	.object({
		trackId: z.uuid("Invalid trackId"),
	})
	.strict();

export const adminChapterParamsSchema = z
	.object({
		trackId: z.uuid("Invalid trackId"),
		topicNodeId: z.uuid("Invalid topicNodeId"),
	})
	.strict();

export const adminPackIdParamsSchema = z
	.object({
		packId: z.uuid("Invalid packId"),
	})
	.strict();

export const adminPackChunkParamsSchema = z
	.object({
		packId: z.uuid("Invalid packId"),
		chunkId: z.uuid("Invalid chunkId"),
	})
	.strict();

export const adminMissionIdParamsSchema = z
	.object({
		missionId: z.uuid("Invalid missionId"),
	})
	.strict();

export const updateChapterCheckpointSchema = z
	.object({
		isCheckpointRequired: z.boolean().optional(),
		passThreshold: z.number().int().min(40).max(100).optional(),
		estimatedMinutes: z.number().int().min(3).max(60).optional(),
	})
	.strict()
	.refine(
		(d) =>
			d.isCheckpointRequired !== undefined ||
			d.passThreshold !== undefined ||
			d.estimatedMinutes !== undefined,
		{ message: "Provide at least one checkpoint setting to update" },
	);

export const validateRkpMarkdownSchema = z
	.object({
		markdown: z.string().min(10).max(950_000),
	})
	.strict();

export const importRkpMarkdownSchema = z
	.object({
		markdown: z.string().min(50).max(950_000),
		category: z.string().trim().min(2).max(120),
		icon: z
			.string()
			.trim()
			.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
			.max(40)
			.optional(),
		level: z.string().trim().min(2).max(64).optional(),
		slugOverride: z
			.string()
			.trim()
			.toLowerCase()
			.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
			.max(120)
			.optional(),
		versionOverride: z
			.string()
			.trim()
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/)
			.optional(),
		packStatus: z.enum(["draft", "reviewed", "approved"]).default("draft"),
		activatePack: z.boolean().default(false),
	})
	.strict()
	.refine((d) => !d.activatePack || d.packStatus === "approved", {
		message: "activatePack can only be true when packStatus is 'approved'",
		path: ["activatePack"],
	});

export const listQuestionBankQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		packId: z.uuid("Invalid packId").optional(),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		skillCode: z.string().trim().min(1).max(24).optional(),
		difficulty: z.enum(rkpChunkDifficultyEnum.enumValues).optional(),
		roleRelevance: z.enum(rkpRoleRelevanceEnum.enumValues).optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const createQuestionBankItemSchema = z
	.object({
		externalCode: z
			.string()
			.trim()
			.min(2)
			.max(80)
			.regex(
				/^[A-Z0-9][A-Z0-9_-]{1,79}$/,
				"externalCode must be uppercase alphanumeric with hyphens/underscores",
			),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		skillCode: z.string().trim().max(24).optional(),
		conceptCode: z.string().trim().max(64).optional(),
		difficulty: z
			.enum(rkpChunkDifficultyEnum.enumValues)
			.default("intermediate"),
		roleRelevance: z.enum(rkpRoleRelevanceEnum.enumValues).default("essential"),
		title: z.string().trim().min(5).max(255),
		content: z.string().trim().min(20).max(8000),
		questionCategory: z.string().trim().min(2).max(80).default("Conceptual"),
		reviewStatus: z
			.enum(["draft", "reviewed", "approved", "archived"])
			.default("draft"),
		sourceIds: z.array(z.string().trim().max(40)).max(10).optional(),
		sortOrder: z.number().int().min(0).max(10000).default(0),
	})
	.strict();

export const updateQuestionBankItemSchema = z
	.object({
		skillNodeId: z.uuid("Invalid skillNodeId").nullable().optional(),
		difficulty: z.enum(rkpChunkDifficultyEnum.enumValues).optional(),
		roleRelevance: z.enum(rkpRoleRelevanceEnum.enumValues).optional(),
		title: z.string().trim().min(5).max(255).optional(),
		content: z.string().trim().min(20).max(8000).optional(),
		questionCategory: z.string().trim().min(2).max(80).optional(),
		reviewStatus: z
			.enum(["draft", "reviewed", "approved", "archived"])
			.optional(),
		sourceIds: z.array(z.string().trim().max(40)).max(10).optional(),
		sortOrder: z.number().int().min(0).max(10000).optional(),
	})
	.strict()
	.refine((d) => Object.values(d).some((v) => v !== undefined), {
		message: "Provide at least one field to update",
	});

const validatedScoringGuideSchema = scoringGuideJsonSchema
	.refine(
		(guide) => {
			const levels = new Set(guide.levels.map((l) => l.level));
			return levels.has(1) && levels.has(2) && levels.has(3) && levels.has(4);
		},
		{
			message: "Scoring Guide must define all 4 levels (1, 2, 3, 4)",
			path: ["levels"],
		},
	)
	.refine((guide) => guide.criteria.length >= 1, {
		message: "Scoring Guide must define at least one evaluation criterion",
		path: ["criteria"],
	});

export const updatePackScoringGuideSchema = z
	.object({
		scoringGuide: validatedScoringGuideSchema,
		skillWeights: skillWeightsJsonSchema.optional(),
		mustHaveSkillIds: z.array(z.uuid()).optional(),
	})
	.strict();

export const listMissionGenerationsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		status: z.enum(missionGenerationStatusEnum.enumValues).optional(),
		missionType: z.enum(missionTypeEnum.enumValues).optional(),
	})
	.strict();

// ============================================================================
// Screen 6: Reviews, Technical Issues, Moderation, Fraud & Passports
// ============================================================================
export const adminReviewRequestIdParamsSchema = z
	.object({
		reviewRequestId: z.uuid("Invalid reviewRequestId"),
	})
	.strict();

export const adminPassportIdParamsSchema = z
	.object({
		passportId: z.uuid("Invalid passportId"),
	})
	.strict();

export const listCentralReviewsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		requestType: z.enum(reviewRequestTypeEnum.enumValues).optional(),
		status: z.enum(reviewRequestStatusEnum.enumValues).optional(),
		assignedAdminId: z.uuid("Invalid assignedAdminId").optional(),
		submittedByUserId: z.uuid("Invalid submittedByUserId").optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const assignReviewRequestSchema = z
	.object({
		assignedAdminId: z.uuid("Invalid assignedAdminId").optional(),
	})
	.strict();

export const listTechnicalIssuesQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(interviewIssueStatusEnum.enumValues).optional(),
		category: z.enum(interviewIssueCategoryEnum.enumValues).optional(),
	})
	.strict();

export const resolveTechnicalIssueSchema = z
	.object({
		decision: z.enum(["dismiss", "mark_reviewed", "issue_redo"]),
		resolutionNote: z.string().trim().min(5).max(1000),
		peerMissingRole: z
			.enum(peerMissingRoleEnum.enumValues)
			.default("candidate"),
		makeupExpiryDays: z.number().int().min(1).max(30).default(14),
	})
	.strict();

export const createContentModerationSchema = z
	.object({
		targetType: z.enum(["quest_mission", "role_knowledge_chunk"]),
		targetId: z.uuid("Invalid targetId"),
		reason: z.string().trim().min(10).max(1500),
		severity: z.enum(["low", "medium", "high"]).default("medium"),
	})
	.strict();

export const resolveContentModerationSchema = z
	.object({
		decision: z.enum(["keep_approved", "archive_content", "reject_report"]),
		resolutionNote: z.string().trim().min(5).max(1500),
	})
	.strict();

export const createFraudInvestigationSchema = z
	.object({
		targetUserId: z.uuid("Invalid targetUserId"),
		category: z.enum([
			"peer_collusion",
			"payment_fraud",
			"credential_fraud",
			"account_abuse",
		]),
		reason: z.string().trim().min(10).max(2000),
		evidenceRefs: z.array(z.string().trim().max(200)).max(20).default([]),
	})
	.strict();

export const resolveFraudInvestigationSchema = z
	.object({
		decision: z.enum(["dismiss", "confirm_fraud"]),
		resolutionNote: z.string().trim().min(5).max(2000),
		action: z
			.enum([
				"none",
				"suspend_user",
				"revoke_passport",
				"adjust_practice_credits",
			])
			.default("none"),
		passportId: z.uuid("Invalid passportId").optional(),
		enrollmentId: z.uuid("Invalid enrollmentId").optional(),
		practiceCreditDelta: z.number().int().min(-10).max(10).optional(),
	})
	.strict();

export const listAdminPassportsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(passportStatusEnum.enumValues).optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		userId: z.uuid("Invalid userId").optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const revokePassportAdminSchema = z
	.object({
		revocationReason: z.string().trim().min(10).max(1000),
	})
	.strict();

// ============================================================================
// Screen 7: Payments, Revenue, Subscriptions & Mentor Payouts
// ============================================================================
export const revenueAnalyticsQuerySchema = z
	.object({
		days: z.coerce.number().int().min(7).max(365).default(30),
		granularity: z.enum(["day", "month"]).default("day"),
	})
	.strict();

export const listAdminSubscriptionsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		batchId: z.uuid("Invalid batchId").optional(),
		passState: z
			.enum(["all", "active", "expiring_soon", "expired"])
			.default("all"),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const listAdminRefundsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		refundStatus: z.enum(["pending", "approved", "rejected"]).optional(),
	})
	.strict();

export const subscriptionPricingQuerySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const updateSubscriptionPricingSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").nullable().optional(),
		effectiveFrom: isoDateTimeField.optional(),
		payload: subscriptionPlansPayloadSchema,
	})
	.strict();

export const listMentorPayoutsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		mentorUserId: z.uuid("Invalid mentorUserId").optional(),
		status: z.enum(paymentStatusEnum.enumValues).optional(),
	})
	.strict();

export const createMentorPayoutSchema = z
	.object({
		mentorUserId: z.uuid("Invalid mentorUserId"),
		provider: z.enum(paymentProviderEnum.enumValues).default("bkash"),
		providerRef: z.string().trim().min(4).max(160).optional(),
		note: z.string().trim().min(5).max(1000),
		markCompletedImmediately: z.boolean().default(true),
	})
	.strict();

// ============================================================================
// Screen 8: Settings, Rules, Version History & Admin Notifications
// ============================================================================
export const adminNotificationIdParamsSchema = z
	.object({
		notificationId: z.uuid("Invalid notificationId"),
	})
	.strict();

export const settingsScopeQuerySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const updateScoringSettingsSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").nullable().optional(),
		effectiveFrom: isoDateTimeField.optional(),
		scoringWeights: scoringWeightsPayloadSchema.optional(),
		freshnessRules: freshnessRulesPayloadSchema.optional(),
	})
	.strict()
	.refine(
		(d) => d.scoringWeights !== undefined || d.freshnessRules !== undefined,
		{ message: "Provide scoringWeights and/or freshnessRules to update" },
	);

export const updateThresholdSettingsSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").nullable().optional(),
		effectiveFrom: isoDateTimeField.optional(),
		unlockThresholds: unlockThresholdsPayloadSchema,
	})
	.strict();

export const updatePrepAndInterviewRulesSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").nullable().optional(),
		effectiveFrom: isoDateTimeField.optional(),
		pauseLimits: pauseLimitsPayloadSchema.optional(),
		practiceCredits: practiceCreditsPayloadSchema.optional(),
		careerQuestRules: careerQuestRulesPayloadSchema.optional(),
		xpCaps: xpCapsPayloadSchema.optional(),
		aiLimits: aiLimitsPayloadSchema.optional(),
		mentorCompensation: mentorCompensationPayloadSchema.optional(),
		adminNotificationRules: adminNotificationRulesPayloadSchema.optional(),
	})
	.strict()
	.refine(
		(d) =>
			d.pauseLimits !== undefined ||
			d.practiceCredits !== undefined ||
			d.careerQuestRules !== undefined ||
			d.xpCaps !== undefined ||
			d.aiLimits !== undefined ||
			d.mentorCompensation !== undefined ||
			d.adminNotificationRules !== undefined,
		{ message: "Provide at least one rule configuration section to update" },
	);

export const listConfigVersionHistoryQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		configType: z.enum(configTypeEnum.enumValues).optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		isActive: z
			.enum(["true", "false"])
			.transform((v) => v === "true")
			.optional(),
	})
	.strict();

export const listAdminNotificationsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		severity: z.enum(adminNotificationSeverityEnum.enumValues).optional(),
		category: z.string().trim().min(1).max(64).optional(),
		isRead: z
			.enum(["true", "false"])
			.transform((v) => v === "true")
			.optional(),
	})
	.strict();

export type RevenueAnalyticsQuery = z.infer<typeof revenueAnalyticsQuerySchema>;
export type ListAdminSubscriptionsQuery = z.infer<
	typeof listAdminSubscriptionsQuerySchema
>;
export type ListAdminRefundsQuery = z.infer<typeof listAdminRefundsQuerySchema>;
export type SubscriptionPricingQuery = z.infer<
	typeof subscriptionPricingQuerySchema
>;
export type UpdateSubscriptionPricingInput = z.infer<
	typeof updateSubscriptionPricingSchema
>;
export type ListMentorPayoutsQuery = z.infer<
	typeof listMentorPayoutsQuerySchema
>;
export type CreateMentorPayoutInput = z.infer<typeof createMentorPayoutSchema>;
export type AdminNotificationIdParams = z.infer<
	typeof adminNotificationIdParamsSchema
>;
export type SettingsScopeQuery = z.infer<typeof settingsScopeQuerySchema>;
export type UpdateScoringSettingsInput = z.infer<
	typeof updateScoringSettingsSchema
>;
export type UpdateThresholdSettingsInput = z.infer<
	typeof updateThresholdSettingsSchema
>;
export type UpdatePrepAndInterviewRulesInput = z.infer<
	typeof updatePrepAndInterviewRulesSchema
>;
export type ListConfigVersionHistoryQuery = z.infer<
	typeof listConfigVersionHistoryQuerySchema
>;
export type ListAdminNotificationsQuery = z.infer<
	typeof listAdminNotificationsQuerySchema
>;

export type AdminReviewRequestIdParams = z.infer<
	typeof adminReviewRequestIdParamsSchema
>;
export type AdminPassportIdParams = z.infer<typeof adminPassportIdParamsSchema>;
export type ListCentralReviewsQuery = z.infer<
	typeof listCentralReviewsQuerySchema
>;
export type AssignReviewRequestInput = z.infer<
	typeof assignReviewRequestSchema
>;
export type ListTechnicalIssuesQuery = z.infer<
	typeof listTechnicalIssuesQuerySchema
>;
export type ResolveTechnicalIssueInput = z.infer<
	typeof resolveTechnicalIssueSchema
>;
export type CreateContentModerationInput = z.infer<
	typeof createContentModerationSchema
>;
export type ResolveContentModerationInput = z.infer<
	typeof resolveContentModerationSchema
>;
export type CreateFraudInvestigationInput = z.infer<
	typeof createFraudInvestigationSchema
>;
export type ResolveFraudInvestigationInput = z.infer<
	typeof resolveFraudInvestigationSchema
>;
export type ListAdminPassportsQuery = z.infer<
	typeof listAdminPassportsQuerySchema
>;
export type RevokePassportAdminInput = z.infer<
	typeof revokePassportAdminSchema
>;

export type AdminTrackIdParams = z.infer<typeof adminTrackIdParamsSchema>;
export type AdminChapterParams = z.infer<typeof adminChapterParamsSchema>;
export type AdminPackIdParams = z.infer<typeof adminPackIdParamsSchema>;
export type AdminPackChunkParams = z.infer<typeof adminPackChunkParamsSchema>;
export type AdminMissionIdParams = z.infer<typeof adminMissionIdParamsSchema>;
export type UpdateChapterCheckpointInput = z.infer<
	typeof updateChapterCheckpointSchema
>;
export type ValidateRkpMarkdownInput = z.infer<
	typeof validateRkpMarkdownSchema
>;
export type ImportRkpMarkdownInput = z.infer<typeof importRkpMarkdownSchema>;
export type ListQuestionBankQuery = z.infer<typeof listQuestionBankQuerySchema>;
export type CreateQuestionBankItemInput = z.infer<
	typeof createQuestionBankItemSchema
>;
export type UpdateQuestionBankItemInput = z.infer<
	typeof updateQuestionBankItemSchema
>;
export type UpdatePackScoringGuideInput = z.infer<
	typeof updatePackScoringGuideSchema
>;
export type ListMissionGenerationsQuery = z.infer<
	typeof listMissionGenerationsQuerySchema
>;

export type AdminUserIdParams = z.infer<typeof adminUserIdParamsSchema>;
export type EnrollmentTrendsQuery = z.infer<typeof enrollmentTrendsQuerySchema>;
export type TodaysInterviewsQuery = z.infer<typeof todaysInterviewsQuerySchema>;
export type PendingReviewsOverviewQuery = z.infer<
	typeof pendingReviewsOverviewQuerySchema
>;
export type ListAdminMentorsQuery = z.infer<typeof listAdminMentorsQuerySchema>;
export type UpdateMentorScreeningInput = z.infer<
	typeof updateMentorScreeningSchema
>;
export type ListAdminsQuery = z.infer<typeof listAdminsQuerySchema>;
export type RevokeSessionsBody = z.infer<typeof revokeSessionsBodySchema>;
export type AdminBatchIdParams = z.infer<typeof adminBatchIdParamsSchema>;
export type ListBatchMembersQuery = z.infer<typeof listBatchMembersQuerySchema>;
export type ListSupportLearnersQuery = z.infer<
	typeof listSupportLearnersQuerySchema
>;
export type AdminSquadIdParams = z.infer<typeof adminSquadIdParamsSchema>;
export type AdminRoomIdParams = z.infer<typeof adminRoomIdParamsSchema>;
export type AdminInterviewIdParams = z.infer<
	typeof adminInterviewIdParamsSchema
>;
export type AdminIssueReportIdParams = z.infer<
	typeof adminIssueReportIdParamsSchema
>;
export type ListAdminSquadsQuery = z.infer<typeof listAdminSquadsQuerySchema>;
export type CreateSquadAdminInput = z.infer<typeof createSquadAdminSchema>;
export type UpdateSquadAdminInput = z.infer<typeof updateSquadAdminSchema>;
export type ListAdminPeerRoomsQuery = z.infer<
	typeof listAdminPeerRoomsQuerySchema
>;
export type BulkSchedulePeerRoomsInput = z.infer<
	typeof bulkSchedulePeerRoomsSchema
>;
export type UpdatePeerRoomAdminInput = z.infer<
	typeof updatePeerRoomAdminSchema
>;
export type RecordProInterviewNoShowInput = z.infer<
	typeof recordProInterviewNoShowSchema
>;
export type ListAdminProInterviewsQuery = z.infer<
	typeof listAdminProInterviewsQuerySchema
>;
export type IssueTechnicalRedoBody = z.infer<
	typeof issueTechnicalRedoBodySchema
>;
export type PeerParticipationAnalyticsQuery = z.infer<
	typeof peerParticipationAnalyticsQuerySchema
>;
export type MentorCapacityAnalyticsQuery = z.infer<
	typeof mentorCapacityAnalyticsQuerySchema
>;
