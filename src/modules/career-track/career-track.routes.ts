import { Router } from "express";
import { optionalAuth, requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { careerTrackController } from "./career-track.controller.js";
import {
	careerTrackIdParamsSchema,
	careerTrackTrackIdParamsSchema,
	createCareerTrackSchema,
	createSkillNodeSchema,
	listCareerTracksQuerySchema,
	updateCareerTrackSchema,
} from "./career-track.validation.js";

const router = Router();

router.get(
	"/",
	optionalAuth(),
	validateRequest({ query: listCareerTracksQuerySchema }),
	careerTrackController.listCareerTracks,
);

router.get(
	"/:id",
	optionalAuth(),
	validateRequest({ params: careerTrackIdParamsSchema }),
	careerTrackController.getCareerTrackById,
);

router.post(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ body: createCareerTrackSchema }),
	careerTrackController.createCareerTrack,
);

router.patch(
	"/:id",
	requireAuth("platform_admin"),
	validateRequest({
		params: careerTrackIdParamsSchema,
		body: updateCareerTrackSchema,
	}),
	careerTrackController.updateCareerTrack,
);

router.post(
	"/:trackId/skill-nodes",
	requireAuth("platform_admin"),
	validateRequest({
		params: careerTrackTrackIdParamsSchema,
		body: createSkillNodeSchema,
	}),
	careerTrackController.createSkillNode,
);

export const careerTrackRoutes = router;
