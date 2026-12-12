import { z } from "zod";
import { skillNodeTypeEnum } from "../../db/schema/career-track.js";

const slugField = z
	.string("Slug is required")
	.trim()
	.toLowerCase()
	.min(2, "Slug must be at least 2 characters long")
	.max(120, "Slug must be at most 120 characters long")
	.regex(
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		"Slug must be lowercase kebab-case (letters, numbers, and hyphens only)",
	);

export const listCareerTracksQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		category: z.string().trim().min(1).max(120).optional(),
		search: z.string().trim().min(1).max(160).optional(),
		includeInactive: z
			.enum(["true", "false"])
			.transform((value) => value === "true")
			.optional()
			.default(false),
	})
	.strict();

export const careerTrackIdParamsSchema = z
	.object({
		id: z.uuid("Invalid career track ID"),
	})
	.strict();

export const careerTrackTrackIdParamsSchema = z
	.object({
		trackId: z.uuid("Invalid career track ID"),
	})
	.strict();

export const createCareerTrackSchema = z
	.object({
		name: z
			.string("Name is required")
			.trim()
			.min(2, "Name must be at least 2 characters long")
			.max(160, "Name must be at most 160 characters long"),
		slug: slugField,
		category: z
			.string("Category is required")
			.trim()
			.min(2, "Category must be at least 2 characters long")
			.max(120, "Category must be at most 120 characters long"),
		description: z
			.string("Description is required")
			.trim()
			.min(10, "Description must be at least 10 characters long")
			.max(4000, "Description must be at most 4000 characters long"),
		compatibleTrackIds: z
			.array(z.uuid("Invalid compatible Career Track ID"))
			.default([]),
		isActive: z.boolean().default(true),
	})
	.strict();

export const updateCareerTrackSchema = z
	.object({
		name: z
			.string()
			.trim()
			.min(2, "Name must be at least 2 characters long")
			.max(160, "Name must be at most 160 characters long")
			.optional(),
		slug: slugField.optional(),
		category: z
			.string()
			.trim()
			.min(2, "Category must be at least 2 characters long")
			.max(120, "Category must be at most 120 characters long")
			.optional(),
		description: z
			.string()
			.trim()
			.min(10, "Description must be at least 10 characters long")
			.max(4000, "Description must be at most 4000 characters long")
			.optional(),
		compatibleTrackIds: z
			.array(z.uuid("Invalid compatible Career Track ID"))
			.optional(),
		isActive: z.boolean().optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.name !== undefined ||
			data.slug !== undefined ||
			data.category !== undefined ||
			data.description !== undefined ||
			data.compatibleTrackIds !== undefined ||
			data.isActive !== undefined,
		{
			message: "Provide at least one field to update",
		},
	);

export const createSkillNodeSchema = z
	.object({
		nodeType: z.enum(skillNodeTypeEnum.enumValues),
		parentId: z.uuid("Invalid parent node ID").nullable().optional(),
		slug: slugField,
		name: z
			.string("Name is required")
			.trim()
			.min(2, "Name must be at least 2 characters long")
			.max(160, "Name must be at most 160 characters long"),
		description: z
			.string()
			.trim()
			.max(2000, "Description must be at most 2000 characters long")
			.nullable()
			.optional(),
		sortOrder: z.number().int().min(0).max(10000).default(0),
		isMustHave: z.boolean().default(false),
		isCheckpointRequired: z.boolean().default(false),
		weight: z.number().min(0).max(100).default(0),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.nodeType === "skill" && data.parentId) {
			ctx.addIssue({
				code: "custom",
				path: ["parentId"],
				message: "Root skill nodes cannot have a parentId",
			});
		}
		if (data.nodeType !== "skill" && !data.parentId) {
			ctx.addIssue({
				code: "custom",
				path: ["parentId"],
				message: "Topic and concept nodes require a parentId",
			});
		}
		if (data.isCheckpointRequired && data.nodeType !== "topic") {
			ctx.addIssue({
				code: "custom",
				path: ["isCheckpointRequired"],
				message: "Only topic (chapter) nodes can require a Chapter Checkpoint",
			});
		}
	});

export type ListCareerTracksQuery = z.infer<typeof listCareerTracksQuerySchema>;
export type CareerTrackIdParams = z.infer<typeof careerTrackIdParamsSchema>;
export type CareerTrackTrackIdParams = z.infer<
	typeof careerTrackTrackIdParamsSchema
>;
export type CreateCareerTrackInput = z.infer<typeof createCareerTrackSchema>;
export type UpdateCareerTrackInput = z.infer<typeof updateCareerTrackSchema>;
export type CreateSkillNodeInput = z.infer<typeof createSkillNodeSchema>;
