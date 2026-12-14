import crypto from "node:crypto";
import {
	and,
	count,
	desc,
	eq,
	gt,
	gte,
	ilike,
	inArray,
	lte,
	or,
	type SQL,
} from "drizzle-orm";
import { z } from "zod";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import { reviewRequests } from "../../db/schema/governance.js";
import { mockInterviews } from "../../db/schema/interview.js";
import { readinessPassports } from "../../db/schema/passport.js";
import { type Payment, payments } from "../../db/schema/payment.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type { UserRole } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import { placeEnrollmentInOpenBatch } from "../batch/batch.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import type {
	CheckoutInitiationResult,
	EnrollmentBatchSummary,
	EnrollmentSubscriptionStatus,
	PassExtensionResult,
	PassPaymentMetadata,
	PassPlanDisclosure,
	PassPlanSnapshot,
	PaymentGatewayDriver,
	PaymentSettlementResult,
	RefundEligibilityEvaluation,
	RefundRequestMetadata,
	SanitizedPaymentRecord,
	ThreeMonthPassPlanConfig,
	VerifyGatewayPaymentResult,
} from "./payment.types.js";
import type {
	ExtendSubscriptionInput,
	GetPassPlansQuery,
	InitiatePassCheckoutInput,
	ListAdminPaymentsQuery,
	ListMyPaymentsQuery,
	ProcessRefundInput,
	RequestRefundInput,
	VerifyPaymentInput,
} from "./payment.validation.js";
import {
	getPaymentGatewayStatus,
	resolvePaymentProvider,
	SUPPORTED_PAYMENT_PROVIDERS,
	verifySslCommerzIpnSignature,
} from "./providers/index.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_REUSE_WINDOW_MS = 30 * 60 * 1000;
const uuidSchema = z.uuid();

