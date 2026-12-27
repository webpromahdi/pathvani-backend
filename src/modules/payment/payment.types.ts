import type { Batch } from "../../db/schema/batch.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import type { Payment } from "../../db/schema/payment.js";
import type { ConfigurationPayloadMap } from "../configuration/configuration.validation.js";

export type PaymentProviderName = Payment["provider"];
export type PaymentStatus = Payment["status"];
export type PaymentType = Payment["paymentType"];
export type PaymentGatewayDriver = "sslcommerz" | "sandbox";

export type SubscriptionPlansPayload =
	ConfigurationPayloadMap["subscription_plans"];
export type ThreeMonthPassPlanConfig =
	SubscriptionPlansPayload["threeMonthPass"];

export interface PassPlanBenefit {
	id: string;
	label: string;
}

export interface PassPlanSnapshot {
	configId: string;
	configVersion: number;
	planName?: string;
	durationMonths?: number;
	durationDays: number;
	pricePoisha: number;
	currency: "BDT";
	isIllustrative?: boolean;
	maxProInterviewsTotal: number;
	maxProInterviewsPerWeek: number;
	interviewDurationMinutes: number;
	refundCutoffCompletedProInterviews: number;
	autoRenewal: false;
}

export interface RefundRequestMetadata {
	status: "pending" | "approved" | "rejected";
	requestedAt: string;
	requestedByUserId: string;
	reason: string;
	serviceFailureClaim: boolean;
	completedProInterviewsAtRequest: number;
	refundCutoff: number;
	eligibleUnderStandardPolicy: boolean;
	reviewedByAdminId?: string;
	reviewedAt?: string;
	resolutionNote?: string;
	overrideCutoffForServiceFailure?: boolean;
	refundPaymentId?: string;
	refundRefId?: string;
	refundedAmountPoisha?: number;
}

export interface GatewayProofMetadata {
	valId?: string;
	bankTranId?: string;
	cardType?: string;
	cardBrand?: string;
	cardIssuer?: string;
	cardIssuerCountry?: string;
	paymentMethodLabel?: string | null;
	storeAmount?: string;
	riskLevel?: string;
	riskTitle?: string;
	validatedOn?: string;
	ipnSignatureVerified?: boolean | null;
	settledVia?: "sslcommerz_callback" | "sslcommerz_ipn" | "manual_verify";
	verifiedAt?: string;
}

export interface PassPaymentMetadata extends Record<string, unknown> {
	gatewayDriver?: PaymentGatewayDriver;
	paymentGateway?: "SSLCommerz";
	paymentMethod?: string | null;
	requestedProvider?: PaymentProviderName;
	planSnapshot?: PassPlanSnapshot;
	idempotencyKey?: string;
	acknowledgedTermsAt?: string;
	gatewaySessionKey?: string;
	gatewayUrl?: string;
	initiatedAt?: string;
	activatedAt?: string | null;
	expiresAt?: string | null;
	sandboxTokenHash?: string;
	gatewayProof?: GatewayProofMetadata;
	failureReason?: string;
	cancelledByUser?: boolean;
	riskReviewRequired?: boolean;
	riskLevel?: number;
	riskTitle?: string | null;
	riskReviewRequestId?: string;
	riskClearedByAdminId?: string;
	riskClearedAt?: string;
	reconciledAt?: string;
	gatewayExpiredAt?: string;
	duplicateActivePassDetected?: boolean;
	needsManualRefundReview?: boolean;
	batchPlacement?: {
		batchId: string;
		batchCode: string;
		batchName?: string;
		autoCreatedBatch: boolean;
		alreadyPlaced: boolean;
	};
	refundRequest?: RefundRequestMetadata;
	refundInProgressAt?: string;
	pendingRefundPaymentId?: string;
	pendingRefundProviderRef?: string;
	refundFailedAt?: string;
	refundPaymentId?: string;
	refundedAt?: string;
	originalPaymentId?: string;
	originalProviderRef?: string;
	refundRefId?: string;
	gatewayRefundStatus?: string;
	processedByAdminId?: string;
	resolutionNote?: string;
	overrideCutoffForServiceFailure?: boolean;
}

export interface InitiateGatewayCheckoutInput {
	paymentId: string;
	enrollmentId: string;
	userId: string;
	careerTrackName: string;
	provider: PaymentProviderName;
	providerRef: string;
	amountPoisha: number;
	currency: "BDT";
	customerName: string;
	customerEmail: string;
	customerPhone: string;
	restrictChannel?: boolean;
}

export interface InitiateGatewayCheckoutResult {
	gatewayDriver: PaymentGatewayDriver;
	gatewayUrl: string;
	sessionKey: string | null;
	sandboxVerificationToken?: string;
	sandboxTokenHash?: string;
	environment: "sandbox" | "live";
}

