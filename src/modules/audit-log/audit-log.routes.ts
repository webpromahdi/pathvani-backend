import { Router } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { auditLogController } from "./audit-log.controller.js";
import { listAuditLogsQuerySchema } from "./audit-log.validation.js";

const router = Router();

router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listAuditLogsQuerySchema }),
	auditLogController.listAuditLogs,
);

export const auditLogRoutes = router;
