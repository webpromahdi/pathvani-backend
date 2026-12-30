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

const technicalSkillsField = z
	.array(
		z
			.string()
			.trim()
			.min(1, "Skill name cannot be empty")
			.max(80, "Skill name must be at most 80 characters long"),
	)
	.max(20, "You can list at most 20 technical skills");

const preferredStudyDaysField = z
	.array(z.number().int().min(1).max(7))
	.max(7, "You can select at most 7 preferred study days");

const preparationPreferencesField = z
	.array(
		z
			.string()
			.trim()
			.min(1, "Preparation preference cannot be empty")
			.max(120, "Preparation preference must be at most 120 characters long"),
	)
	.max(15, "You can select at most 15 preparation preferences");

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

export const enrollmentOverviewParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const learnerJourneyQuerySchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID").optional(),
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

export const saveIntakeDraftSchema = z
	.object({
		educationalBackground: z
			.string()
			.max(160, "Educational background must be at most 160 characters long")
			.optional(),
		technicalSkills: z
			.array(
				z
					.string()
					.trim()
					.max(80, "Skill name must be at most 80 characters long"),
			)
			.max(20, "You can list at most 20 technical skills")
			.optional(),
		previousTraining: z
			.string()
			.max(600, "Previous training must be at most 600 characters long")
			.optional(),
		experience: z
			.string()
			.max(1000, "Experience must be at most 1000 characters long")
			.optional(),
		educationLevel: z.string().trim().max(80).optional(),
		institution: z.string().trim().max(200).optional(),
		fieldOfStudy: z.string().trim().max(160).optional(),
		currentStatus: z.string().trim().max(80).optional(),
		weeklyHours: z.string().trim().max(40).optional(),
		preferredSchedule: z.string().trim().max(80).optional(),
		weeklyStudyDays: z.number().int().min(1).max(7).optional(),
		preferredStudyDays: preferredStudyDaysField.optional(),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
		preparationPreferences: z
			.array(z.string().trim().max(120))
			.max(15)
			.optional(),
		selfReportedSkills: z.array(z.string().trim().max(80)).max(30).optional(),
		targetRole: z.string().max(160).optional(),
		goals: z.string().max(1000).optional(),
	})
	.strict();

export const completeIntakeProfileSchema = z
	.object({
		educationalBackground: z
			.string("Educational background is required")
			.trim()
			.min(2, "Educational background must be at least 2 characters long")
			.max(160, "Educational background must be at most 160 characters long"),
		technicalSkills: z
			.array(
				z
					.string()
					.trim()
					.min(1, "Skill name cannot be empty")
					.max(80, "Skill name must be at most 80 characters long"),
				"Technical skills are required",
			)
			.min(1, "Add at least one technical skill")
			.max(20, "You can list at most 20 technical skills"),
		previousTraining: z
			.string()
			.trim()
			.max(600, "Previous training must be at most 600 characters long")
			.nullable()
			.optional(),
		experience: z
			.string()
			.trim()
			.max(1000, "Experience must be at most 1000 characters long")
			.nullable()
			.optional(),
		educationLevel: z.string().trim().max(80).nullable().optional(),
		institution: z.string().trim().max(200).nullable().optional(),
		fieldOfStudy: z.string().trim().max(160).nullable().optional(),
		currentStatus: z.string().trim().max(80).nullable().optional(),
		weeklyHours: z.string().trim().max(40).nullable().optional(),
		preferredSchedule: z.string().trim().max(80).nullable().optional(),
		weeklyStudyDays: z.number().int().min(1).max(7).optional(),
		preferredStudyDays: preferredStudyDaysField.optional(),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
		preparationPreferences: preparationPreferencesField.optional(),
		targetRole: z
			.string()
			.trim()
			.min(2, "Target role must be at least 2 characters long")
			.max(160, "Target role must be at most 160 characters long")
			.nullable()
			.optional(),
		goals: z
			.string()
			.trim()
			.max(1000, "Goals must be at most 1000 characters long")
			.nullable()
			.optional(),
	})
	.strict();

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
		educationalBackground: z
			.string()
			.trim()
			.min(2, "Educational background must be at least 2 characters long")
			.max(160, "Educational background must be at most 160 characters long")
			.nullable()
			.optional(),
		technicalSkills: technicalSkillsField.optional(),
		previousTraining: z
			.string()
			.trim()
			.max(600, "Previous training must be at most 600 characters long")
			.nullable()
			.optional(),
		experience: z
			.string()
			.trim()
			.max(1000, "Experience must be at most 1000 characters long")
			.nullable()
			.optional(),
		educationLevel: z.string().trim().max(80).nullable().optional(),
		institution: z.string().trim().max(200).nullable().optional(),
		fieldOfStudy: z.string().trim().max(160).nullable().optional(),
		currentStatus: z.string().trim().max(80).nullable().optional(),
		weeklyHours: z.string().trim().max(40).nullable().optional(),
		preferredSchedule: z.string().trim().max(80).nullable().optional(),
		preferredStudyDays: preferredStudyDaysField.optional(),
		preparationPreferences: preparationPreferencesField.optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.targetRole !== undefined ||
			data.weeklyStudyDays !== undefined ||
			data.preferredPace !== undefined ||
			data.selfReportedSkills !== undefined ||
			data.goals !== undefined ||
			data.educationalBackground !== undefined ||
			data.technicalSkills !== undefined ||
			data.previousTraining !== undefined ||
			data.experience !== undefined ||
			data.educationLevel !== undefined ||
			data.institution !== undefined ||
			data.fieldOfStudy !== undefined ||
			data.currentStatus !== undefined ||
			data.weeklyHours !== undefined ||
			data.preferredSchedule !== undefined ||
			data.preferredStudyDays !== undefined ||
			data.preparationPreferences !== undefined,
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
		passState: z
			.enum([
				"active_pass",
				"expiring_soon",
				"free_tier",
				"expired",
				"suspended",
			])
			.optional(),
		search: z.string().trim().min(1).max(160).optional(),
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
export type EnrollmentOverviewParams = z.infer<
	typeof enrollmentOverviewParamsSchema
>;
export type LearnerJourneyQuery = z.infer<typeof learnerJourneyQuerySchema>;
export type IntakeProfileInput = z.infer<typeof intakeProfileInputSchema>;
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>;
export type SwitchEnrollmentCareerTrackInput = z.infer<
	typeof switchEnrollmentCareerTrackSchema
>;
export type SaveIntakeDraftInput = z.infer<typeof saveIntakeDraftSchema>;
export type CompleteIntakeProfileInput = z.infer<
	typeof completeIntakeProfileSchema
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