export interface VerifyGatewayPaymentInput {
	paymentId: string;
	provider: PaymentProviderName;
	providerRef: string;
	expectedAmountPoisha: number;
	expectedCurrency: "BDT";
	valId?: string;
	sandboxToken?: string;
	expectedSandboxTokenHash?: string;
	outcome?: "completed" | "failed" | "cancelled" | "risk_hold";
	source: "sslcommerz_callback" | "sslcommerz_ipn" | "manual_verify";
}

export interface VerifyGatewayPaymentResult {
	verified: boolean;
	outcome: "completed" | "failed" | "cancelled" | "pending" | "risk_hold";
	resolvedProvider: PaymentProviderName;
	failureReason?: string;
	riskLevel?: number;
	riskTitle?: string | null;
	paymentMethodLabel?: string | null;
	cancelledByUser?: boolean;
	proof?: GatewayProofMetadata;
}

export interface InitiateGatewayRefundInput {
	paymentId: string;
	originalProviderRef: string;
	refundProviderRef: string;
	bankTranId?: string;
	refundAmountPoisha: number;
	currency: "BDT";
	refundRemarks: string;
}

export interface InitiateGatewayRefundResult {
	refunded: boolean;
	status: "success" | "processing" | "failed";
	refundRefId: string;
	bankTranId?: string;
	errorReason?: string;
}

export interface PaymentProviderAdapter {
	readonly gatewayDriver: PaymentGatewayDriver;
	readonly supportedProviders: readonly PaymentProviderName[];
	isConfigured(): boolean;
	getEnvironment(): "sandbox" | "live";
	initiateCheckout(
		input: InitiateGatewayCheckoutInput,
	): Promise<InitiateGatewayCheckoutResult>;
	verifyPayment(
		input: VerifyGatewayPaymentInput,
	): Promise<VerifyGatewayPaymentResult>;
	initiateRefund(
		input: InitiateGatewayRefundInput,
	): Promise<InitiateGatewayRefundResult>;
}

export interface PassPlanDisclosure {
	configId: string;
	configVersion: number;
	careerTrackId: string | null;
	careerTrackSlug: string | null;
	planName: string;
	durationMonths: number;
	durationDays: number;
	pricePoisha: number;
	priceBdt: string;
	currency: "BDT";
	paymentGateway: "SSLCommerz";
	autoRenewal: false;
	isIllustrative: boolean;
	isTestMode: boolean;
	maxProInterviewsTotal: number;
	maxProInterviewsPerWeek: number;
	interviewDurationMinutes: number;
	refundCutoffCompletedProInterviews: number;
	benefits: PassPlanBenefit[];
	supportedProviders: readonly PaymentProviderName[];
	gateway: {
		mode: "auto" | "sslcommerz" | "sandbox";
		activeDriverForOnlinePayments: PaymentGatewayDriver;
		sslCommerzConfigured: boolean;
		sslCommerzEnvironment: "sandbox" | "live";
	};
	serviceConditions: string[];
	refundPolicyDisclosure: string;
}

export interface SanitizedPaymentRecord {
	id: string;
	userId: string;
	enrollmentId: string | null;
	recruiterCompanyId: string | null;
	paymentType: PaymentType;
	provider: PaymentProviderName;
	paymentGateway: "SSLCommerz";
	paymentMethod: string | null;
	providerRef: string;
	amountPoisha: number;
	amountBdt: string;
	currency: string;
	status: PaymentStatus;
	settledAt: Date | null;
	activatedAt: string | null;
	expiresAt: string | null;
	cancelledByUser: boolean;
	riskReviewRequired: boolean;
	riskTitle: string | null;
	createdAt: Date;
	updatedAt: Date;
	gatewayDriver: PaymentGatewayDriver | null;
	gatewayUrl: string | null;
	planSnapshot: PassPlanSnapshot | null;
	batchPlacement: PassPaymentMetadata["batchPlacement"] | null;
	refundRequest: RefundRequestMetadata | null;
	refundPaymentId: string | null;
	originalPaymentId: string | null;
	failureReason: string | null;
	careerTrack?: {
		id: string;
		name: string;
		slug: string;
	} | null;
	learner?: {
		id: string;
		fullName: string;
		email: string | null;
	} | null;
}

export interface RefundEligibilityEvaluation {
	paymentId: string | null;
	eligible: boolean;
	canRequestServiceFailureReview: boolean;
	completedProInterviewsInPass: number;
	refundCutoffCompletedProInterviews: number;
	reason: string;
	existingRefundRequestStatus: RefundRequestMetadata["status"] | null;
}

export interface EnrollmentBatchSummary {
	id: Batch["id"];
	name: Batch["name"];
	code: Batch["code"];
	status: Batch["status"];
	startDate: Batch["startDate"];
	endDate: Batch["endDate"];
	careerTrackId?: string;
	careerTrackSlug?: string;
	careerTrackName?: string;
	capacity?: number;
	enrolledCount?: number;
	remainingCapacity?: number;
	joinedAt?: Date | null;
	cycleDurationDays?: number;
	squadRoomAvailable?: boolean;
}

