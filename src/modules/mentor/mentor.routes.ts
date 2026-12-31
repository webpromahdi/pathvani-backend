import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { mentorController } from "./mentor.controller.js";
import {
	aiDraftAssessmentNoteBodySchema,
	bulkCreateAvailabilitySlotsBodySchema,
	cancelMentorInterviewBodySchema,
	capacityQuerySchema,
	completeProInterviewBodySchema,
	createSingleAvailabilitySlotBodySchema,
	dailyScheduleQuerySchema,
	generateProInterviewQuestionsBodySchema,
	listAvailabilitySlotsQuerySchema,
	listCalibrationAssessmentsQuerySchema,
	listEarningsInterviewsQuerySchema,
	listMentorDisputesQuerySchema,
	listMentorInterviewsQuerySchema,
	listMentorNotificationsQuerySchema,
	listMentorPaymentsQuerySchema,
	mentorCalibrationAssessmentIdParamsSchema,
	mentorInterviewIdParamsSchema,
	mentorNotificationIdParamsSchema,
	mentorPaymentIdParamsSchema,
	mentorReviewRequestIdParamsSchema,
	mentorScorecardIdParamsSchema,
	mentorSlotIdParamsSchema,
	monthlyEarningsQuerySchema,
	recordCandidateNoShowBodySchema,
	reportProInterviewIssueBodySchema,
	respondToDisputeBodySchema,
	saveMentorScorecardDraftBodySchema,
	slotGenerationSpecSchema,
	submitCalibrationAssessmentBodySchema,
	submitCorrectionRequestBodySchema,
	updateAvailabilitySlotBodySchema,
	updateMentorPreferencesBodySchema,
	updateMentorProfileBodySchema,
	validateMentorScorecardBodySchema,
	weeklyAvailabilityCalendarQuerySchema,
} from "./mentor.validation.js";

const router = Router();

// Every route under /api/v1/mentor strictly requires Mentor role
router.use(requireAuth("mentor"));

const mentorMutationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 120,
	message: "Too many mentor requests. Please wait briefly and try again.",
});

const mentorAiLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 30,
	message: "Too many AI assistant requests. Please try again shortly.",
});

// ============================================================================
// Screen 1: My Interviews & Notifications
// ============================================================================
router.get("/dashboard/summary", mentorController.getDashboardSummary);

router.get("/interviews/next", mentorController.getNextScheduledInterview);

router.get("/interviews/action-required", mentorController.getActionRequired);

router.get(
	"/interviews",
	validateRequest({ query: listMentorInterviewsQuerySchema }),
	mentorController.listInterviews,
);

router.get(
	"/interviews/:interviewId",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.getInterviewDetail,
);

router.get(
	"/interviews/:interviewId/candidate",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.getAssignedCandidate,
);

router.get(
	"/interviews/:interviewId/scoring-guide",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.getInterviewScoringGuide,
);

router.post(
	"/interviews/:interviewId/cancel",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: cancelMentorInterviewBodySchema,
	}),
	mentorController.cancelInterview,
);

router.post(
	"/interviews/:interviewId/no-show",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: recordCandidateNoShowBodySchema,
	}),
	mentorController.recordCandidateNoShow,
);

router.get(
	"/disputes",
	validateRequest({ query: listMentorDisputesQuerySchema }),
	mentorController.listDisputes,
);

router.post(
	"/disputes/:reviewRequestId/respond",
	mentorMutationLimiter,
	validateRequest({
		params: mentorReviewRequestIdParamsSchema,
		body: respondToDisputeBodySchema,
	}),
	mentorController.respondToDispute,
);

router.get(
	"/notifications",
	validateRequest({ query: listMentorNotificationsQuerySchema }),
	mentorController.listNotifications,
);

router.post(
	"/notifications/sync",
	mentorMutationLimiter,
	mentorController.syncNotifications,
);

router.patch(
	"/notifications/:notificationId/read",
	mentorMutationLimiter,
	validateRequest({ params: mentorNotificationIdParamsSchema }),
	mentorController.markNotificationRead,
);

router.post(
	"/notifications/read-all",
	mentorMutationLimiter,
	mentorController.markAllNotificationsRead,
);

// ============================================================================
// Screen 2: My Availability
// ============================================================================
router.get(
	"/availability/calendar",
	validateRequest({ query: weeklyAvailabilityCalendarQuerySchema }),
	mentorController.getWeeklyCalendar,
);

router.get(
	"/availability/daily",
	validateRequest({ query: dailyScheduleQuerySchema }),
	mentorController.getDailySchedule,
);

router.get(
	"/availability/capacity",
	validateRequest({ query: capacityQuerySchema }),
	mentorController.getCapacityAndTracks,
);

router.get(
	"/availability/slots",
	validateRequest({ query: listAvailabilitySlotsQuerySchema }),
	mentorController.listAvailabilitySlots,
);

router.post(
	"/availability/slots/preview",
	validateRequest({ body: slotGenerationSpecSchema }),
	mentorController.previewSlots,
);

router.post(
	"/availability/slots/bulk",
	mentorMutationLimiter,
	validateRequest({ body: bulkCreateAvailabilitySlotsBodySchema }),
	mentorController.bulkCreateSlots,
);

router.post(
	"/availability/slots",
	mentorMutationLimiter,
	validateRequest({ body: createSingleAvailabilitySlotBodySchema }),
	mentorController.createSingleSlot,
);

