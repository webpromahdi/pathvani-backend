import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { enrollmentController } from "./enrollment.controller.js";
import { learnerJourneyQuerySchema } from "./enrollment.validation.js";

const router = Router();

router.get(
	"/journey",
	requireAuth("learner"),
	validateRequest({ query: learnerJourneyQuerySchema }),
	enrollmentController.getLearnerJourney,
);

export const learnerRoutes = router;