interface PgErrorShape {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function getPgUniqueViolation(err: unknown): {
	isUnique: boolean;
	constraint?: string;
} {
	if (typeof err !== "object" || err === null) {
		return { isUnique: false };
	}
	const pgErr = err as PgErrorShape;
	const code = pgErr.code ?? pgErr.cause?.code;
	const constraint = pgErr.constraint ?? pgErr.cause?.constraint;
	return { isUnique: code === "23505", constraint };
}

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

function formatBdtFromPoisha(amountPoisha: number): string {
	return (amountPoisha / 100).toFixed(2);
}

/**
 * Generates a unique transaction reference <= 24 chars (SSLCommerz `tran_id` max length is 30).
 */
function generateProviderRef(prefix = "PVN"): string {
	const ts = Date.now().toString(36).toUpperCase();
	const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
	return `${prefix}-${ts}-${rand}`;
}

function readPaymentMetadata(payment: Payment): PassPaymentMetadata {
	if (
		payment.metadata &&
		typeof payment.metadata === "object" &&
		!Array.isArray(payment.metadata)
	) {
		return payment.metadata as PassPaymentMetadata;
	}
	return {};
}

function buildServiceConditions(plan: ThreeMonthPassPlanConfig): string[] {
	return [
		`One-time payment of ${formatBdtFromPoisha(plan.pricePoisha)} ${plan.currency} for ${plan.durationDays} days of full Career Track preparation access.`,
		"No automatic renewal or recurring monthly debit. A new pass is required to resume paid preparation after expiry.",
		"Successful payment automatically places you into an eligible open Batch for your selected Career Track.",
		`Includes up to ${plan.maxProInterviewsTotal} professional Mock Interviews (${plan.maxProInterviewsPerWeek} per eligible week, ${plan.interviewDurationMinutes} minutes each). Unused weeks do not carry forward.`,
		"Purchasing a pass does not automatically unlock professional Mock Interviews; you must meet the Pre-Mentor Readiness Score and Chapter Checkpoint eligibility rules.",
		"When a pass expires, your score history, achievements, valid Readiness Passports, and eligible Verified Jobs access remain preserved, and score freshness decay is suspended.",
	];
}

function buildRefundPolicyDisclosure(plan: ThreeMonthPassPlanConfig): string {
	return `Refund requests are eligible before completing ${plan.refundCutoffCompletedProInterviews} professional Mock Interviews under the active 3-Month Pass. Once ${plan.refundCutoffCompletedProInterviews} or more professional Mock Interviews are completed, standard refunds are unavailable except in verified Pathvani service-delivery failure cases (eligible for refund or subscription extension upon Platform Admin review).`;
}

function sanitizePayment(
	payment: Payment,
	extras?: {
		careerTrack?: { id: string; name: string; slug: string } | null;
		learner?: { id: string; fullName: string; email: string | null } | null;
	},
): SanitizedPaymentRecord {
	const metadata = readPaymentMetadata(payment);
	const record: SanitizedPaymentRecord = {
		id: payment.id,
		userId: payment.userId,
		enrollmentId: payment.enrollmentId,
		recruiterCompanyId: payment.recruiterCompanyId,
		paymentType: payment.paymentType,
		provider: payment.provider,
		providerRef: payment.providerRef,
		amountPoisha: payment.amountPoisha,
		amountBdt: formatBdtFromPoisha(payment.amountPoisha),
		currency: payment.currency,
		status: payment.status,
		settledAt: payment.settledAt,
		createdAt: payment.createdAt,
		updatedAt: payment.updatedAt,
		gatewayDriver: metadata.gatewayDriver ?? null,
		gatewayUrl:
			payment.status === "pending" ? (metadata.gatewayUrl ?? null) : null,
		planSnapshot: metadata.planSnapshot ?? null,
		batchPlacement: metadata.batchPlacement ?? null,
		refundRequest: metadata.refundRequest ?? null,
		refundPaymentId: metadata.refundPaymentId ?? null,
		originalPaymentId: metadata.originalPaymentId ?? null,
		failureReason: metadata.failureReason ?? null,
	};

	if (extras?.careerTrack !== undefined) {
		record.careerTrack = extras.careerTrack;
	}
	if (extras?.learner !== undefined) {
		record.learner = extras.learner;
	}

	return record;
}

async function resolveSubscriptionPlan(careerTrackId?: string | null) {
	const config = await getActiveConfiguration(
		"subscription_plans",
		careerTrackId,
	);
	return {
		configId: config.id,
		configVersion: config.version,
		careerTrackId: config.careerTrackId,
		plan: config.payload.threeMonthPass,
	};
}

async function countCompletedProInterviewsInWindow(
	dbOrTx: DbOrTx,
	enrollmentId: string,
	windowStart: Date | null,
): Promise<number> {
	const conditions: SQL[] = [
		eq(mockInterviews.candidateEnrollmentId, enrollmentId),
		eq(mockInterviews.interviewType, "professional"),
		eq(mockInterviews.status, "completed"),
	];

	if (windowStart) {
		conditions.push(gte(mockInterviews.scheduledStartAt, windowStart));
	}

	const rows = await dbOrTx
		.select({ total: count() })
		.from(mockInterviews)
		.where(and(...conditions));

	return rows[0]?.total ?? 0;
}

async function evaluateRefundEligibility(
	dbOrTx: DbOrTx,
	payment: Payment | null,
	enrollment: Enrollment | null,
	fallbackCutoff: number,
): Promise<RefundEligibilityEvaluation> {
	if (!payment) {
		return {
			paymentId: null,
			eligible: false,
			canRequestServiceFailureReview: false,
			completedProInterviewsInPass: 0,
			refundCutoffCompletedProInterviews: fallbackCutoff,
			reason: "No completed 3-Month Pass purchase found for this enrollment.",
			existingRefundRequestStatus: null,
		};
	}

	const metadata = readPaymentMetadata(payment);
	const cutoff =
		metadata.planSnapshot?.refundCutoffCompletedProInterviews ?? fallbackCutoff;
	const existingStatus = metadata.refundRequest?.status ?? null;
	const windowStart =
		payment.settledAt ?? enrollment?.passStartedAt ?? payment.createdAt;
	const completedCount = enrollment
		? await countCompletedProInterviewsInWindow(
				dbOrTx,
				enrollment.id,
				windowStart,
			)
		: 0;

	if (payment.paymentType !== "pass_purchase") {
		return {
			paymentId: payment.id,
			eligible: false,
			canRequestServiceFailureReview: false,
			completedProInterviewsInPass: completedCount,
			refundCutoffCompletedProInterviews: cutoff,
			reason: "Only 3-Month Pass purchases are eligible for pass refunds.",
			existingRefundRequestStatus: existingStatus,
		};
	}

	if (payment.status === "refunded") {
		return {
			paymentId: payment.id,
			eligible: false,
			canRequestServiceFailureReview: false,
			completedProInterviewsInPass: completedCount,
			refundCutoffCompletedProInterviews: cutoff,
			reason: "This payment has already been refunded.",
			existingRefundRequestStatus: existingStatus,
		};
	}

	if (payment.status !== "completed") {
		return {
			paymentId: payment.id,
			eligible: false,
			canRequestServiceFailureReview: false,
			completedProInterviewsInPass: completedCount,
			refundCutoffCompletedProInterviews: cutoff,
			reason: "Only settled (completed) payments can be refunded.",
			existingRefundRequestStatus: existingStatus,
		};
	}

	if (existingStatus === "pending") {
		return {
			paymentId: payment.id,
			eligible: false,
			canRequestServiceFailureReview: false,
			completedProInterviewsInPass: completedCount,
			refundCutoffCompletedProInterviews: cutoff,
			reason: "A refund request for this payment is already pending review.",
			existingRefundRequestStatus: existingStatus,
		};
	}

	if (completedCount >= cutoff) {
		return {
			paymentId: payment.id,
			eligible: false,
			canRequestServiceFailureReview: true,
			completedProInterviewsInPass: completedCount,
			refundCutoffCompletedProInterviews: cutoff,
			reason: `Standard refund cutoff reached (${completedCount}/${cutoff} professional Mock Interviews completed). Only verified Pathvani service-failure claims may be submitted for Admin review.`,
			existingRefundRequestStatus: existingStatus,
		};
	}

	return {
		paymentId: payment.id,
		eligible: true,
		canRequestServiceFailureReview: true,
		completedProInterviewsInPass: completedCount,
		refundCutoffCompletedProInterviews: cutoff,
		reason: `Eligible under standard refund policy (${completedCount}/${cutoff} professional Mock Interviews completed).`,
		existingRefundRequestStatus: existingStatus,
	};
}

async function enrichPayments(
	rows: Payment[],
	includeLearner: boolean,
): Promise<SanitizedPaymentRecord[]> {
	if (rows.length === 0) {
		return [];
	}

	const db = getDb();
	const enrollmentIds = Array.from(
		new Set(
			rows
				.map((row) => row.enrollmentId)
				.filter((id): id is string => id !== null),
		),
	);
	const userIds = includeLearner
		? Array.from(new Set(rows.map((row) => row.userId)))
		: [];

	const [enrollmentTrackRows, learnerRows] = await Promise.all([
		enrollmentIds.length > 0
			? db
					.select({
						enrollmentId: enrollments.id,
						trackId: careerTracks.id,
						trackName: careerTracks.name,
						trackSlug: careerTracks.slug,
					})
					.from(enrollments)
					.innerJoin(
						careerTracks,
						eq(enrollments.careerTrackId, careerTracks.id),
					)
					.where(inArray(enrollments.id, enrollmentIds))
			: Promise.resolve([]),
		userIds.length > 0
			? db
					.select({
						id: users.id,
						fullName: users.fullName,
						email: users.email,
					})
					.from(users)
					.where(inArray(users.id, userIds))
			: Promise.resolve([]),
	]);

	const trackByEnrollmentId = new Map<
		string,
		{ id: string; name: string; slug: string }
	>(
		enrollmentTrackRows.map((row) => [
			row.enrollmentId,
			{ id: row.trackId, name: row.trackName, slug: row.trackSlug },
		]),
	);
	const learnerById = new Map<
		string,
		{ id: string; fullName: string; email: string | null }
	>(learnerRows.map((learner) => [learner.id, learner]));

	return rows.map((row) =>
		sanitizePayment(row, {
			careerTrack: row.enrollmentId
				? (trackByEnrollmentId.get(row.enrollmentId) ?? null)
				: null,
			...(includeLearner
				? { learner: learnerById.get(row.userId) ?? null }
				: {}),
		}),
	);
}

export async function getPassPlans(
	query: GetPassPlansQuery,
): Promise<PassPlanDisclosure> {
	const db = getDb();
	if (query.careerTrackId) {
		const trackRows = await db
			.select({ id: careerTracks.id })
			.from(careerTracks)
			.where(eq(careerTracks.id, query.careerTrackId))
			.limit(1);

		if (!trackRows[0]) {
			throw new AppError(
				404,
				"CAREER_TRACK_NOT_FOUND",
				"Career Track not found.",
			);
		}
	}

	const { configId, configVersion, careerTrackId, plan } =
		await resolveSubscriptionPlan(query.careerTrackId);

	return {
		configId,
		configVersion,
		careerTrackId,
		planName: "3-Month Pass",
		durationDays: plan.durationDays,
		pricePoisha: plan.pricePoisha,
		priceBdt: formatBdtFromPoisha(plan.pricePoisha),
		currency: plan.currency,
		autoRenewal: false,
		maxProInterviewsTotal: plan.maxProInterviewsTotal,
		maxProInterviewsPerWeek: plan.maxProInterviewsPerWeek,
		interviewDurationMinutes: plan.interviewDurationMinutes,
		refundCutoffCompletedProInterviews: plan.refundCutoffCompletedProInterviews,
		supportedProviders: SUPPORTED_PAYMENT_PROVIDERS,
		gateway: getPaymentGatewayStatus(),
		serviceConditions: buildServiceConditions(plan),
		refundPolicyDisclosure: buildRefundPolicyDisclosure(plan),
	};
}

export async function initiatePassCheckout(
	userId: string,
	input: InitiatePassCheckoutInput,
): Promise<CheckoutInitiationResult> {
	const db = getDb();
	const now = new Date();

	const [enrollmentRows, userRows] = await Promise.all([
		db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, input.enrollmentId))
			.limit(1),
		db
			.select({
				id: users.id,
				fullName: users.fullName,
				email: users.email,
				phone: users.phone,
			})
			.from(users)
			.where(eq(users.id, userId))
			.limit(1),
	]);

	const enrollment = enrollmentRows[0];
	if (!enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	if (enrollment.userId !== userId) {
		throw new AppError(
			403,
			"ENROLLMENT_ACCESS_DENIED",
			"You do not have permission to purchase a pass for this enrollment.",
		);
	}

	const learner = userRows[0];
	if (!learner) {
		throw new AppError(404, "USER_NOT_FOUND", "Learner account not found.");
	}

	if (hasActivePaidPass(enrollment, now)) {
		throw new AppError(
			409,
			"ACTIVE_PASS_ALREADY_EXISTS",
			"This enrollment already has an active 3-Month Pass. Passes do not auto-renew; purchase a new pass after expiry.",
		);
	}

	const trackRows = await db
		.select({
			id: careerTracks.id,
			name: careerTracks.name,
			slug: careerTracks.slug,
			isActive: careerTracks.isActive,
		})
		.from(careerTracks)
		.where(eq(careerTracks.id, enrollment.careerTrackId))
		.limit(1);

	const careerTrack = trackRows[0];
	if (!careerTrack) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career Track not found.",
		);
	}
	if (!careerTrack.isActive) {
		throw new AppError(
			409,
			"CAREER_TRACK_INACTIVE",
			"Cannot purchase a 3-Month Pass for an inactive Career Track.",
		);
	}

	const { configId, configVersion, plan } = await resolveSubscriptionPlan(
		enrollment.careerTrackId,
	);

	// Idempotent checkout reuse when client provides the same idempotencyKey within the reuse window
	if (input.idempotencyKey) {
		const pendingRows = await db
			.select()
			.from(payments)
			.where(
				and(
					eq(payments.userId, userId),
					eq(payments.enrollmentId, enrollment.id),
					eq(payments.paymentType, "pass_purchase"),
					eq(payments.status, "pending"),
				),
			)
			.orderBy(desc(payments.createdAt))
			.limit(10);

		const existingPending = pendingRows.find((row) => {
			const meta = readPaymentMetadata(row);
			return (
				meta.idempotencyKey === input.idempotencyKey &&
				row.provider === input.provider &&
				typeof meta.gatewayUrl === "string" &&
				now.getTime() - row.createdAt.getTime() <= IDEMPOTENCY_REUSE_WINDOW_MS
			);
		});

		if (existingPending) {
			const meta = readPaymentMetadata(existingPending);
			const reusedDriver: PaymentGatewayDriver =
				meta.gatewayDriver ??
				(existingPending.provider === "manual_sandbox"
					? "sandbox"
					: "sslcommerz");
			const reusedSnapshot = meta.planSnapshot;
			return {
				payment: sanitizePayment(existingPending, {
					careerTrack: {
						id: careerTrack.id,
						name: careerTrack.name,
						slug: careerTrack.slug,
					},
				}),
				checkout: {
					gatewayDriver: reusedDriver,
					environment:
						reusedDriver === "sslcommerz" && getEnvConfig().SSL_COMMERZ_IS_LIVE
							? "live"
							: "sandbox",
					gatewayUrl: meta.gatewayUrl ?? "",
					providerRef: existingPending.providerRef,
					amountPoisha: existingPending.amountPoisha,
					amountBdt: formatBdtFromPoisha(existingPending.amountPoisha),
					currency: "BDT",
					reusedExistingPending: true,
				},
				planTerms: {
					configId: reusedSnapshot?.configId ?? configId,
					configVersion: reusedSnapshot?.configVersion ?? configVersion,
					durationDays: reusedSnapshot?.durationDays ?? plan.durationDays,
					autoRenewal: false,
					refundCutoffCompletedProInterviews:
						reusedSnapshot?.refundCutoffCompletedProInterviews ??
						plan.refundCutoffCompletedProInterviews,
					refundPolicyDisclosure: buildRefundPolicyDisclosure(plan),
				},
			};
		}
	}

	const adapter = resolvePaymentProvider(input.provider);
	const planSnapshot: PassPlanSnapshot = {
		configId,
		configVersion,
		durationDays: plan.durationDays,
		pricePoisha: plan.pricePoisha,
		currency: plan.currency,
		maxProInterviewsTotal: plan.maxProInterviewsTotal,
		maxProInterviewsPerWeek: plan.maxProInterviewsPerWeek,
		interviewDurationMinutes: plan.interviewDurationMinutes,
		refundCutoffCompletedProInterviews: plan.refundCutoffCompletedProInterviews,
		autoRenewal: false,
	};

	const providerRef = generateProviderRef("PVN");
	const initialMetadata: PassPaymentMetadata = {
		gatewayDriver: adapter.gatewayDriver,
		requestedProvider: input.provider,
		planSnapshot,
		acknowledgedTermsAt: now.toISOString(),
		...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
	};

	let createdPayment: Payment;
	try {
		const inserted = await db
			.insert(payments)
			.values({
				userId,
				enrollmentId: enrollment.id,
				paymentType: "pass_purchase",
				provider: input.provider,
				providerRef,
				amountPoisha: plan.pricePoisha,
				currency: plan.currency,
				status: "pending",
				metadata: initialMetadata,
			})
			.returning();

		const row = inserted[0];
		if (!row) {
			throw new AppError(
				500,
				"PAYMENT_CREATE_FAILED",
				"Failed to create payment record.",
			);
		}
		createdPayment = row;
	} catch (error) {
		const unique = getPgUniqueViolation(error);
		if (
			unique.isUnique &&
			unique.constraint === "payments_provider_ref_unique"
		) {
			throw new AppError(
				409,
				"PAYMENT_REF_CONFLICT",
				"Payment reference collision occurred. Please retry checkout.",
			);
		}
		throw error;
	}

	try {
		const gatewayResult = await adapter.initiateCheckout({
			paymentId: createdPayment.id,
			enrollmentId: enrollment.id,
			userId,
			careerTrackName: careerTrack.name,
			provider: input.provider,
			providerRef: createdPayment.providerRef,
			amountPoisha: createdPayment.amountPoisha,
			currency: plan.currency,
			customerName: learner.fullName,
			customerEmail: learner.email ?? "learner@pathvani.local",
			customerPhone: input.customerPhone ?? learner.phone ?? "01700000000",
			restrictChannel: input.restrictChannel,
		});

		const updatedMetadata: PassPaymentMetadata = {
			...initialMetadata,
			gatewayDriver: gatewayResult.gatewayDriver,
			gatewaySessionKey: gatewayResult.sessionKey ?? undefined,
			gatewayUrl: gatewayResult.gatewayUrl,
			initiatedAt: new Date().toISOString(),
			...(gatewayResult.sandboxTokenHash
				? { sandboxTokenHash: gatewayResult.sandboxTokenHash }
				: {}),
		};

		const updatedRows = await db
			.update(payments)
			.set({ metadata: updatedMetadata })
			.where(eq(payments.id, createdPayment.id))
			.returning();

		const finalPayment = updatedRows[0] ?? createdPayment;

		await recordAuditLog({
			category: "admin_action",
			actorUserId: userId,
			targetType: "payment",
			targetId: finalPayment.id,
			action: "payment.checkout_initiated",
			metadata: {
				enrollmentId: enrollment.id,
				careerTrackId: careerTrack.id,
				provider: finalPayment.provider,
				gatewayDriver: gatewayResult.gatewayDriver,
				environment: gatewayResult.environment,
				providerRef: finalPayment.providerRef,
				amountPoisha: finalPayment.amountPoisha,
				currency: finalPayment.currency,
				configId,
				configVersion,
			},
		});

		return {
			payment: sanitizePayment(finalPayment, {
				careerTrack: {
					id: careerTrack.id,
					name: careerTrack.name,
					slug: careerTrack.slug,
				},
			}),
			checkout: {
				gatewayDriver: gatewayResult.gatewayDriver,
				environment: gatewayResult.environment,
				gatewayUrl: gatewayResult.gatewayUrl,
				providerRef: finalPayment.providerRef,
				amountPoisha: finalPayment.amountPoisha,
				amountBdt: formatBdtFromPoisha(finalPayment.amountPoisha),
				currency: plan.currency,
				reusedExistingPending: false,
				...(gatewayResult.sandboxVerificationToken
					? { sandboxVerificationToken: gatewayResult.sandboxVerificationToken }
					: {}),
			},
			planTerms: {
				configId,
				configVersion,
				durationDays: plan.durationDays,
				autoRenewal: false,
				refundCutoffCompletedProInterviews:
					plan.refundCutoffCompletedProInterviews,
				refundPolicyDisclosure: buildRefundPolicyDisclosure(plan),
			},
		};
	} catch (error) {
		const failureReason =
			error instanceof Error
				? error.message
				: "Gateway checkout initialization failed.";
		await db
			.update(payments)
			.set({
				status: "failed",
				metadata: {
					...initialMetadata,
					failureReason,
				},
			})
			.where(eq(payments.id, createdPayment.id));

		await recordAuditLog({
			category: "admin_action",
			actorUserId: userId,
			targetType: "payment",
			targetId: createdPayment.id,
			action: "payment.checkout_init_failed",
			metadata: {
				enrollmentId: enrollment.id,
				provider: input.provider,
				gatewayDriver: adapter.gatewayDriver,
				providerRef: createdPayment.providerRef,
				failureReason,
			},
		});

		throw error;
	}
}

