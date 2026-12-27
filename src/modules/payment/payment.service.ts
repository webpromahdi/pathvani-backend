import crypto from "node:crypto";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gt,
	gte,
	ilike,
	inArray,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { z } from "zod";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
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
import {
	addCalendarMonthsInDhaka,
	computeRemainingDaysInDhaka,
	diffCalendarDaysInDhaka,
} from "../../utils/dhaka-date.js";
import type { UserRole } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	placeEnrollmentInOpenBatch,
	SQUAD_ROOM_AVAILABLE,
} from "../batch/batch.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_THREE_MONTH_PASS_BENEFITS,
	subscriptionPlansPayloadSchema,
} from "../configuration/configuration.validation.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import { executeTwoPhasePassRefund } from "./payment-refund.helper.js";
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
	ReviewRiskPaymentResult,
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
	ReviewRiskPaymentInput,
	VerifyPaymentInput,
} from "./payment.validation.js";
import {
	extractSafePaymentMethodLabel,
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
	if (plan.serviceConditions && plan.serviceConditions.length > 0) {
		return [...plan.serviceConditions];
	}
	const months = plan.durationMonths ?? 3;
	return [
		`One-time payment of ${formatBdtFromPoisha(plan.pricePoisha)} ${plan.currency} valid for ${months} calendar months (Asia/Dhaka) with no automatic renewal.`,
		"No automatic renewal or recurring monthly debit. A new pass is required to resume paid preparation after expiry.",
		"Successful payment automatically places you into an eligible open Batch for your selected Career Track.",
		`Includes up to ${plan.maxProInterviewsTotal} professional Mock Interviews (${plan.maxProInterviewsPerWeek} per eligible week, ${plan.interviewDurationMinutes} minutes each). Unused weeks do not carry forward.`,
		"Purchasing a pass does not automatically unlock professional Mock Interviews; you must meet the Pre-Mentor Readiness Score and Chapter Checkpoint eligibility rules.",
		"Preparation pauses protect Consistency and Freshness but do not extend pass expiry.",
		"When a pass expires, your diagnostic results, score history, achievements, valid Readiness Passports, and eligible Verified Jobs access remain preserved, and score freshness decay is suspended.",
	];
}

function buildRefundPolicyDisclosure(plan: ThreeMonthPassPlanConfig): string {
	if (
		plan.refundPolicyDisclosure &&
		plan.refundPolicyDisclosure.trim().length > 0
	) {
		return plan.refundPolicyDisclosure;
	}
	return `Refund requests are eligible before completing ${plan.refundCutoffCompletedProInterviews} professional Mock Interviews under the active 3-Month Pass. Once ${plan.refundCutoffCompletedProInterviews} or more professional Mock Interviews are completed, standard refunds are unavailable except in verified Pathvani service-delivery failure cases (eligible for refund or subscription extension upon Platform Admin review).`;
}

function resolvePlanBenefits(plan: ThreeMonthPassPlanConfig) {
	if (plan.benefits && plan.benefits.length > 0) {
		return plan.benefits.map((b) => ({ id: b.id, label: b.label }));
	}
	return DEFAULT_THREE_MONTH_PASS_BENEFITS.map((b) => ({
		id: b.id,
		label: b.label,
	}));
}

function resolveIsTestMode(): boolean {
	const status = getPaymentGatewayStatus();
	return (
		status.activeDriverForOnlinePayments === "sandbox" ||
		status.sslCommerzEnvironment === "sandbox"
	);
}

