import { z } from "zod";
import { auditLogCategoryEnum } from "../../db/schema/governance.js";

export const auditLogCategorySchema = z.enum(auditLogCategoryEnum.enumValues);

const isoDateTimeField = z.iso.datetime({ offset: true }).or(z.iso.datetime());

export const listAuditLogsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		category: auditLogCategorySchema.optional(),
		actorUserId: z.uuid("Invalid actorUserId").optional(),
		targetType: z.string().trim().min(1).max(64).optional(),
		targetId: z.uuid("Invalid targetId").optional(),
		action: z.string().trim().min(1).max(120).optional(),
		search: z.string().trim().min(1).max(160).optional(),
		from: isoDateTimeField.optional(),
		to: isoDateTimeField.optional(),
	})
	.strict()
	.refine(
		(data) => {
			if (!data.from || !data.to) {
				return true;
			}
			return new Date(data.from).getTime() <= new Date(data.to).getTime();
		},
		{
			message: "'from' timestamp must be earlier than or equal to 'to'",
			path: ["from"],
		},
	);

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