async function buildAlreadySettledResponse(
	tx: DbOrTx,
	payment: Payment,
): Promise<PaymentSettlementResult> {
	let enrollmentSummary: PaymentSettlementResult["enrollment"] = null;
	let batchPlacement: PaymentSettlementResult["batchPlacement"] = null;

	if (payment.enrollmentId) {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, payment.enrollmentId))
			.limit(1);
		const enrollment = enrollmentRows[0];
		if (enrollment) {
			enrollmentSummary = {
				id: enrollment.id,
				accessTier: enrollment.accessTier,
				status: enrollment.status,
				passStartedAt: enrollment.passStartedAt,
				passExpiresAt: enrollment.passExpiresAt,
				batchId: enrollment.batchId,
				mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
				verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
			};

			if (enrollment.batchId) {
				const batchRows = await tx
					.select({
						id: batches.id,
						name: batches.name,
						code: batches.code,
						status: batches.status,
						startDate: batches.startDate,
						endDate: batches.endDate,
					})
					.from(batches)
					.where(eq(batches.id, enrollment.batchId))
					.limit(1);
				const batch = batchRows[0];
				if (batch) {
					const meta = readPaymentMetadata(payment);
					batchPlacement = {
						batch,
						autoCreatedBatch: meta.batchPlacement?.autoCreatedBatch ?? false,
						alreadyPlaced: true,
					};
				}
			}
		}
	}

	return {
		payment: sanitizePayment(payment),
		alreadySettled: true,
		outcome: "completed",
		passActivated: Boolean(enrollmentSummary?.accessTier === "paid_pass"),
		enrollment: enrollmentSummary,
		batchPlacement,
	};
}

