import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { scoringController } from "./scoring.controller.js";
import {
	enrollmentIdParamsSchema,
	getReadinessQuerySchema,
	listScoreLedgerQuerySchema,
	recalculateScoringBodySchema,
} from "./scoring.validation.js";

const router = Router();

router.get(
	"/enrollments/:enrollmentId/readiness",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: getReadinessQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	scoringController.getReadinessBreakdown,
);

router.get(
	"/enrollments/:enrollmentId/ledger",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: listScoreLedgerQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	scoringController.listScoreLedger,
);

router.get(
	"/enrollments/:enrollmentId/progress",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	scoringController.getProgressAndSkillMap,
);

router.post(
	"/enrollments/:enrollmentId/recalculate",
	requireAuth("platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: recalculateScoringBodySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	scoringController.triggerRecalculationAdmin,
);

export const scoringRoutes = router;
