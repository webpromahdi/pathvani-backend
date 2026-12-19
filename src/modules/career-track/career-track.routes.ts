import { Router } from "express";
import { optionalAuth, requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { careerTrackController } from "./career-track.controller.js";
import {
	careerTrackIdOrSlugParamsSchema,
	careerTrackIdParamsSchema,
	careerTrackTrackIdParamsSchema,
	createCareerTrackSchema,
	createPackSchema,
	createSkillNodeSchema,
	listCareerTracksQuerySchema,
	listPacksQuerySchema,
	packParamsSchema,
	skillNodeParamsSchema,
	updateCareerTrackSchema,
	updatePackSchema,
	updateSkillNodeSchema,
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
	validateRequest({ params: careerTrackIdOrSlugParamsSchema }),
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

router.patch(
	"/:trackId/skill-nodes/:nodeId",
	requireAuth("platform_admin"),
	validateRequest({
		params: skillNodeParamsSchema,
		body: updateSkillNodeSchema,
	}),
	careerTrackController.updateSkillNode,
);

router.delete(
	"/:trackId/skill-nodes/:nodeId",
	requireAuth("platform_admin"),
	validateRequest({ params: skillNodeParamsSchema }),
	careerTrackController.deleteSkillNode,
);

router.get(
	"/:trackId/packs",
	requireAuth("platform_admin"),
	validateRequest({
		params: careerTrackTrackIdParamsSchema,
		query: listPacksQuerySchema,
	}),
	careerTrackController.listPacks,
);

router.post(
	"/:trackId/packs",
	requireAuth("platform_admin"),
	validateRequest({
		params: careerTrackTrackIdParamsSchema,
		body: createPackSchema,
	}),
	careerTrackController.createPack,
);

router.patch(
	"/:trackId/packs/:packId",
	requireAuth("platform_admin"),
	validateRequest({
		params: packParamsSchema,
		body: updatePackSchema,
	}),
	careerTrackController.updatePack,
);

export const careerTrackRoutes = router;