async function settlePassPurchaseAtomically(params: {
	paymentId: string;
	verification: VerifyGatewayPaymentResult;
	actorUserId?: string | null;
	ipnSignatureVerified?: boolean | null;
}): Promise<PaymentSettlementResult> {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const paymentRows = await tx
			.select()
			.from(payments)
			.where(eq(payments.id, params.paymentId))
			.for("update")
			.limit(1);

		const payment = paymentRows[0];
		if (!payment) {
			throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
		}

		if (payment.paymentType !== "pass_purchase") {
			throw new AppError(
				409,
				"INVALID_PAYMENT_TYPE",
				"Only 3-Month Pass purchase payments can be settled through this flow.",
			);
		}

		// Idempotent replay protection for duplicate callbacks, IPNs, or manual verifies
		if (payment.status === "completed") {
			return buildAlreadySettledResponse(tx, payment);
		}

		if (payment.status === "refunded") {
			throw new AppError(
				409,
				"PAYMENT_ALREADY_REFUNDED",
				"This payment has already been refunded.",
			);
		}

		const existingMeta = readPaymentMetadata(payment);

		if (params.verification.outcome === "pending") {
			return {
				payment: sanitizePayment(payment),
				alreadySettled: false,
				outcome: "pending",
				passActivated: false,
				enrollment: null,
				batchPlacement: null,
			};
		}

		if (!params.verification.verified) {
			const updatedMeta: PassPaymentMetadata = {
				...existingMeta,
				failureReason:
					params.verification.failureReason ?? "Payment verification failed.",
				cancelledByUser: params.verification.outcome === "cancelled",
				...(params.ipnSignatureVerified !== undefined
					? {
							gatewayProof: {
								...(existingMeta.gatewayProof ?? {}),
								ipnSignatureVerified: params.ipnSignatureVerified,
							},
						}
					: {}),
			};

			const failedRows = await tx
				.update(payments)
				.set({
					status: "failed",
					metadata: updatedMeta,
				})
				.where(eq(payments.id, payment.id))
				.returning();

			const failedPayment = failedRows[0] ?? payment;

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: params.actorUserId ?? payment.userId,
					targetType: "payment",
					targetId: payment.id,
					action:
						params.verification.outcome === "cancelled"
							? "payment.checkout_cancelled"
							: "payment.verification_failed",
					metadata: {
						enrollmentId: payment.enrollmentId,
						provider: payment.provider,
						providerRef: payment.providerRef,
						outcome: params.verification.outcome,
						failureReason: updatedMeta.failureReason,
					},
				},
				tx,
			);

			return {
				payment: sanitizePayment(failedPayment),
				alreadySettled: false,
				outcome: params.verification.outcome,
				passActivated: false,
				enrollment: null,
				batchPlacement: null,
			};
		}

		// Verified payment completion
		const settledVia = params.verification.proof?.settledVia ?? "manual_verify";
		const isExternalGatewayPush =
			settledVia === "sslcommerz_ipn" || settledVia === "sslcommerz_callback";
		if (payment.status === "failed" && !isExternalGatewayPush) {
			throw new AppError(
				409,
				"PAYMENT_ALREADY_FAILED",
				"This payment attempt already failed. Please initiate a new checkout.",
			);
		}

		if (!payment.enrollmentId) {
			throw new AppError(
				409,
				"ENROLLMENT_NOT_LINKED",
				"Payment record is not linked to an enrollment.",
			);
		}

		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, payment.enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		const finalProvider =
			payment.provider === "manual_sandbox"
				? "manual_sandbox"
				: params.verification.resolvedProvider;

		const proofMetadata = {
			...(existingMeta.gatewayProof ?? {}),
			...(params.verification.proof ?? {}),
			...(params.ipnSignatureVerified !== undefined
				? { ipnSignatureVerified: params.ipnSignatureVerified }
				: {}),
		};

		// Guard against concurrent duplicate payment captures for an already-active pass
		if (hasActivePaidPass(enrollment, now)) {
			if (existingMeta.gatewayDriver === "sandbox") {
				throw new AppError(
					409,
					"ACTIVE_PASS_ALREADY_EXISTS",
					"This enrollment already has an active 3-Month Pass.",
				);
			}

			const duplicateRows = await tx
				.update(payments)
				.set({
					status: "completed",
					provider: finalProvider,
					settledAt: now,
					metadata: {
						...existingMeta,
						gatewayProof: proofMetadata,
						duplicateActivePassDetected: true,
						needsManualRefundReview: true,
					},
				})
				.where(eq(payments.id, payment.id))
				.returning();

			const recordedDuplicate = duplicateRows[0] ?? payment;

			await recordAuditLog(
				{
					category: "security",
					actorUserId: params.actorUserId ?? payment.userId,
					targetType: "payment",
					targetId: payment.id,
					action: "payment.duplicate_pass_capture_flagged",
					metadata: {
						enrollmentId: enrollment.id,
						providerRef: payment.providerRef,
						amountPoisha: payment.amountPoisha,
						existingPassExpiresAt: enrollment.passExpiresAt?.toISOString(),
					},
				},
				tx,
			);

			return {
				payment: sanitizePayment(recordedDuplicate),
				alreadySettled: false,
				outcome: "completed",
				passActivated: false,
				enrollment: {
					id: enrollment.id,
					accessTier: enrollment.accessTier,
					status: enrollment.status,
					passStartedAt: enrollment.passStartedAt,
					passExpiresAt: enrollment.passExpiresAt,
					batchId: enrollment.batchId,
					mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
					verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
				},
				batchPlacement: null,
			};
		}

		const durationDays =
			existingMeta.planSnapshot?.durationDays ??
			(await resolveSubscriptionPlan(enrollment.careerTrackId)).plan
				.durationDays;

		const passStartedAt = now;
		const passExpiresAt = new Date(now.getTime() + durationDays * DAY_MS);

		await tx
			.update(enrollments)
			.set({
				accessTier: "paid_pass",
				status: "active",
				passStartedAt,
				passExpiresAt,
			})
			.where(eq(enrollments.id, enrollment.id));

		// Feature 1 completion: automatic open Batch placement (with auto-Batch creation fallback)
		const placementResult = await placeEnrollmentInOpenBatch(
			{
				enrollmentId: enrollment.id,
				careerTrackId: enrollment.careerTrackId,
				actorUserId: params.actorUserId ?? payment.userId,
			},
			tx,
		);

		const updatedPaymentMetadata: PassPaymentMetadata = {
			...existingMeta,
			gatewayProof: proofMetadata,
			failureReason: undefined,
			cancelledByUser: false,
			batchPlacement: {
				batchId: placementResult.batch.id,
				batchCode: placementResult.batch.code,
				autoCreatedBatch: placementResult.autoCreatedBatch,
				alreadyPlaced: placementResult.alreadyPlaced,
			},
		};

		const settledPaymentRows = await tx
			.update(payments)
			.set({
				status: "completed",
				provider: finalProvider,
				settledAt: now,
				metadata: updatedPaymentMetadata,
			})
			.where(eq(payments.id, payment.id))
			.returning();

		const settledPayment = settledPaymentRows[0] ?? payment;

		// Re-evaluate Readiness Score & Eligibility Gates immediately now that paid_pass is active
		const recalcResult = await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate: now,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: params.actorUserId ?? payment.userId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: "payment.pass_activated",
				metadata: {
					paymentId: settledPayment.id,
					provider: settledPayment.provider,
					gatewayDriver: existingMeta.gatewayDriver ?? null,
					providerRef: settledPayment.providerRef,
					amountPoisha: settledPayment.amountPoisha,
					currency: settledPayment.currency,
					durationDays,
					passStartedAt: passStartedAt.toISOString(),
					passExpiresAt: passExpiresAt.toISOString(),
					batchId: placementResult.batch.id,
					batchCode: placementResult.batch.code,
					autoCreatedBatch: placementResult.autoCreatedBatch,
					alreadyPlaced: placementResult.alreadyPlaced,
					configVersion: existingMeta.planSnapshot?.configVersion ?? null,
					settledVia,
				},
			},
			tx,
		);

		const batchSummary: EnrollmentBatchSummary = {
			id: placementResult.batch.id,
			name: placementResult.batch.name,
			code: placementResult.batch.code,
			status: placementResult.batch.status,
			startDate: placementResult.batch.startDate,
			endDate: placementResult.batch.endDate,
		};

		return {
			payment: sanitizePayment(settledPayment),
			alreadySettled: false,
			outcome: "completed",
			passActivated: true,
			enrollment: {
				id: placementResult.enrollment.id,
				accessTier: placementResult.enrollment.accessTier,
				status: placementResult.enrollment.status,
				passStartedAt: placementResult.enrollment.passStartedAt,
				passExpiresAt: placementResult.enrollment.passExpiresAt,
				batchId: placementResult.enrollment.batchId,
				mockInterviewUnlocked:
					recalcResult.snapshot.gates.mockInterviewUnlocked,
				verifiedJobsUnlocked: recalcResult.snapshot.gates.verifiedJobsUnlocked,
			},
			batchPlacement: {
				batch: batchSummary,
				autoCreatedBatch: placementResult.autoCreatedBatch,
				alreadyPlaced: placementResult.alreadyPlaced,
			},
		};
	});
}

export async function verifyAndSettlePayment(
	paymentId: string,
	actorUserId: string,
	actorRole: UserRole,
	input: VerifyPaymentInput,
): Promise<PaymentSettlementResult> {
	const db = getDb();
	const rows = await db
		.select()
		.from(payments)
		.where(eq(payments.id, paymentId))
		.limit(1);

	const payment = rows[0];
	if (!payment) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
	}

	if (actorRole !== "platform_admin" && payment.userId !== actorUserId) {
		throw new AppError(
			403,
			"PAYMENT_ACCESS_DENIED",
			"You do not have permission to verify this payment.",
		);
	}

	if (input.providerRef && input.providerRef !== payment.providerRef) {
		throw new AppError(
			400,
			"PAYMENT_REFERENCE_MISMATCH",
			"Provided providerRef does not match this payment record.",
		);
	}

	if (payment.status === "completed") {
		return buildAlreadySettledResponse(db, payment);
	}

	if (payment.status === "refunded") {
		throw new AppError(
			409,
			"PAYMENT_ALREADY_REFUNDED",
			"This payment has already been refunded.",
		);
	}

	const metadata = readPaymentMetadata(payment);
	const gatewayDriver: PaymentGatewayDriver =
		metadata.gatewayDriver ??
		(payment.provider === "manual_sandbox" ? "sandbox" : "sslcommerz");

	if (
		gatewayDriver === "sandbox" &&
		getEnvConfig().NODE_ENV === "production" &&
		actorRole !== "platform_admin" &&
		!input.sandboxToken
	) {
		throw new AppError(
			403,
			"SANDBOX_TOKEN_REQUIRED",
			"A valid sandboxVerificationToken is required to verify sandbox payments in production.",
		);
	}

	const adapter = resolvePaymentProvider(payment.provider, {
		forceGatewayDriver: gatewayDriver,
	});

	const verification = await adapter.verifyPayment({
		paymentId: payment.id,
		provider: payment.provider,
		providerRef: payment.providerRef,
		expectedAmountPoisha: payment.amountPoisha,
		expectedCurrency: "BDT",
		valId: input.valId,
		sandboxToken: input.sandboxToken,
		expectedSandboxTokenHash: metadata.sandboxTokenHash,
		outcome: gatewayDriver === "sandbox" ? input.outcome : undefined,
		source: "manual_verify",
	});

	return settlePassPurchaseAtomically({
		paymentId: payment.id,
		verification,
		actorUserId,
	});
}

export interface SslCommerzCallbackResult {
	redirectStatus: "paid" | "failed" | "cancelled" | "pending" | "error";
	paymentId: string;
	enrollmentId: string;
	tranId: string;
}