function sanitizePayment(
	payment: Payment,
	extras?: {
		careerTrack?: { id: string; name: string; slug: string } | null;
		learner?: { id: string; fullName: string; email: string | null } | null;
	},
): SanitizedPaymentRecord {
	const metadata = readPaymentMetadata(payment);
	const paymentMethod =
		metadata.paymentMethod ??
		metadata.gatewayProof?.paymentMethodLabel ??
		extractSafePaymentMethodLabel(
			metadata.gatewayProof?.cardIssuer,
			metadata.gatewayProof?.cardType,
			metadata.gatewayProof?.cardBrand,
		);
	const record: SanitizedPaymentRecord = {
		id: payment.id,
		userId: payment.userId,
		enrollmentId: payment.enrollmentId,
		recruiterCompanyId: payment.recruiterCompanyId,
		paymentType: payment.paymentType,
		provider: payment.provider,
		paymentGateway: metadata.paymentGateway ?? "SSLCommerz",
		paymentMethod,
		providerRef: payment.providerRef,
		amountPoisha: payment.amountPoisha,
		amountBdt: formatBdtFromPoisha(payment.amountPoisha),
		currency: payment.currency,
		status: payment.status,
		settledAt: payment.settledAt,
		activatedAt:
			metadata.activatedAt ??
			(payment.status === "completed"
				? (payment.settledAt?.toISOString() ?? null)
				: null),
		expiresAt: metadata.expiresAt ?? null,
		cancelledByUser: metadata.cancelledByUser === true,
		riskReviewRequired: metadata.riskReviewRequired === true,
		riskTitle: metadata.riskTitle ?? metadata.gatewayProof?.riskTitle ?? null,
		createdAt: payment.createdAt,
		updatedAt: payment.updatedAt,
		gatewayDriver: metadata.gatewayDriver ?? null,
		gatewayUrl:
			payment.status === "pending" && metadata.riskReviewRequired !== true
				? (metadata.gatewayUrl ?? null)
				: null,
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
	const parsed = subscriptionPlansPayloadSchema.parse(config.payload);
	return {
		configId: config.id,
		configVersion: config.version,
		careerTrackId: config.careerTrackId,
		plan: parsed.threeMonthPass,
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
	let resolvedTrackId: string | undefined = query.careerTrackId;
	let resolvedTrackSlug: string | null = null;

	if (query.careerTrackId || query.careerTrackSlug) {
		const trackRows = await db
			.select({ id: careerTracks.id, slug: careerTracks.slug })
			.from(careerTracks)
			.where(
				query.careerTrackId
					? eq(careerTracks.id, query.careerTrackId)
					: eq(careerTracks.slug, query.careerTrackSlug as string),
			)
			.limit(1);

		const track = trackRows[0];
		if (!track) {
			throw new AppError(
				404,
				"CAREER_TRACK_NOT_FOUND",
				"Career Track not found.",
			);
		}
		resolvedTrackId = track.id;
		resolvedTrackSlug = track.slug;
	}

	const { configId, configVersion, careerTrackId, plan } =
		await resolveSubscriptionPlan(resolvedTrackId);
	const gateway = getPaymentGatewayStatus();

	return {
		configId,
		configVersion,
		careerTrackId,
		careerTrackSlug: resolvedTrackSlug,
		planName: plan.planName,
		durationMonths: plan.durationMonths,
		durationDays: plan.durationDays,
		pricePoisha: plan.pricePoisha,
		priceBdt: formatBdtFromPoisha(plan.pricePoisha),
		currency: plan.currency,
		paymentGateway: "SSLCommerz",
		autoRenewal: false,
		isIllustrative: plan.isIllustrative,
		isTestMode: resolveIsTestMode(),
		maxProInterviewsTotal: plan.maxProInterviewsTotal,
		maxProInterviewsPerWeek: plan.maxProInterviewsPerWeek,
		interviewDurationMinutes: plan.interviewDurationMinutes,
		refundCutoffCompletedProInterviews: plan.refundCutoffCompletedProInterviews,
		benefits: resolvePlanBenefits(plan),
		supportedProviders: SUPPORTED_PAYMENT_PROVIDERS,
		gateway,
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

	const learnerRows = await db
		.select({
			id: users.id,
			fullName: users.fullName,
			email: users.email,
			phone: users.phone,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const learner = learnerRows[0];
	if (!learner) {
		throw new AppError(404, "USER_NOT_FOUND", "Learner account not found.");
	}

	type PreflightResult =
		| {
				kind: "reused";
				payment: Payment;
				careerTrack: { id: string; name: string; slug: string };
				planResolution: Awaited<ReturnType<typeof resolveSubscriptionPlan>>;
		  }
		| {
				kind: "reconcile";
				existingPending: Payment;
				enrollment: Enrollment;
				careerTrack: { id: string; name: string; slug: string };
				planResolution: Awaited<ReturnType<typeof resolveSubscriptionPlan>>;
		  }
		| {
				kind: "proceed";
				enrollment: Enrollment;
				careerTrack: { id: string; name: string; slug: string };
				planResolution: Awaited<ReturnType<typeof resolveSubscriptionPlan>>;
		  };

	const runPreflight = async (): Promise<PreflightResult> => {
		return db.transaction(async (tx) => {
			const enrollmentRows = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, input.enrollmentId))
				.for("update")
				.limit(1);

			const enrollment = enrollmentRows[0];
			if (!enrollment) {
				throw new AppError(
					404,
					"ENROLLMENT_NOT_FOUND",
					"Enrollment not found.",
				);
			}

			if (enrollment.userId !== userId) {
				throw new AppError(
					403,
					"ENROLLMENT_ACCESS_DENIED",
					"You do not have permission to purchase a pass for this enrollment.",
				);
			}

			if (hasActivePaidPass(enrollment, now)) {
				throw new AppError(
					409,
					"ACTIVE_PASS_ALREADY_EXISTS",
					"This enrollment already has an active 3-Month Pass. Passes do not auto-renew; purchase a new pass after expiry.",
				);
			}

			const trackRows = await tx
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

			const planResolution = await resolveSubscriptionPlan(
				enrollment.careerTrackId,
			);

			const pendingRows = await tx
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
				.for("update");

			const riskHeld = pendingRows.find(
				(row) => readPaymentMetadata(row).riskReviewRequired === true,
			);
			if (riskHeld) {
				throw new AppError(
					409,
					"PAYMENT_UNDER_RISK_REVIEW",
					"A payment for this enrollment is currently under manual risk review.",
					[
						{ path: "paymentId", message: riskHeld.id },
						{ path: "providerRef", message: riskHeld.providerRef },
					],
				);
			}

			const staleIds: Payment[] = [];
			const freshPending: Payment[] = [];
			for (const row of pendingRows) {
				if (
					now.getTime() - row.createdAt.getTime() >
					IDEMPOTENCY_REUSE_WINDOW_MS
				) {
					staleIds.push(row);
				} else {
					freshPending.push(row);
				}
			}

			for (const stale of staleIds) {
				const staleMeta = readPaymentMetadata(stale);
				await tx
					.update(payments)
					.set({
						status: "failed",
						metadata: {
							...staleMeta,
							failureReason: "abandoned_superseded",
						},
					})
					.where(eq(payments.id, stale.id));
			}

			if (input.idempotencyKey) {
				const matchingPending = freshPending.find((row) => {
					const meta = readPaymentMetadata(row);
					return (
						meta.idempotencyKey === input.idempotencyKey &&
						typeof meta.gatewayUrl === "string" &&
						meta.gatewayUrl.length > 0
					);
				});

				if (matchingPending) {
					return {
						kind: "reused",
						payment: matchingPending,
						careerTrack: {
							id: careerTrack.id,
							name: careerTrack.name,
							slug: careerTrack.slug,
						},
						planResolution,
					};
				}
			}

			const existingFreshPending = freshPending[0];
			if (existingFreshPending) {
				return {
					kind: "reconcile",
					existingPending: existingFreshPending,
					enrollment,
					careerTrack: {
						id: careerTrack.id,
						name: careerTrack.name,
						slug: careerTrack.slug,
					},
					planResolution,
				};
			}

			return {
				kind: "proceed",
				enrollment,
				careerTrack: {
					id: careerTrack.id,
					name: careerTrack.name,
					slug: careerTrack.slug,
				},
				planResolution,
			};
		});
	};

	const preflight = await runPreflight();

	if (preflight.kind === "reused") {
		const existingPending = preflight.payment;
		const { configId, configVersion, plan } = preflight.planResolution;
		const meta = readPaymentMetadata(existingPending);
		const reusedDriver: PaymentGatewayDriver =
			meta.gatewayDriver ??
			(existingPending.provider === "manual_sandbox"
				? "sandbox"
				: "sslcommerz");
		const reusedSnapshot = meta.planSnapshot;
		return {
			payment: sanitizePayment(existingPending, {
				careerTrack: preflight.careerTrack,
			}),
			checkout: {
				gatewayDriver: reusedDriver,
				paymentGateway: "SSLCommerz",
				environment:
					reusedDriver === "sslcommerz" && getEnvConfig().SSL_COMMERZ_IS_LIVE
						? "live"
						: "sandbox",
				gatewaySessionKey: meta.gatewaySessionKey ?? null,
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
				durationMonths: reusedSnapshot?.durationMonths ?? plan.durationMonths,
				durationDays: reusedSnapshot?.durationDays ?? plan.durationDays,
				autoRenewal: false,
				isIllustrative: reusedSnapshot?.isIllustrative ?? plan.isIllustrative,
				refundCutoffCompletedProInterviews:
					reusedSnapshot?.refundCutoffCompletedProInterviews ??
					plan.refundCutoffCompletedProInterviews,
				refundPolicyDisclosure: buildRefundPolicyDisclosure(plan),
			},
		};
	}

	if (preflight.kind === "reconcile") {
		const existingPending = preflight.existingPending;
		const existingMeta = readPaymentMetadata(existingPending);
		const existingDriver: PaymentGatewayDriver =
			existingMeta.gatewayDriver ??
			(existingPending.provider === "manual_sandbox"
				? "sandbox"
				: "sslcommerz");

		if (existingDriver === "sslcommerz") {
			let reconciledTerminalFailure = false;
			try {
				const existingAdapter = resolvePaymentProvider(
					existingPending.provider,
					{ forceGatewayDriver: "sslcommerz" },
				);
				const verification = await existingAdapter.verifyPayment({
					paymentId: existingPending.id,
					provider: existingPending.provider,
					providerRef: existingPending.providerRef,
					expectedAmountPoisha: existingPending.amountPoisha,
					expectedCurrency: "BDT",
					source: "manual_verify",
				});

				if (verification.outcome === "completed") {
					await settlePassPurchaseAtomically({
						paymentId: existingPending.id,
						verification,
						actorUserId: userId,
					});
					throw new AppError(
						409,
						"ACTIVE_PASS_ALREADY_EXISTS",
						"Your previous payment was already confirmed and your 3-Month Pass is now active.",
					);
				}

				if (verification.outcome === "risk_hold") {
					await settlePassPurchaseAtomically({
						paymentId: existingPending.id,
						verification,
						actorUserId: userId,
					});
					throw new AppError(
						409,
						"PAYMENT_UNDER_RISK_REVIEW",
						"Your previous payment is under manual risk review by Pathvani.",
						[
							{ path: "paymentId", message: existingPending.id },
							{ path: "providerRef", message: existingPending.providerRef },
						],
					);
				}

				if (
					verification.outcome === "failed" ||
					verification.outcome === "cancelled"
				) {
					await settlePassPurchaseAtomically({
						paymentId: existingPending.id,
						verification,
						actorUserId: userId,
					});
					reconciledTerminalFailure = true;
				}
			} catch (err) {
				if (err instanceof AppError && err.statusCode === 409) {
					throw err;
				}
			}

			if (!reconciledTerminalFailure) {
				throw new AppError(
					409,
					"PENDING_PAYMENT_EXISTS",
					"A pending 3-Month Pass payment already exists for this enrollment. Verify or complete it before starting a new checkout.",
					[
						{ path: "paymentId", message: existingPending.id },
						{ path: "providerRef", message: existingPending.providerRef },
						...(existingMeta.gatewayUrl
							? [{ path: "gatewayUrl", message: existingMeta.gatewayUrl }]
							: []),
					],
				);
			}
		} else {
			throw new AppError(
				409,
				"PENDING_PAYMENT_EXISTS",
				"A pending 3-Month Pass payment already exists for this enrollment. Verify or complete it before starting a new checkout.",
				[
					{ path: "paymentId", message: existingPending.id },
					{ path: "providerRef", message: existingPending.providerRef },
					...(existingMeta.gatewayUrl
						? [{ path: "gatewayUrl", message: existingMeta.gatewayUrl }]
						: []),
				],
			);
		}
	}

	const { enrollment, careerTrack, planResolution } = preflight;
	const { configId, configVersion, plan } = planResolution;

	const adapter = resolvePaymentProvider(input.provider);
	const planSnapshot: PassPlanSnapshot = {
		configId,
		configVersion,
		planName: plan.planName,
		durationMonths: plan.durationMonths,
		durationDays: plan.durationDays,
		pricePoisha: plan.pricePoisha,
		currency: plan.currency,
		isIllustrative: plan.isIllustrative,
		maxProInterviewsTotal: plan.maxProInterviewsTotal,
		maxProInterviewsPerWeek: plan.maxProInterviewsPerWeek,
		interviewDurationMinutes: plan.interviewDurationMinutes,
		refundCutoffCompletedProInterviews: plan.refundCutoffCompletedProInterviews,
		autoRenewal: false,
	};

	const providerRef = generateProviderRef("PVN");
	const initialMetadata: PassPaymentMetadata = {
		gatewayDriver: adapter.gatewayDriver,
		paymentGateway: "SSLCommerz",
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
				careerTrack,
			}),
			checkout: {
				gatewayDriver: gatewayResult.gatewayDriver,
				paymentGateway: "SSLCommerz",
				environment: gatewayResult.environment,
				gatewaySessionKey: gatewayResult.sessionKey ?? null,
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
				durationMonths: plan.durationMonths,
				durationDays: plan.durationDays,
				autoRenewal: false,
				isIllustrative: plan.isIllustrative,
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

async function holdPaymentForRiskReviewInTx(params: {
	tx: DbOrTx;
	payment: Payment;
	verification: VerifyGatewayPaymentResult;
	actorUserId?: string | null;
	ipnSignatureVerified?: boolean | null;
	now: Date;
}): Promise<PaymentSettlementResult> {
	const { tx, payment, verification, actorUserId, ipnSignatureVerified, now } =
		params;
	const existingMeta = readPaymentMetadata(payment);
	const riskLevel = verification.riskLevel ?? 1;
	const riskTitle =
		verification.riskTitle ??
		verification.proof?.riskTitle ??
		"Flagged for risk review by SSLCommerz";

	let reviewRequestId = existingMeta.riskReviewRequestId;
	if (!reviewRequestId) {
		const existingTicketRows = await tx
			.select({ id: reviewRequests.id })
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.requestType, "payment_risk_review"),
					eq(reviewRequests.targetType, "payment"),
					eq(reviewRequests.targetId, payment.id),
				),
			)
			.limit(1);

		if (existingTicketRows[0]) {
			reviewRequestId = existingTicketRows[0].id;
		} else {
			const insertedTickets = await tx
				.insert(reviewRequests)
				.values({
					requestType: "payment_risk_review",
					targetType: "payment",
					targetId: payment.id,
					submittedByUserId: payment.userId,
					status: "open",
					reason: `SSLCommerz flagged transaction ${payment.providerRef} with risk_level=${riskLevel} (${riskTitle}).`,
					payload: {
						paymentId: payment.id,
						enrollmentId: payment.enrollmentId,
						providerRef: payment.providerRef,
						amountPoisha: payment.amountPoisha,
						currency: payment.currency,
						riskLevel,
						riskTitle,
						valId: verification.proof?.valId ?? null,
						bankTranId: verification.proof?.bankTranId ?? null,
					},
				})
				.returning({ id: reviewRequests.id });
			reviewRequestId = insertedTickets[0]?.id;
		}
	}

	const proofMetadata = {
		...(existingMeta.gatewayProof ?? {}),
		...(verification.proof ?? {}),
		...(ipnSignatureVerified !== undefined ? { ipnSignatureVerified } : {}),
	};

	const heldMetadata: PassPaymentMetadata = {
		...existingMeta,
		paymentGateway: "SSLCommerz",
		paymentMethod:
			verification.paymentMethodLabel ??
			existingMeta.paymentMethod ??
			verification.proof?.paymentMethodLabel ??
			null,
		gatewayProof: proofMetadata,
		riskReviewRequired: true,
		riskLevel,
		riskTitle,
		riskReviewRequestId: reviewRequestId,
		reconciledAt: now.toISOString(),
		failureReason:
			verification.failureReason ??
			`Payment held for manual risk review (risk_level=${riskLevel}).`,
	};

	const heldRows = await tx
		.update(payments)
		.set({
			status: "pending",
			metadata: heldMetadata,
		})
		.where(eq(payments.id, payment.id))
		.returning();

	const heldPayment = heldRows[0] ?? payment;

	await recordAuditLog(
		{
			category: "security",
			actorUserId: actorUserId ?? payment.userId,
			targetType: "payment",
			targetId: payment.id,
			action: "payment.risk_hold",
			metadata: {
				enrollmentId: payment.enrollmentId,
				providerRef: payment.providerRef,
				amountPoisha: payment.amountPoisha,
				riskLevel,
				riskTitle,
				reviewRequestId: reviewRequestId ?? null,
			},
		},
		tx,
	);

	return {
		payment: sanitizePayment(heldPayment),
		alreadySettled: false,
		outcome: "under_review",
		passActivated: false,
		riskReviewRequestId: reviewRequestId ?? null,
		enrollment: null,
		batchPlacement: null,
	};
}

async function activateVerifiedPassInTx(params: {
	tx: DbOrTx;
	payment: Payment;
	enrollment: Enrollment;
	finalProvider: Payment["provider"];
	proofMetadata: PassPaymentMetadata["gatewayProof"];
	paymentMethodLabel?: string | null;
	actorUserId?: string | null;
	settledVia: string;
	extraMetadata?: Partial<PassPaymentMetadata>;
	now: Date;
}): Promise<PaymentSettlementResult> {
	const {
		tx,
		payment,
		enrollment,
		finalProvider,
		proofMetadata,
		paymentMethodLabel,
		actorUserId,
		settledVia,
		extraMetadata,
		now,
	} = params;
	const existingMeta = readPaymentMetadata(payment);

	const resolvedPlan =
		existingMeta.planSnapshot?.durationMonths !== undefined
			? null
			: (await resolveSubscriptionPlan(enrollment.careerTrackId)).plan;
	const durationMonths =
		existingMeta.planSnapshot?.durationMonths ??
		resolvedPlan?.durationMonths ??
		3;
	const durationDays =
		existingMeta.planSnapshot?.durationDays ?? resolvedPlan?.durationDays ?? 90;

	const passStartedAt = now;
	const passExpiresAt = addCalendarMonthsInDhaka(passStartedAt, durationMonths);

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
			actorUserId: actorUserId ?? payment.userId,
		},
		tx,
	);

	const resolvedPaymentMethod =
		paymentMethodLabel ??
		existingMeta.paymentMethod ??
		proofMetadata?.paymentMethodLabel ??
		extractSafePaymentMethodLabel(
			proofMetadata?.cardIssuer,
			proofMetadata?.cardType,
			proofMetadata?.cardBrand,
		);

	const updatedPaymentMetadata: PassPaymentMetadata = {
		...existingMeta,
		...extraMetadata,
		paymentGateway: "SSLCommerz",
		paymentMethod: resolvedPaymentMethod,
		activatedAt: passStartedAt.toISOString(),
		expiresAt: passExpiresAt.toISOString(),
		gatewayProof: proofMetadata,
		failureReason: undefined,
		cancelledByUser: false,
		riskReviewRequired: false,
		reconciledAt: now.toISOString(),
		batchPlacement: {
			batchId: placementResult.batch.id,
			batchCode: placementResult.batch.code,
			batchName: placementResult.batch.name,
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
			actorUserId: actorUserId ?? payment.userId,
			targetType: "enrollment",
			targetId: enrollment.id,
			action: "payment.pass_activated",
			metadata: {
				paymentId: settledPayment.id,
				provider: settledPayment.provider,
				paymentMethod: resolvedPaymentMethod,
				gatewayDriver: existingMeta.gatewayDriver ?? null,
				providerRef: settledPayment.providerRef,
				amountPoisha: settledPayment.amountPoisha,
				currency: settledPayment.currency,
				durationMonths,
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
			mockInterviewUnlocked: recalcResult.snapshot.gates.mockInterviewUnlocked,
			verifiedJobsUnlocked: recalcResult.snapshot.gates.verifiedJobsUnlocked,
		},
		batchPlacement: {
			batch: batchSummary,
			autoCreatedBatch: placementResult.autoCreatedBatch,
			alreadyPlaced: placementResult.alreadyPlaced,
		},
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

		if (params.verification.outcome === "risk_hold") {
			return holdPaymentForRiskReviewInTx({
				tx,
				payment,
				verification: params.verification,
				actorUserId: params.actorUserId,
				ipnSignatureVerified: params.ipnSignatureVerified,
				now,
			});
		}

		if (!params.verification.verified) {
			const failureReason =
				params.verification.failureReason ?? "Payment verification failed.";
			const isSecurityMismatch =
				failureReason.startsWith("AMOUNT_OR_CURRENCY_MISMATCH") ||
				failureReason.startsWith("REFERENCE_MISMATCH");

			const updatedMeta: PassPaymentMetadata = {
				...existingMeta,
				paymentGateway: "SSLCommerz",
				failureReason,
				cancelledByUser:
					params.verification.cancelledByUser === true ||
					params.verification.outcome === "cancelled",
				reconciledAt: now.toISOString(),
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
					category: isSecurityMismatch ? "security" : "admin_action",
					actorUserId: params.actorUserId ?? payment.userId,
					targetType: "payment",
					targetId: payment.id,
					action: isSecurityMismatch
						? "payment.validation_mismatch"
						: params.verification.outcome === "cancelled"
							? "payment.checkout_cancelled"
							: "payment.verification_failed",
					metadata: {
						enrollmentId: payment.enrollmentId,
						provider: payment.provider,
						providerRef: payment.providerRef,
						outcome: params.verification.outcome,
						failureReason,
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
						paymentGateway: "SSLCommerz",
						paymentMethod:
							params.verification.paymentMethodLabel ??
							existingMeta.paymentMethod ??
							null,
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

		return activateVerifiedPassInTx({
			tx,
			payment,
			enrollment,
			finalProvider,
			proofMetadata,
			paymentMethodLabel: params.verification.paymentMethodLabel,
			actorUserId: params.actorUserId,
			settledVia,
			now,
		});
	});
}

export async function reviewRiskHeldPayment(
	paymentId: string,
	adminUserId: string,
	input: ReviewRiskPaymentInput,
): Promise<ReviewRiskPaymentResult> {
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

		const meta = readPaymentMetadata(payment);
		if (payment.status !== "pending" || meta.riskReviewRequired !== true) {
			throw new AppError(
				409,
				"PAYMENT_NOT_RISK_HELD",
				"This payment is not currently held for manual risk review.",
			);
		}

		let reviewRequestId: string | null = meta.riskReviewRequestId ?? null;
		if (reviewRequestId) {
			const ticketRows = await tx
				.select()
				.from(reviewRequests)
				.where(eq(reviewRequests.id, reviewRequestId))
				.for("update")
				.limit(1);
			if (!ticketRows[0]) {
				reviewRequestId = null;
			}
		}

		if (input.decision === "reject") {
			if (reviewRequestId) {
				await tx
					.update(reviewRequests)
					.set({
						status: "rejected",
						assignedAdminId: adminUserId,
						resolutionNote: input.resolutionNote,
						resolvedAt: now,
					})
					.where(eq(reviewRequests.id, reviewRequestId));
			}

			const rejectedRows = await tx
				.update(payments)
				.set({
					status: "failed",
					metadata: {
						...meta,
						riskReviewRequired: false,
						riskClearedByAdminId: adminUserId,
						riskClearedAt: now.toISOString(),
						resolutionNote: input.resolutionNote,
						failureReason: `Rejected during manual risk review: ${input.resolutionNote}`,
					},
				})
				.where(eq(payments.id, payment.id))
				.returning();

			const rejectedPayment = rejectedRows[0] ?? payment;

			await recordAuditLog(
				{
					category: "security",
					actorUserId: adminUserId,
					targetType: "payment",
					targetId: payment.id,
					action: "payment.risk_review_rejected",
					metadata: {
						enrollmentId: payment.enrollmentId,
						providerRef: payment.providerRef,
						reviewRequestId,
						resolutionNote: input.resolutionNote,
					},
				},
				tx,
			);

			return {
				decision: "rejected",
				payment: sanitizePayment(rejectedPayment),
				reviewRequestId,
				passActivated: false,
				enrollment: null,
				batchPlacement: null,
			};
		}

		if (!payment.enrollmentId) {
			throw new AppError(
				409,
				"ENROLLMENT_NOT_LINKED",
				"Risk-held payment is not linked to an enrollment.",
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

		if (hasActivePaidPass(enrollment, now)) {
			throw new AppError(
				409,
				"ACTIVE_PASS_ALREADY_EXISTS",
				"This enrollment already has an active 3-Month Pass.",
			);
		}

		if (reviewRequestId) {
			await tx
				.update(reviewRequests)
				.set({
					status: "approved",
					assignedAdminId: adminUserId,
					resolutionNote: input.resolutionNote,
					resolvedAt: now,
				})
				.where(eq(reviewRequests.id, reviewRequestId));
		}

		const activated = await activateVerifiedPassInTx({
			tx,
			payment,
			enrollment,
			finalProvider: payment.provider,
			proofMetadata: meta.gatewayProof,
			paymentMethodLabel: meta.paymentMethod,
			actorUserId: adminUserId,
			settledVia: "admin_risk_review",
			extraMetadata: {
				riskClearedByAdminId: adminUserId,
				riskClearedAt: now.toISOString(),
				resolutionNote: input.resolutionNote,
			},
			now,
		});

		await recordAuditLog(
			{
				category: "security",
				actorUserId: adminUserId,
				targetType: "payment",
				targetId: payment.id,
				action: "payment.risk_review_approved",
				metadata: {
					enrollmentId: enrollment.id,
					providerRef: payment.providerRef,
					reviewRequestId,
					resolutionNote: input.resolutionNote,
				},
			},
			tx,
		);

		return {
			decision: "approved",
			payment: activated.payment,
			reviewRequestId,
			passActivated: activated.passActivated,
			enrollment: activated.enrollment,
			batchPlacement: activated.batchPlacement,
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
	if (payment.status === "pending" && metadata.riskReviewRequired === true) {
		return {
			payment: sanitizePayment(payment),
			alreadySettled: false,
			outcome: "under_review",
			passActivated: false,
			riskReviewRequestId: metadata.riskReviewRequestId ?? null,
			enrollment: null,
			batchPlacement: null,
		};
	}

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
	redirectStatus:
		| "paid"
		| "failed"
		| "cancelled"
		| "pending"
		| "under_review"
		| "error";
	paymentId: string;
	enrollmentId: string;
	tranId: string;
}

export interface CallbackFailureSettlementDecision {
	shouldSettle: boolean;
	redirectStatus: SslCommerzCallbackResult["redirectStatus"];
	verification?: VerifyGatewayPaymentResult;
}

/**
 * Prevents unauthenticated unsigned browser redirect callbacks (`status=fail|cancel`)
 * from cancelling live SSLCommerz pending checkouts without server-to-server confirmation.
 */
export async function resolveCallbackFailureSettlement(params: {
	status: "fail" | "cancel";
	gatewayDriver: PaymentGatewayDriver;
	ipnSignatureVerified: boolean | null;
	provider: Payment["provider"];
	providerRef: string;
	paymentId: string;
	expectedAmountPoisha: number;
	body: Record<string, unknown>;
	verifyWithGateway: () => Promise<VerifyGatewayPaymentResult>;
}): Promise<CallbackFailureSettlementDecision> {
	const outcome = params.status === "cancel" ? "cancelled" : "failed";

	// Signed SSLCommerz callbacks and local sandbox flows can settle directly
	if (
		params.ipnSignatureVerified === true ||
		params.gatewayDriver === "sandbox"
	) {
		return {
			shouldSettle: true,
			redirectStatus: outcome,
			verification: {
				verified: false,
				outcome,
				resolvedProvider: params.provider,
				cancelledByUser: outcome === "cancelled",
				failureReason:
					outcome === "cancelled"
						? "Payment was cancelled by learner on SSLCommerz."
						: typeof params.body.error === "string" && params.body.error.trim()
							? params.body.error.trim()
							: "Payment failed on SSLCommerz.",
			},
		};
	}

	// Unsigned live SSLCommerz fail/cancel redirect: confirm server-to-server before mutating DB
	let gatewayVerification: VerifyGatewayPaymentResult;
	try {
		gatewayVerification = await params.verifyWithGateway();
	} catch {
		return {
			shouldSettle: false,
			redirectStatus: "pending",
		};
	}

	if (gatewayVerification.outcome === "pending") {
		return {
			shouldSettle: false,
			redirectStatus: "pending",
		};
	}

	return {
		shouldSettle: true,
		redirectStatus:
			gatewayVerification.outcome === "completed"
				? "paid"
				: gatewayVerification.outcome === "risk_hold"
					? "under_review"
					: gatewayVerification.outcome,
		verification: {
			...gatewayVerification,
			cancelledByUser:
				gatewayVerification.cancelledByUser ??
				gatewayVerification.outcome === "cancelled",
		},
	};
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

	if (
		payment.status === "pending" &&
		readPaymentMetadata(payment).riskReviewRequired === true
	) {
		return {
			redirectStatus: "under_review",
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
	if (ipnSignatureVerified === false) {
		await recordAuditLog({
			category: "security",
			actorUserId: null,
			targetType: "payment",
			targetId: payment.id,
			action: "payment.callback_invalid_signature",
			metadata: {
				providerRef: payment.providerRef,
				status,
			},
		});
		return {
			redirectStatus: "error",
			paymentId: payment.id,
			enrollmentId: payment.enrollmentId ?? "",
			tranId: payment.providerRef,
		};
	}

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
		const paymentMeta = readPaymentMetadata(payment);
		const gatewayDriver: PaymentGatewayDriver =
			paymentMeta.gatewayDriver ??
			(payment.provider === "manual_sandbox" ? "sandbox" : "sslcommerz");

		const decision = await resolveCallbackFailureSettlement({
			status,
			gatewayDriver,
			ipnSignatureVerified,
			provider: payment.provider,
			providerRef: payment.providerRef,
			paymentId: payment.id,
			expectedAmountPoisha: payment.amountPoisha,
			body: params.body,
			verifyWithGateway: async () => {
				const adapter = resolvePaymentProvider(payment.provider, {
					forceGatewayDriver: "sslcommerz",
				});
				return adapter.verifyPayment({
					paymentId: payment.id,
					provider: payment.provider,
					providerRef: payment.providerRef,
					expectedAmountPoisha: payment.amountPoisha,
					expectedCurrency: "BDT",
					source: "sslcommerz_callback",
				});
			},
		});

		if (!decision.shouldSettle || !decision.verification) {
			await recordAuditLog({
				category: "security",
				actorUserId: null,
				targetType: "payment",
				targetId: payment.id,
				action: "payment.callback_unsigned_failure_unconfirmed",
				metadata: {
					providerRef: payment.providerRef,
					reportedStatus: status,
				},
			});
			return {
				redirectStatus: decision.redirectStatus,
				paymentId: payment.id,
				enrollmentId: payment.enrollmentId ?? "",
				tranId: payment.providerRef,
			};
		}

		const settlement = await settlePassPurchaseAtomically({
			paymentId: payment.id,
			verification: decision.verification,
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

	const ipnSignatureVerified = verifySslCommerzIpnSignature(body);
	const db = getDb();

	if (ipnSignatureVerified === false) {
		try {
			let matchedPaymentId: string | null = null;
			if (tranId) {
				const rows = await db
					.select({ id: payments.id })
					.from(payments)
					.where(eq(payments.providerRef, tranId))
					.limit(1);
				matchedPaymentId = rows[0]?.id ?? null;
			}
			await recordAuditLog({
				category: "security",
				actorUserId: null,
				targetType: "payment",
				targetId: matchedPaymentId,
				action: "payment.ipn_invalid_signature",
				metadata: {
					tranId: tranId || null,
					ipnStatus: ipnStatus || null,
					signatureVerified: false,
				},
			});
		} catch {
			// Still reject forged signatures with 400 even if audit logging is temporarily unavailable
		}
		throw new AppError(
			400,
			"INVALID_IPN_SIGNATURE",
			"SSLCommerz IPN signature verification failed.",
		);
	}

	let payment: Payment | undefined;
	if (tranId) {
		const rows = await db
			.select()
			.from(payments)
			.where(eq(payments.providerRef, tranId))
			.limit(1);
		payment = rows[0];
	}

	if (!tranId) {
		return {
			received: true,
			matched: false,
			action: "ignored_missing_tran_id",
		};
	}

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
	inputEnrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<EnrollmentSubscriptionStatus> {
	const db = getDb();

	// Lazy single-enrollment expiry sync so API reads never return stale "active" between hourly job ticks
	let enrollment = inputEnrollment;
	if (
		enrollment.accessTier === "paid_pass" &&
		enrollment.status === "active" &&
		enrollment.passExpiresAt !== null &&
		enrollment.passExpiresAt.getTime() <= asOfDate.getTime()
	) {
		await syncEnrollmentPassExpiry(enrollment.id, null, asOfDate);
		const refreshed = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.limit(1);
		if (refreshed[0]) {
			enrollment = refreshed[0];
		}
	}

	const [
		trackRows,
		batchRows,
		batchCountRows,
		latestPassPaymentRows,
		activePassportsRows,
		diagnosticReportRows,
		planResolution,
	] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
				category: careerTracks.category,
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
						careerTrackId: batches.careerTrackId,
						capacity: batches.capacity,
						status: batches.status,
						startDate: batches.startDate,
						endDate: batches.endDate,
					})
					.from(batches)
					.where(eq(batches.id, enrollment.batchId))
					.limit(1)
			: Promise.resolve([]),
		enrollment.batchId
			? db
					.select({ total: count() })
					.from(enrollments)
					.where(eq(enrollments.batchId, enrollment.batchId))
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
		db
			.select({ id: diagnosticReports.id })
			.from(diagnosticReports)
			.where(
				and(
					eq(diagnosticReports.enrollmentId, enrollment.id),
					eq(diagnosticReports.analysisStatus, "completed"),
				),
			)
			.limit(1),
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

	const daysRemaining = activePaidPass
		? computeRemainingDaysInDhaka(enrollment.passExpiresAt, asOfDate)
		: 0;

	const pendingPassPayment =
		latestPassPaymentRows.find((row) => row.status === "pending") ?? null;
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
	const diagnosticResultsAvailable = Boolean(diagnosticReportRows[0]);
	const careerTrack = trackRows[0] ?? null;
	const paymentTrackExtra = careerTrack
		? { id: careerTrack.id, name: careerTrack.name, slug: careerTrack.slug }
		: null;

	const rawBatch = batchRows[0] ?? null;
	const batchEnrolledCount = batchCountRows[0]?.total ?? 0;
	const batchSummary: EnrollmentBatchSummary | null = rawBatch
		? {
				id: rawBatch.id,
				name: rawBatch.name,
				code: rawBatch.code,
				status: rawBatch.status,
				startDate: rawBatch.startDate,
				endDate: rawBatch.endDate,
				careerTrackId: rawBatch.careerTrackId,
				careerTrackSlug: careerTrack?.slug,
				careerTrackName: careerTrack?.name,
				capacity: rawBatch.capacity,
				enrolledCount: batchEnrolledCount,
				remainingCapacity: Math.max(0, rawBatch.capacity - batchEnrolledCount),
				joinedAt:
					enrollment.batchJoinedAt ??
					enrollment.passStartedAt ??
					enrollment.updatedAt,
				cycleDurationDays: rawBatch.endDate
					? Math.max(
							1,
							diffCalendarDaysInDhaka(rawBatch.startDate, rawBatch.endDate),
						)
					: activePlan.durationDays,
				squadRoomAvailable: SQUAD_ROOM_AVAILABLE,
			}
		: null;

	return {
		enrollmentId: enrollment.id,
		careerTrack,
		batch: batchSummary,
		accessTier: enrollment.accessTier,
		enrollmentStatus: enrollment.status,
		subscriptionState,
		hasActivePaidPass: activePaidPass,
		isPassExpired: passExpired,
		passStartedAt: enrollment.passStartedAt,
		passExpiresAt: enrollment.passExpiresAt,
		daysRemaining,
		autoRenewal: false,
		canPurchaseNewPass: enrollment.accessTier === "free" && !pendingPassPayment,
		canRepurchasePass: passExpired && !pendingPassPayment,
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
		preservedOnExpiry: {
			diagnosticResultsAvailable,
			scoreHistoryPreserved: true,
			validPassportsPreserved: activeReadinessPassportsCount > 0,
			verifiedJobsEligible: enrollment.verifiedJobsUnlocked,
		},
		activePlanOffer: {
			configId: planResolution.configId,
			configVersion: planResolution.configVersion,
			planName: activePlan.planName,
			durationMonths: activePlan.durationMonths,
			durationDays: activePlan.durationDays,
			pricePoisha: activePlan.pricePoisha,
			priceBdt: formatBdtFromPoisha(activePlan.pricePoisha),
			currency: activePlan.currency,
			paymentGateway: "SSLCommerz",
			isIllustrative: activePlan.isIllustrative,
			isTestMode: resolveIsTestMode(),
			benefits: resolvePlanBenefits(activePlan),
			refundCutoffCompletedProInterviews:
				activePlan.refundCutoffCompletedProInterviews,
		},
		serviceConditions: buildServiceConditions(activePlan),
		refundPolicyDisclosure: buildRefundPolicyDisclosure(activePlan),
		refundEligibility,
		pendingPayment: pendingPassPayment
			? sanitizePayment(pendingPassPayment, { careerTrack: paymentTrackExtra })
			: null,
		latestCompletedPayment: latestCompletedPassPayment
			? sanitizePayment(latestCompletedPassPayment, {
					careerTrack: paymentTrackExtra,
				})
			: null,
		latestPassPayment: latestAnyPassPayment
			? sanitizePayment(latestAnyPassPayment, {
					careerTrack: paymentTrackExtra,
				})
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

export function buildAdminPaymentSearchClause(
	db: ReturnType<typeof getDb>,
	search: string,
): SQL | undefined {
	const pattern = `%${escapeIlikePattern(search)}%`;
	return or(
		ilike(payments.providerRef, pattern),
		exists(
			db
				.select({ one: sql`1` })
				.from(users)
				.where(
					and(
						eq(users.id, payments.userId),
						or(ilike(users.email, pattern), ilike(users.fullName, pattern)),
					),
				),
		),
	);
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
		const searchClause = buildAdminPaymentSearchClause(db, query.search);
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
					"Only completed payments can be refunded or have refund requests processed.",
				);
			}

			const metadata = readPaymentMetadata(payment);
			if (metadata.refundInProgressAt || metadata.pendingRefundPaymentId) {
				throw new AppError(
					409,
					"REFUND_ALREADY_IN_PROGRESS",
					"A refund is already in progress for this payment and cannot be rejected.",
				);
			}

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

	// Load fallback plan cutoff outside the FOR UPDATE transaction to avoid pool contention
	const preflightPaymentRows = await db
		.select({ enrollmentId: payments.enrollmentId })
		.from(payments)
		.where(eq(payments.id, paymentId))
		.limit(1);
	let preflightTrackId: string | null = null;
	if (preflightPaymentRows[0]?.enrollmentId) {
		const trackRows = await db
			.select({ careerTrackId: enrollments.careerTrackId })
			.from(enrollments)
			.where(eq(enrollments.id, preflightPaymentRows[0].enrollmentId))
			.limit(1);
		preflightTrackId = trackRows[0]?.careerTrackId ?? null;
	}
	const fallbackCutoff = (await resolveSubscriptionPlan(preflightTrackId)).plan
		.refundCutoffCompletedProInterviews;

	interface RefundClaim {
		originalPaymentId: string;
		originalProvider: Payment["provider"];
		originalProviderRef: string;
		bankTranId?: string;
		gatewayDriver: PaymentGatewayDriver;
		refundPaymentId: string;
		refundProviderRef: string;
		refundAmountPoisha: number;
		completedCount: number;
		cutoff: number;
	}

	return executeTwoPhasePassRefund<RefundClaim, ProcessRefundResult>({
		claimRefundInTx: async () =>
			db.transaction(async (tx) => {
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
				if (original.paymentType !== "pass_purchase") {
					throw new AppError(
						409,
						"PAYMENT_NOT_REFUNDABLE",
						"Only 3-Month Pass purchase payments can be refunded.",
					);
				}
				if (original.status === "refunded") {
					throw new AppError(
						409,
						"PAYMENT_ALREADY_REFUNDED",
						"This payment has already been refunded.",
					);
				}
				if (original.status !== "completed") {
					throw new AppError(
						409,
						"PAYMENT_NOT_REFUNDABLE",
						"Only completed payments can be refunded or have refund requests processed.",
					);
				}

				const originalMeta = readPaymentMetadata(original);
				if (
					originalMeta.refundInProgressAt ||
					originalMeta.pendingRefundPaymentId
				) {
					throw new AppError(
						409,
						"REFUND_ALREADY_IN_PROGRESS",
						"A refund is already in progress for this payment.",
					);
				}

				let lockedEnrollment: Enrollment | null = null;
				if (original.enrollmentId) {
					const enrollmentRows = await tx
						.select()
						.from(enrollments)
						.where(eq(enrollments.id, original.enrollmentId))
						.for("update")
						.limit(1);
					lockedEnrollment = enrollmentRows[0] ?? null;
				}

				const cutoff =
					originalMeta.planSnapshot?.refundCutoffCompletedProInterviews ??
					fallbackCutoff;
				const completedCount = lockedEnrollment
					? await countCompletedProInterviewsInWindow(
							tx,
							lockedEnrollment.id,
							original.settledAt ??
								lockedEnrollment.passStartedAt ??
								original.createdAt,
						)
					: 0;

				if (
					completedCount >= cutoff &&
					!input.overrideCutoffForServiceFailure
				) {
					throw new AppError(
						409,
						"REFUND_CUTOFF_EXCEEDED",
						`Learner has completed ${completedCount}/${cutoff} professional Mock Interviews. Approve only with overrideCutoffForServiceFailure: true for verified service failures.`,
					);
				}

				const refundAmountPoisha =
					input.refundAmountPoisha ?? original.amountPoisha;
				if (refundAmountPoisha > original.amountPoisha) {
					throw new AppError(
						422,
						"INVALID_REFUND_AMOUNT",
						`Refund amount (${refundAmountPoisha} poisha) cannot exceed the original payment amount (${original.amountPoisha} poisha).`,
					);
				}

				const gatewayDriver: PaymentGatewayDriver =
					originalMeta.gatewayDriver ??
					(original.provider === "manual_sandbox" ? "sandbox" : "sslcommerz");

				const refundProviderRef = generateProviderRef("REF");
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
						status: "pending",
						settledAt: null,
						metadata: {
							gatewayDriver,
							originalPaymentId: original.id,
							originalProviderRef: original.providerRef,
							processedByAdminId: adminUserId,
							resolutionNote: input.resolutionNote,
							overrideCutoffForServiceFailure:
								input.overrideCutoffForServiceFailure,
							initiatedAt: now.toISOString(),
						} satisfies PassPaymentMetadata,
					})
					.returning();

				const pendingRefund = insertedRefundRows[0];
				if (!pendingRefund) {
					throw new AppError(
						500,
						"REFUND_RECORD_CREATE_FAILED",
						"Failed to persist pending pass_refund payment record.",
					);
				}

				await tx
					.update(payments)
					.set({
						metadata: {
							...originalMeta,
							refundInProgressAt: now.toISOString(),
							pendingRefundPaymentId: pendingRefund.id,
							pendingRefundProviderRef: refundProviderRef,
						},
					})
					.where(eq(payments.id, original.id));

				return {
					originalPaymentId: original.id,
					originalProvider: original.provider,
					originalProviderRef: original.providerRef,
					bankTranId: originalMeta.gatewayProof?.bankTranId,
					gatewayDriver,
					refundPaymentId: pendingRefund.id,
					refundProviderRef,
					refundAmountPoisha,
					completedCount,
					cutoff,
				};
			}),

		callGatewayRefund: async (claim) => {
			const adapter = resolvePaymentProvider(claim.originalProvider, {
				forceGatewayDriver: claim.gatewayDriver,
			});
			return adapter.initiateRefund({
				paymentId: claim.originalPaymentId,
				originalProviderRef: claim.originalProviderRef,
				refundProviderRef: claim.refundProviderRef,
				bankTranId: claim.bankTranId,
				refundAmountPoisha: claim.refundAmountPoisha,
				currency: "BDT",
				refundRemarks: input.resolutionNote,
			});
		},

		releaseClaimOnGatewayFailureInTx: async (claim, failureReason) => {
			const failedAt = new Date().toISOString();
			await db.transaction(async (tx) => {
				const origRows = await tx
					.select()
					.from(payments)
					.where(eq(payments.id, claim.originalPaymentId))
					.for("update")
					.limit(1);
				const orig = origRows[0];
				if (orig) {
					const {
						refundInProgressAt: _inProgress,
						pendingRefundPaymentId: _pendingId,
						pendingRefundProviderRef: _pendingRef,
						...cleanMeta
					} = readPaymentMetadata(orig);
					await tx
						.update(payments)
						.set({
							metadata: {
								...cleanMeta,
								refundFailedAt: failedAt,
							},
						})
						.where(eq(payments.id, orig.id));
				}

				const refRows = await tx
					.select()
					.from(payments)
					.where(eq(payments.id, claim.refundPaymentId))
					.for("update")
					.limit(1);
				const pendingRefund = refRows[0];
				if (pendingRefund && pendingRefund.status === "pending") {
					await tx
						.update(payments)
						.set({
							status: "failed",
							metadata: {
								...readPaymentMetadata(pendingRefund),
								failureReason,
								refundFailedAt: failedAt,
							},
						})
						.where(eq(payments.id, pendingRefund.id));
				}

				await recordAuditLog(
					{
						category: "admin_action",
						actorUserId: adminUserId,
						targetType: "payment",
						targetId: claim.originalPaymentId,
						action: "payment.refund_failed",
						metadata: {
							refundPaymentId: claim.refundPaymentId,
							refundProviderRef: claim.refundProviderRef,
							gatewayDriver: claim.gatewayDriver,
							failureReason,
						},
					},
					tx,
				);
			});
		},

		settleRefundInTx: async (claim, gatewayRefund) =>
			db.transaction(async (tx) => {
				const lockedRows = await tx
					.select()
					.from(payments)
					.where(eq(payments.id, claim.originalPaymentId))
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

				const pendingRefundRows = await tx
					.select()
					.from(payments)
					.where(eq(payments.id, claim.refundPaymentId))
					.for("update")
					.limit(1);
				const pendingRefund = pendingRefundRows[0];
				if (!pendingRefund) {
					throw new AppError(
						500,
						"REFUND_RECORD_MISSING",
						"Claimed pass_refund record could not be found during settlement.",
					);
				}

				const settledAt = new Date();
				const updatedRefundRows = await tx
					.update(payments)
					.set({
						status: "completed",
						settledAt,
						metadata: {
							...readPaymentMetadata(pendingRefund),
							refundRefId: gatewayRefund.refundRefId,
							gatewayRefundStatus: gatewayRefund.status,
						},
					})
					.where(eq(payments.id, pendingRefund.id))
					.returning();

				const refundPayment = updatedRefundRows[0] ?? pendingRefund;

				const {
					refundInProgressAt: _inProgress,
					pendingRefundPaymentId: _pendingId,
					pendingRefundProviderRef: _pendingRef,
					...originalMeta
				} = readPaymentMetadata(original);

				const existingReq = originalMeta.refundRequest;
				const nextRefundRequest: RefundRequestMetadata = {
					status: "approved",
					requestedAt: existingReq?.requestedAt ?? settledAt.toISOString(),
					requestedByUserId: existingReq?.requestedByUserId ?? adminUserId,
					reason: existingReq?.reason ?? input.resolutionNote,
					serviceFailureClaim:
						existingReq?.serviceFailureClaim ??
						input.overrideCutoffForServiceFailure,
					completedProInterviewsAtRequest:
						existingReq?.completedProInterviewsAtRequest ??
						claim.completedCount,
					refundCutoff: existingReq?.refundCutoff ?? claim.cutoff,
					eligibleUnderStandardPolicy:
						existingReq?.eligibleUnderStandardPolicy ??
						claim.completedCount < claim.cutoff,
					reviewedByAdminId: adminUserId,
					reviewedAt: settledAt.toISOString(),
					resolutionNote: input.resolutionNote,
					overrideCutoffForServiceFailure:
						input.overrideCutoffForServiceFailure,
					refundPaymentId: refundPayment.id,
					refundRefId: gatewayRefund.refundRefId,
					refundedAmountPoisha: claim.refundAmountPoisha,
				};

				const updatedOriginalRows = await tx
					.update(payments)
					.set({
						status: "refunded",
						metadata: {
							...originalMeta,
							refundRequest: nextRefundRequest,
							refundPaymentId: refundPayment.id,
							refundedAt: settledAt.toISOString(),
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
						if (
							input.revokePassAccess &&
							hasActivePaidPass(enrollment, settledAt)
						) {
							await tx
								.update(enrollments)
								.set({
									status: "expired",
									passExpiresAt: settledAt,
								})
								.where(eq(enrollments.id, enrollment.id));

							// Preserve scores, achievements, passports & eligible Verified Jobs per Doc §7.17 while relocking paid gates
							const recalc = await recalculateEnrollmentScoring(enrollment.id, {
								asOfDate: settledAt,
								dbOrTx: tx,
							});

							passRevoked = true;
							enrollmentSummary = {
								id: enrollment.id,
								accessTier: enrollment.accessTier,
								status: "expired",
								passExpiresAt: settledAt,
								mockInterviewUnlocked:
									recalc.snapshot.gates.mockInterviewUnlocked,
								verifiedJobsUnlocked:
									recalc.snapshot.gates.verifiedJobsUnlocked,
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
							gatewayDriver: claim.gatewayDriver,
							refundAmountPoisha: claim.refundAmountPoisha,
							originalAmountPoisha: original.amountPoisha,
							completedProInterviews: claim.completedCount,
							refundCutoff: claim.cutoff,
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
			}),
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
	options?: { enrollmentId?: string },
): Promise<{ processedCount: number; expiredEnrollmentIds: string[] }> {
	const db = getDb();
	const conditions: SQL[] = [
		eq(enrollments.accessTier, "paid_pass"),
		eq(enrollments.status, "active"),
		lte(enrollments.passExpiresAt, asOfDate),
	];
	if (options?.enrollmentId) {
		conditions.push(eq(enrollments.id, options.enrollmentId));
	}

	const dueRows = await db
		.select({ id: enrollments.id })
		.from(enrollments)
		.where(and(...conditions));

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

export interface ReconcilePendingPaymentsResult {
	processedCount: number;
	settledCount: number;
	heldForRiskCount: number;
	failedCount: number;
	expiredCount: number;
	unchangedCount: number;
	errorCount: number;
}

/**
 * Reconciles pending `pass_purchase` payments aged `>= 15m` (skipping `riskReviewRequired === true`):
 * - Queries SSLCommerz `merchantTransIDvalidationAPI.php` / `validationserverAPI.php`
 * - Settles `VALID` checkouts atomically, holds `risk_level >= 1`, fails terminal failures
 * - Marks abandoned pending checkouts older than 24h as `failed` cleanly (Phase 12)
 */
export async function reconcilePendingPayments(
	asOfDate: Date = new Date(),
	options?: { limit?: number; enrollmentId?: string },
): Promise<ReconcilePendingPaymentsResult> {
	const db = getDb();
	const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
	const fifteenMinAgo = new Date(asOfDate.getTime() - 15 * 60 * 1000);
	const twentyFourHoursAgo = new Date(asOfDate.getTime() - 24 * 60 * 60 * 1000);

	const candidates = await db
		.select()
		.from(payments)
		.where(
			and(
				eq(payments.status, "pending"),
				eq(payments.paymentType, "pass_purchase"),
				lte(payments.createdAt, fifteenMinAgo),
				...(options?.enrollmentId
					? [eq(payments.enrollmentId, options.enrollmentId)]
					: []),
			),
		)
		.orderBy(asc(payments.createdAt))
		.limit(limit);

	let processedCount = 0;
	let settledCount = 0;
	let heldForRiskCount = 0;
	let failedCount = 0;
	let expiredCount = 0;
	let unchangedCount = 0;
	let errorCount = 0;

	for (const payment of candidates) {
		const meta = readPaymentMetadata(payment);
		if (meta.riskReviewRequired === true) {
			continue;
		}
		processedCount += 1;

		try {
			const isExpiredAbandoned =
				payment.createdAt.getTime() < twentyFourHoursAgo.getTime();
			const isSslCommerz =
				meta.gatewayDriver === "sslcommerz" ||
				(payment.provider === "sslcommerz" && meta.gatewayDriver !== "sandbox");

			if (isSslCommerz) {
				const adapter = resolvePaymentProvider(payment.provider);
				const verification = await adapter.verifyPayment({
					paymentId: payment.id,
					provider: payment.provider,
					providerRef: payment.providerRef,
					expectedAmountPoisha: payment.amountPoisha,
					expectedCurrency: "BDT",
					source: "manual_verify",
				});

				if (verification.outcome === "completed") {
					await settlePassPurchaseAtomically({
						paymentId: payment.id,
						verification,
						actorUserId: payment.userId,
					});
					settledCount += 1;
					continue;
				}

				if (verification.outcome === "risk_hold") {
					await settlePassPurchaseAtomically({
						paymentId: payment.id,
						verification,
						actorUserId: payment.userId,
					});
					heldForRiskCount += 1;
					continue;
				}

				if (
					verification.outcome === "failed" ||
					verification.outcome === "cancelled"
				) {
					await settlePassPurchaseAtomically({
						paymentId: payment.id,
						verification,
						actorUserId: payment.userId,
					});
					failedCount += 1;
					continue;
				}
			}

			if (isExpiredAbandoned) {
				await settlePassPurchaseAtomically({
					paymentId: payment.id,
					verification: {
						verified: false,
						outcome: "failed",
						resolvedProvider: payment.provider,
						failureReason:
							"Pending checkout expired after 24 hours without gateway confirmation.",
					},
					actorUserId: payment.userId,
				});
				expiredCount += 1;
			} else {
				unchangedCount += 1;
			}
		} catch {
			errorCount += 1;
		}
	}

	return {
		processedCount,
		settledCount,
		heldForRiskCount,
		failedCount,
		expiredCount,
		unchangedCount,
		errorCount,
	};
}

export const paymentService = {
	getPassPlans,
	initiatePassCheckout,
	verifyAndSettlePayment,
	reviewRiskHeldPayment,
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
	reconcilePendingPayments,
};
