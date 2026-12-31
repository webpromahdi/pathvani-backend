import { and, count, desc, eq, max } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import {
	type CvAssetJson,
	type Enrollment,
	enrollments,
	type IntakeDraftJson,
	type IntakeProfileJson,
	type OnboardingStateJson,
} from "../../db/schema/enrollment.js";
import { type Payment, payments } from "../../db/schema/payment.js";
import {
	type MissionAttempt,
	missionAttempts,
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { sprintDays } from "../../db/schema/sprint.js";
import { isCvAssetExpired } from "../../lib/storage/index.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { SQUAD_ROOM_AVAILABLE } from "../batch/batch.service.js";
import { getCareerTrackById } from "../career-track/career-track.service.js";
import {
	buildCareerTrackSubscriptionSummary,
	buildDiagnosticSummaryFromReport,
	buildPendingPaymentSummary,
	type CareerTrackBatchSummaryDto,
	type CareerTrackSprintSummaryDto,
	type CareerTrackSubscriptionSummaryDto,
	type DiagnosticSummaryDto,
	type LearnerEntitlementsDto,
	type NextPreparationActionDto,
	resolveNextPreparationAction,
} from "./diagnostic-summary.helper.js";
import {
	buildEnrollmentAccessState,
	type EnrollmentAccessState,
	normalizeOnboardingState,
} from "./enrollment.service.js";

export type LearnerStage =
	| "select_track"
	| "profile"
	| "cv"
	| "diagnostic_ready"
	| "diagnostic_in_progress"
	| "diagnostic_processing"
	| "diagnostic_failed"
	| "diagnosed"
	| "paid_new"
	| "paid_active"
	| "paid_expired";

export type FreeDiagnosticEntitlementReasonCode =
	| "ELIGIBLE"
	| "ONBOARDING_INCOMPLETE"
	| "IN_PROGRESS"
	| "PROCESSING"
	| "ANALYSIS_FAILED"
	| "ALREADY_COMPLETED"
	| "FREE_QUOTA_USED_ON_OTHER_TRACK";

export interface FreeDiagnosticEntitlement {
	totalFreeAttemptsAllowed: 1;
	freeAttemptsUsed: 0 | 1;
	remainingFreeAttempts: 0 | 1;
	eligibleForFreeDiagnostic: boolean;
	usedOnEnrollmentId: string | null;
	reasonCode: FreeDiagnosticEntitlementReasonCode;
}

export type DiagnosticLifecycleStatus =
	| "not_started"
	| "in_progress"
	| "processing"
	| "failed"
	| "completed";

export interface DiagnosticSummarySnapshot {
	status: DiagnosticLifecycleStatus;
	analysisStatus: DiagnosticReport["analysisStatus"] | null;
	analysisStage: string | null;
	attemptId: string | null;
	currentStage: string | null;
	answeredCount: number;
	flaggedCount: number;
	totalQuestions: number;
	startedAt: Date | null;
	submittedAt: Date | null;
	retryEligible: boolean;
}

export type RecommendedActionType =
	| "complete_onboarding"
	| "start_skill_test"
	| "resume_skill_test"
	| "view_analysis_status"
	| "retry_analysis"
	| "view_results"
	| "free_quota_used";

export interface RecommendedActionView {
	actionType: RecommendedActionType;
	statusLabel: string;
	ctaLabel: string;
	enabled: boolean;
}

export interface OverviewCareerTrackSummary {
	id: string;
	slug: string;
	name: string;
	title: string;
	category: string;
	icon: string;
	level: string;
	assessmentHeadline: string;
	activePackVersion: string | null;
}

export interface OverviewAssessmentCoverageItem {
	id: string;
	skillNodeId: string | null;
	title: string;
	description: string;
	icon: string;
}

export interface OverviewExpectedOutcomeItem {
	id: "skill-gap-report" | "initial-skill-map" | "topics-to-practice";
	label: string;
}

export interface OverviewOnboardingSummary {
	careerTrackSelectedAt: string | null;
	profileCompletedAt: string | null;
	cvUploadedAt: string | null;
	profileComplete: boolean;
	cvUploaded: boolean;
	cvExpired: boolean;
	onboardingCompleted: boolean;
}

export interface CareerTrackOverviewResponse {
	enrollmentId: string;
	stage: LearnerStage;
	careerTrack: OverviewCareerTrackSummary;
	onboarding: OverviewOnboardingSummary;
	assessmentCoverage: OverviewAssessmentCoverageItem[];
	expectedOutcomes: OverviewExpectedOutcomeItem[];
	diagnostic: Omit<DiagnosticSummarySnapshot, "currentStage">;
	diagnosticSummary: DiagnosticSummaryDto | null;
	entitlement: FreeDiagnosticEntitlement;
	entitlements: LearnerEntitlementsDto;
	subscription: CareerTrackSubscriptionSummaryDto;
	batch: CareerTrackBatchSummaryDto | null;
	sprintSummary: CareerTrackSprintSummaryDto;
	nextPreparationAction: NextPreparationActionDto | null;
	recommendedAction: RecommendedActionView;
}

export interface JourneySafeCvSummary {
	fileName: string;
	fileSize: number | null;
	mimeType: string | null;
	uploadedAt: string;
	expiresAt: string;
	accessMode: CvAssetJson["accessMode"] | null;
	isExpired: boolean;
}

export interface JourneyEnrollmentSummary {
	id: string;
	careerTrackId: string;
	careerTrackSlug: string;
	batchId: string | null;
	batchJoinedAt: Enrollment["batchJoinedAt"];
	sprintSetupCompletedAt: Enrollment["sprintSetupCompletedAt"];
	accessTier: Enrollment["accessTier"];
	status: Enrollment["status"];
	passStartedAt: Enrollment["passStartedAt"];
	passExpiresAt: Enrollment["passExpiresAt"];
	intakeProfile: IntakeProfileJson;
	intakeDraft: IntakeDraftJson | null;
	onboardingState: OnboardingStateJson;
	cv: JourneySafeCvSummary | null;
	accessState: EnrollmentAccessState;
	createdAt: Date;
	updatedAt: Date;
}

export interface LearnerJourneyResponse {
	learner: {
		id: string;
		fullName: string;
		avatarUrl: string | null;
		email: string | null;
		emailVerified: boolean;
		authProvider: "credential" | "google";
		personal: {
			phone: string | null;
			city: string | null;
		};
	};
	enrollmentId: string | null;
	stage: LearnerStage;
	enrollment: JourneyEnrollmentSummary | null;
	careerTrack: OverviewCareerTrackSummary | null;
	onboarding: OverviewOnboardingSummary;
	diagnostic: Omit<DiagnosticSummarySnapshot, "currentStage">;
	diagnosticSummary: DiagnosticSummaryDto | null;
	entitlement: FreeDiagnosticEntitlement;
	entitlements: LearnerEntitlementsDto;
	subscription: CareerTrackSubscriptionSummaryDto | null;
	batch: CareerTrackBatchSummaryDto | null;
	sprintSummary: CareerTrackSprintSummaryDto | null;
	nextPreparationAction: NextPreparationActionDto | null;
	recommendedAction: RecommendedActionView;
}

const EXPECTED_DIAGNOSTIC_OUTCOMES: OverviewExpectedOutcomeItem[] = [
	{ id: "skill-gap-report", label: "Skill-Gap Report" },
	{ id: "initial-skill-map", label: "Initial Skill Map" },
	{ id: "topics-to-practice", label: "Topics to practice first" },
];

export function countAnsweredDiagnosticResponses(
	responses: Record<string, unknown> | null | undefined,
	validChallengeIds?: ReadonlySet<string>,
): number {
	if (!responses || typeof responses !== "object") {
		return 0;
	}

	let answered = 0;
	for (const [key, rawValue] of Object.entries(responses)) {
		if (validChallengeIds && !validChallengeIds.has(key)) {
			continue;
		}
		if (typeof rawValue === "string") {
			if (rawValue.trim().length > 0) {
				answered += 1;
			}
			continue;
		}
		if (rawValue !== null && typeof rawValue === "object") {
			const record = rawValue as Record<string, unknown>;
			if (typeof record.text === "string" && record.text.trim().length > 0) {
				answered += 1;
			} else if (
				typeof record.optionId === "string" &&
				record.optionId.trim().length > 0
			) {
				answered += 1;
			} else if (
				typeof record.value === "string" &&
				record.value.trim().length > 0
			) {
				answered += 1;
			}
		}
	}

	return answered;
}

export function buildOnboardingSummary(
	enrollment: Enrollment | null,
	options?: { hasDiagnosticStarted?: boolean; now?: Date },
): OverviewOnboardingSummary {
	if (!enrollment) {
		return {
			careerTrackSelectedAt: null,
			profileCompletedAt: null,
			cvUploadedAt: null,
			profileComplete: false,
			cvUploaded: false,
			cvExpired: false,
			onboardingCompleted: false,
		};
	}

	const now = options?.now ?? new Date();
	const hasDiagnosticStarted = options?.hasDiagnosticStarted ?? false;
	const state = normalizeOnboardingState(enrollment);
	const profileComplete = Boolean(state.profileCompletedAt);
	const cvExpired = enrollment.cvAsset
		? isCvAssetExpired(enrollment.cvAsset, now)
		: false;
	const cvUploaded = hasDiagnosticStarted
		? Boolean(state.cvUploadedAt)
		: Boolean(state.cvUploadedAt && enrollment.cvAsset && !cvExpired);

	return {
		careerTrackSelectedAt: state.careerTrackSelectedAt,
		profileCompletedAt: state.profileCompletedAt,
		cvUploadedAt: state.cvUploadedAt,
		profileComplete,
		cvUploaded,
		cvExpired,
		onboardingCompleted:
			Boolean(enrollment.careerTrackId && state.careerTrackSelectedAt) &&
			profileComplete &&
			cvUploaded,
	};
}

interface UserDiagnosticAttemptRow {
	attempt: MissionAttempt;
	mission: QuestMission;
}

async function loadUserDiagnosticRecords(userId: string): Promise<{
	attempts: UserDiagnosticAttemptRow[];
	reports: DiagnosticReport[];
}> {
	const db = getDb();
	const [attempts, reports] = await Promise.all([
		db
			.select({
				attempt: missionAttempts,
				mission: questMissions,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.userId, userId),
					eq(questMissions.missionType, "diagnostic"),
				),
			)
			.orderBy(desc(missionAttempts.createdAt)),
		db
			.select()
			.from(diagnosticReports)
			.where(eq(diagnosticReports.userId, userId))
			.orderBy(desc(diagnosticReports.createdAt)),
	]);

	return { attempts, reports };
}

