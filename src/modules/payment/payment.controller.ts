import type { Request, Response } from "express";
import { getEnvConfig } from "../../config/index.js";
import {
	triggerPendingPaymentReconciliation,
	triggerSubscriptionExpirySync,
} from "../../jobs/index.js";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { paymentService } from "./payment.service.js";
import type {
	ExtendSubscriptionInput,
	GetPassPlansQuery,
	InitiatePassCheckoutInput,
	ListAdminPaymentsQuery,
	ListMyPaymentsQuery,
	ProcessRefundInput,
	RequestRefundInput,
	ReviewRiskPaymentInput,
	VerifyPaymentInput,
} from "./payment.validation.js";

function readSingleQueryString(value: unknown): string | undefined {
	if (typeof value === "string") {
		return value;
	}
	if (Array.isArray(value) && typeof value[0] === "string") {
		return value[0];
	}
	return undefined;
}

async function getPassPlans(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as GetPassPlansQuery;
	const plan = await paymentService.getPassPlans(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Active 3-Month Pass plan and terms fetched successfully.",
		data: plan,
	});
}

async function initiatePassCheckout(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const result = await paymentService.initiatePassCheckout(
		req.user.id,
		req.body as InitiatePassCheckoutInput,
	);

	sendResponse(res, {
		statusCode: result.checkout.reusedExistingPending ? 200 : 201,
		message: result.checkout.reusedExistingPending
			? "Existing pending 3-Month Pass checkout returned."
			: "3-Month Pass checkout initiated. Redirect the learner to checkout.gatewayUrl.",
		data: result,
	});
}

async function verifyPayment(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const paymentId = req.params.id as string;
	const result = await paymentService.verifyAndSettlePayment(
		paymentId,
		req.user.id,
		req.user.role,
		req.body as VerifyPaymentInput,
	);

	let message = "Payment verification completed.";
	if (result.alreadySettled) {
		message = "Payment was already settled and 3-Month Pass is active.";
	} else if (result.outcome === "completed" && result.passActivated) {
		message = result.batchPlacement?.autoCreatedBatch
			? "Payment verified, 3-Month Pass activated, and learner auto-placed into a newly created Batch."
			: "Payment verified, 3-Month Pass activated, and learner placed into an open Batch.";
	} else if (result.outcome === "under_review") {
		message =
			"Payment is held for manual risk review by Pathvani before pass activation.";
	} else if (result.outcome === "pending") {
		message = "Payment is still pending confirmation at the payment gateway.";
	} else if (result.outcome === "cancelled") {
		message = "Payment checkout was cancelled.";
	} else if (result.outcome === "failed") {
		message = "Payment verification failed.";
	}

	sendResponse(res, {
		statusCode: 200,
		message,
		data: result,
	});
}

async function reviewRiskPayment(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const paymentId = req.params.id as string;
	const result = await paymentService.reviewRiskHeldPayment(
		paymentId,
		req.user.id,
		req.body as ReviewRiskPaymentInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			result.decision === "approved"
				? "Risk-held payment approved, 3-Month Pass activated, and learner placed into an open Batch."
				: "Risk-held payment rejected and marked failed.",
		data: result,
	});
}

async function handleSslCommerzCallback(
	req: Request,
	res: Response,
): Promise<void> {
	const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
	const paymentId = readSingleQueryString(req.query.paymentId);
	const tranId = readSingleQueryString(req.query.tranId);
	const status = readSingleQueryString(req.query.status);
	const body =
		req.body && typeof req.body === "object"
			? (req.body as Record<string, unknown>)
			: {};

	try {
		const result = await paymentService.handleSslCommerzCallback({
			paymentId,
			tranId,
			status,
			body,
		});

		const redirectParams = new URLSearchParams({
			paymentId: result.paymentId,
			...(result.tranId ? { tranId: result.tranId } : {}),
			callbackStatus: result.redirectStatus,
			...(result.enrollmentId ? { enrollmentId: result.enrollmentId } : {}),
		});

		res.redirect(
			`${frontendBase}/learner/subscription?${redirectParams.toString()}`,
		);
	} catch (err) {
		console.error(
			"[SSLCommerz Callback] Failed to process callback:",
			err instanceof Error ? err.message : "Unknown error",
		);
		const fallbackParams = new URLSearchParams({
			...(paymentId ? { paymentId } : {}),
			...(tranId ? { tranId } : {}),
			callbackStatus: "error",
		});
		res.redirect(
			`${frontendBase}/learner/subscription?${fallbackParams.toString()}`,
		);
	}
}