router.get(
	"/availability/slots/:slotId",
	validateRequest({ params: mentorSlotIdParamsSchema }),
	mentorController.getSlotDetail,
);

router.patch(
	"/availability/slots/:slotId",
	mentorMutationLimiter,
	validateRequest({
		params: mentorSlotIdParamsSchema,
		body: updateAvailabilitySlotBodySchema,
	}),
	mentorController.updateSlot,
);

router.delete(
	"/availability/slots/:slotId",
	mentorMutationLimiter,
	validateRequest({ params: mentorSlotIdParamsSchema }),
	mentorController.deleteSlot,
);

// ============================================================================
// Screen 3: My Earnings
// ============================================================================
router.get("/earnings/summary", mentorController.getEarningsSummary);

router.get(
	"/earnings/monthly",
	validateRequest({ query: monthlyEarningsQuerySchema }),
	mentorController.getMonthlyEarnings,
);

router.get(
	"/earnings/interviews",
	validateRequest({ query: listEarningsInterviewsQuerySchema }),
	mentorController.listInterviewEarnings,
);

router.get(
	"/earnings/adjustments",
	mentorController.listCompensationAdjustments,
);

router.get(
	"/earnings/payments",
	validateRequest({ query: listMentorPaymentsQuerySchema }),
	mentorController.listPayments,
);

router.get(
	"/earnings/payments/:paymentId",
	validateRequest({ params: mentorPaymentIdParamsSchema }),
	mentorController.getPaymentDetail,
);

// ============================================================================
// Workflow 4: Professional Interview Room
// ============================================================================
router.get(
	"/interviews/:interviewId/room/state",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.getRoomState,
);

router.post(
	"/interviews/:interviewId/room/join",
	mentorMutationLimiter,
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.joinRoom,
);

router.get(
	"/interviews/:interviewId/room/guide",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.getRoomGuide,
);

router.post(
	"/interviews/:interviewId/room/questions/generate",
	mentorAiLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: generateProInterviewQuestionsBodySchema,
	}),
	mentorController.generateRoomQuestions,
);

router.post(
	"/interviews/:interviewId/room/questions/next",
	mentorMutationLimiter,
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.nextRoomQuestion,
);

router.post(
	"/interviews/:interviewId/room/complete",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: completeProInterviewBodySchema,
	}),
	mentorController.completeRoom,
);

router.post(
	"/interviews/:interviewId/room/report-issue",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: reportProInterviewIssueBodySchema,
	}),
	mentorController.reportRoomIssue,
);

// ============================================================================
// Workflow 5: Mentor Scorecard
// ============================================================================
router.get(
	"/interviews/:interviewId/scorecard/init",
	validateRequest({ params: mentorInterviewIdParamsSchema }),
	mentorController.initScorecard,
);

router.put(
	"/interviews/:interviewId/scorecard/draft",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: saveMentorScorecardDraftBodySchema,
	}),
	mentorController.saveScorecardDraft,
);

router.post(
	"/interviews/:interviewId/scorecard/ai-draft-note",
	mentorAiLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: aiDraftAssessmentNoteBodySchema,
	}),
	mentorController.generateAiNoteDraft,
);

router.post(
	"/interviews/:interviewId/scorecard/validate",
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: validateMentorScorecardBodySchema,
	}),
	mentorController.validateScorecard,
);

router.post(
	"/interviews/:interviewId/scorecard",
	mentorMutationLimiter,
	validateRequest({
		params: mentorInterviewIdParamsSchema,
		body: validateMentorScorecardBodySchema,
	}),
	mentorController.submitScorecard,
);

router.get(
	"/scorecards/:scorecardId",
	validateRequest({ params: mentorScorecardIdParamsSchema }),
	mentorController.getSubmittedScorecard,
);

router.post(
	"/scorecards/:scorecardId/correction-requests",
	mentorMutationLimiter,
	validateRequest({
		params: mentorScorecardIdParamsSchema,
		body: submitCorrectionRequestBodySchema,
	}),
	mentorController.requestScorecardCorrection,
);

// ============================================================================
// Workflow 6: Profile, Verification & Calibration
// ============================================================================
router.get("/profile", mentorController.getProfile);

router.patch(
	"/profile",
	mentorMutationLimiter,
	validateRequest({ body: updateMentorProfileBodySchema }),
	mentorController.updateProfile,
);

router.patch(
	"/preferences",
	mentorMutationLimiter,
	validateRequest({ body: updateMentorPreferencesBodySchema }),
	mentorController.updatePreferences,
);

router.get("/calibration/status", mentorController.getCalibrationStatus);

router.get(
	"/calibration/assessments",
	validateRequest({ query: listCalibrationAssessmentsQuerySchema }),
	mentorController.listCalibrationAssessments,
);

router.get(
	"/calibration/assessments/:assessmentId",
	validateRequest({ params: mentorCalibrationAssessmentIdParamsSchema }),
	mentorController.getCalibrationAssessmentDetail,
);

router.post(
	"/calibration/assessments/:assessmentId/submit",
	mentorMutationLimiter,
	validateRequest({
		params: mentorCalibrationAssessmentIdParamsSchema,
		body: submitCalibrationAssessmentBodySchema,
	}),
	mentorController.submitCalibrationAssessment,
);

export const mentorRoutes = router;