async function countApprovedDiagnosticQuestions(
	careerTrackId: string,
	activePackId: string | null,
): Promise<number> {
	const db = getDb();
	const missions = await db
		.select({
			packId: questMissions.packId,
			content: questMissions.content,
		})
		.from(questMissions)
		.where(
			and(
				eq(questMissions.careerTrackId, careerTrackId),
				eq(questMissions.missionType, "diagnostic"),
				eq(questMissions.reviewStatus, "approved"),
			),
		)
		.orderBy(desc(questMissions.updatedAt), desc(questMissions.createdAt));

	const selected =
		(activePackId
			? missions.find((mission) => mission.packId === activePackId)
			: undefined) ?? missions[0];

	return selected?.content.challenges.length ?? 0;
}

export function buildDiagnosticSnapshotFromRecords(params: {
	attemptRow: UserDiagnosticAttemptRow | null;
	report: DiagnosticReport | null;
	fallbackTotalQuestions?: number;
}): DiagnosticSummarySnapshot {
	const { attemptRow, report, fallbackTotalQuestions = 0 } = params;

	if (!attemptRow && !report) {
		return {
			status: "not_started",
			analysisStatus: null,
			analysisStage: null,
			attemptId: null,
			currentStage: null,
			answeredCount: 0,
			flaggedCount: 0,
			totalQuestions: fallbackTotalQuestions,
			startedAt: null,
			submittedAt: null,
			retryEligible: false,
		};
	}

	const attempt = attemptRow?.attempt ?? null;
	const mission = attemptRow?.mission ?? null;
	const validChallengeIds = mission
		? new Set(mission.content.challenges.map((challenge) => challenge.id))
		: undefined;

	const totalQuestions =
		report && report.totalQuestions > 0
			? report.totalQuestions
			: (mission?.content.challenges.length ?? fallbackTotalQuestions);

	const answeredCount =
		report && report.analysisStatus === "completed"
			? report.answeredCount
			: attempt
				? countAnsweredDiagnosticResponses(attempt.responses, validChallengeIds)
				: (report?.answeredCount ?? 0);

	const flaggedCount =
		attempt && Array.isArray(attempt.flaggedQuestionIds)
			? attempt.flaggedQuestionIds.length
			: 0;

	let status: DiagnosticLifecycleStatus = "not_started";
	let analysisStatus: DiagnosticReport["analysisStatus"] | null =
		report?.analysisStatus ?? null;
	let analysisStage: string | null = report?.analysisStage ?? null;

	if (report?.analysisStatus === "processing") {
		status = "processing";
	} else if (report?.analysisStatus === "failed") {
		status = "failed";
	} else if (
		report?.analysisStatus === "completed" ||
		attempt?.status === "evaluated"
	) {
		status = "completed";
		analysisStatus = analysisStatus ?? "completed";
		analysisStage = analysisStage ?? "completed";
	} else if (attempt?.status === "submitted") {
		status = "processing";
		analysisStatus = analysisStatus ?? "processing";
		analysisStage = analysisStage ?? "answers_received";
	} else if (attempt?.status === "in_progress") {
		status = "in_progress";
	}

	const retryEligible = Boolean(
		attempt?.status === "submitted" && report?.analysisStatus === "failed",
	);

	return {
		status,
		analysisStatus,
		analysisStage,
		attemptId: attempt?.id ?? report?.attemptId ?? null,
		currentStage: attempt?.currentStage ?? null,
		answeredCount,
		flaggedCount,
		totalQuestions,
		startedAt: attempt?.startedAt ?? null,
		submittedAt: attempt?.submittedAt ?? null,
		retryEligible,
	};
}

