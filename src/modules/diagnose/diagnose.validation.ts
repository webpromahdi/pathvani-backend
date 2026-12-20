import { z } from "zod";

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const getCvQuerySchema = z
	.object({
		includeDownloadUrl: z
			.enum(["true", "false"])
			.optional()
			.transform((value) => value === "true"),
	})
	.strict();

const responseValueSchema = z
	.string("Answer must be a string")
	.trim()
	.max(4000, "Answer cannot exceed 4000 characters");

const structuredTextResponseSchema = z
	.object({
		questionId: z.string().min(1).max(120),
		type: z.literal("text"),
		text: z
			.string("Answer must be a string")
			.max(4000, "Answer cannot exceed 4000 characters"),
		updatedAt: z.iso.datetime().optional(),
	})
	.strict();

const structuredSingleChoiceResponseSchema = z
	.object({
		questionId: z.string().min(1).max(120),
		type: z.literal("single_choice"),
		optionId: z.string().min(1).max(120),
		updatedAt: z.iso.datetime().optional(),
	})
	.strict();

const diagnosticResponseValueSchema = z.union([
	responseValueSchema,
	structuredTextResponseSchema,
	structuredSingleChoiceResponseSchema,
]);

export const saveDiagnosticDraftBodySchema = z
	.object({
		responses: z
			.record(z.string().min(1).max(120), diagnosticResponseValueSchema)
			.optional(),
		flaggedQuestionIds: z
			.array(z.string().min(1).max(120))
			.max(200)
			.optional(),
		currentIndex: z.number().int().min(0).optional(),
		currentStage: z.enum(["brief", "challenge", "review"]).optional(),
		savedState: z.record(z.string(), z.unknown()).optional(),
		expectedVersion: z.number().int().positive().optional(),
	})
	.strict()
	.refine(
		(input) =>
			input.responses !== undefined ||
			input.flaggedQuestionIds !== undefined ||
			input.currentIndex !== undefined ||
			input.currentStage !== undefined ||
			input.savedState !== undefined,
		{
			message:
				"Provide at least one updatable field: responses, flaggedQuestionIds, currentIndex, currentStage, or savedState.",
		},
	);

export const submitDiagnosticBodySchema = z
	.object({
		responses: z
			.record(z.string().min(1).max(120), diagnosticResponseValueSchema)
			.optional(),
		flaggedQuestionIds: z
			.array(z.string().min(1).max(120))
			.max(200)
			.optional(),
		confirmFinalSubmission: z.boolean().optional(),
		cvText: z
			.string()
			.trim()
			.min(10, "cvText must be at least 10 characters when provided")
			.max(20000, "cvText cannot exceed 20000 characters")
			.optional(),
	})
	.strict();

export type EnrollmentIdParams = z.infer<typeof enrollmentIdParamsSchema>;
export type GetCvQuery = z.infer<typeof getCvQuerySchema>;
export type SaveDiagnosticDraftBody = z.infer<
	typeof saveDiagnosticDraftBodySchema
>;
export type SubmitDiagnosticBody = z.infer<typeof submitDiagnosticBodySchema>;
