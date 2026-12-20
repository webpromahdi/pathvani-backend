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

export const saveDiagnosticDraftBodySchema = z
	.object({
		responses: z
			.record(z.string().min(1).max(120), responseValueSchema)
			.refine((obj) => Object.keys(obj).length > 0, {
				message: "Provide at least one challenge response to save.",
			}),
		currentStage: z.enum(["brief", "challenge", "review"]).optional(),
		savedState: z.record(z.string(), z.unknown()).optional(),
	})
	.strict();

export const submitDiagnosticBodySchema = z
	.object({
		responses: z
			.record(z.string().min(1).max(120), responseValueSchema)
			.optional(),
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