export function computeFreeDiagnosticEntitlementFromRecords(params: {
	attempts: readonly UserDiagnosticAttemptRow[];
	reports: readonly DiagnosticReport[];
	enrollmentId?: string;
	onboardingCompleted?: boolean;
}): FreeDiagnosticEntitlement {
	const { attempts, reports, enrollmentId, onboardingCompleted } = params;

	const consumedAttempt = attempts.find(
		(row) =>
			row.attempt.status === "submitted" || row.attempt.status === "evaluated",
	);
	const consumedReport = reports[0] ?? null;
	const usedOnEnrollmentId =
		consumedAttempt?.attempt.enrollmentId ??
		consumedReport?.enrollmentId ??
		null;
	const freeAttemptsUsed: 0 | 1 = usedOnEnrollmentId ? 1 : 0;

	if (!enrollmentId) {
		if (freeAttemptsUsed === 1) {
			return {
				totalFreeAttemptsAllowed: 1,
				freeAttemptsUsed: 1,
				remainingFreeAttempts: 0,
				eligibleForFreeDiagnostic: false,
				usedOnEnrollmentId,
				reasonCode: "ALREADY_COMPLETED",
			};
		}
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 0,
			remainingFreeAttempts: 1,
			eligibleForFreeDiagnostic: true,
			usedOnEnrollmentId: null,
			reasonCode: "ELIGIBLE",
		};
	}

	if (usedOnEnrollmentId && usedOnEnrollmentId !== enrollmentId) {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId,
			reasonCode: "FREE_QUOTA_USED_ON_OTHER_TRACK",
		};
	}

	const currentAttemptRow =
		attempts.find((row) => row.attempt.enrollmentId === enrollmentId) ?? null;
	const currentReport =
		reports.find((report) => report.enrollmentId === enrollmentId) ?? null;

	if (currentReport?.analysisStatus === "processing") {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: enrollmentId,
			reasonCode: "PROCESSING",
		};
	}

	if (currentReport?.analysisStatus === "failed") {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: enrollmentId,
			reasonCode: "ANALYSIS_FAILED",
		};
	}

	if (
		currentReport?.analysisStatus === "completed" ||
		currentAttemptRow?.attempt.status === "evaluated"
	) {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: enrollmentId,
			reasonCode: "ALREADY_COMPLETED",
		};
	}

	if (currentAttemptRow?.attempt.status === "submitted") {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: enrollmentId,
			reasonCode: "PROCESSING",
		};
	}

	if (currentAttemptRow?.attempt.status === "in_progress") {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 0,
			remainingFreeAttempts: 1,
			eligibleForFreeDiagnostic: true,
			usedOnEnrollmentId: null,
			reasonCode: "IN_PROGRESS",
		};
	}

	if (onboardingCompleted === false) {
		return {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 0,
			remainingFreeAttempts: 1,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: null,
			reasonCode: "ONBOARDING_INCOMPLETE",
		};
	}

	return {
		totalFreeAttemptsAllowed: 1,
		freeAttemptsUsed: 0,
		remainingFreeAttempts: 1,
		eligibleForFreeDiagnostic: true,
		usedOnEnrollmentId: null,
		reasonCode: "ELIGIBLE",
	};
}

