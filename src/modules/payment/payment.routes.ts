import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { optionalAuth, requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { paymentController } from "./payment.controller.js";
import {
	enrollmentIdParamsSchema,
	extendSubscriptionSchema,
	getPassPlansQuerySchema,
	initiatePassCheckoutSchema,
	listAdminPaymentsQuerySchema,
	listMyPaymentsQuerySchema,
	paymentIdParamsSchema,
	processRefundSchema,
	requestRefundSchema,
	reviewRiskPaymentSchema,
	sslCommerzCallbackQuerySchema,
	sslCommerzWebhookBodySchema,
	verifyPaymentSchema,
} from "./payment.validation.js";

const router = Router();

const paymentMutationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 30,
	message: "Too many payment requests. Please wait before trying again.",
});

const sslCommerzWebhookLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 120,
	message:
		"Too many payment callback requests. Please wait before trying again.",
});

// Public / pre-purchase 3-Month Pass pricing & service/refund policy disclosures (Doc §5.1)
router.get(
	"/plans",
	optionalAuth(),
	validateRequest({ query: getPassPlansQuerySchema }),
	paymentController.getPassPlans,
);

// Initiate one-time 3-Month Pass checkout (SSLCommerz v4 for bkash/nagad/card, or sandbox)
router.post(
	"/checkout",
	requireAuth("learner"),
	paymentMutationLimiter,
	validateRequest({ body: initiatePassCheckoutSchema }),
	paymentController.initiatePassCheckout,
);

// Learner's own payment history (strictly isolated to req.user.id)
router.get(
	"/me",
	requireAuth("learner"),
	validateRequest({ query: listMyPaymentsQuerySchema }),
	paymentController.listMyPayments,
);

// SSLCommerz browser redirect callback (success / fail / cancel) & server-to-server IPN
router.post(
	"/sslcommerz/callback",
	sslCommerzWebhookLimiter,
	validateRequest({
		query: sslCommerzCallbackQuerySchema,
		body: sslCommerzWebhookBodySchema,
	}),
	paymentController.handleSslCommerzCallback,
);
router.get(
	"/sslcommerz/callback",
	sslCommerzWebhookLimiter,
	validateRequest({ query: sslCommerzCallbackQuerySchema }),
	paymentController.handleSslCommerzCallback,
);
router.post(
	"/sslcommerz/ipn",
	sslCommerzWebhookLimiter,
	validateRequest({ body: sslCommerzWebhookBodySchema }),
	paymentController.handleSslCommerzIpn,
);

// Enrollment subscription status, refund eligibility & Doc §7.17 score-preservation view
router.get(
	"/enrollments/:enrollmentId/subscription",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	paymentController.getEnrollmentSubscriptionStatus,
);

// Platform Admin audit-logged subscription extension (Doc §5.1, §4.13)
router.post(
	"/enrollments/:enrollmentId/extend",
	requireAuth("platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: extendSubscriptionSchema,
	}),
	paymentController.extendSubscription,
);

// Platform Admin pass expiry sync (enforces Doc §7.17 score preservation)
router.post(
	"/enrollments/:enrollmentId/sync-expiry",
	requireAuth("platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	paymentController.syncEnrollmentExpiry,
);

// Platform Admin scheduled-operations triggers (mounted before /:id)
router.post(
	"/admin/sync-expired-passes",
	requireAuth("platform_admin"),
	paymentController.syncAllExpiredPassesAdmin,
);

router.post(
	"/admin/reconcile-pending",
	requireAuth("platform_admin"),
	paymentController.reconcilePendingPaymentsAdmin,
);

// Platform Admin payments directory
router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listAdminPaymentsQuerySchema }),
	paymentController.listPaymentsAdmin,
);

// Single payment detail (own payment for learner, any payment for Platform Admin)
router.get(
	"/:id",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: paymentIdParamsSchema }),
	paymentController.getPaymentById,
);

// Verify & settle a payment (reconciles SSLCommerz server-to-server, or settles sandbox payment)
router.post(
	"/:id/verify",
	requireAuth("learner", "platform_admin"),
	paymentMutationLimiter,
	validateRequest({
		params: paymentIdParamsSchema,
		body: verifyPaymentSchema,
	}),
	paymentController.verifyPayment,
);

// Platform Admin manual risk review decision for risk_level >= 1 held payments
router.post(
	"/:id/risk-review",
	requireAuth("platform_admin"),
	validateRequest({
		params: paymentIdParamsSchema,
		body: reviewRiskPaymentSchema,
	}),
	paymentController.reviewRiskPayment,
);

// Learner refund request (enforces Doc §5.1 completed professional Mock Interview cutoff)
router.post(
	"/:id/refund-request",
	requireAuth("learner"),
	paymentMutationLimiter,
	validateRequest({
		params: paymentIdParamsSchema,
		body: requestRefundSchema,
	}),
	paymentController.requestRefund,
);

// Platform Admin refund approval / rejection & gateway refund execution
router.post(
	"/:id/refund",
	requireAuth("platform_admin"),
	validateRequest({
		params: paymentIdParamsSchema,
		body: processRefundSchema,
	}),
	paymentController.processRefund,
);

export const paymentRoutes = router;
