import { z } from "zod";
import { batchStatusEnum } from "../../db/schema/batch.js";

const batchCodeField = z
	.string("Batch code is required")
	.trim()
	.toUpperCase()
	.min(2, "Batch code must be at least 2 characters long")
	.max(64, "Batch code must be at most 64 characters long")
	.regex(
		/^[A-Z0-9][A-Z0-9_-]{1,63}$/,
		"Batch code must start with a letter or number and contain only uppercase letters, numbers, hyphens, and underscores",
	);

const isoDateField = z.iso.date("Date must be in YYYY-MM-DD format");

export const batchIdParamsSchema = z
	.object({
		id: z.uuid("Invalid batch ID"),
	})
	.strict();

export const enrollmentBatchParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const listBatchesQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		careerTrackId: z.uuid("Invalid career track ID").optional(),
		status: z.enum(batchStatusEnum.enumValues).optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

export const createBatchSchema = z
	.object({
		careerTrackId: z.uuid("Invalid career track ID"),
		name: z
			.string("Batch name is required")
			.trim()
			.min(2, "Batch name must be at least 2 characters long")
			.max(160, "Batch name must be at most 160 characters long"),
		code: batchCodeField,
		capacity: z.number().int().min(1).max(500).default(60),
		status: z.enum(["open", "active"]).default("open"),
		startDate: isoDateField,
		endDate: isoDateField.nullable().optional(),
	})
	.strict()
	.refine((data) => !data.endDate || data.endDate >= data.startDate, {
		message: "endDate must be on or after startDate",
		path: ["endDate"],
	});

export const updateBatchSchema = z
	.object({
		name: z
			.string()
			.trim()
			.min(2, "Batch name must be at least 2 characters long")
			.max(160, "Batch name must be at most 160 characters long")
			.optional(),
		code: batchCodeField.optional(),
		capacity: z.number().int().min(1).max(500).optional(),
		status: z.enum(batchStatusEnum.enumValues).optional(),
		startDate: isoDateField.optional(),
		endDate: isoDateField.nullable().optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.name !== undefined ||
			data.code !== undefined ||
			data.capacity !== undefined ||
			data.status !== undefined ||
			data.startDate !== undefined ||
			data.endDate !== undefined,
		{
			message: "Provide at least one field to update",
		},
	)
	.refine(
		(data) =>
			!data.startDate || !data.endDate || data.endDate >= data.startDate,
		{
			message: "endDate must be on or after startDate",
			path: ["endDate"],
		},
	);

export type BatchIdParams = z.infer<typeof batchIdParamsSchema>;
export type EnrollmentBatchParams = z.infer<typeof enrollmentBatchParamsSchema>;
export type ListBatchesQuery = z.infer<typeof listBatchesQuerySchema>;
export type CreateBatchInput = z.infer<typeof createBatchSchema>;
export type UpdateBatchInput = z.infer<typeof updateBatchSchema>;