/**
 * Resolves learner-level 1-free-diagnostic entitlement across ALL enrollments of `userId`
 * (Doc §5.1: "Each free learner receives one diagnostic assessment and one skill-gap report.").
 */
export async function resolveFreeDiagnosticEntitlement(
	userId: string,
	enrollmentId?: string,
	options?: { onboardingCompleted?: boolean },
): Promise<FreeDiagnosticEntitlement> {
	const { attempts, reports } = await loadUserDiagnosticRecords(userId);
	return computeFreeDiagnosticEntitlementFromRecords({
		attempts,
		reports,
		enrollmentId,
		onboardingCompleted: options?.onboardingCompleted,
	});
}

/**
 * Authoritative server-side learner stage derivation from PostgreSQL state.
 */
export function deriveLearnerStage(params: {
	enrollment: Enrollment | null;
	onboarding: OverviewOnboardingSummary;
	diagnostic: Pick<DiagnosticSummarySnapshot, "status" | "analysisStatus">;
	sprintDaysCount?: number;
	now?: Date;
}): LearnerStage {
	const {
		enrollment,
		onboarding,
		diagnostic,
		sprintDaysCount = 0,
		now = new Date(),
	} = params;

	if (!enrollment) {
		return "select_track";
	}

	const hasDiagnosticStarted = diagnostic.status !== "not_started";

	if (!hasDiagnosticStarted) {
		if (!onboarding.profileComplete) {
			return "profile";
		}
		if (!onboarding.cvUploaded) {
			return "cv";
		}
		return "diagnostic_ready";
	}

	if (
		diagnostic.analysisStatus === "processing" ||
		diagnostic.status === "processing"
	) {
		return "diagnostic_processing";
	}

	if (
		diagnostic.analysisStatus === "failed" ||
		diagnostic.status === "failed"
	) {
		return "diagnostic_failed";
	}

	if (
		diagnostic.analysisStatus === "completed" ||
		diagnostic.status === "completed"
	) {
		if (enrollment.accessTier === "free") {
			return "diagnosed";
		}
		if (isPassExpired(enrollment, now) || !hasActivePaidPass(enrollment, now)) {
			return "paid_expired";
		}
		return sprintDaysCount > 0 ? "paid_active" : "paid_new";
	}

	if (diagnostic.status === "in_progress") {
		return "diagnostic_in_progress";
	}

	return "diagnostic_ready";
}