export interface EnrollmentSubscriptionStatus {
	enrollmentId: Enrollment["id"];
	careerTrack: {
		id: string;
		name: string;
		slug: string;
		category?: string;
	} | null;
	batch: EnrollmentBatchSummary | null;
	accessTier: Enrollment["accessTier"];
	enrollmentStatus: Enrollment["status"];
	subscriptionState: "free" | "active_paid_pass" | "expired_paid_pass";
	hasActivePaidPass: boolean;
	isPassExpired: boolean;
	passStartedAt: Date | null;
	passExpiresAt: Date | null;
	daysRemaining: number;
	autoRenewal: false;
	canPurchaseNewPass: boolean;
	canRepurchasePass: boolean;
	professionalInterviewUsage: {
		completedInCurrentPass: number;
		maxAllowedInPass: number;
		remainingInPass: number;
		maxPerWeek: number;
		interviewDurationMinutes: number;
		unusedWeeksCarryForward: false;
	};
	scorePreservation: {
		scoreDecaySuspended: boolean;
		scoreHistoryPreserved: true;
		achievementsPreserved: true;
		achievementsCount: number;
		activeReadinessPassportsCount: number;
		readinessPassportRetained: boolean;
		verifiedJobsUnlocked: boolean;
		verifiedJobsEverUnlocked: boolean;
		verifiedJobsRequiresActivePass: false;
		mockInterviewUnlocked: boolean;
		currentPreMentorScore: number;
		currentMentorScore: number | null;
		currentReadinessScore: number;
	};
	preservedOnExpiry: {
		diagnosticResultsAvailable: boolean;
		scoreHistoryPreserved: true;
		validPassportsPreserved: boolean;
		verifiedJobsEligible: boolean;
	};
	activePlanOffer: {
		configId: string;
		configVersion: number;
		planName: string;
		durationMonths: number;
		durationDays: number;
		pricePoisha: number;
		priceBdt: string;
		currency: "BDT";
		paymentGateway: "SSLCommerz";
		isIllustrative: boolean;
		isTestMode: boolean;
		benefits: PassPlanBenefit[];
		refundCutoffCompletedProInterviews: number;
	};
	serviceConditions: string[];
	refundPolicyDisclosure: string;
	refundEligibility: RefundEligibilityEvaluation;
	pendingPayment: SanitizedPaymentRecord | null;
	latestCompletedPayment: SanitizedPaymentRecord | null;
	latestPassPayment: SanitizedPaymentRecord | null;
}

export interface CheckoutInitiationResult {
	payment: SanitizedPaymentRecord;
	checkout: {
		gatewayDriver: PaymentGatewayDriver;
		paymentGateway: "SSLCommerz";
		environment: "sandbox" | "live";
		gatewaySessionKey: string | null;
		gatewayUrl: string;
		providerRef: string;
		amountPoisha: number;
		amountBdt: string;
		currency: "BDT";
		reusedExistingPending: boolean;
		sandboxVerificationToken?: string;
	};
	planTerms: {
		configId: string;
		configVersion: number;
		durationMonths: number;
		durationDays: number;
		autoRenewal: false;
		isIllustrative: boolean;
		refundCutoffCompletedProInterviews: number;
		refundPolicyDisclosure: string;
	};
}

export interface PaymentSettlementResult {
	payment: SanitizedPaymentRecord;
	alreadySettled: boolean;
	outcome: "completed" | "failed" | "cancelled" | "pending" | "under_review";
	passActivated: boolean;
	riskReviewRequestId?: string | null;
	enrollment: {
		id: string;
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		passStartedAt: Date | null;
		passExpiresAt: Date | null;
		batchId: string | null;
		mockInterviewUnlocked: boolean;
		verifiedJobsUnlocked: boolean;
	} | null;
	batchPlacement: {
		batch: EnrollmentBatchSummary;
		autoCreatedBatch: boolean;
		alreadyPlaced: boolean;
	} | null;
}

export interface ReviewRiskPaymentResult {
	decision: "approved" | "rejected";
	payment: SanitizedPaymentRecord;
	reviewRequestId: string | null;
	passActivated: boolean;
	enrollment: PaymentSettlementResult["enrollment"];
	batchPlacement: PaymentSettlementResult["batchPlacement"];
}

export interface PassExtensionResult {
	enrollment: {
		id: string;
		userId: string;
		careerTrackId: string;
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		passStartedAt: Date | null;
		previousPassExpiresAt: Date | null;
		passExpiresAt: Date;
		batchId: string | null;
		mockInterviewUnlocked: boolean;
		verifiedJobsUnlocked: boolean;
	};
	extension: {
		extensionDays: number;
		reasonCategory: string;
		reason: string;
		reactivatedFromExpired: boolean;
		resolvedReviewRequestId: string | null;
	};
	batchPlacement: {
		batch: EnrollmentBatchSummary;
		autoCreatedBatch: boolean;
		alreadyPlaced: boolean;
	} | null;
}
