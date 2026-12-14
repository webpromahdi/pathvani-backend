import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { uploadSingleCv } from "../../middleware/upload-cv.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { diagnoseController } from "./diagnose.controller.js";
import {
	enrollmentIdParamsSchema,
	saveDiagnosticDraftBodySchema,
	submitDiagnosticBodySchema,
} from "./diagnose.validation.js";

const router = Router();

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
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId" }),
	uploadSingleCv("cv"),
	diagnoseController.uploadCv,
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

router.post(
	"/enrollments/:enrollmentId/submit",
	requireAuth("learner"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: submitDiagnosticBodySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId" }),
	diagnoseController.submit,
);

router.get(
	"/enrollments/:enrollmentId/report",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	diagnoseController.getReport,
);

export const diagnoseRoutes = router;