export function buildRecommendedAction(params: {
	stage: LearnerStage;
	onboarding: OverviewOnboardingSummary;
	entitlement: FreeDiagnosticEntitlement;
}): RecommendedActionView {
	const { stage, onboarding, entitlement } = params;

	switch (stage) {
		case "select_track":
			return {
				actionType: "complete_onboarding",
				statusLabel: "Track not selected",
				ctaLabel: "Choose Career Track",
				enabled: true,
			};
		case "profile":
			return {
				actionType: "complete_onboarding",
				statusLabel: "Profile incomplete",
				ctaLabel: "Complete Profile",
				enabled: true,
			};
		case "cv":
			return {
				actionType: "complete_onboarding",
				statusLabel: onboarding.cvExpired ? "CV expired" : "CV required",
				ctaLabel: onboarding.cvExpired ? "Re-upload CV" : "Upload CV",
				enabled: true,
			};
		case "diagnostic_ready":
			if (
				!entitlement.eligibleForFreeDiagnostic &&
				entitlement.reasonCode === "FREE_QUOTA_USED_ON_OTHER_TRACK"
			) {
				return {
					actionType: "free_quota_used",
					statusLabel: "Free diagnostic used",
					ctaLabel: "Free Diagnostic Used",
					enabled: false,
				};
			}
			return {
				actionType: "start_skill_test",
				statusLabel: "Ready to start",
				ctaLabel: "Start Skill Test",
				enabled: entitlement.eligibleForFreeDiagnostic,
			};
		case "diagnostic_in_progress":
			return {
				actionType: "resume_skill_test",
				statusLabel: "In progress",
				ctaLabel: "Resume Skill Test",
				enabled: true,
			};
		case "diagnostic_processing":
			return {
				actionType: "view_analysis_status",
				statusLabel: "Analyzing answers",
				ctaLabel: "View Analysis Status",
				enabled: true,
			};
		case "diagnostic_failed":
			return {
				actionType: "retry_analysis",
				statusLabel: "Analysis failed",
				ctaLabel: "Retry Analysis",
				enabled: true,
			};
		case "diagnosed":
		case "paid_new":
		case "paid_active":
		case "paid_expired":
			return {
				actionType: "view_results",
				statusLabel: "Completed",
				ctaLabel: "View Results",
				enabled: true,
			};
	}
}

export async function loadEnrollmentDiagnosticContext(
	enrollment: Enrollment,
	now: Date = new Date(),
): Promise<{
	onboarding: OverviewOnboardingSummary;
	diagnostic: DiagnosticSummarySnapshot;
	entitlement: FreeDiagnosticEntitlement;
	report: DiagnosticReport | null;
}> {
	const { attempts, reports } = await loadUserDiagnosticRecords(
		enrollment.userId,
	);
	const currentAttemptRow =
		attempts.find((row) => row.attempt.enrollmentId === enrollment.id) ?? null;
	const currentReport =
		reports.find((report) => report.enrollmentId === enrollment.id) ?? null;

	const fallbackTotalQuestions =
		!currentAttemptRow && !currentReport
			? await countApprovedDiagnosticQuestions(enrollment.careerTrackId, null)
			: 0;

	const diagnostic = buildDiagnosticSnapshotFromRecords({
		attemptRow: currentAttemptRow,
		report: currentReport,
		fallbackTotalQuestions,
	});

	const onboarding = buildOnboardingSummary(enrollment, {
		hasDiagnosticStarted: diagnostic.status !== "not_started",
		now,
	});

	const entitlement = computeFreeDiagnosticEntitlementFromRecords({
		attempts,
		reports,
		enrollmentId: enrollment.id,
		onboardingCompleted: onboarding.onboardingCompleted,
	});

	return {
		onboarding,
		diagnostic,
		entitlement,
		report: currentReport,
	};
}

