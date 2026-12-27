import type { Batch } from "../../db/schema/batch.js";
import type { DiagnosticReport } from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import type { Payment } from "../../db/schema/payment.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { computeRemainingDaysInDhaka } from "../../utils/dhaka-date.js";
import { resolveDiagnosticPriorityEmptyReason } from "../diagnose/diagnose-priorities.service.js";

export interface DiagnosticStrongestSkillDto {
	areaId: string;
	title: string;
	estimate: number | null;
}

export interface DiagnosticSkillMapCoverageDto {
	assessedAreasCount: number;
	totalAreasCount: number;
	roleSubject: string;
}

export interface DiagnosticTopPriorityDto {
	rank: number;
	title: string;
	skillNodeId: string;
	areaId: string;
}

export interface DiagnosticSummaryLinesDto {
	report: string;
	skillMap: string;
	priorities: string;
}

export interface DiagnosticSummaryDto {
	reportAvailable: boolean;
	reportId: string | null;
	answeredCount: number;
	totalQuestions: number;
	canRetryAnalysis: boolean;
	strongestSkill: DiagnosticStrongestSkillDto | null;
	skillMapCoverage: DiagnosticSkillMapCoverageDto;
	topPriorities: DiagnosticTopPriorityDto[];
	summaryLines: DiagnosticSummaryLinesDto;
}

export interface LearnerEntitlementsDto {
	freeDiagnosticRemaining: number;
	hasActiveDiagnosticReport: boolean;
}

export interface CareerTrackPendingPaymentSummaryDto {
	id: string;
	providerRef: string;
	amountPoisha: number;
	currency: string;
	status: "pending";
	riskReviewRequired: boolean;
	gatewayUrl: string | null;
	createdAt: Date;
}

export type CareerTrackSubscriptionState =
	| "free"
	| "pending_payment"
	| "risk_hold"
	| "active_paid_pass"
	| "expired_paid_pass";

export interface CareerTrackSubscriptionSummaryDto {
	enrollmentId: string;
	subscriptionState: CareerTrackSubscriptionState;
	accessTier: Enrollment["accessTier"];
	status: Enrollment["status"];
	hasActivePaidPass: boolean;
	isPassExpired: boolean;
	passStartedAt: Date | null;
	passExpiresAt: Date | null;
	daysRemaining: number;
	canPurchaseNewPass: boolean;
	canRepurchasePass: boolean;
	pendingPayment: CareerTrackPendingPaymentSummaryDto | null;
}

export interface CareerTrackBatchSummaryDto {
	id: string;
	code: string;
	name: string;
	careerTrackId: string;
	careerTrackSlug: string;
	careerTrackName: string;
	status: Batch["status"];
	capacity: number;
	enrolledCount: number;
	remainingCapacity: number;
	startDate: string;
	endDate: string | null;
	joinedAt: Date | null;
	squadRoomAvailable: boolean;
}

export interface CareerTrackActivePauseSummaryDto {
	id: string;
	reasonType: string;
	startDate: string;
	endDate: string;
	resumeDate: string;
	lifecycleState: string;
}

export interface CareerTrackSprintSummaryDto {
	setupCompleted: boolean;
	hasGeneratedSprint: boolean;
	currentWeekNumber: number | null;
	activePause: CareerTrackActivePauseSummaryDto | null;
}

export type NextPreparationActionState =
	| "free_learner"
	| "pending_payment"
	| "active_subscription_setup_sprint"
	| "active_subscription_open_sprint"
	| "expired_subscription"
	| "diagnostic_failed_retry";

export interface NextPreparationActionDto {
	state: NextPreparationActionState;
	heading: string;
	description: string;
	ctaLabel: string;
	ctaHref: string;
	helperNote: string | null;
}

const NUMBER_WORDS: Record<number, string> = {
	1: "one",
	2: "two",
	3: "three",
	4: "four",
	5: "five",
	6: "six",
	7: "seven",
	8: "eight",
	9: "nine",
	10: "ten",
	11: "eleven",
	12: "twelve",
};

const PRESERVE_CAPITALIZATION_PATTERN =
	/^(?:[A-Z0-9]{2,}|JavaScript|TypeScript|React|Node\.js|Next\.js|Python|Linux|Docker|Kubernetes|Git|PostgreSQL|MySQL|MongoDB|Redis|GraphQL)\b/;