export async function handleSslCommerzCallback(params: {
	paymentId?: string;
	tranId?: string;
	status?: string;
	body: Record<string, unknown>;
}): Promise<SslCommerzCallbackResult> {
	const db = getDb();
	const rawPaymentId = params.paymentId?.trim() ?? "";
	const rawTranId =
		params.tranId?.trim() ||
		(typeof params.body.tran_id === "string" ? params.body.tran_id.trim() : "");
	const status = (params.status ?? "").toLowerCase();

	let payment: Payment | undefined;
	if (rawPaymentId && uuidSchema.safeParse(rawPaymentId).success) {
		const byId = await db
			.select()
			.from(payments)
			.where(eq(payments.id, rawPaymentId))
			.limit(1);
		payment = byId[0];
	}
	if (!payment && rawTranId) {
		const byRef = await db
			.select()
			.from(payments)
			.where(eq(payments.providerRef, rawTranId))
			.limit(1);
		payment = byRef[0];
	}

	if (!payment) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment record not found.");
	}

	if (rawTranId && payment.providerRef !== rawTranId) {
		throw new AppError(
			400,
			"PAYMENT_REFERENCE_MISMATCH",
			"Transaction ID mismatch in SSLCommerz callback.",
		);
	}

	if (payment.status === "completed") {
		return {
			redirectStatus: "paid",
			paymentId: payment.id,
			enrollmentId: payment.enrollmentId ?? "",
			tranId: payment.providerRef,
		};
	}

	if (payment.status === "refunded") {
		return {
			redirectStatus: "failed",
			paymentId: payment.id,
			enrollmentId: payment.enrollmentId ?? "",
			tranId: payment.providerRef,
		};
	}

	const ipnSignatureVerified = verifySslCommerzIpnSignature(params.body);

	if (status === "success") {
		const valId =
			typeof params.body.val_id === "string"
				? params.body.val_id.trim()
				: undefined;

		const adapter = resolvePaymentProvider(payment.provider, {
			forceGatewayDriver: "sslcommerz",
		});

		const verification = await adapter.verifyPayment({
			paymentId: payment.id,
			provider: payment.provider,
			providerRef: payment.providerRef,
			expectedAmountPoisha: payment.amountPoisha,
			expectedCurrency: "BDT",
			valId,
			source: "sslcommerz_callback",
		});

		const settlement = await settlePassPurchaseAtomically({
			paymentId: payment.id,
			verification,
			actorUserId: payment.userId,
			ipnSignatureVerified,
		});

		return {
			redirectStatus:
				settlement.outcome === "completed" ? "paid" : settlement.outcome,
			paymentId: payment.id,
			enrollmentId: payment.enrollmentId ?? "",
			tranId: payment.providerRef,
		};
	}

	if (status === "fail" || status === "cancel") {
		const outcome = status === "cancel" ? "cancelled" : "failed";
		await settlePassPurchaseAtomically({
			paymentId: payment.id,
			verification: {
				verified: false,
				outcome,
				resolvedProvider: payment.provider,
				failureReason:
					outcome === "cancelled"
						? "Payment was cancelled by learner on SSLCommerz."
						: typeof params.body.error === "string" && params.body.error.trim()
							? params.body.error.trim()
							: "Payment failed on SSLCommerz.",
			},
			actorUserId: payment.userId,
			ipnSignatureVerified,
		});

		return {
			redirectStatus: outcome,
			paymentId: payment.id,
			enrollmentId: payment.enrollmentId ?? "",
			tranId: payment.providerRef,
		};
	}

	return {
		redirectStatus: "error",
		paymentId: payment.id,
		enrollmentId: payment.enrollmentId ?? "",
		tranId: payment.providerRef,
	};
}

export interface SslCommerzIpnResult {
	received: true;
	matched: boolean;
	action: string;
	paymentId?: string;
	outcome?: string;
}

export async function handleSslCommerzIpn(
	body: Record<string, unknown>,
): Promise<SslCommerzIpnResult> {
	const tranId = typeof body.tran_id === "string" ? body.tran_id.trim() : "";
	const valId = typeof body.val_id === "string" ? body.val_id.trim() : "";
	const ipnStatus =
		typeof body.status === "string" ? body.status.trim().toUpperCase() : "";

	if (!tranId) {
		return {
			received: true,
			matched: false,
			action: "ignored_missing_tran_id",
		};
	}

	const db = getDb();
	const rows = await db
		.select()
		.from(payments)
		.where(eq(payments.providerRef, tranId))
		.limit(1);

	const payment = rows[0];
	if (!payment) {
		return {
			received: true,
			matched: false,
			action: "ignored_unknown_tran_id",
		};
	}

	if (payment.status === "completed" || payment.status === "refunded") {
		return {
			received: true,
			matched: true,
			action: "already_finalized",
			paymentId: payment.id,
			outcome: payment.status,
		};
	}

	const ipnSignatureVerified = verifySslCommerzIpnSignature(body);
	const adapter = resolvePaymentProvider(payment.provider, {
		forceGatewayDriver: "sslcommerz",
	});

	if (ipnStatus === "VALID" || ipnStatus === "VALIDATED") {
		const verification = await adapter.verifyPayment({
			paymentId: payment.id,
			provider: payment.provider,
			providerRef: payment.providerRef,
			expectedAmountPoisha: payment.amountPoisha,
			expectedCurrency: "BDT",
			valId: valId || undefined,
			source: "sslcommerz_ipn",
		});

		const settlement = await settlePassPurchaseAtomically({
			paymentId: payment.id,
			verification,
			actorUserId: payment.userId,
			ipnSignatureVerified,
		});

		return {
			received: true,
			matched: true,
			action: settlement.alreadySettled ? "already_settled" : "settled",
			paymentId: payment.id,
			outcome: settlement.outcome,
		};
	}

	if (
		ipnStatus === "FAILED" ||
		ipnStatus === "CANCELLED" ||
		ipnStatus === "EXPIRED"
	) {
		// Prevent unauthenticated forged failure IPNs: require either valid signature or server-to-server query confirmation
		if (ipnSignatureVerified === true) {
			const outcome = ipnStatus === "CANCELLED" ? "cancelled" : "failed";
			await settlePassPurchaseAtomically({
				paymentId: payment.id,
				verification: {
					verified: false,
					outcome,
					resolvedProvider: payment.provider,
					failureReason: `SSLCommerz IPN reported status ${ipnStatus}.`,
				},
				actorUserId: payment.userId,
				ipnSignatureVerified,
			});

			return {
				received: true,
				matched: true,
				action: "marked_failed_from_signed_ipn",
				paymentId: payment.id,
				outcome,
			};
		}

		// Fallback: confirm status directly with SSLCommerz Transaction Query API
		const verification = await adapter.verifyPayment({
			paymentId: payment.id,
			provider: payment.provider,
			providerRef: payment.providerRef,
			expectedAmountPoisha: payment.amountPoisha,
			expectedCurrency: "BDT",
			source: "sslcommerz_ipn",
		});

		const settlement = await settlePassPurchaseAtomically({
			paymentId: payment.id,
			verification,
			actorUserId: payment.userId,
			ipnSignatureVerified,
		});

		return {
			received: true,
			matched: true,
			action: "reconciled_via_gateway_query",
			paymentId: payment.id,
			outcome: settlement.outcome,
		};
	}

	return {
		received: true,
		matched: true,
		action: "ignored_unhandled_status",
		paymentId: payment.id,
	};
}

export async function getEnrollmentSubscriptionStatus(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<EnrollmentSubscriptionStatus> {
	const db = getDb();

	const [
		trackRows,
		batchRows,
		latestPassPaymentRows,
		activePassportsRows,
		planResolution,
	] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, enrollment.careerTrackId))
			.limit(1),
		enrollment.batchId
			? db
					.select({
						id: batches.id,
						name: batches.name,
						code: batches.code,
						status: batches.status,
						startDate: batches.startDate,
						endDate: batches.endDate,
					})
					.from(batches)
					.where(eq(batches.id, enrollment.batchId))
					.limit(1)
			: Promise.resolve([]),
		db
			.select()
			.from(payments)
			.where(
				and(
					eq(payments.enrollmentId, enrollment.id),
					eq(payments.paymentType, "pass_purchase"),
				),
			)
			.orderBy(desc(payments.createdAt))
			.limit(10),
		db
			.select({ total: count() })
			.from(readinessPassports)
			.where(
				and(
					eq(readinessPassports.enrollmentId, enrollment.id),
					eq(readinessPassports.status, "active"),
					gt(readinessPassports.expiresAt, asOfDate),
				),
			),
		resolveSubscriptionPlan(enrollment.careerTrackId),
	]);

	const activePaidPass = hasActivePaidPass(enrollment, asOfDate);
	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";
	const subscriptionState: EnrollmentSubscriptionStatus["subscriptionState"] =
		enrollment.accessTier === "free"
			? "free"
			: activePaidPass
				? "active_paid_pass"
				: "expired_paid_pass";

	const daysRemaining =
		activePaidPass && enrollment.passExpiresAt
			? Math.max(
					0,
					Math.ceil(
						(enrollment.passExpiresAt.getTime() - asOfDate.getTime()) / DAY_MS,
					),
				)
			: 0;

	const latestCompletedPassPayment =
		latestPassPaymentRows.find((row) => row.status === "completed") ?? null;
	const latestAnyPassPayment = latestPassPaymentRows[0] ?? null;

	const activePlan = planResolution.plan;
	const latestPlanSnapshot = latestCompletedPassPayment
		? readPaymentMetadata(latestCompletedPassPayment).planSnapshot
		: undefined;

	const maxAllowedInPass =
		latestPlanSnapshot?.maxProInterviewsTotal ??
		activePlan.maxProInterviewsTotal;
	const maxPerWeek =
		latestPlanSnapshot?.maxProInterviewsPerWeek ??
		activePlan.maxProInterviewsPerWeek;
	const interviewDurationMinutes =
		latestPlanSnapshot?.interviewDurationMinutes ??
		activePlan.interviewDurationMinutes;

	const completedInCurrentPass = enrollment.passStartedAt
		? await countCompletedProInterviewsInWindow(
				db,
				enrollment.id,
				enrollment.passStartedAt,
			)
		: 0;

	const refundEligibility = await evaluateRefundEligibility(
		db,
		latestCompletedPassPayment ?? latestAnyPassPayment,
		enrollment,
		activePlan.refundCutoffCompletedProInterviews,
	);

	const activeReadinessPassportsCount = activePassportsRows[0]?.total ?? 0;
	const careerTrack = trackRows[0] ?? null;

	return {
		enrollmentId: enrollment.id,
		careerTrack,
		batch: batchRows[0] ?? null,
		accessTier: enrollment.accessTier,
		enrollmentStatus: enrollment.status,
		subscriptionState,
		hasActivePaidPass: activePaidPass,
		isPassExpired: passExpired,
		passStartedAt: enrollment.passStartedAt,
		passExpiresAt: enrollment.passExpiresAt,
		daysRemaining,
		autoRenewal: false,
		canPurchaseNewPass: !activePaidPass,
		professionalInterviewUsage: {
			completedInCurrentPass,
			maxAllowedInPass,
			remainingInPass: Math.max(0, maxAllowedInPass - completedInCurrentPass),
			maxPerWeek,
			interviewDurationMinutes,
			unusedWeeksCarryForward: false,
		},
		scorePreservation: {
			scoreDecaySuspended: passExpired,
			scoreHistoryPreserved: true,
			achievementsPreserved: true,
			achievementsCount: Array.isArray(enrollment.achievements)
				? enrollment.achievements.length
				: 0,
			activeReadinessPassportsCount,
			readinessPassportRetained: activeReadinessPassportsCount > 0,
			verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
			verifiedJobsEverUnlocked: enrollment.verifiedJobsEverUnlocked,
			verifiedJobsRequiresActivePass: false,
			mockInterviewUnlocked: activePaidPass && enrollment.mockInterviewUnlocked,
			currentPreMentorScore: Number(enrollment.preMentorScore),
			currentMentorScore:
				enrollment.mentorScore !== null ? Number(enrollment.mentorScore) : null,
			currentReadinessScore: Number(enrollment.readinessScore),
		},
		activePlanOffer: {
			configId: planResolution.configId,
			configVersion: planResolution.configVersion,
			durationDays: activePlan.durationDays,
			pricePoisha: activePlan.pricePoisha,
			priceBdt: formatBdtFromPoisha(activePlan.pricePoisha),
			currency: activePlan.currency,
			refundCutoffCompletedProInterviews:
				activePlan.refundCutoffCompletedProInterviews,
		},
		refundEligibility,
		latestPassPayment: latestAnyPassPayment
			? sanitizePayment(latestAnyPassPayment, { careerTrack })
			: null,
	};
}

