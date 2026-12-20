import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { enrollmentController } from "./enrollment.controller.js";
import {
	assignEnrollmentBatchSchema,
	completeIntakeProfileSchema,
	createEnrollmentSchema,
	enrollmentIdParamsSchema,
	enrollmentOverviewParamsSchema,
	listEnrollmentsAdminQuerySchema,
	listMyEnrollmentsQuerySchema,
	saveIntakeDraftSchema,
	switchEnrollmentCareerTrackSchema,
	updateIntakeProfileSchema,
} from "./enrollment.validation.js";

const router = Router();

router.post(
	"/",
	requireAuth("learner"),
	validateRequest({ body: createEnrollmentSchema }),
	enrollmentController.createEnrollment,
);

router.get(
	"/me",
	requireAuth("learner"),
	validateRequest({ query: listMyEnrollmentsQuerySchema }),
	enrollmentController.listMyEnrollments,
);

router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listEnrollmentsAdminQuerySchema }),
	enrollmentController.listEnrollmentsAdmin,
);

router.get(
	"/:id",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "id", allowAdmin: true }),
	enrollmentController.getEnrollmentById,
);

router.get(
	"/:enrollmentId/career-track-overview",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentOverviewParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	enrollmentController.getCareerTrackOverview,
);

router.patch(
	"/:id/career-track",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: switchEnrollmentCareerTrackSchema,
	}),
	requireEnrollment({ paramName: "id" }),
	enrollmentController.switchCareerTrack,
);

router.patch(
	"/:id/intake-profile/draft",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: saveIntakeDraftSchema,
	}),
	requireEnrollment({ paramName: "id" }),
	enrollmentController.saveIntakeDraft,
);

router.put(
	"/:id/intake-profile",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: completeIntakeProfileSchema,
	}),
	requireEnrollment({ paramName: "id" }),
	enrollmentController.completeIntakeProfile,
);

router.patch(
	"/:id/intake-profile",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: updateIntakeProfileSchema,
	}),
	requireEnrollment({ paramName: "id" }),
	enrollmentController.updateIntakeProfile,
);

router.patch(
	"/:id/batch",
	requireAuth("platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: assignEnrollmentBatchSchema,
	}),
	enrollmentController.assignBatch,
);

export const enrollmentRoutes = router;
