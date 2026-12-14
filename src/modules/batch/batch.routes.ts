import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { batchController } from "./batch.controller.js";
import {
	batchIdParamsSchema,
	createBatchSchema,
	listBatchesQuerySchema,
	updateBatchSchema,
} from "./batch.validation.js";

const router = Router();

router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listBatchesQuerySchema }),
	batchController.listBatches,
);

router.get(
	"/:id",
	requireAuth("platform_admin"),
	validateRequest({ params: batchIdParamsSchema }),
	batchController.getBatchById,
);

router.post(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ body: createBatchSchema }),
	batchController.createBatch,
);

router.patch(
	"/:id",
	requireAuth("platform_admin"),
	validateRequest({
		params: batchIdParamsSchema,
		body: updateBatchSchema,
	}),
	batchController.updateBatch,
);

export const batchRoutes = router;
