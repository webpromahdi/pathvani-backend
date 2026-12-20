import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { uploadSingleCv } from "../../middleware/upload-cv.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { diagnoseController } from "./diagnose.controller.js";
import {
	enrollmentIdParamsSchema,
	getCvQuerySchema,
	saveDiagnosticDraftBodySchema,
	submitDiagnosticBodySchema,
} from "./diagnose.validation.js";

const router = Router();

const cvUploadRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 20,
	message: "Too many CV upload attempts. Please try again later.",
});

const submitDiagnosticRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 10,
	message: "Too many diagnostic submission attempts. Please try again later.",
});

const retryAnalysisRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 5,
	message: "Too many diagnostic retry attempts. Please try again later.",
});

router.get(
	"/enrollments/:enrollmentId/status",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getStatus,
);

router.post(
	"/enrollments/:enrollmentId/cv",
	requireAuth("learner"),
	cvUploadRateLimiter,
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	uploadSingleCv("cv"),
	diagnoseController.uploadCv,
);

router.get(
	"/enrollments/:enrollmentId/cv",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: getCvQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getCv,
);

router.delete(
	"/enrollments/:enrollmentId/cv",
	requireAuth("learner"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.deleteCv,
);

router.get(
	"/enrollments/:enrollmentId/session",
	requireAuth("learner"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.getSession,
);

router.post(
	"/enrollments/:enrollmentId/start",
	requireAuth("learner"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.startOrResume,
);

router.patch(
	"/enrollments/:enrollmentId/draft",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: saveDiagnosticDraftBodySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.saveDraft,
);

router.get(
	"/enrollments/:enrollmentId/review",
	requireAuth("learner"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.getReview,
);

router.post(
	"/enrollments/:enrollmentId/submit",
	requireAuth("learner"),
	submitDiagnosticRateLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: submitDiagnosticBodySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.submit,
);

router.get(
	"/enrollments/:enrollmentId/analysis-status",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getAnalysisStatus,
);

router.get(
	"/enrollments/:enrollmentId/skill-map",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getSkillMap,
);

router.get(
	"/enrollments/:enrollmentId/priorities",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getPriorities,
);

router.post(
	"/enrollments/:enrollmentId/retry-analysis",
	requireAuth("learner"),
	retryAnalysisRateLimiter,
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.retryAnalysis,
);

router.get(
	"/enrollments/:enrollmentId/report",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getReport,
);

export const diagnoseRoutes = router;