async function loadSprintOverviewStats(enrollmentId: string): Promise<{
	sprintDaysCount: number;
	currentWeekNumber: number | null;
}> {
	const db = getDb();
	const rows = await db
		.select({
			total: count(),
			latestWeek: max(sprintDays.sprintWeekNumber),
		})
		.from(sprintDays)
		.where(eq(sprintDays.enrollmentId, enrollmentId));
	const row = rows[0];
	const sprintDaysCount = row?.total ?? 0;
	return {
		sprintDaysCount,
		currentWeekNumber: sprintDaysCount > 0 ? (row?.latestWeek ?? 1) : null,
	};
}

async function loadLatestPendingPassPayment(
	enrollmentId: string,
): Promise<Payment | null> {
	const db = getDb();
	const rows = await db
		.select()
		.from(payments)
		.where(
			and(
				eq(payments.enrollmentId, enrollmentId),
				eq(payments.paymentType, "pass_purchase"),
				eq(payments.status, "pending"),
			),
		)
		.orderBy(desc(payments.createdAt))
		.limit(1);
	return rows[0] ?? null;
}

async function loadNonPiiBatchSummary(params: {
	enrollment: Enrollment;
	careerTrackSlug: string;
	careerTrackName: string;
}): Promise<CareerTrackBatchSummaryDto | null> {
	const { enrollment, careerTrackSlug, careerTrackName } = params;
	if (!enrollment.batchId) {
		return null;
	}

	const db = getDb();
	const [batchRows, countRows] = await Promise.all([
		db
			.select()
			.from(batches)
			.where(eq(batches.id, enrollment.batchId))
			.limit(1),
		db
			.select({ total: count() })
			.from(enrollments)
			.where(eq(enrollments.batchId, enrollment.batchId)),
	]);

	const batch = batchRows[0];
	if (!batch) {
		return null;
	}

	const enrolledCount = countRows[0]?.total ?? 0;
	return {
		id: batch.id,
		code: batch.code,
		name: batch.name,
		careerTrackId: batch.careerTrackId,
		careerTrackSlug,
		careerTrackName,
		status: batch.status,
		capacity: batch.capacity,
		enrolledCount,
		remainingCapacity: Math.max(0, batch.capacity - enrolledCount),
		startDate: batch.startDate,
		endDate: batch.endDate,
		joinedAt:
			enrollment.batchJoinedAt ??
			enrollment.passStartedAt ??
			enrollment.updatedAt,
		squadRoomAvailable: SQUAD_ROOM_AVAILABLE,
	};
}

function toSafeJourneyCv(
	cvAsset: CvAssetJson | null,
	now: Date,
): JourneySafeCvSummary | null {
	if (!cvAsset) {
		return null;
	}
	return {
		fileName: cvAsset.fileName,
		fileSize: cvAsset.fileSize ?? null,
		mimeType: cvAsset.mimeType ?? null,
		uploadedAt: cvAsset.uploadedAt,
		expiresAt: cvAsset.expiresAt,
		accessMode: cvAsset.accessMode ?? null,
		isExpired: isCvAssetExpired(cvAsset, now),
	};
}

/**
 * Full My Career Track Overview payload for a specific enrollment.
 */