export async function listMyPayments(
	userId: string,
	query: ListMyPaymentsQuery,
): Promise<{ items: SanitizedPaymentRecord[]; meta: PaginationMeta }> {
	const db = getDb();
	const conditions: SQL[] = [eq(payments.userId, userId)];

	if (query.enrollmentId) {
		conditions.push(eq(payments.enrollmentId, query.enrollmentId));
	}
	if (query.status) {
		conditions.push(eq(payments.status, query.status));
	}
	if (query.paymentType) {
		conditions.push(eq(payments.paymentType, query.paymentType));
	}
	if (query.provider) {
		conditions.push(eq(payments.provider, query.provider));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(payments).where(whereClause),
		db
			.select()
			.from(payments)
			.where(whereClause)
			.orderBy(desc(payments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const items = await enrichPayments(rows, false);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function listPaymentsAdmin(
	query: ListAdminPaymentsQuery,
): Promise<{ items: SanitizedPaymentRecord[]; meta: PaginationMeta }> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.userId) {
		conditions.push(eq(payments.userId, query.userId));
	}
	if (query.enrollmentId) {
		conditions.push(eq(payments.enrollmentId, query.enrollmentId));
	}
	if (query.status) {
		conditions.push(eq(payments.status, query.status));
	}
	if (query.paymentType) {
		conditions.push(eq(payments.paymentType, query.paymentType));
	}
	if (query.provider) {
		conditions.push(eq(payments.provider, query.provider));
	}

	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const matchingUsers = await db
			.select({ id: users.id })
			.from(users)
			.where(or(ilike(users.email, pattern), ilike(users.fullName, pattern)));
		const matchingUserIds = matchingUsers.map((u) => u.id);

		const searchClause =
			matchingUserIds.length > 0
				? or(
						ilike(payments.providerRef, pattern),
						inArray(payments.userId, matchingUserIds),
					)
				: ilike(payments.providerRef, pattern);
		if (searchClause) {
			conditions.push(searchClause);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(payments).where(whereClause),
		db
			.select()
			.from(payments)
			.where(whereClause)
			.orderBy(desc(payments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const items = await enrichPayments(rows, true);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function getPaymentById(
	paymentId: string,
	actorUserId: string,
	actorRole: UserRole,
): Promise<{
	payment: SanitizedPaymentRecord;
	refundEligibility: RefundEligibilityEvaluation | null;
}> {
	const db = getDb();
	const rows = await db
		.select()
		.from(payments)
		.where(eq(payments.id, paymentId))
		.limit(1);

	const payment = rows[0];
	if (!payment) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
	}

	if (actorRole !== "platform_admin" && payment.userId !== actorUserId) {
		throw new AppError(
			403,
			"PAYMENT_ACCESS_DENIED",
			"You do not have permission to view this payment.",
		);
	}

	const enrichedList = await enrichPayments(
		[payment],
		actorRole === "platform_admin",
	);
	const enriched = enrichedList[0];
	if (!enriched) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
	}

	let refundEligibility: RefundEligibilityEvaluation | null = null;
	if (payment.paymentType === "pass_purchase" && payment.enrollmentId) {
		const enrollmentRows = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, payment.enrollmentId))
			.limit(1);
		const enrollment = enrollmentRows[0] ?? null;
		const fallbackCutoff = (
			await resolveSubscriptionPlan(enrollment?.careerTrackId)
		).plan.refundCutoffCompletedProInterviews;
		refundEligibility = await evaluateRefundEligibility(
			db,
			payment,
			enrollment,
			fallbackCutoff,
		);
	}

	return {
		payment: enriched,
		refundEligibility,
	};
}

export async function requestPassRefund(
	paymentId: string,
	userId: string,
	input: RequestRefundInput,
): Promise<{
	payment: SanitizedPaymentRecord;
	refundEligibility: RefundEligibilityEvaluation;
}> {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const paymentRows = await tx
			.select()
			.from(payments)
			.where(eq(payments.id, paymentId))
			.for("update")
			.limit(1);

		const payment = paymentRows[0];
		if (!payment) {
			throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
		}

		if (payment.userId !== userId) {
			throw new AppError(
				403,
				"PAYMENT_ACCESS_DENIED",
				"You can only request a refund for your own payment.",
			);
		}

		if (payment.paymentType !== "pass_purchase") {
			throw new AppError(
				409,
				"PAYMENT_NOT_REFUNDABLE",
				"Only 3-Month Pass purchase payments can be refunded.",
			);
		}

		if (payment.status === "refunded") {
			throw new AppError(
				409,
				"PAYMENT_ALREADY_REFUNDED",
				"This payment has already been refunded.",
			);
		}

		if (payment.status !== "completed") {
			throw new AppError(
				409,
				"PAYMENT_NOT_REFUNDABLE",
				"Only completed payments are eligible for refund requests.",
			);
		}

		const metadata = readPaymentMetadata(payment);
		if (metadata.refundRequest?.status === "pending") {
			throw new AppError(
				409,
				"REFUND_REQUEST_ALREADY_PENDING",
				"A refund request for this payment is already pending Admin review.",
			);
		}

		let enrollment: Enrollment | null = null;
		if (payment.enrollmentId) {
			const enrollmentRows = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, payment.enrollmentId))
				.limit(1);
			enrollment = enrollmentRows[0] ?? null;
		}

		const fallbackCutoff = (
			await resolveSubscriptionPlan(enrollment?.careerTrackId)
		).plan.refundCutoffCompletedProInterviews;

		const eligibility = await evaluateRefundEligibility(
			tx,
			payment,
			enrollment,
			fallbackCutoff,
		);

		if (!eligibility.eligible && !input.serviceFailureClaim) {
			throw new AppError(403, "REFUND_CUTOFF_EXCEEDED", eligibility.reason);
		}

		const refundRequest: RefundRequestMetadata = {
			status: "pending",
			requestedAt: now.toISOString(),
			requestedByUserId: userId,
			reason: input.reason,
			serviceFailureClaim: input.serviceFailureClaim,
			completedProInterviewsAtRequest: eligibility.completedProInterviewsInPass,
			refundCutoff: eligibility.refundCutoffCompletedProInterviews,
			eligibleUnderStandardPolicy: eligibility.eligible,
		};

		const updatedRows = await tx
			.update(payments)
			.set({
				metadata: {
					...metadata,
					refundRequest,
				},
			})
			.where(eq(payments.id, payment.id))
			.returning();

		const updated = updatedRows[0] ?? payment;

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: userId,
				targetType: "payment",
				targetId: payment.id,
				action: "payment.refund_requested",
				metadata: {
					enrollmentId: payment.enrollmentId,
					providerRef: payment.providerRef,
					amountPoisha: payment.amountPoisha,
					serviceFailureClaim: input.serviceFailureClaim,
					completedProInterviewsAtRequest:
						eligibility.completedProInterviewsInPass,
					refundCutoff: eligibility.refundCutoffCompletedProInterviews,
					eligibleUnderStandardPolicy: eligibility.eligible,
				},
			},
			tx,
		);

		return {
			payment: sanitizePayment(updated),
			refundEligibility: {
				...eligibility,
				eligible: false,
				existingRefundRequestStatus: "pending",
				reason: "Refund request submitted and awaiting Platform Admin review.",
			},
		};
	});
}

export interface ProcessRefundResult {
	decision: "approved" | "rejected";
	originalPayment: SanitizedPaymentRecord;
	refundPayment: SanitizedPaymentRecord | null;
	passRevoked: boolean;
	enrollment: {
		id: string;
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		passExpiresAt: Date | null;
		mockInterviewUnlocked: boolean;
		verifiedJobsUnlocked: boolean;
	} | null;
}

