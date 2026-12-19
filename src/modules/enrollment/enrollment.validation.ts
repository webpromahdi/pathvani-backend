import { z } from "zod";
import {
	accessTierEnum,
	enrollmentStatusEnum,
} from "../../db/schema/enrollment.js";

const careerTrackSlugField = z
	.string()
	.trim()
	.toLowerCase()
	.min(2, "Career track slug must be at least 2 characters long")
	.max(120, "Career track slug must be at most 120 characters long")
	.regex(
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		"Career track slug must be lowercase kebab-case (letters, numbers, and hyphens only)",
	);

const selfReportedSkillsField = z
	.array(
		z
			.string()
			.trim()
			.min(1, "Skill name cannot be empty")
			.max(80, "Skill name must be at most 80 characters long"),
	)
	.max(30, "You can list at most 30 self-reported skills");

export const enrollmentIdParamsSchema = z
	.object({
		id: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const intakeProfileInputSchema = z
	.object({
		targetRole: z
			.string()
			.trim()
			.min(2, "Target role must be at least 2 characters long")
			.max(160, "Target role must be at most 160 characters long")
			.optional(),
		weeklyStudyDays: z.number().int().min(1).max(7).default(5),
		preferredPace: z
			.enum(["relaxed", "standard", "intensive"])
			.default("standard"),
		selfReportedSkills: selfReportedSkillsField.default([]),
		goals: z
			.string()
			.trim()
			.min(2, "Goals must be at least 2 characters long")
			.max(1000, "Goals must be at most 1000 characters long")
			.optional(),
	})
	.strict();

function refineCareerTrackSelector(
	data: { careerTrackId?: string; careerTrackSlug?: string },
	ctx: z.RefinementCtx,
): void {
	const hasId = data.careerTrackId !== undefined;
	const hasSlug = data.careerTrackSlug !== undefined;

	if (hasId && hasSlug) {
		ctx.addIssue({
			code: "custom",
			path: ["careerTrackId"],
			message: "Provide either careerTrackId or careerTrackSlug, not both",
		});
	}

	if (!hasId && !hasSlug) {
		ctx.addIssue({
			code: "custom",
			path: ["careerTrackId"],
			message: "Provide either careerTrackId or careerTrackSlug",
		});
	}
}

export const createEnrollmentSchema = z
	.object({
		careerTrackId: z.uuid("Invalid career track ID").optional(),
		careerTrackSlug: careerTrackSlugField.optional(),
		intakeProfile: intakeProfileInputSchema.optional(),
	})
	.strict()
	.superRefine(refineCareerTrackSelector);

export const switchEnrollmentCareerTrackSchema = z
	.object({
		careerTrackId: z.uuid("Invalid career track ID").optional(),
		careerTrackSlug: careerTrackSlugField.optional(),
	})
	.strict()
	.superRefine(refineCareerTrackSelector);

export const updateIntakeProfileSchema = z
	.object({
		targetRole: z
			.string()
			.trim()
			.min(2, "Target role must be at least 2 characters long")
			.max(160, "Target role must be at most 160 characters long")
			.nullable()
			.optional(),
		weeklyStudyDays: z.number().int().min(1).max(7).optional(),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
		selfReportedSkills: selfReportedSkillsField.optional(),
		goals: z
			.string()
			.trim()
			.min(2, "Goals must be at least 2 characters long")
			.max(1000, "Goals must be at most 1000 characters long")
			.nullable()
			.optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.targetRole !== undefined ||
			data.weeklyStudyDays !== undefined ||
			data.preferredPace !== undefined ||
			data.selfReportedSkills !== undefined ||
			data.goals !== undefined,
		{
			message: "Provide at least one intake profile field to update",
		},
	);

export const listMyEnrollmentsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(enrollmentStatusEnum.enumValues).optional(),
		accessTier: z.enum(accessTierEnum.enumValues).optional(),
	})
	.strict();

export const listEnrollmentsAdminQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		userId: z.uuid("Invalid user ID").optional(),
		careerTrackId: z.uuid("Invalid career track ID").optional(),
		batchId: z.uuid("Invalid batch ID").optional(),
		status: z.enum(enrollmentStatusEnum.enumValues).optional(),
		accessTier: z.enum(accessTierEnum.enumValues).optional(),
	})
	.strict();

export const assignEnrollmentBatchSchema = z
	.object({
		batchId: z.uuid("Invalid batch ID").optional(),
		autoPlace: z.boolean().optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		const hasBatchId = data.batchId !== undefined;
		const hasAutoPlace = data.autoPlace === true;

		if (hasBatchId && hasAutoPlace) {
			ctx.addIssue({
				code: "custom",
				path: ["batchId"],
				message: "Provide either batchId or autoPlace: true, not both",
			});
		}

		if (!hasBatchId && !hasAutoPlace) {
			ctx.addIssue({
				code: "custom",
				path: ["batchId"],
				message: "Provide either batchId or autoPlace: true",
			});
		}
	});

export type EnrollmentIdParams = z.infer<typeof enrollmentIdParamsSchema>;
export type IntakeProfileInput = z.infer<typeof intakeProfileInputSchema>;
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>;
export type SwitchEnrollmentCareerTrackInput = z.infer<
	typeof switchEnrollmentCareerTrackSchema
>;
export type UpdateIntakeProfileInput = z.infer<
	typeof updateIntakeProfileSchema
>;
export type ListMyEnrollmentsQuery = z.infer<
	typeof listMyEnrollmentsQuerySchema
>;
export type ListEnrollmentsAdminQuery = z.infer<
	typeof listEnrollmentsAdminQuerySchema
>;
export type AssignEnrollmentBatchInput = z.infer<
	typeof assignEnrollmentBatchSchema
>;