export async function getCareerTrackOverview(
	enrollment: Enrollment,
	options?: { includeInactiveTrack?: boolean },
): Promise<CareerTrackOverviewResponse> {
	const now = new Date();
	const [trackDetail, diagContext, sprintStats, pendingPaymentRow] =
		await Promise.all([
			getCareerTrackById(
				enrollment.careerTrackId,
				options?.includeInactiveTrack ?? true,
			),
			loadEnrollmentDiagnosticContext(enrollment, now),
			loadSprintOverviewStats(enrollment.id),
			loadLatestPendingPassPayment(enrollment.id),
		]);

	const batch = await loadNonPiiBatchSummary({
		enrollment,
		careerTrackSlug: trackDetail.careerTrack.slug,
		careerTrackName: trackDetail.careerTrack.name,
	});

	const totalQuestions =
		diagContext.diagnostic.totalQuestions > 0
			? diagContext.diagnostic.totalQuestions
			: await countApprovedDiagnosticQuestions(
					enrollment.careerTrackId,
					trackDetail.activePack?.id ?? null,
				);

	const diagnostic: Omit<DiagnosticSummarySnapshot, "currentStage"> = {
		status: diagContext.diagnostic.status,
		analysisStatus: diagContext.diagnostic.analysisStatus,
		analysisStage: diagContext.diagnostic.analysisStage,
		attemptId: diagContext.diagnostic.attemptId,
		answeredCount: diagContext.diagnostic.answeredCount,
		flaggedCount: diagContext.diagnostic.flaggedCount,
		totalQuestions,
		startedAt: diagContext.diagnostic.startedAt,
		submittedAt: diagContext.diagnostic.submittedAt,
		retryEligible: diagContext.diagnostic.retryEligible,
	};

	const diagnosticSummary = buildDiagnosticSummaryFromReport({
		report: diagContext.report,
		diagnostic,
		trackTitle: trackDetail.title,
		fallbackTotalAreasCount: trackDetail.assessmentAreas.length,
	});

	const pendingPayment = buildPendingPaymentSummary(pendingPaymentRow);
	const subscription = buildCareerTrackSubscriptionSummary({
		enrollment,
		pendingPayment,
		now,
	});

	const sprintSetupCompleted =
		Boolean(enrollment.sprintSetupCompletedAt) ||
		sprintStats.sprintDaysCount > 0;
	const sprintSummary: CareerTrackSprintSummaryDto = {
		setupCompleted: sprintSetupCompleted,
		hasGeneratedSprint: sprintStats.sprintDaysCount > 0,
		currentWeekNumber: sprintStats.currentWeekNumber,
		activePause: null,
	};

	const entitlements: LearnerEntitlementsDto = {
		freeDiagnosticRemaining: diagContext.entitlement.remainingFreeAttempts,
		hasActiveDiagnosticReport:
			diagContext.report?.analysisStatus === "completed",
	};

	const nextPreparationAction = resolveNextPreparationAction({
		enrollment,
		diagnostic,
		pendingPayment,
		sprintSummary,
		now,
	});

	const stage = deriveLearnerStage({
		enrollment,
		onboarding: diagContext.onboarding,
		diagnostic,
		sprintDaysCount: sprintSetupCompleted
			? Math.max(1, sprintStats.sprintDaysCount)
			: sprintStats.sprintDaysCount,
		now,
	});

	const recommendedAction = buildRecommendedAction({
		stage,
		onboarding: diagContext.onboarding,
		entitlement: diagContext.entitlement,
	});

	return {
		enrollmentId: enrollment.id,
		stage,
		careerTrack: {
			id: trackDetail.careerTrack.id,
			slug: trackDetail.careerTrack.slug,
			name: trackDetail.careerTrack.name,
			title: trackDetail.title,
			category: trackDetail.careerTrack.category,
			icon: trackDetail.icon,
			level: trackDetail.level,
			assessmentHeadline: trackDetail.assessmentHeadline,
			activePackVersion: trackDetail.activePack?.version ?? null,
		},
		onboarding: diagContext.onboarding,
		assessmentCoverage: trackDetail.assessmentAreas.map((area) => ({
			id: area.id,
			skillNodeId: area.skillNodeId ?? null,
			title: area.title,
			description: area.description,
			icon: area.icon,
		})),
		expectedOutcomes: EXPECTED_DIAGNOSTIC_OUTCOMES,
		diagnostic,
		diagnosticSummary,
		entitlement: diagContext.entitlement,
		entitlements,
		subscription,
		batch,
		sprintSummary,
		nextPreparationAction,
		recommendedAction,
	};
}

/**
 * Single bootstrap endpoint resolving the learner's active enrollment (or `null`),
 * authoritative stage, Career Track summary, onboarding state, diagnostic summary,
 * learner-level free diagnostic entitlement, and state-driven CTA.
 */