export async function processPassRefund(
	paymentId: string,
	adminUserId: string,
	input: ProcessRefundInput,
): Promise<ProcessRefundResult> {
	const db = getDb();
	const now = new Date();

	// Pre-flight load before any external gateway refund call
	const preflightRows = await db
		.select()
		.from(payments)
		.where(eq(payments.id, paymentId))
		.limit(1);

	const preflightPayment = preflightRows[0];
	if (!preflightPayment) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
	}

	if (preflightPayment.paymentType !== "pass_purchase") {
		throw new AppError(
			409,
			"PAYMENT_NOT_REFUNDABLE",
			"Only 3-Month Pass purchase payments can be refunded.",
		);
	}

	if (preflightPayment.status === "refunded") {
		throw new AppError(
			409,
			"PAYMENT_ALREADY_REFUNDED",
			"This payment has already been refunded.",
		);
	}

	if (preflightPayment.status !== "completed") {
		throw new AppError(
			409,
			"PAYMENT_NOT_REFUNDABLE",
			"Only completed payments can be refunded or have refund requests processed.",
		);
	}

	if (input.decision === "reject") {
		return db.transaction(async (tx) => {
			const lockedRows = await tx
				.select()
				.from(payments)
				.where(eq(payments.id, paymentId))
				.for("update")
				.limit(1);

			const payment = lockedRows[0];
			if (!payment) {
				throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
			}
			if (payment.status === "refunded") {
				throw new AppError(
					409,
					"PAYMENT_ALREADY_REFUNDED",
					"This payment has already been refunded.",
				);
			}

			const metadata = readPaymentMetadata(payment);
			const existingReq = metadata.refundRequest;
			if (existingReq?.status !== "pending") {
				throw new AppError(
					409,
					"NO_PENDING_REFUND_REQUEST",
					"There is no pending refund request to reject on this payment.",
				);
			}

			const updatedReq: RefundRequestMetadata = {
				...existingReq,
				status: "rejected",
				reviewedByAdminId: adminUserId,
				reviewedAt: now.toISOString(),
				resolutionNote: input.resolutionNote,
			};

			const updatedRows = await tx
				.update(payments)
				.set({
					metadata: {
						...metadata,
						refundRequest: updatedReq,
					},
				})
				.where(eq(payments.id, payment.id))
				.returning();

			const updated = updatedRows[0] ?? payment;

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: adminUserId,
					targetType: "payment",
					targetId: payment.id,
					action: "payment.refund_rejected",
					metadata: {
						enrollmentId: payment.enrollmentId,
						providerRef: payment.providerRef,
						resolutionNote: input.resolutionNote,
					},
				},
				tx,
			);

			return {
				decision: "rejected",
				originalPayment: sanitizePayment(updated),
				refundPayment: null,
				passRevoked: false,
				enrollment: null,
			};
		});
	}

	// Approval flow: validate cutoff & amount, invoke gateway refund, then commit atomically
	const preflightMeta = readPaymentMetadata(preflightPayment);
	let preflightEnrollment: Enrollment | null = null;
	if (preflightPayment.enrollmentId) {
		const enrollmentRows = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, preflightPayment.enrollmentId))
			.limit(1);
		preflightEnrollment = enrollmentRows[0] ?? null;
	}

	const fallbackCutoff = (
		await resolveSubscriptionPlan(preflightEnrollment?.careerTrackId)
	).plan.refundCutoffCompletedProInterviews;

	const cutoff =
		preflightMeta.planSnapshot?.refundCutoffCompletedProInterviews ??
		fallbackCutoff;
	const completedCount = preflightEnrollment
		? await countCompletedProInterviewsInWindow(
				db,
				preflightEnrollment.id,
				preflightPayment.settledAt ??
					preflightEnrollment.passStartedAt ??
					preflightPayment.createdAt,
			)
		: 0;

	if (completedCount >= cutoff && !input.overrideCutoffForServiceFailure) {
		throw new AppError(
			409,
			"REFUND_CUTOFF_EXCEEDED",
			`Learner has completed ${completedCount}/${cutoff} professional Mock Interviews. Approve only with overrideCutoffForServiceFailure: true for verified service failures.`,
		);
	}

	const refundAmountPoisha =
		input.refundAmountPoisha ?? preflightPayment.amountPoisha;
	if (refundAmountPoisha > preflightPayment.amountPoisha) {
		throw new AppError(
			422,
			"INVALID_REFUND_AMOUNT",
			`Refund amount (${refundAmountPoisha} poisha) cannot exceed the original payment amount (${preflightPayment.amountPoisha} poisha).`,
		);
	}

	const gatewayDriver: PaymentGatewayDriver =
		preflightMeta.gatewayDriver ??
		(preflightPayment.provider === "manual_sandbox" ? "sandbox" : "sslcommerz");

	const adapter = resolvePaymentProvider(preflightPayment.provider, {
		forceGatewayDriver: gatewayDriver,
	});

	const refundProviderRef = generateProviderRef("REF");
	const gatewayRefund = await adapter.initiateRefund({
		paymentId: preflightPayment.id,
		originalProviderRef: preflightPayment.providerRef,
		refundProviderRef,
		bankTranId: preflightMeta.gatewayProof?.bankTranId,
		refundAmountPoisha,
		currency: "BDT",
		refundRemarks: input.resolutionNote,
	});

	return db.transaction(async (tx) => {
		const lockedRows = await tx
			.select()
			.from(payments)
			.where(eq(payments.id, paymentId))
			.for("update")
			.limit(1);

		const original = lockedRows[0];
		if (!original) {
			throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
		}
		if (original.status !== "completed") {
			throw new AppError(
				409,
				"PAYMENT_ALREADY_REFUNDED",
				"Payment status changed concurrently and can no longer be refunded.",
			);
		}

		const originalMeta = readPaymentMetadata(original);

		const insertedRefundRows = await tx
			.insert(payments)
			.values({
				userId: original.userId,
				enrollmentId: original.enrollmentId,
				paymentType: "pass_refund",
				provider: original.provider,
				providerRef: refundProviderRef,
				amountPoisha: refundAmountPoisha,
				currency: original.currency,
				status: "completed",
				settledAt: now,
				metadata: {
					gatewayDriver,
					originalPaymentId: original.id,
					originalProviderRef: original.providerRef,
					refundRefId: gatewayRefund.refundRefId,
					gatewayRefundStatus: gatewayRefund.status,
					processedByAdminId: adminUserId,
					resolutionNote: input.resolutionNote,
					overrideCutoffForServiceFailure:
						input.overrideCutoffForServiceFailure,
				} satisfies PassPaymentMetadata,
			})
			.returning();

		const refundPayment = insertedRefundRows[0];
		if (!refundPayment) {
			throw new AppError(
				500,
				"REFUND_RECORD_CREATE_FAILED",
				"Failed to persist pass_refund payment record.",
			);
		}

		const existingReq = originalMeta.refundRequest;
		const nextRefundRequest: RefundRequestMetadata = {
			status: "approved",
			requestedAt: existingReq?.requestedAt ?? now.toISOString(),
			requestedByUserId: existingReq?.requestedByUserId ?? adminUserId,
			reason: existingReq?.reason ?? input.resolutionNote,
			serviceFailureClaim:
				existingReq?.serviceFailureClaim ??
				input.overrideCutoffForServiceFailure,
			completedProInterviewsAtRequest:
				existingReq?.completedProInterviewsAtRequest ?? completedCount,
			refundCutoff: existingReq?.refundCutoff ?? cutoff,
			eligibleUnderStandardPolicy:
				existingReq?.eligibleUnderStandardPolicy ?? completedCount < cutoff,
			reviewedByAdminId: adminUserId,
			reviewedAt: now.toISOString(),
			resolutionNote: input.resolutionNote,
			overrideCutoffForServiceFailure: input.overrideCutoffForServiceFailure,
			refundPaymentId: refundPayment.id,
			refundRefId: gatewayRefund.refundRefId,
			refundedAmountPoisha: refundAmountPoisha,
		};

		const updatedOriginalRows = await tx
			.update(payments)
			.set({
				status: "refunded",
				metadata: {
					...originalMeta,
					refundRequest: nextRefundRequest,
					refundPaymentId: refundPayment.id,
					refundedAt: now.toISOString(),
				},
			})
			.where(eq(payments.id, original.id))
			.returning();

		const updatedOriginal = updatedOriginalRows[0] ?? original;

		let passRevoked = false;
		let enrollmentSummary: ProcessRefundResult["enrollment"] = null;

		if (original.enrollmentId) {
			const enrollmentRows = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, original.enrollmentId))
				.for("update")
				.limit(1);

			const enrollment = enrollmentRows[0];
			if (enrollment) {
				if (input.revokePassAccess && hasActivePaidPass(enrollment, now)) {
					await tx
						.update(enrollments)
						.set({
							status: "expired",
							passExpiresAt: now,
						})
						.where(eq(enrollments.id, enrollment.id));

					// Preserve scores, achievements, passports & eligible Verified Jobs per Doc §7.17 while relocking paid gates
					const recalc = await recalculateEnrollmentScoring(enrollment.id, {
						asOfDate: now,
						dbOrTx: tx,
					});

					passRevoked = true;
					enrollmentSummary = {
						id: enrollment.id,
						accessTier: enrollment.accessTier,
						status: "expired",
						passExpiresAt: now,
						mockInterviewUnlocked: recalc.snapshot.gates.mockInterviewUnlocked,
						verifiedJobsUnlocked: recalc.snapshot.gates.verifiedJobsUnlocked,
					};
				} else {
					enrollmentSummary = {
						id: enrollment.id,
						accessTier: enrollment.accessTier,
						status: enrollment.status,
						passExpiresAt: enrollment.passExpiresAt,
						mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
						verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
					};
				}
			}
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: adminUserId,
				targetType: "payment",
				targetId: original.id,
				action: "payment.refund_processed",
				metadata: {
					refundPaymentId: refundPayment.id,
					refundProviderRef: refundPayment.providerRef,
					refundRefId: gatewayRefund.refundRefId,
					gatewayDriver,
					refundAmountPoisha,
					originalAmountPoisha: original.amountPoisha,
					completedProInterviews: completedCount,
					refundCutoff: cutoff,
					overrideCutoffForServiceFailure:
						input.overrideCutoffForServiceFailure,
					passRevoked,
					resolutionNote: input.resolutionNote,
				},
			},
			tx,
		);

		return {
			decision: "approved",
			originalPayment: sanitizePayment(updatedOriginal),
			refundPayment: sanitizePayment(refundPayment),
			passRevoked,
			enrollment: enrollmentSummary,
		};
	});
}

