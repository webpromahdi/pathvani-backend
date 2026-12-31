import { z } from "zod";
import { mentorNotificationPreferencesSchema } from "../../db/schema/auth.js";
import {
	adminNotificationSeverityEnum,
	reviewRequestStatusEnum,
} from "../../db/schema/governance.js";
import {
	calibrationAssessmentStatusEnum,
	interviewIssueCategoryEnum,
	interviewStatusEnum,
	mentorAvailabilitySlotStatusEnum,
	mustHaveFlagsJsonSchema,
} from "../../db/schema/interview.js";
import { paymentStatusEnum } from "../../db/schema/payment.js";
import {
	mentorScorecardCriterionSchema,
	submitMentorScorecardBodySchema,
} from "../interview/interview.validation.js";

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const hhmmRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

// ============================================================================
// Route Params Schemas
// ============================================================================

export const mentorInterviewIdParamsSchema = z
	.object({
		interviewId: z.uuid("Invalid interviewId"),
	})
	.strict();

export const mentorSlotIdParamsSchema = z
	.object({
		slotId: z.uuid("Invalid slotId"),
	})
	.strict();

export const mentorScorecardIdParamsSchema = z
	.object({
		scorecardId: z.uuid("Invalid scorecardId"),
	})
	.strict();

export const mentorReviewRequestIdParamsSchema = z
	.object({
		reviewRequestId: z.uuid("Invalid reviewRequestId"),
	})
	.strict();

export const mentorNotificationIdParamsSchema = z
	.object({
		notificationId: z.uuid("Invalid notificationId"),
	})
	.strict();

export const mentorPaymentIdParamsSchema = z
	.object({
		paymentId: z.uuid("Invalid paymentId"),
	})
	.strict();

export const mentorCalibrationAssessmentIdParamsSchema = z
	.object({
		assessmentId: z.uuid("Invalid assessmentId"),
	})
	.strict();

// ============================================================================
// Screen 1: My Interviews & Notifications
// ============================================================================

