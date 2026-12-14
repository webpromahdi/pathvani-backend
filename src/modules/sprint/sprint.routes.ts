import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { sprintController } from "./sprint.controller.js";
import {
	declareSelfPauseBodySchema,
	enrollmentIdParamsSchema,
	generateSprintBodySchema,
	getSprintDaysQuerySchema,
	listAdminExtendedPausesQuerySchema,
	listEnrollmentExtendedPausesQuerySchema,
	logPreparationActivityBodySchema,
	pauseDateParamsSchema,
	requestExtendedPauseBodySchema,
	reviewExtendedPauseBodySchema,
	reviewRequestIdParamsSchema,
	updateSprintScheduleBodySchema,
	weekNumberParamsSchema,
} from "./sprint.validation.js";

const router = Router();

const sprintMutationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 60,
	message: "Too many Sprint update requests. Please wait before trying again.",
});

// Generate or regenerate personalized weekly Sprint (gated behind active 3-Month Pass)
router.post(
	"/enrollments/:enrollmentId/generate",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: generateSprintBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.generateWeeklySprint,
);

// Retrieve current Asia/Dhaka weekly Sprint (read-only; preserves history after pass expiry per Doc §7.17)
router.get(
	"/enrollments/:enrollmentId/current",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	sprintController.getCurrentWeekSprint,
);

// Retrieve specific Sprint week by 1-based weekNumber
router.get(
	"/enrollments/:enrollmentId/weeks/:weekNumber",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: weekNumberParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	sprintController.getSprintWeekByNumber,
);

// Retrieve Sprint by date range (startDate & endDate), weekStartDate, or weekNumber
router.get(
	"/enrollments/:enrollmentId/days",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: getSprintDaysQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	sprintController.getSprintDays,
);

// Adjust learner preparation pace & weekly study schedule (without bypassing mandatory assessments)
router.patch(
	"/enrollments/:enrollmentId/schedule",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: updateSprintScheduleBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.updateSprintSchedule,
);

// Record preparation activity on today's Sprint day (focused minutes / planned task completion -> active_day + Streak + scoring)
router.post(
	"/enrollments/:enrollmentId/activity",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: logPreparationActivityBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.logPreparationActivity,
);

// Pause quotas & active/upcoming pauses summary (reads versioned pause_limits config)
router.get(
	"/enrollments/:enrollmentId/pauses/summary",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	sprintController.getPauseSummary,
);

// Declare self-managed rest day, examination pause, or holiday pause (enforces pause_limits; never extends pass expiry)
router.post(
	"/enrollments/:enrollmentId/pauses",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: declareSelfPauseBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.declareSelfPause,
);

// Cancel a self-declared rest day or exam/holiday pause (>= today Asia/Dhaka)
router.delete(
	"/enrollments/:enrollmentId/pauses/:calendarDate",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({ params: pauseDateParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.cancelSelfPause,
);

// Submit an extended / exceptional pause request for Platform Admin review (review_requests: extended_pause)
router.post(
	"/enrollments/:enrollmentId/extended-pauses",
	requireAuth("learner"),
	sprintMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: requestExtendedPauseBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	sprintController.submitExtendedPauseRequest,
);

// List extended pause requests for an enrollment
router.get(
	"/enrollments/:enrollmentId/extended-pauses",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: listEnrollmentExtendedPausesQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	sprintController.listEnrollmentExtendedPauses,
);

// Platform Admin extended pause review queue
router.get(
	"/admin/extended-pauses",
	requireAuth("platform_admin"),
	validateRequest({ query: listAdminExtendedPausesQuerySchema }),
	sprintController.listAdminExtendedPauses,
);

// Platform Admin approve / reject an extended pause request (audit-logged; suspends freshness decay & excludes Consistency without extending pass expiry)
router.post(
	"/admin/extended-pauses/:reviewRequestId/review",
	requireAuth("platform_admin"),
	validateRequest({
		params: reviewRequestIdParamsSchema,
		body: reviewExtendedPauseBodySchema,
	}),
	sprintController.reviewExtendedPauseAdmin,
);

export const sprintRoutes = router;
