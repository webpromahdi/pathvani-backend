import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { configurationController } from "./configuration.controller.js";
import {
	createConfigurationSchema,
	getActiveConfigurationsQuerySchema,
	listConfigurationsQuerySchema,
} from "./configuration.validation.js";

const router = Router();

router.get(
	"/active",
	requireAuth(),
	validateRequest({ query: getActiveConfigurationsQuerySchema }),
	configurationController.getActiveConfigurations,
);

router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listConfigurationsQuerySchema }),
	configurationController.listConfigurations,
);

router.post(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ body: createConfigurationSchema }),
	configurationController.publishConfiguration,
);

export const configurationRoutes = router;
