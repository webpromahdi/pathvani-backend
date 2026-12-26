import { z } from "zod";
import { ledgerEventTypeEnum } from "../../db/schema/scoring.js";

const isoDateOrDateTimeSchema = z.union([
	z.iso.datetime({ offset: true }),
	z.iso.datetime(),
	z.iso.date(),
]);

export const ledgerEventTypeSchema = z.enum(ledgerEventTypeEnum.enumValues);

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const getReadinessQuerySchema = z
	.object({
		historyLimit: z.coerce.number().int().min(1).max(90).default(30),
	})
	.strict();

export const listScoreLedgerQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		eventType: ledgerEventTypeSchema.optional(),
		skillNodeId: z.uuid("Invalid skillNodeId").optional(),
		eligibility: z.enum(["all", "eligible", "assisted_or_info"]).default("all"),
		from: isoDateOrDateTimeSchema.optional(),
		to: isoDateOrDateTimeSchema.optional(),
	})
	.strict()
	.refine(
		(value) => {
			if (!value.from || !value.to) {
				return true;
			}
			return new Date(value.from).getTime() <= new Date(value.to).getTime();
		},
		{
			message: "`from` must be earlier than or equal to `to`",
			path: ["from"],
		},
	);

export const recalculateScoringBodySchema = z
	.object({
		asOfDate: z
			.union([z.iso.datetime({ offset: true }), z.iso.datetime()])
			.optional(),
		recordFreshnessDecayEvents: z.boolean().default(false),
		saveDailySnapshot: z.boolean().default(false),
		reason: z.string().trim().min(3).max(500).optional(),
	})
	.strict();

export type EnrollmentIdParams = z.infer<typeof enrollmentIdParamsSchema>;
export type GetReadinessQuery = z.infer<typeof getReadinessQuerySchema>;
export type ListScoreLedgerQuery = z.infer<typeof listScoreLedgerQuerySchema>;
export type RecalculateScoringBody = z.infer<
	typeof recalculateScoringBodySchema
>;