async function handleSslCommerzIpn(req: Request, res: Response): Promise<void> {
	const body =
		req.body && typeof req.body === "object"
			? (req.body as Record<string, unknown>)
			: {};

	const result = await paymentService.handleSslCommerzIpn(body);

	sendResponse(res, {
		statusCode: 200,
		message: "SSLCommerz IPN processed.",
		data: result,
	});
}

async function getEnrollmentSubscriptionStatus(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const status = await paymentService.getEnrollmentSubscriptionStatus(
		req.enrollment,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Enrollment subscription status fetched successfully.",
		data: status,
	});
}

async function listMyPayments(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const query = res.locals.validatedQuery as ListMyPaymentsQuery;
	const result = await paymentService.listMyPayments(req.user.id, query);

	sendResponse(res, {
		statusCode: 200,
		message: "Payment history fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function listPaymentsAdmin(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListAdminPaymentsQuery;
	const result = await paymentService.listPaymentsAdmin(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Payments fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function getPaymentById(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const paymentId = req.params.id as string;
	const result = await paymentService.getPaymentById(
		paymentId,
		req.user.id,
		req.user.role,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Payment details fetched successfully.",
		data: result,
	});
}

async function requestRefund(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const paymentId = req.params.id as string;
	const result = await paymentService.requestPassRefund(
		paymentId,
		req.user.id,
		req.body as RequestRefundInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Refund request submitted for Platform Admin review.",
		data: result,
	});
}

async function processRefund(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const paymentId = req.params.id as string;
	const result = await paymentService.processPassRefund(
		paymentId,
		req.user.id,
		req.body as ProcessRefundInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			result.decision === "approved"
				? "Refund processed and recorded successfully."
				: "Refund request rejected successfully.",
		data: result,
	});
}

async function extendSubscription(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const enrollmentId = req.params.enrollmentId as string;
	const result = await paymentService.extendEnrollmentSubscription(
		enrollmentId,
		req.user.id,
		req.body as ExtendSubscriptionInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "3-Month Pass subscription extended successfully.",
		data: result,
	});
}

async function syncEnrollmentExpiry(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const enrollmentId = req.params.enrollmentId as string;
	const result = await paymentService.syncEnrollmentPassExpiry(
		enrollmentId,
		req.user.id,
	);

	sendResponse(res, {
		statusCode: 200,
		message: result.transitionedToExpired
			? "Elapsed 3-Month Pass marked expired with scores and achievements preserved."
			: "Enrollment pass expiry state is already up to date.",
		data: result,
	});
}

async function syncAllExpiredPassesAdmin(
	_req: Request,
	res: Response,
): Promise<void> {
	const result = await triggerSubscriptionExpirySync();

	sendResponse(res, {
		statusCode: 200,
		message: "Batch subscription expiry sync executed successfully.",
		data: result,
	});
}

async function reconcilePendingPaymentsAdmin(
	_req: Request,
	res: Response,
): Promise<void> {
	const result = await triggerPendingPaymentReconciliation();

	sendResponse(res, {
		statusCode: 200,
		message: "Pending payment reconciliation executed successfully.",
		data: result,
	});
}

export const paymentController = {
	getPassPlans,
	initiatePassCheckout,
	verifyPayment,
	reviewRiskPayment,
	handleSslCommerzCallback,
	handleSslCommerzIpn,
	getEnrollmentSubscriptionStatus,
	listMyPayments,
	listPaymentsAdmin,
	getPaymentById,
	requestRefund,
	processRefund,
	extendSubscription,
	syncEnrollmentExpiry,
	syncAllExpiredPassesAdmin,
	reconcilePendingPaymentsAdmin,
};
