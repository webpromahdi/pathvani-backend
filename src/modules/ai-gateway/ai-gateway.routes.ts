import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { aiGatewayController } from "./ai-gateway.controller.js";
import {
	getAiUsageQuerySchema,
	ragPreviewBodySchema,
} from "./ai-gateway.validation.js";

const router = Router();

router.get(
	"/usage",
	requireAuth("learner"),
	validateRequest({ query: getAiUsageQuerySchema }),
	aiGatewayController.getMyUsage,
);

router.get(
	"/status",
	requireAuth("platform_admin"),
	aiGatewayController.getStatus,
);

router.post(
	"/rag-preview",
	requireAuth("platform_admin"),
	validateRequest({ body: ragPreviewBodySchema }),
	aiGatewayController.previewRagContext,
);

export const aiGatewayRoutes = router;
