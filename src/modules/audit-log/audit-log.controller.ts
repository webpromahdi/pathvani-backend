import type { Request, Response } from "express";
import { sendResponse } from "../../utils/send-response.js";
import { auditLogService } from "./audit-log.service.js";
import type { ListAuditLogsQuery } from "./audit-log.validation.js";

async function listAuditLogs(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListAuditLogsQuery;
	const result = await auditLogService.listAuditLogs(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Audit logs fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

export const auditLogController = {
	listAuditLogs,
};