export async function getLearnerJourney(
	userId: string,
	enrollmentId?: string,
): Promise<LearnerJourneyResponse> {
	const db = getDb();
	const now = new Date();

	const userRows = await db
		.select({
			id: users.id,
			fullName: users.fullName,
			avatarUrl: users.avatarUrl,
			email: users.email,
			phone: users.phone,
			emailVerifiedAt: users.emailVerifiedAt,
			authProvider: users.authProvider,
			profile: users.profile,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const user = userRows[0];
	if (!user) {
		throw new AppError(404, "USER_NOT_FOUND", "Learner account not found.");
	}

	let selectedEnrollment: Enrollment | null = null;

	if (enrollmentId) {
		const explicitRows = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.limit(1);

		const found = explicitRows[0];
		if (!found) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (found.userId !== userId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have access to this enrollment.",
			);
		}
		selectedEnrollment = found;
	} else {
		const activeRows = await db
			.select()
			.from(enrollments)
			.where(
				and(eq(enrollments.userId, userId), eq(enrollments.status, "active")),
			)
			.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
			.limit(1);

		if (activeRows[0]) {
			selectedEnrollment = activeRows[0];
		} else {
			const fallbackRows = await db
				.select()
				.from(enrollments)
				.where(eq(enrollments.userId, userId))
				.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
				.limit(1);
			selectedEnrollment = fallbackRows[0] ?? null;
		}
	}

	const learnerSummary: LearnerJourneyResponse["learner"] = {
		id: user.id,
		fullName: user.fullName,
		avatarUrl: user.avatarUrl ?? null,
		email: user.email,
		emailVerified: Boolean(user.emailVerifiedAt),
		authProvider: user.authProvider,
		personal: {
			phone: user.phone ?? null,
			city: user.profile?.city ?? null,
		},
	};

	if (!selectedEnrollment) {
		const onboarding = buildOnboardingSummary(null, { now });
		const entitlement = await resolveFreeDiagnosticEntitlement(userId);
		const stage = deriveLearnerStage({
			enrollment: null,
			onboarding,
			diagnostic: { status: "not_started", analysisStatus: null },
			now,
		});
		const recommendedAction = buildRecommendedAction({
			stage,
			onboarding,
			entitlement,
		});

		return {
			learner: learnerSummary,
			enrollmentId: null,
			stage,
			enrollment: null,
			careerTrack: null,
			onboarding,
			diagnostic: {
				status: "not_started",
				analysisStatus: null,
				analysisStage: null,
				attemptId: null,
				answeredCount: 0,
				flaggedCount: 0,
				totalQuestions: 0,
				startedAt: null,
				submittedAt: null,
				retryEligible: false,
			},
			diagnosticSummary: null,
			entitlement,
			entitlements: {
				freeDiagnosticRemaining: entitlement.remainingFreeAttempts,
				hasActiveDiagnosticReport: false,
			},
			subscription: null,
			batch: null,
			sprintSummary: null,
			nextPreparationAction: null,
			recommendedAction,
		};
	}

	const overview = await getCareerTrackOverview(selectedEnrollment, {
		includeInactiveTrack: true,
	});
	const normalizedOnboarding = normalizeOnboardingState(selectedEnrollment);

	return {
		learner: learnerSummary,
		enrollmentId: selectedEnrollment.id,
		stage: overview.stage,
		enrollment: {
			id: selectedEnrollment.id,
			careerTrackId: selectedEnrollment.careerTrackId,
			careerTrackSlug: overview.careerTrack.slug,
			batchId: selectedEnrollment.batchId,
			batchJoinedAt: selectedEnrollment.batchJoinedAt,
			sprintSetupCompletedAt: selectedEnrollment.sprintSetupCompletedAt,
			accessTier: selectedEnrollment.accessTier,
			status: selectedEnrollment.status,
			passStartedAt: selectedEnrollment.passStartedAt,
			passExpiresAt: selectedEnrollment.passExpiresAt,
			intakeProfile: selectedEnrollment.intakeProfile,
			intakeDraft: selectedEnrollment.intakeDraft ?? null,
			onboardingState: normalizedOnboarding,
			cv: toSafeJourneyCv(selectedEnrollment.cvAsset ?? null, now),
			accessState: buildEnrollmentAccessState(selectedEnrollment, now),
			createdAt: selectedEnrollment.createdAt,
			updatedAt: selectedEnrollment.updatedAt,
		},
		careerTrack: overview.careerTrack,
		onboarding: overview.onboarding,
		diagnostic: overview.diagnostic,
		diagnosticSummary: overview.diagnosticSummary,
		entitlement: overview.entitlement,
		entitlements: overview.entitlements,
		subscription: overview.subscription,
		batch: overview.batch,
		sprintSummary: overview.sprintSummary,
		nextPreparationAction: overview.nextPreparationAction,
		recommendedAction: overview.recommendedAction,
	};
}

export const learnerJourneyService = {
	resolveFreeDiagnosticEntitlement,
	deriveLearnerStage,
	buildRecommendedAction,
	loadEnrollmentDiagnosticContext,
	getCareerTrackOverview,
	getLearnerJourney,
};