const PLACEHOLDER_STRENGTH_PATTERNS: readonly RegExp[] = [
	/^no\s+assessed\s+strengths?\b/i,
	/^no\s+strengths?\b/i,
	/^no\s+technical\s+strengths?\b/i,
	/^not\s+assessed\b/i,
	/^none$/i,
	/^n\/a$/i,
	/^initial\s+technical\s+strengths?$/i,
	/\bprompt\s+responsiveness\b/i,
	/\bdirect\s+responses?\s+to\s+(?:the\s+)?(?:diagnostic\s+)?prompt\b/i,
];

export function formatRoleSubject(trackTitle: string): string {
	const stripped = trackTitle
		.replace(
			/\s+(Developer|Engineer|Analyst|Designer|Tester|Administrator)$/i,
			"",
		)
		.trim()
		.toLowerCase();
	return stripped || trackTitle.trim().toLowerCase() || "role";
}

export function formatInlineTopic(topic: string): string {
	const trimmed = topic.trim();
	if (!trimmed) {
		return "";
	}
	if (PRESERVE_CAPITALIZATION_PATTERN.test(trimmed)) {
		return trimmed;
	}
	return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

export function formatAreaCountWord(count: number): string {
	return NUMBER_WORDS[count] ?? String(count);
}

export function isPlaceholderStrengthHeadline(
	headline: string | null | undefined,
): boolean {
	if (!headline) {
		return true;
	}
	const trimmed = headline.trim();
	if (trimmed.length === 0) {
		return true;
	}
	return PLACEHOLDER_STRENGTH_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function calculateRemainingDaysInDhaka(
	expiresAt: Date | null,
	now: Date = new Date(),
): number {
	return computeRemainingDaysInDhaka(expiresAt, now);
}

export interface BuildDiagnosticSummaryInput {
	report: DiagnosticReport | null;
	diagnostic: {
		status:
			| "not_started"
			| "in_progress"
			| "processing"
			| "failed"
			| "completed";
		analysisStatus: DiagnosticReport["analysisStatus"] | null;
		answeredCount: number;
		totalQuestions: number;
		retryEligible: boolean;
	};
	trackTitle: string;
	fallbackTotalAreasCount?: number;
}

/**
 * Pure, evidence-backed summary builder for My Career Track completed state.
 * Guarantees 1:1 consistency with persisted `diagnostic_reports` rows and never
 * fabricates strengths or weaknesses from unassessed or zero-answer submissions.
 */
export function buildDiagnosticSummaryFromReport(
	input: BuildDiagnosticSummaryInput,
): DiagnosticSummaryDto | null {
	const { report, diagnostic, trackTitle, fallbackTotalAreasCount = 0 } = input;

	if (
		!report &&
		(diagnostic.status === "not_started" || diagnostic.status === "in_progress")
	) {
		return null;
	}

	const answeredCount =
		report && report.analysisStatus === "completed"
			? report.answeredCount
			: diagnostic.answeredCount;
	const totalQuestions =
		report && report.totalQuestions > 0
			? report.totalQuestions
			: diagnostic.totalQuestions;

	const skillMapNodes = Array.isArray(report?.skillMapNodes)
		? report.skillMapNodes
		: [];
	const skillAssessments = Array.isArray(report?.skillAssessments)
		? report.skillAssessments
		: [];
	const totalAreasCount =
		skillMapNodes.length > 0
			? skillMapNodes.length
			: fallbackTotalAreasCount > 0
				? fallbackTotalAreasCount
				: skillAssessments.length;
	const roleSubject = formatRoleSubject(trackTitle);

	if (diagnostic.status === "failed" || report?.analysisStatus === "failed") {
		return {
			reportAvailable: false,
			reportId: report?.id ?? null,
			answeredCount,
			totalQuestions,
			canRetryAnalysis: diagnostic.retryEligible,
			strongestSkill: null,
			skillMapCoverage: {
				assessedAreasCount: 0,
				totalAreasCount,
				roleSubject,
			},
			topPriorities: [],
			summaryLines: {
				report:
					"Diagnostic analysis could not complete. Retry analysis to generate your Skill-Gap Report.",
				skillMap:
					totalAreasCount > 0
						? `Retry analysis to see your skill levels across ${formatAreaCountWord(totalAreasCount)} ${roleSubject} ${totalAreasCount === 1 ? "area" : "areas"}.`
						: `Retry analysis to see your initial skill levels across key ${roleSubject} areas.`,
				priorities: "Retry analysis to rank your preparation priorities.",
			},
		};
	}

	if (
		diagnostic.status === "processing" ||
		report?.analysisStatus === "processing" ||
		!report
	) {
		return {
			reportAvailable: false,
			reportId: report?.id ?? null,
			answeredCount,
			totalQuestions,
			canRetryAnalysis: false,
			strongestSkill: null,
			skillMapCoverage: {
				assessedAreasCount: 0,
				totalAreasCount,
				roleSubject,
			},
			topPriorities: [],
			summaryLines: {
				report:
					"Your Skill-Gap Report is being prepared from your submitted answers.",
				skillMap:
					totalAreasCount > 0
						? `Your skill levels across ${formatAreaCountWord(totalAreasCount)} ${roleSubject} ${totalAreasCount === 1 ? "area" : "areas"} are being prepared.`
						: `Your initial skill levels across key ${roleSubject} areas are being prepared.`,
				priorities:
					"Your recommended preparation priorities are being prepared.",
			},
		};
	}

	const assessedNodes = skillMapNodes.filter(
		(node) =>
			node.proficiency !== "not_assessed" &&
			(node.answeredQuestionNumbers.length > 0 || node.estimate !== null),
	);
	const assessedSkills = skillAssessments.filter(
		(skill) =>
			skill.status !== "not_assessed" &&
			(skill.answeredQuestions > 0 || skill.seededScore !== null),
	);
	const assessedAreasCount =
		skillMapNodes.length > 0 ? assessedNodes.length : assessedSkills.length;

	const sortedAssessedNodes = [...assessedNodes].sort((a, b) => {
		const scoreDiff = (b.estimate ?? -1) - (a.estimate ?? -1);
		if (scoreDiff !== 0) {
			return scoreDiff;
		}
		return b.answeredQuestionNumbers.length - a.answeredQuestionNumbers.length;
	});
	const sortedAssessedSkills = [...assessedSkills].sort((a, b) => {
		const scoreDiff = (b.seededScore ?? -1) - (a.seededScore ?? -1);
		if (scoreDiff !== 0) {
			return scoreDiff;
		}
		return b.answeredQuestions - a.answeredQuestions;
	});

	let strongestSkill: DiagnosticStrongestSkillDto | null = null;
	if (answeredCount > 0 && assessedAreasCount > 0) {
		const firstStrengthItem = report.findings?.strengthItems?.find(
			(item) => !isPlaceholderStrengthHeadline(item.title),
		);
		const rawHeadline =
			firstStrengthItem?.title?.trim() ??
			report.findings?.strengths?.headline?.trim();
		const strengthQuestionNumbers = new Set(
			firstStrengthItem?.questionNumbers ??
				report.findings?.strengths?.questionNumbers ??
				[],
		);
		const bestNode = sortedAssessedNodes[0] ?? null;
		const bestSkill = sortedAssessedSkills[0] ?? null;

		if (rawHeadline !== undefined) {
			if (!isPlaceholderStrengthHeadline(rawHeadline)) {
				const matchedNode =
					sortedAssessedNodes.find((node) =>
						node.answeredQuestionNumbers.some((q) =>
							strengthQuestionNumbers.has(q),
						),
					) ??
					sortedAssessedNodes.find(
						(node) => node.title.toLowerCase() === rawHeadline.toLowerCase(),
					) ??
					bestNode;

				strongestSkill = {
					areaId: matchedNode?.areaId ?? bestSkill?.areaId ?? "general",
					title: rawHeadline,
					estimate: matchedNode?.estimate ?? bestSkill?.seededScore ?? null,
				};
			}
		} else if (bestNode && !isPlaceholderStrengthHeadline(bestNode.title)) {
			strongestSkill = {
				areaId: bestNode.areaId,
				title: bestNode.title,
				estimate: bestNode.estimate,
			};
		} else if (bestSkill && !isPlaceholderStrengthHeadline(bestSkill.name)) {
			strongestSkill = {
				areaId: bestSkill.areaId ?? "general",
				title: bestSkill.name,
				estimate: bestSkill.seededScore,
			};
		}
	}

	const priorities = Array.isArray(report.priorities) ? report.priorities : [];
	const topPriorities: DiagnosticTopPriorityDto[] = [...priorities]
		.filter((priority) => priority.title.trim().length > 0)
		.sort((a, b) => a.rank - b.rank)
		.slice(0, 2)
		.map((priority) => ({
			rank: priority.rank,
			title: priority.title.trim(),
			skillNodeId: priority.skillNodeId,
			areaId: priority.areaId,
		}));

	const reportLine = strongestSkill
		? `Your strongest area is ${formatInlineTopic(strongestSkill.title)}.`
		: answeredCount === 0
			? "No questions were answered, so no technical strengths were assessed yet."
			: "Review your initial skill gaps and written feedback.";

	let skillMapLine: string;
	if (totalAreasCount === 0) {
		skillMapLine = `See your initial skill levels across key ${roleSubject} areas.`;
	} else if (answeredCount === 0 || assessedAreasCount === 0) {
		skillMapLine = `No ${roleSubject} areas were assessed yet across ${formatAreaCountWord(totalAreasCount)} ${totalAreasCount === 1 ? "area" : "areas"}.`;
	} else if (assessedAreasCount < totalAreasCount) {
		skillMapLine = `See your skill levels across ${formatAreaCountWord(totalAreasCount)} ${roleSubject} ${totalAreasCount === 1 ? "area" : "areas"} (${assessedAreasCount} of ${totalAreasCount} assessed).`;
	} else {
		skillMapLine = `See your skill levels across ${formatAreaCountWord(totalAreasCount)} ${roleSubject} ${totalAreasCount === 1 ? "area" : "areas"}.`;
	}

	const firstPriority = topPriorities[0];
	const secondPriority = topPriorities[1];
	const priorityEmptyReason = resolveDiagnosticPriorityEmptyReason({
		answeredCount,
		priorities,
		questionFeedback: Array.isArray(report.questionFeedback)
			? report.questionFeedback
			: [],
		skillAssessments,
		skillMapNodes,
		findings: report.findings ?? null,
	});
	const prioritiesLine =
		firstPriority && secondPriority
			? `Start with ${formatInlineTopic(firstPriority.title)}, then review ${formatInlineTopic(secondPriority.title)}.`
			: firstPriority
				? `Start with ${formatInlineTopic(firstPriority.title)}.`
				: priorityEmptyReason === "no_answers"
					? "No preparation priorities were ranked because no questions were answered."
					: priorityEmptyReason === "no_priority_gaps"
						? "Your assessed answers met baseline proficiency with no urgent priority gaps."
						: "See which topics to focus on first based on your answers.";

	return {
		reportAvailable: true,
		reportId: report.id,
		answeredCount,
		totalQuestions,
		canRetryAnalysis: false,
		strongestSkill,
		skillMapCoverage: {
			assessedAreasCount,
			totalAreasCount,
			roleSubject,
		},
		topPriorities,
		summaryLines: {
			report: reportLine,
			skillMap: skillMapLine,
			priorities: prioritiesLine,
		},
	};
}

export function buildPendingPaymentSummary(
	payment: Payment | null,
): CareerTrackPendingPaymentSummaryDto | null {
	if (payment?.status !== "pending") {
		return null;
	}
	const meta =
		payment.metadata && typeof payment.metadata === "object"
			? (payment.metadata as Record<string, unknown>)
			: {};
	const riskReviewRequired = meta.riskReviewRequired === true;
	const gatewayUrl =
		typeof meta.gatewayUrl === "string" && meta.gatewayUrl.trim().length > 0
			? meta.gatewayUrl
			: null;

	return {
		id: payment.id,
		providerRef: payment.providerRef,
		amountPoisha: payment.amountPoisha,
		currency: payment.currency,
		status: "pending",
		riskReviewRequired,
		gatewayUrl,
		createdAt: payment.createdAt,
	};
}

export function buildCareerTrackSubscriptionSummary(params: {
	enrollment: Pick<
		Enrollment,
		"id" | "accessTier" | "status" | "passStartedAt" | "passExpiresAt"
	>;
	pendingPayment: CareerTrackPendingPaymentSummaryDto | null;
	now?: Date;
}): CareerTrackSubscriptionSummaryDto {
	const { enrollment, pendingPayment, now = new Date() } = params;
	const activePaid = hasActivePaidPass(enrollment, now);
	const expiredPaid = isPassExpired(enrollment, now);
	const daysRemaining = activePaid
		? calculateRemainingDaysInDhaka(enrollment.passExpiresAt, now)
		: 0;

	let subscriptionState: CareerTrackSubscriptionState = "free";
	if (activePaid) {
		subscriptionState = "active_paid_pass";
	} else if (pendingPayment?.riskReviewRequired) {
		subscriptionState = "risk_hold";
	} else if (pendingPayment) {
		subscriptionState = "pending_payment";
	} else if (expiredPaid) {
		subscriptionState = "expired_paid_pass";
	}

	return {
		enrollmentId: enrollment.id,
		subscriptionState,
		accessTier: enrollment.accessTier,
		status: expiredPaid ? "expired" : enrollment.status,
		hasActivePaidPass: activePaid,
		isPassExpired: expiredPaid,
		passStartedAt: enrollment.passStartedAt,
		passExpiresAt: enrollment.passExpiresAt,
		daysRemaining,
		canPurchaseNewPass: enrollment.accessTier === "free" && !pendingPayment,
		canRepurchasePass: expiredPaid && !pendingPayment,
		pendingPayment,
	};
}

export interface ResolveNextPreparationActionInput {
	enrollment: Pick<
		Enrollment,
		"accessTier" | "status" | "passStartedAt" | "passExpiresAt"
	> | null;
	diagnostic: {
		status:
			| "not_started"
			| "in_progress"
			| "processing"
			| "failed"
			| "completed";
		analysisStatus: DiagnosticReport["analysisStatus"] | null;
	};
	pendingPayment: CareerTrackPendingPaymentSummaryDto | null;
	sprintSummary: Pick<CareerTrackSprintSummaryDto, "setupCompleted"> | null;
	now?: Date;
}

/**
 * Deterministic 6-state post-diagnostic next action resolver.
 * Priority order:
 * 1. diagnostic_failed_retry
 * 2. pending_payment
 * 3. expired_subscription
 * 4. free_learner
 * 5. active_subscription_setup_sprint
 * 6. active_subscription_open_sprint
 */
export function resolveNextPreparationAction(
	input: ResolveNextPreparationActionInput,
): NextPreparationActionDto | null {
	const {
		enrollment,
		diagnostic,
		pendingPayment,
		sprintSummary,
		now = new Date(),
	} = input;

	if (!enrollment) {
		return null;
	}

	if (
		diagnostic.status === "failed" ||
		diagnostic.analysisStatus === "failed"
	) {
		return {
			state: "diagnostic_failed_retry",
			heading: "Finish analyzing your Skill Test",
			description:
				"Your answers are saved, but analysis could not complete. Retry analysis to generate your Skill-Gap Report.",
			ctaLabel: "Retry Analysis",
			ctaHref: "/learner/diagnose/report",
			helperNote: "Your submitted answers are safely stored.",
		};
	}

	const isDiagnosticCompleted =
		diagnostic.status === "completed" ||
		diagnostic.analysisStatus === "completed";
	if (!isDiagnosticCompleted) {
		return null;
	}

	const activePaid = hasActivePaidPass(enrollment, now);
	const expiredPaid = isPassExpired(enrollment, now);

	if (pendingPayment && !activePaid) {
		return {
			state: "pending_payment",
			heading: pendingPayment.riskReviewRequired
				? "Payment under review"
				: "Complete your payment check",
			description: pendingPayment.riskReviewRequired
				? "Your payment is being reviewed by the Pathvani team before your 3-Month Pass activates."
				: "Your 3-Month Pass payment is pending confirmation. Check payment status to finish activating your pass.",
			ctaLabel: "Check Payment Status",
			ctaHref: "/learner/subscription",
			helperNote:
				"No duplicate payment is required while verification is in progress.",
		};
	}

	if (expiredPaid) {
		return {
			state: "expired_subscription",
			heading: "Renew your 3-Month Pass",
			description:
				"Your previous 3-Month Pass has expired. Your diagnostic report, score history, and valid Passports are preserved.",
			ctaLabel: "Renew 3-Month Pass",
			ctaHref: "/learner/subscription",
			helperNote: "One-time payment · No auto-renewal",
		};
	}

	if (enrollment.accessTier === "free" || !activePaid) {
		return {
			state: "free_learner",
			heading: "Start your preparation",
			description:
				"Get a personalized weekly plan, Career Quest and peer mock interviews.",
			ctaLabel: "Unlock 3-Month Pass",
			ctaHref: "/learner/subscription",
			helperNote: "One-time payment · No auto-renewal",
		};
	}

	if (!sprintSummary?.setupCompleted) {
		return {
			state: "active_subscription_setup_sprint",
			heading: "Set up your weekly Sprint",
			description:
				"Your 3-Month Pass is active. Choose your study days, daily duration, and goal to generate your weekly plan.",
			ctaLabel: "Set Up Your Sprint",
			ctaHref: "/learner/sprint",
			helperNote: null,
		};
	}

	return {
		state: "active_subscription_open_sprint",
		heading: "Continue your weekly Sprint",
		description:
			"Your personalized weekly Sprint is ready. Stay on track with your scheduled preparation activities.",
		ctaLabel: "Open My Weekly Sprint",
		ctaHref: "/learner/sprint",
		helperNote: null,
	};
}
