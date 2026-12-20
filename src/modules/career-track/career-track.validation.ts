import { z } from "zod";
import {
	careerTrackMetadataJsonSchema,
	packProvenanceJsonSchema,
	packStatusEnum,
	scoringGuideJsonSchema,
	skillNodeTypeEnum,
	skillWeightsJsonSchema,
} from "../../db/schema/career-track.js";

const UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const slugField = z
	.string("Slug is required")
	.trim()
	.toLowerCase()
	.min(2, "Slug must be at least 2 characters long")
	.max(120, "Slug must be at most 120 characters long")
	.regex(
		SLUG_REGEX,
		"Slug must be lowercase kebab-case (letters, numbers, and hyphens only)",
	);

const iconField = z
	.string()
	.trim()
	.min(1, "Icon must be at least 1 character long")
	.max(40, "Icon must be at most 40 characters long")
	.regex(
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		"Icon must be lowercase kebab-case (letters, numbers, and hyphens only)",
	);

const booleanQueryFlag = z
	.enum(["true", "false"])
	.transform((value) => value === "true")
	.optional()
	.default(false);

export const listCareerTracksQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		category: z.string().trim().min(1).max(120).optional(),
		search: z.string().trim().max(160).optional(),
		q: z.string().trim().max(160).optional(),
		requireQuery: booleanQueryFlag,
		selectableOnly: booleanQueryFlag,
		includeInactive: booleanQueryFlag,
	})
	.strict();

export const careerTrackIdParamsSchema = z
	.object({
		id: z.uuid("Invalid career track ID"),
	})
	.strict();