export async function extendEnrollmentSubscription(
	enrollmentId: string,
	adminUserId: string,
	input: ExtendSubscriptionInput,
): Promise<PassExtensionResult> {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		if (enrollment.accessTier !== "paid_pass") {
			throw new AppError(
				409,
				"FREE_ENROLLMENT_CANNOT_EXTEND",
				"Only enrollments with a 3-Month Pass can receive a subscription extension.",
			);
		}

		let resolvedReviewRequestId: string | null = null;
		if (input.reviewRequestId) {
			const reviewRows = await tx
				.select()
				.from(reviewRequests)
				.where(eq(reviewRequests.id, input.reviewRequestId))
				.for("update")
				.limit(1);

			const review = reviewRows[0];
			if (!review) {
				throw new AppError(
					404,
					"REVIEW_REQUEST_NOT_FOUND",
					"Linked review request not found.",
				);
			}
			if (
				review.requestType !== "subscription_extension" ||
				review.targetId !== enrollment.id
			) {
				throw new AppError(
					422,
					"REVIEW_REQUEST_MISMATCH",
					"Linked review request must be a subscription_extension request for this enrollment.",
				);
			}
			if (review.status !== "open" && review.status !== "in_review") {
				throw new AppError(
					409,
					"REVIEW_REQUEST_ALREADY_CLOSED",
					`Linked review request is already in "${review.status}" status.`,
				);
			}

			await tx
				.update(reviewRequests)
				.set({
					status: "approved",
					assignedAdminId: adminUserId,
					resolutionNote: input.reason,
					resolvedAt: now,
				})
				.where(eq(reviewRequests.id, review.id));

			resolvedReviewRequestId = review.id;
		}

		const previousPassExpiresAt = enrollment.passExpiresAt;
		const reactivatedFromExpired = isPassExpired(enrollment, now);
		const baseExpiry =
			previousPassExpiresAt && previousPassExpiresAt.getTime() > now.getTime()
				? previousPassExpiresAt
				: now;

		const newPassExpiresAt = new Date(
			baseExpiry.getTime() + input.extensionDays * DAY_MS,
		);
		const nextPassStartedAt = enrollment.passStartedAt ?? now;

		await tx
			.update(enrollments)
			.set({
				status: "active",
				passStartedAt: nextPassStartedAt,
				passExpiresAt: newPassExpiresAt,
			})
			.where(eq(enrollments.id, enrollment.id));

		// Ensure the extended learner is placed in an eligible open Batch
		const placementResult = await placeEnrollmentInOpenBatch(
			{
				enrollmentId: enrollment.id,
				careerTrackId: enrollment.careerTrackId,
				actorUserId: adminUserId,
			},
			tx,
		);

		const recalc = await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate: now,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "pass_extension",
				actorUserId: adminUserId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: "subscription.pass_extended",
				metadata: {
					careerTrackId: enrollment.careerTrackId,
					learnerUserId: enrollment.userId,
					extensionDays: input.extensionDays,
					reasonCategory: input.reasonCategory,
					reason: input.reason,
					previousPassExpiresAt: previousPassExpiresAt?.toISOString() ?? null,
					newPassExpiresAt: newPassExpiresAt.toISOString(),
					reactivatedFromExpired,
					resolvedReviewRequestId,
					batchId: placementResult.batch.id,
					autoCreatedBatch: placementResult.autoCreatedBatch,
				},
			},
			tx,
		);

		return {
			enrollment: {
				id: placementResult.enrollment.id,
				userId: placementResult.enrollment.userId,
				careerTrackId: placementResult.enrollment.careerTrackId,
				accessTier: placementResult.enrollment.accessTier,
				status: placementResult.enrollment.status,
				passStartedAt: placementResult.enrollment.passStartedAt,
				previousPassExpiresAt,
				passExpiresAt: newPassExpiresAt,
				batchId: placementResult.enrollment.batchId,
				mockInterviewUnlocked: recalc.snapshot.gates.mockInterviewUnlocked,
				verifiedJobsUnlocked: recalc.snapshot.gates.verifiedJobsUnlocked,
			},
			extension: {
				extensionDays: input.extensionDays,
				reasonCategory: input.reasonCategory,
				reason: input.reason,
				reactivatedFromExpired,
				resolvedReviewRequestId,
			},
			batchPlacement: {
				batch: {
					id: placementResult.batch.id,
					name: placementResult.batch.name,
					code: placementResult.batch.code,
					status: placementResult.batch.status,
					startDate: placementResult.batch.startDate,
					endDate: placementResult.batch.endDate,
				},
				autoCreatedBatch: placementResult.autoCreatedBatch,
				alreadyPlaced: placementResult.alreadyPlaced,
			},
		};
	});
}

export interface SyncEnrollmentExpiryResult {
	enrollmentId: string;
	transitionedToExpired: boolean;
	status: Enrollment["status"];
	passExpiresAt: Date | null;
	scorePreserved: {
		readinessScore: number;
		preMentorScore: number;
		mentorScore: number | null;
		decaySuspended: boolean;
		mockInterviewUnlocked: boolean;
		verifiedJobsUnlocked: boolean;
	};
}

/**
 * Transitions an elapsed paid-pass enrollment to `expired` while preserving score history,
 * achievements, valid Readiness Passports, and Verified Jobs eligibility (Doc §7.17).
 */
export async function syncEnrollmentPassExpiry(
	enrollmentId: string,
	actorUserId?: string | null,
	asOfDate: Date = new Date(),
): Promise<SyncEnrollmentExpiryResult> {
	const db = getDb();

	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = rows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		const elapsed =
			enrollment.accessTier === "paid_pass" &&
			enrollment.status === "active" &&
			enrollment.passExpiresAt !== null &&
			enrollment.passExpiresAt.getTime() <= asOfDate.getTime();

		let transitionedToExpired = false;
		if (elapsed) {
			await tx
				.update(enrollments)
				.set({ status: "expired" })
				.where(eq(enrollments.id, enrollment.id));
			transitionedToExpired = true;
		}

		const recalc = await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		if (transitionedToExpired) {
			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: actorUserId ?? null,
					targetType: "enrollment",
					targetId: enrollment.id,
					action: "subscription.pass_expired_score_preserved",
					metadata: {
						careerTrackId: enrollment.careerTrackId,
						passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
						preservedReadinessScore: recalc.snapshot.scores.readinessScore,
						preservedPreMentorScore: recalc.snapshot.scores.preMentorScore,
						preservedMentorScore: recalc.snapshot.scores.mentorScore,
						verifiedJobsUnlocked: recalc.snapshot.gates.verifiedJobsUnlocked,
						decaySuspended: recalc.snapshot.passState.decaySuspended,
					},
				},
				tx,
			);
		}

		return {
			enrollmentId: enrollment.id,
			transitionedToExpired,
			status: transitionedToExpired ? "expired" : enrollment.status,
			passExpiresAt: enrollment.passExpiresAt,
			scorePreserved: {
				readinessScore: recalc.snapshot.scores.readinessScore,
				preMentorScore: recalc.snapshot.scores.preMentorScore,
				mentorScore: recalc.snapshot.scores.mentorScore,
				decaySuspended: recalc.snapshot.passState.decaySuspended,
				mockInterviewUnlocked: recalc.snapshot.gates.mockInterviewUnlocked,
				verifiedJobsUnlocked: recalc.snapshot.gates.verifiedJobsUnlocked,
			},
		};
	});
}

/**
 * Batch helper reusable by Stage 16 scheduled background jobs to expire elapsed
 * 3-Month Passes while preserving score history and Verified Jobs eligibility (Doc §7.17).
 */
export async function syncExpiredEnrollmentPasses(
	asOfDate: Date = new Date(),
): Promise<{ processedCount: number; expiredEnrollmentIds: string[] }> {
	const db = getDb();
	const dueRows = await db
		.select({ id: enrollments.id })
		.from(enrollments)
		.where(
			and(
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				lte(enrollments.passExpiresAt, asOfDate),
			),
		);

	const expiredEnrollmentIds: string[] = [];
	for (const row of dueRows) {
		const result = await syncEnrollmentPassExpiry(row.id, null, asOfDate);
		if (result.transitionedToExpired) {
			expiredEnrollmentIds.push(row.id);
		}
	}

	return {
		processedCount: dueRows.length,
		expiredEnrollmentIds,
	};
}

export const paymentService = {
	getPassPlans,
	initiatePassCheckout,
	verifyAndSettlePayment,
	handleSslCommerzCallback,
	handleSslCommerzIpn,
	getEnrollmentSubscriptionStatus,
	listMyPayments,
	listPaymentsAdmin,
	getPaymentById,
	requestPassRefund,
	processPassRefund,
	extendEnrollmentSubscription,
	syncEnrollmentPassExpiry,
	syncExpiredEnrollmentPasses,
};
