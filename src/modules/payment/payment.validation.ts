import { z } from "zod";
import {
	paymentProviderEnum,
	paymentStatusEnum,
	paymentTypeEnum,
} from "../../db/schema/payment.js";

export const paymentProviderSchema = z.enum(paymentProviderEnum.enumValues);
export const paymentStatusSchema = z.enum(paymentStatusEnum.enumValues);
export const paymentTypeSchema = z.enum(paymentTypeEnum.enumValues);

export const paymentIdParamsSchema = z
	.object({
		id: z.uuid("Invalid payment ID"),
	})
	.strict();

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

const careerTrackSlugSchema = z
	.string()
	.trim()
	.toLowerCase()
	.min(2, "careerTrackSlug must be at least 2 characters")
	.max(120, "careerTrackSlug cannot exceed 120 characters")
	.regex(
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		"careerTrackSlug must be lowercase kebab-case",
	);

export const getPassPlansQuerySchema = z
	.object({
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		careerTrackSlug: careerTrackSlugSchema.optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.careerTrackId && data.careerTrackSlug) {
			ctx.addIssue({
				code: "custom",
				path: ["careerTrackId"],
				message: "Provide either careerTrackId or careerTrackSlug, not both",
			});
		}
	});

export const initiatePassCheckoutSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollmentId"),
		provider: paymentProviderSchema.default("sslcommerz"),
		acknowledgedTerms: z.literal(true, {
			message:
				"You must acknowledge the 3-Month Pass service conditions and refund policy before checkout.",
		}),
		idempotencyKey: z
			.string()
			.trim()
			.min(8, "idempotencyKey must be at least 8 characters")
			.max(160, "idempotencyKey cannot exceed 160 characters")
			.optional(),
		restrictChannel: z.boolean().optional(),
		customerPhone: z
			.string()
			.trim()
			.min(6, "customerPhone must be at least 6 characters")
			.max(32, "customerPhone cannot exceed 32 characters")
			.optional(),
	})
	.strict();

export const verifyPaymentSchema = z
	.object({
		providerRef: z.string().trim().min(1).max(160).optional(),
		valId: z.string().trim().min(1).max(120).optional(),
		sandboxToken: z.string().trim().min(1).max(256).optional(),
		outcome: z
			.enum(["completed", "failed", "cancelled", "risk_hold"])
			.optional(),
	})
	.strict();

export const reviewRiskPaymentSchema = z
	.object({
		decision: z.enum(["approve", "reject"]),
		resolutionNote: z
			.string()
			.trim()
			.min(5, "Resolution note must be at least 5 characters")
			.max(1000, "Resolution note cannot exceed 1000 characters"),
	})
	.strict();

export const sslCommerzCallbackQuerySchema = z.looseObject({
	paymentId: z.string().trim().max(120).optional(),
	tranId: z.string().trim().max(120).optional(),
	status: z.string().trim().max(40).optional(),
});

export const sslCommerzWebhookBodySchema = z.looseObject({
	tran_id: z.string().trim().max(120).optional(),
	val_id: z.string().trim().max(160).optional(),
	status: z.string().trim().max(40).optional(),
	verify_sign: z.string().trim().max(256).optional(),
	verify_key: z.string().trim().max(1000).optional(),
	error: z.string().trim().max(500).optional(),
});

export const listMyPaymentsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		enrollmentId: z.uuid("Invalid enrollmentId").optional(),
		status: paymentStatusSchema.optional(),
		paymentType: paymentTypeSchema.optional(),
		provider: paymentProviderSchema.optional(),
	})
	.strict();

export const listAdminPaymentsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		userId: z.uuid("Invalid userId").optional(),
		enrollmentId: z.uuid("Invalid enrollmentId").optional(),
		status: paymentStatusSchema.optional(),
		paymentType: paymentTypeSchema.optional(),
		provider: paymentProviderSchema.optional(),
		search: z.string().trim().min(1).max(120).optional(),
	})
	.strict();

export const requestRefundSchema = z
	.object({
		reason: z
			.string()
			.trim()
			.min(10, "Please provide a clear refund reason (at least 10 characters)")
			.max(1000, "Refund reason cannot exceed 1000 characters"),
		serviceFailureClaim: z.boolean().default(false),
	})
	.strict();

export const processRefundSchema = z
	.object({
		decision: z.enum(["approve", "reject"]),
		resolutionNote: z
			.string()
			.trim()
			.min(5, "Resolution note must be at least 5 characters")
			.max(1000, "Resolution note cannot exceed 1000 characters"),
		overrideCutoffForServiceFailure: z.boolean().default(false),
		refundAmountPoisha: z.number().int().positive().optional(),
		revokePassAccess: z.boolean().default(true),
	})
	.strict();

export const extendSubscriptionSchema = z
	.object({
		extensionDays: z
			.number()
			.int()
			.min(1, "extensionDays must be at least 1")
			.max(180, "extensionDays cannot exceed 180"),
		reasonCategory: z.enum([
			"service_failure",
			"approved_extension",
			"technical_disruption",
			"goodwill",
		]),
		reason: z
			.string()
			.trim()
			.min(10, "Extension reason must be at least 10 characters")
			.max(1000, "Extension reason cannot exceed 1000 characters"),
		reviewRequestId: z.uuid("Invalid reviewRequestId").optional(),
	})
	.strict();

export type GetPassPlansQuery = z.infer<typeof getPassPlansQuerySchema>;
export type InitiatePassCheckoutInput = z.infer<
	typeof initiatePassCheckoutSchema
>;
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
export type ReviewRiskPaymentInput = z.infer<typeof reviewRiskPaymentSchema>;
export type ListMyPaymentsQuery = z.infer<typeof listMyPaymentsQuerySchema>;
export type ListAdminPaymentsQuery = z.infer<
	typeof listAdminPaymentsQuerySchema
>;
export type RequestRefundInput = z.infer<typeof requestRefundSchema>;
export type ProcessRefundInput = z.infer<typeof processRefundSchema>;
export type ExtendSubscriptionInput = z.infer<typeof extendSubscriptionSchema>;