export const listMentorInterviewsQuerySchema = z
	.object({
		scope: z
			.enum(["upcoming", "pending_scorecard", "history", "all"])
			.default("all"),
		status: z.enum(interviewStatusEnum.enumValues).optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		dateFrom: z
			.string()
			.regex(isoDateRegex, "dateFrom must be YYYY-MM-DD")
			.optional(),
		dateTo: z
			.string()
			.regex(isoDateRegex, "dateTo must be YYYY-MM-DD")
			.optional(),
		search: z.string().trim().min(1).max(120).optional(),
		sortBy: z
			.enum(["scheduledStartAt", "createdAt", "status"])
			.default("scheduledStartAt"),
		sortOrder: z.enum(["asc", "desc"]).default("desc"),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const cancelMentorInterviewBodySchema = z
	.object({
		reason: z.string().trim().min(5).max(1000),
		releaseSlot: z.boolean().default(false),
	})
	.strict();

export const recordCandidateNoShowBodySchema = z
	.object({
		note: z.string().trim().min(5).max(1000).optional(),
	})
	.strict();

export const listMentorDisputesQuerySchema = z
	.object({
		status: z.enum(reviewRequestStatusEnum.enumValues).optional(),
		requestType: z.enum(["score_dispute", "scorecard_correction"]).optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const listMentorNotificationsQuerySchema = z
	.object({
		isRead: z
			.enum(["true", "false"])
			.transform((v) => v === "true")
			.optional(),
		severity: z.enum(adminNotificationSeverityEnum.enumValues).optional(),
		category: z.string().trim().min(1).max(64).optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

// ============================================================================
// Screen 2: My Availability
// ============================================================================

export const weeklyAvailabilityCalendarQuerySchema = z
	.object({
		weekStartDate: z
			.string()
			.regex(isoDateRegex, "weekStartDate must be YYYY-MM-DD")
			.optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const dailyScheduleQuerySchema = z
	.object({
		date: z.string().regex(isoDateRegex, "date must be YYYY-MM-DD").optional(),
	})
	.strict();

export const listAvailabilitySlotsQuerySchema = z
	.object({
		status: z.enum(mentorAvailabilitySlotStatusEnum.enumValues).optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		weekStartDate: z
			.string()
			.regex(isoDateRegex, "weekStartDate must be YYYY-MM-DD")
			.optional(),
		dateFrom: z
			.string()
			.regex(isoDateRegex, "dateFrom must be YYYY-MM-DD")
			.optional(),
		dateTo: z
			.string()
			.regex(isoDateRegex, "dateTo must be YYYY-MM-DD")
			.optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(50),
	})
	.strict();

export const createSingleAvailabilitySlotBodySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		slotStartAt: z.iso.datetime({ offset: true }),
		durationMinutes: z.number().int().min(10).max(10).default(10),
	})
	.strict();

export const slotGenerationSpecSchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId"),
		weekStartDate: z
			.string()
			.regex(isoDateRegex, "weekStartDate must be YYYY-MM-DD"),
		// ISO weekdays in Asia/Dhaka: 1 = Monday ... 7 = Sunday
		daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7),
		startTimeDhaka: z
			.string()
			.regex(hhmmRegex, "startTimeDhaka must be HH:mm (24h)"),
		endTimeDhaka: z
			.string()
			.regex(hhmmRegex, "endTimeDhaka must be HH:mm (24h)"),
		slotDurationMinutes: z.number().int().min(10).max(10).default(10),
		intervalMinutes: z.number().int().min(10).max(120).default(15),
	})
	.strict()
	.refine((v) => v.endTimeDhaka > v.startTimeDhaka, {
		message: "endTimeDhaka must be after startTimeDhaka",
		path: ["endTimeDhaka"],
	});

export const bulkCreateAvailabilitySlotsBodySchema =
	slotGenerationSpecSchema.extend({
		skipConflicts: z.boolean().default(false),
	});

export const updateAvailabilitySlotBodySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		slotStartAt: z.iso.datetime({ offset: true }).optional(),
	})
	.strict()
	.refine((v) => v.careerTrackId !== undefined || v.slotStartAt !== undefined, {
		message: "Provide at least one field (careerTrackId or slotStartAt).",
	});

export const capacityQuerySchema = z
	.object({
		weekStartDate: z
			.string()
			.regex(isoDateRegex, "weekStartDate must be YYYY-MM-DD")
			.optional(),
	})
	.strict();

// ============================================================================
// Screen 3: My Earnings
// ============================================================================

export const monthlyEarningsQuerySchema = z
	.object({
		months: z.coerce.number().int().min(1).max(24).default(6),
	})
	.strict();

export const listEarningsInterviewsQuerySchema = z
	.object({
		releaseStage: z
			.enum(["in_hold_period", "ready_for_release", "payout_pending", "paid"])
			.optional(),
		month: z
			.string()
			.regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM")
			.optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const listMentorPaymentsQuerySchema = z
	.object({
		status: z.enum(paymentStatusEnum.enumValues).optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

// ============================================================================
// Workflow 4: Professional Interview Room
// ============================================================================

export const generateProInterviewQuestionsBodySchema = z
	.object({
		focusTopicIds: z.array(z.uuid()).max(5).optional(),
		difficulty: z
			.enum(["beginner", "intermediate", "advanced"])
			.default("intermediate"),
		regenerate: z.boolean().default(false),
	})
	.strict();

export const completeProInterviewBodySchema = z
	.object({
		completionNote: z.string().trim().max(500).optional(),
	})
	.strict();

export const reportProInterviewIssueBodySchema = z
	.object({
		category: z.enum(interviewIssueCategoryEnum.enumValues),
		description: z.string().trim().min(5).max(2000),
		requestRedo: z.boolean().default(true),
	})
	.strict();

// ============================================================================
// Workflow 5: Mentor Scorecard
// ============================================================================

export const saveMentorScorecardDraftBodySchema = z
	.object({
		criteriaScores: z.array(mentorScorecardCriterionSchema).max(4).default([]),
		strength: z.string().max(1500).default(""),
		improvementPoint: z.string().max(1500).default(""),
		assessmentNote: z.string().max(2500).default(""),
		mustHaveFlags: mustHaveFlagsJsonSchema.max(10).default([]),
		recommendedTopicIds: z.array(z.uuid()).max(12).default([]),
		privateDeliveryFeedback: z.string().max(2000).optional(),
	})
	.strict();

export const aiDraftAssessmentNoteBodySchema = z
	.object({
		criteriaScores: z.array(mentorScorecardCriterionSchema).min(3).max(4),
		strength: z.string().trim().max(1500).optional(),
		improvementPoint: z.string().trim().max(1500).optional(),
		mustHaveFlags: mustHaveFlagsJsonSchema.max(10).default([]),
		mentorKeyObservations: z.string().trim().max(1500).optional(),
	})
	.strict();

export const validateMentorScorecardBodySchema =
	submitMentorScorecardBodySchema;

export const submitCorrectionRequestBodySchema = z
	.object({
		reason: z.string().trim().min(10).max(2000),
		proposedCriteriaScores: z
			.array(mentorScorecardCriterionSchema)
			.min(3)
			.max(4)
			.optional(),
		proposedStrength: z.string().trim().min(5).max(1500).optional(),
		proposedImprovementPoint: z.string().trim().min(5).max(1500).optional(),
		proposedAssessmentNote: z.string().trim().min(5).max(2500).optional(),
	})
	.strict();

export const respondToDisputeBodySchema = z
	.object({
		responseText: z.string().trim().min(10).max(2500),
		supportsCorrection: z.boolean().default(false),
	})
	.strict();

// ============================================================================
// Workflow 6: Profile, Verification & Calibration
// ============================================================================

export const updateMentorProfileBodySchema = z
	.object({
		fullName: z.string().trim().min(2).max(160).optional(),
		phone: z.string().trim().min(7).max(32).optional(),
		headline: z.string().trim().max(200).optional(),
		bio: z.string().trim().max(2000).optional(),
		title: z.string().trim().max(120).optional(),
		company: z.string().trim().max(120).optional(),
		avatarUrl: z.url().max(500).optional(),
		focusCriteria: z
			.array(z.string().trim().min(1).max(120))
			.max(10)
			.optional(),
		payoutMethod: z
			.object({
				provider: z.enum(["bkash", "nagad", "bank"]),
				accountMasked: z.string().trim().min(4).max(64),
			})
			.strict()
			.optional(),
	})
	.strict();

export const updateMentorPreferencesBodySchema = z
	.object({
		notificationPreferences: mentorNotificationPreferencesSchema
			.partial()
			.strict(),
	})
	.strict();

export const listCalibrationAssessmentsQuerySchema = z
	.object({
		status: z.enum(calibrationAssessmentStatusEnum.enumValues).optional(),
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(50).default(20),
	})
	.strict();

export const submitCalibrationAssessmentBodySchema = z
	.object({
		criteriaScores: z.array(mentorScorecardCriterionSchema).min(3).max(4),
		strength: z.string().trim().min(5).max(1500),
		improvementPoint: z.string().trim().min(5).max(1500),
		assessmentNote: z.string().trim().min(5).max(2500),
	})
	.strict();

export type ListMentorInterviewsQuery = z.infer<
	typeof listMentorInterviewsQuerySchema
>;
export type CancelMentorInterviewBody = z.infer<
	typeof cancelMentorInterviewBodySchema
>;
export type RecordCandidateNoShowBody = z.infer<
	typeof recordCandidateNoShowBodySchema
>;
export type ListMentorDisputesQuery = z.infer<
	typeof listMentorDisputesQuerySchema
>;
export type ListMentorNotificationsQuery = z.infer<
	typeof listMentorNotificationsQuerySchema
>;
export type WeeklyAvailabilityCalendarQuery = z.infer<
	typeof weeklyAvailabilityCalendarQuerySchema
>;
export type DailyScheduleQuery = z.infer<typeof dailyScheduleQuerySchema>;
export type ListAvailabilitySlotsQuery = z.infer<
	typeof listAvailabilitySlotsQuerySchema
>;
export type CreateSingleAvailabilitySlotBody = z.infer<
	typeof createSingleAvailabilitySlotBodySchema
>;
export type SlotGenerationSpec = z.infer<typeof slotGenerationSpecSchema>;
export type BulkCreateAvailabilitySlotsBody = z.infer<
	typeof bulkCreateAvailabilitySlotsBodySchema
>;
export type UpdateAvailabilitySlotBody = z.infer<
	typeof updateAvailabilitySlotBodySchema
>;
export type CapacityQuery = z.infer<typeof capacityQuerySchema>;
export type MonthlyEarningsQuery = z.infer<typeof monthlyEarningsQuerySchema>;
export type ListEarningsInterviewsQuery = z.infer<
	typeof listEarningsInterviewsQuerySchema
>;
export type ListMentorPaymentsQuery = z.infer<
	typeof listMentorPaymentsQuerySchema
>;
export type GenerateProInterviewQuestionsBody = z.infer<
	typeof generateProInterviewQuestionsBodySchema
>;
export type CompleteProInterviewBody = z.infer<
	typeof completeProInterviewBodySchema
>;
export type ReportProInterviewIssueBody = z.infer<
	typeof reportProInterviewIssueBodySchema
>;
export type SaveMentorScorecardDraftBody = z.infer<
	typeof saveMentorScorecardDraftBodySchema
>;
export type AiDraftAssessmentNoteBody = z.infer<
	typeof aiDraftAssessmentNoteBodySchema
>;
export type ValidateMentorScorecardBody = z.infer<
	typeof validateMentorScorecardBodySchema
>;
export type SubmitCorrectionRequestBody = z.infer<
	typeof submitCorrectionRequestBodySchema
>;
export type RespondToDisputeBody = z.infer<typeof respondToDisputeBodySchema>;
export type UpdateMentorProfileBody = z.infer<
	typeof updateMentorProfileBodySchema
>;
export type UpdateMentorPreferencesBody = z.infer<
	typeof updateMentorPreferencesBodySchema
>;
export type ListCalibrationAssessmentsQuery = z.infer<
	typeof listCalibrationAssessmentsQuerySchema
>;
export type SubmitCalibrationAssessmentBody = z.infer<
	typeof submitCalibrationAssessmentBodySchema
>;
