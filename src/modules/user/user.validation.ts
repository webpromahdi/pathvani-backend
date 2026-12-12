import { z } from "zod";
import {
	userProfileJsonSchema,
	userRoleEnum,
	userStatusEnum,
} from "../../db/schema/auth.js";

const emailField = z
	.email("Please provide a valid email address")
	.trim()
	.toLowerCase()
	.max(255, "Email address is too long");

const phoneValueSchema = z
	.string()
	.trim()
	.min(7, "Phone number must be at least 7 characters")
	.max(32, "Phone number is too long")
	.regex(/^\+?[0-9\s\-()]{7,32}$/, "Phone number contains invalid characters")
	.transform((value) => value.replace(/[\s\-()]/g, ""));

export const updateMyProfileSchema = z
	.object({
		fullName: z
			.string()
			.trim()
			.min(2, "Full name must be at least 2 characters long")
			.max(160, "Full name must be at most 160 characters long")
			.optional(),
		phone: phoneValueSchema.nullable().optional(),
		profile: userProfileJsonSchema.strict().optional(),
	})
	.strict()
	.refine(
		(data) =>
			data.fullName !== undefined ||
			data.phone !== undefined ||
			data.profile !== undefined,
		{
			message: "Provide at least one field to update",
		},
	);

export const listUsersQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		role: z.enum(userRoleEnum.enumValues).optional(),
		status: z.enum(userStatusEnum.enumValues).optional(),
		search: z.string().trim().min(1).max(160).optional(),
	})
	.strict();

const provisionMentorProfileSchema = z
	.object({
		expertiseTrackIds: z.array(z.uuid("Invalid Career Track ID")).default([]),
		credentialsSummary: z.string().trim().max(1000).optional(),
	})
	.strict();

export const provisionUserSchema = z
	.object({
		fullName: z
			.string("Full name is required")
			.trim()
			.min(2, "Full name must be at least 2 characters long")
			.max(160, "Full name must be at most 160 characters long"),
		email: emailField,
		phone: phoneValueSchema.optional(),
		role: z.enum(["mentor", "platform_admin", "recruiter"]),
		recruiterCompanyId: z.uuid("Invalid recruiterCompanyId").optional(),
		mentorProfile: provisionMentorProfileSchema.optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.recruiterCompanyId && data.role !== "recruiter") {
			ctx.addIssue({
				code: "custom",
				path: ["recruiterCompanyId"],
				message: "recruiterCompanyId can only be set for recruiter accounts",
			});
		}
		if (data.mentorProfile && data.role !== "mentor") {
			ctx.addIssue({
				code: "custom",
				path: ["mentorProfile"],
				message: "mentorProfile can only be set for mentor accounts",
			});
		}
	});

export const userIdParamsSchema = z
	.object({
		id: z.uuid("Invalid user ID"),
	})
	.strict();

export const updateUserStatusSchema = z
	.object({
		status: z.enum(["active", "suspended", "deleted"]),
		reason: z
			.string("Reason is required")
			.trim()
			.min(5, "Reason must be at least 5 characters long")
			.max(500, "Reason must be at most 500 characters long"),
	})
	.strict();

export type UpdateMyProfileInput = z.infer<typeof updateMyProfileSchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
export type ProvisionUserInput = z.infer<typeof provisionUserSchema>;
export type UserIdParams = z.infer<typeof userIdParamsSchema>;
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;