export const careerTrackIdOrSlugParamsSchema = z
	.object({
		id: z
			.string("Career track ID or slug is required")
			.trim()
			.min(2, "Invalid career track ID or slug")
			.max(120, "Invalid career track ID or slug")
			.refine(
				(value) =>
					UUID_REGEX.test(value) || SLUG_REGEX.test(value.toLowerCase()),
				"Invalid career track ID or slug",
			)
			.transform((value) =>
				UUID_REGEX.test(value) ? value : value.toLowerCase(),
			),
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
		icon: iconField.default("code"),
		level: z
			.string()
			.trim()
			.min(2, "Level must be at least 2 characters long")
			.max(64, "Level must be at most 64 characters long")
			.default("Entry level"),
		metadata: careerTrackMetadataJsonSchema.default({}),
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
		icon: iconField.optional(),
		level: z
			.string()
			.trim()
			.min(2, "Level must be at least 2 characters long")
			.max(64, "Level must be at most 64 characters long")
			.optional(),
		metadata: careerTrackMetadataJsonSchema.optional(),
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
			data.icon !== undefined ||
			data.level !== undefined ||
			data.metadata !== undefined ||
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
		icon: iconField.nullable().optional(),
		assessmentAreaKey: z
			.string()
			.trim()
			.toLowerCase()
			.min(2, "assessmentAreaKey must be at least 2 characters long")
			.max(80, "assessmentAreaKey must be at most 80 characters long")
			.regex(
				SLUG_REGEX,
				"assessmentAreaKey must be lowercase kebab-case (letters, numbers, and hyphens only)",
			)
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

export const skillNodeParamsSchema = z
	.object({
		trackId: z.uuid("Invalid career track ID"),
		nodeId: z.uuid("Invalid skill node ID"),
	})
	.strict();

export const updateSkillNodeSchema = z
	.object({
		slug: slugField.optional(),
		name: z
			.string()
			.trim()
			.min(2, "Name must be at least 2 characters long")
			.max(160, "Name must be at most 160 characters long")
			.optional(),
		description: z
			.string()
			.trim()
			.max(2000, "Description must be at most 2000 characters long")
			.nullable()
			.optional(),
		icon: iconField.nullable().optional(),
		assessmentAreaKey: z
			.string()
			.trim()
			.toLowerCase()
			.min(2, "assessmentAreaKey must be at least 2 characters long")
			.max(80, "assessmentAreaKey must be at most 80 characters long")
			.regex(
				SLUG_REGEX,
				"assessmentAreaKey must be lowercase kebab-case (letters, numbers, and hyphens only)",
			)
			.nullable()
			.optional(),
		sortOrder: z.number().int().min(0).max(10000).optional(),
		isMustHave: z.boolean().optional(),
		isCheckpointRequired: z.boolean().optional(),
		weight: z.number().min(0).max(100).optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.slug !== undefined ||
			data.name !== undefined ||
			data.description !== undefined ||
			data.icon !== undefined ||
			data.assessmentAreaKey !== undefined ||
			data.sortOrder !== undefined ||
			data.isMustHave !== undefined ||
			data.isCheckpointRequired !== undefined ||
			data.weight !== undefined,
		{
			message: "Provide at least one field to update",
		},
	);

const validatedScoringGuideSchema = scoringGuideJsonSchema
	.refine(
		(guide) => {
			const levels = new Set(guide.levels.map((entry) => entry.level));
			return levels.has(1) && levels.has(2) && levels.has(3) && levels.has(4);
		},
		{
			message:
				"Scoring Guide must define all four distinct levels (1, 2, 3, 4)",
			path: ["levels"],
		},
	)
	.refine((guide) => guide.criteria.length >= 1, {
		message: "Scoring Guide must define at least one evaluation criterion",
		path: ["criteria"],
	});

export const listPacksQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(packStatusEnum.enumValues).optional(),
	})
	.strict();

export const packParamsSchema = z
	.object({
		trackId: z.uuid("Invalid career track ID"),
		packId: z.uuid("Invalid Role Knowledge Pack ID"),
	})
	.strict();

export const createPackSchema = z
	.object({
		version: z
			.string("Version is required")
			.trim()
			.min(1, "Version is required")
			.max(40, "Version must be at most 40 characters long")
			.regex(
				/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/,
				"Version must start with a letter or digit and contain only letters, digits, '.', '_' or '-'",
			),
		ragIndexRef: z
			.string()
			.trim()
			.max(255, "ragIndexRef must be at most 255 characters long")
			.nullable()
			.optional(),
		scoringGuide: validatedScoringGuideSchema,
		skillWeights: skillWeightsJsonSchema.default({}),
		mustHaveSkillIds: z
			.array(z.uuid("Invalid must-have skill node ID"))
			.default([]),
		provenance: packProvenanceJsonSchema.default([]),
	})
	.strict();

export const updatePackSchema = z
	.object({
		ragIndexRef: z
			.string()
			.trim()
			.max(255, "ragIndexRef must be at most 255 characters long")
			.nullable()
			.optional(),
		scoringGuide: validatedScoringGuideSchema.optional(),
		skillWeights: skillWeightsJsonSchema.optional(),
		mustHaveSkillIds: z
			.array(z.uuid("Invalid must-have skill node ID"))
			.optional(),
		provenance: packProvenanceJsonSchema.optional(),
		status: z.enum(packStatusEnum.enumValues).optional(),
		activate: z.boolean().optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.ragIndexRef !== undefined ||
			data.scoringGuide !== undefined ||
			data.skillWeights !== undefined ||
			data.mustHaveSkillIds !== undefined ||
			data.provenance !== undefined ||
			data.status !== undefined ||
			data.activate !== undefined,
		{
			message: "Provide at least one field to update",
		},
	);

export type ListCareerTracksQuery = z.infer<typeof listCareerTracksQuerySchema>;
export type CareerTrackIdParams = z.infer<typeof careerTrackIdParamsSchema>;
export type CareerTrackIdOrSlugParams = z.infer<
	typeof careerTrackIdOrSlugParamsSchema
>;
export type CareerTrackTrackIdParams = z.infer<
	typeof careerTrackTrackIdParamsSchema
>;
export type CreateCareerTrackInput = z.infer<typeof createCareerTrackSchema>;
export type UpdateCareerTrackInput = z.infer<typeof updateCareerTrackSchema>;
export type CreateSkillNodeInput = z.infer<typeof createSkillNodeSchema>;
export type SkillNodeParams = z.infer<typeof skillNodeParamsSchema>;
export type UpdateSkillNodeInput = z.infer<typeof updateSkillNodeSchema>;
export type ListPacksQuery = z.infer<typeof listPacksQuerySchema>;
export type PackParams = z.infer<typeof packParamsSchema>;
export type CreatePackInput = z.infer<typeof createPackSchema>;
export type UpdatePackInput = z.infer<typeof updatePackSchema>;
