import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { mockInterviews, scorecards } from "../../db/schema/interview.js";
import { payments } from "../../db/schema/payment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addCalendarMonthsToDateKey,
	diffCalendarDaysInDhaka,
	getDhakaDateString,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { calculateMentorPayoutBreakdown } from "../admin/admin-payments.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	type ConfigurationPayloadMap,
	DEFAULT_CONFIGURATION_PAYLOADS,
	mentorCompensationPayloadSchema,
} from "../configuration/configuration.validation.js";
import type {
	ListEarningsInterviewsQuery,
	ListMentorPaymentsQuery,
	MonthlyEarningsQuery,
} from "./mentor.validation.js";

function formatBdt(poisha: number): string {
	return (poisha / 100).toFixed(2);
}

export type InterviewReleaseStage =
	| "in_hold_period"
	| "ready_for_release"
	| "payout_pending"
	| "paid";

export interface MentorInterviewEarningItem {
	interviewId: string;
	careerTrackId: string;
	careerTrackName: string;
	candidateName: string;
	completedAt: string;
	monthDhaka: string;
	basePoisha: number;
	qualityBonusPoisha: number;
	penaltyDeductionPoisha: number;
	netPoisha: number;
	netBdt: string;
	wasDisputedAndCorrected: boolean;
	releaseStage: InterviewReleaseStage;
	releaseEligibleDateDhaka: string;
	payoutPaymentId: string | null;
}

/**
 * Pure staged-release classifier (Doc §5.3):
 * - Prevents duplicate payout counting by linking each interview to at most one payout record.
 * - Separates unsettled interviews into `in_hold_period` vs `ready_for_release` using `stagedReleaseHoldDays`.
 */
export function classifyInterviewReleaseStage(input: {
	completedAt: Date;
	stagedReleaseHoldDays: number;
	payoutStatus: "pending" | "completed" | null;
	asOfDate?: Date;
}): { releaseStage: InterviewReleaseStage; releaseEligibleDateDhaka: string } {
	const asOf = input.asOfDate ?? new Date();
	const completedDay = getDhakaDateString(input.completedAt);
	const asOfDay = getDhakaDateString(asOf);
	const elapsedDays = diffCalendarDaysInDhaka(completedDay, asOfDay);

	// Compute release eligible date key
	const releaseDate = new Date(
		input.completedAt.getTime() +
			input.stagedReleaseHoldDays * 24 * 60 * 60 * 1000,
	);
	const releaseEligibleDateDhaka = getDhakaDateString(releaseDate);

	if (input.payoutStatus === "completed") {
		return { releaseStage: "paid", releaseEligibleDateDhaka };
	}
	if (input.payoutStatus === "pending") {
		return { releaseStage: "payout_pending", releaseEligibleDateDhaka };
	}
	if (elapsedDays < input.stagedReleaseHoldDays) {
		return { releaseStage: "in_hold_period", releaseEligibleDateDhaka };
	}
	return { releaseStage: "ready_for_release", releaseEligibleDateDhaka };
}

export interface MonthlyEarningsBucket {
	month: string;
	completedInterviewsCount: number;
	basePoisha: number;
	qualityBonusPoisha: number;
	penaltyDeductionPoisha: number;
	netEarnedPoisha: number;
	netEarnedBdt: string;
	paidPoisha: number;
	paidBdt: string;
}

export function buildMonthlyEarningsSeries(input: {
	months: number;
	asOfDate?: Date;
	items: readonly MentorInterviewEarningItem[];
	completedPayouts: ReadonlyArray<{ amountPoisha: number; settledAt: Date }>;
}): MonthlyEarningsBucket[] {
	const asOf = input.asOfDate ?? new Date();
	const currentDay = getDhakaDateString(asOf);
	const monthKeys: string[] = [];
	for (let i = input.months - 1; i >= 0; i -= 1) {
		const dateKey = addCalendarMonthsToDateKey(currentDay, -i);
		monthKeys.push(dateKey.slice(0, 7));
	}

	const map = new Map<
		string,
		{
			completedInterviewsCount: number;
			basePoisha: number;
			qualityBonusPoisha: number;
			penaltyDeductionPoisha: number;
			netEarnedPoisha: number;
			paidPoisha: number;
		}
	>();
	for (const key of monthKeys) {
		map.set(key, {
			completedInterviewsCount: 0,
			basePoisha: 0,
			qualityBonusPoisha: 0,
			penaltyDeductionPoisha: 0,
			netEarnedPoisha: 0,
			paidPoisha: 0,
		});
	}

	for (const item of input.items) {
		const bucket = map.get(item.monthDhaka);
		if (!bucket) continue;
		bucket.completedInterviewsCount += 1;
		bucket.basePoisha += item.basePoisha;
		bucket.qualityBonusPoisha += item.qualityBonusPoisha;
		bucket.penaltyDeductionPoisha += item.penaltyDeductionPoisha;
		bucket.netEarnedPoisha += item.netPoisha;
	}

	for (const p of input.completedPayouts) {
		const key = getDhakaDateString(p.settledAt).slice(0, 7);
		const bucket = map.get(key);
		if (!bucket) continue;
		bucket.paidPoisha += p.amountPoisha;
	}

	return monthKeys.map((month) => {
		const b = map.get(month) ?? {
			completedInterviewsCount: 0,
			basePoisha: 0,
			qualityBonusPoisha: 0,
			penaltyDeductionPoisha: 0,
			netEarnedPoisha: 0,
			paidPoisha: 0,
		};
		return {
			month,
			completedInterviewsCount: b.completedInterviewsCount,
			basePoisha: b.basePoisha,
			qualityBonusPoisha: b.qualityBonusPoisha,
			penaltyDeductionPoisha: b.penaltyDeductionPoisha,
			netEarnedPoisha: b.netEarnedPoisha,
			netEarnedBdt: formatBdt(b.netEarnedPoisha),
			paidPoisha: b.paidPoisha,
			paidBdt: formatBdt(b.paidPoisha),
		};
	});
}

async function loadActiveMentorCompensationConfig(): Promise<{
	configId: string | null;
	version: number;
	payload: ConfigurationPayloadMap["mentor_compensation"];
}> {
	try {
		const cfg = await getActiveConfiguration("mentor_compensation", null);
		const parsed = mentorCompensationPayloadSchema.safeParse(cfg.payload);
		if (parsed.success) {
			return { configId: cfg.id, version: cfg.version, payload: parsed.data };
		}
	} catch {
		// Fall back to versioned defaults
	}
	return {
		configId: null,
		version: 1,
		payload: DEFAULT_CONFIGURATION_PAYLOADS.mentor_compensation,
	};
}

async function loadMentorEarningsLedgerData(
	mentorUserId: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const compConfig = await loadActiveMentorCompensationConfig();

	const [completedInterviews, payoutRows] = await Promise.all([
		db
			.select({
				interviewId: mockInterviews.id,
				careerTrackId: mockInterviews.careerTrackId,
				careerTrackName: careerTracks.name,
				candidateName: users.fullName,
				scheduledEndAt: mockInterviews.scheduledEndAt,
				endedAt: mockInterviews.endedAt,
			})
			.from(mockInterviews)
			.innerJoin(
				careerTracks,
				eq(mockInterviews.careerTrackId, careerTracks.id),
			)
			.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
			.where(
				and(
					eq(mockInterviews.interviewType, "professional"),
					eq(mockInterviews.interviewerUserId, mentorUserId),
					eq(mockInterviews.status, "completed"),
				),
			)
			.orderBy(desc(mockInterviews.scheduledEndAt)),
		db
			.select()
			.from(payments)
			.where(
				and(
					eq(payments.userId, mentorUserId),
					eq(payments.paymentType, "mentor_payout"),
				),
			)
			.orderBy(desc(payments.createdAt)),
	]);

	const interviewIds = completedInterviews.map((i) => i.interviewId);
	const scorecardRows =
		interviewIds.length > 0
			? await db
					.select({
						id: scorecards.id,
						interviewId: scorecards.interviewId,
						assessmentNote: scorecards.assessmentNote,
						supersedesId: scorecards.supersedesId,
						correctionReason: scorecards.correctionReason,
						submittedAt: scorecards.submittedAt,
					})
					.from(scorecards)
					.where(
						and(
							eq(scorecards.scorecardType, "professional"),
							inArray(scorecards.interviewId, interviewIds),
						),
					)
			: [];

	const noteLenByInterview = new Map<string, number>();
	const correctedInterviewIds = new Set<string>();
	const correctionReasonByInterview = new Map<string, string>();
	const submittedAtByInterview = new Map<string, Date>();

	for (const sc of scorecardRows) {
		if (!sc.interviewId) continue;
		if (sc.supersedesId) {
			correctedInterviewIds.add(sc.interviewId);
			if (sc.correctionReason) {
				correctionReasonByInterview.set(sc.interviewId, sc.correctionReason);
			}
		} else {
			noteLenByInterview.set(sc.interviewId, sc.assessmentNote.trim().length);
			submittedAtByInterview.set(sc.interviewId, sc.submittedAt);
		}
	}

	// Only interviews with an actual submitted professional scorecard qualify for compensation
	const qualifyingInterviews = completedInterviews.filter((i) =>
		noteLenByInterview.has(i.interviewId),
	);

	// Map interviewId -> active payout (pending or completed) to prevent duplicate payout calculation
	const payoutByInterviewId = new Map<
		string,
		{ paymentId: string; status: "pending" | "completed" }
	>();
	const settledInterviewIds = new Set<string>();

	for (const p of payoutRows) {
		if (p.status !== "pending" && p.status !== "completed") continue;
		const meta = (p.metadata ?? {}) as Record<string, unknown>;
		const covered = Array.isArray(meta.coveredInterviewIds)
			? meta.coveredInterviewIds.filter(
					(id): id is string => typeof id === "string",
				)
			: [];
		for (const id of covered) {
			settledInterviewIds.add(id);
			if (!payoutByInterviewId.has(id)) {
				payoutByInterviewId.set(id, { paymentId: p.id, status: p.status });
			}
		}
	}

	const unsettledBreakdown = calculateMentorPayoutBreakdown({
		config: compConfig.payload,
		settledInterviewIds,
		completedInterviews: qualifyingInterviews.map((i) => ({
			interviewId: i.interviewId,
			assessmentNoteLength: noteLenByInterview.get(i.interviewId) ?? 0,
			wasDisputedAndCorrected: correctedInterviewIds.has(i.interviewId),
		})),
	});

	const items: MentorInterviewEarningItem[] = qualifyingInterviews.map((i) => {
		const noteLen = noteLenByInterview.get(i.interviewId) ?? 0;
		const wasCorrected = correctedInterviewIds.has(i.interviewId);
		const basePoisha = compConfig.payload.baseRatePerInterviewPoisha;
		const penaltyDeductionPoisha = wasCorrected
			? Math.min(basePoisha, compConfig.payload.disputedPenaltyDeductionPoisha)
			: 0;
		const qualityBonusPoisha =
			!wasCorrected &&
			noteLen >= compConfig.payload.minScorecardNoteLengthForBonus
				? compConfig.payload.qualityIncentiveBonusPoisha
				: 0;
		const netPoisha = Math.max(
			0,
			basePoisha + qualityBonusPoisha - penaltyDeductionPoisha,
		);
		const completedAt =
			submittedAtByInterview.get(i.interviewId) ??
			i.endedAt ??
			i.scheduledEndAt;
		const payoutInfo = payoutByInterviewId.get(i.interviewId) ?? null;
		const stage = classifyInterviewReleaseStage({
			completedAt,
			stagedReleaseHoldDays: compConfig.payload.stagedReleaseHoldDays,
			payoutStatus: payoutInfo?.status ?? null,
			asOfDate,
		});

		return {
			interviewId: i.interviewId,
			careerTrackId: i.careerTrackId,
			careerTrackName: i.careerTrackName,
			candidateName: i.candidateName ?? "Candidate",
			completedAt: completedAt.toISOString(),
			monthDhaka: getDhakaDateString(completedAt).slice(0, 7),
			basePoisha,
			qualityBonusPoisha,
			penaltyDeductionPoisha,
			netPoisha,
			netBdt: formatBdt(netPoisha),
			wasDisputedAndCorrected: wasCorrected,
			releaseStage: stage.releaseStage,
			releaseEligibleDateDhaka: stage.releaseEligibleDateDhaka,
			payoutPaymentId: payoutInfo?.paymentId ?? null,
		};
	});

	return {
		compConfig,
		items,
		payoutRows,
		unsettledBreakdown,
		correctionReasonByInterview,
	};
}

export async function getMentorEarningsSummary(
	mentorUserId: string,
	asOfDate: Date = new Date(),
) {
	const { compConfig, items, payoutRows, unsettledBreakdown } =
		await loadMentorEarningsLedgerData(mentorUserId, asOfDate);

	const totalEarnedPoisha = items.reduce((s, i) => s + i.netPoisha, 0);
	const inHoldPoisha = items
		.filter((i) => i.releaseStage === "in_hold_period")
		.reduce((s, i) => s + i.netPoisha, 0);
	const readyForReleasePoisha = items
		.filter((i) => i.releaseStage === "ready_for_release")
		.reduce((s, i) => s + i.netPoisha, 0);
	const pendingPayoutPoisha = payoutRows
		.filter((p) => p.status === "pending")
		.reduce((s, p) => s + p.amountPoisha, 0);
	const totalReceivedPoisha = payoutRows
		.filter((p) => p.status === "completed")
		.reduce((s, p) => s + p.amountPoisha, 0);
	const totalQualityIncentivesPoisha = items.reduce(
		(s, i) => s + i.qualityBonusPoisha,
		0,
	);
	const totalDeductionsPoisha = items.reduce(
		(s, i) => s + i.penaltyDeductionPoisha,
		0,
	);

	return {
		currency: "BDT" as const,
		asOfDate: asOfDate.toISOString(),
		qualifyingCompletedInterviewsCount: items.length,
		totalEarnedPoisha,
		totalEarnedBdt: formatBdt(totalEarnedPoisha),
		pendingCompensation: {
			inHoldPeriodPoisha: inHoldPoisha,
			inHoldPeriodBdt: formatBdt(inHoldPoisha),
			readyForReleasePoisha,
			readyForReleaseBdt: formatBdt(readyForReleasePoisha),
			payoutPendingPoisha: pendingPayoutPoisha,
			payoutPendingBdt: formatBdt(pendingPayoutPoisha),
			totalUnsettledPoisha: unsettledBreakdown.netPayablePoisha,
			totalUnsettledBdt: unsettledBreakdown.netPayableBdt,
		},
		totalReceivedPoisha,
		totalReceivedBdt: formatBdt(totalReceivedPoisha),
		incentivesAndDeductions: {
			totalQualityIncentivesPoisha,
			totalQualityIncentivesBdt: formatBdt(totalQualityIncentivesPoisha),
			totalDeductionsPoisha,
			totalDeductionsBdt: formatBdt(totalDeductionsPoisha),
		},
		policy: {
			configVersion: compConfig.version,
			baseRatePerInterviewPoisha: compConfig.payload.baseRatePerInterviewPoisha,
			baseRatePerInterviewBdt: formatBdt(
				compConfig.payload.baseRatePerInterviewPoisha,
			),
			qualityIncentiveBonusPoisha:
				compConfig.payload.qualityIncentiveBonusPoisha,
			qualityIncentiveBonusBdt: formatBdt(
				compConfig.payload.qualityIncentiveBonusPoisha,
			),
			disputedPenaltyDeductionPoisha:
				compConfig.payload.disputedPenaltyDeductionPoisha,
			disputedPenaltyDeductionBdt: formatBdt(
				compConfig.payload.disputedPenaltyDeductionPoisha,
			),
			minScorecardNoteLengthForBonus:
				compConfig.payload.minScorecardNoteLengthForBonus,
			stagedReleaseHoldDays: compConfig.payload.stagedReleaseHoldDays,
		},
	};
}

export async function getMentorMonthlyEarnings(
	mentorUserId: string,
	query: MonthlyEarningsQuery,
	asOfDate: Date = new Date(),
) {
	const { items, payoutRows } = await loadMentorEarningsLedgerData(
		mentorUserId,
		asOfDate,
	);
	const completedPayouts = payoutRows
		.filter((p) => p.status === "completed" && p.settledAt !== null)
		.map((p) => ({
			amountPoisha: p.amountPoisha,
			settledAt: p.settledAt as Date,
		}));

	return {
		currency: "BDT" as const,
		months: query.months,
		series: buildMonthlyEarningsSeries({
			months: query.months,
			asOfDate,
			items,
			completedPayouts,
		}),
	};
}

export async function listMentorInterviewEarnings(
	mentorUserId: string,
	query: ListEarningsInterviewsQuery,
	asOfDate: Date = new Date(),
) {
	const { items } = await loadMentorEarningsLedgerData(mentorUserId, asOfDate);
	const filtered = items.filter((item) => {
		if (query.releaseStage && item.releaseStage !== query.releaseStage) {
			return false;
		}
		if (query.month && item.monthDhaka !== query.month) {
			return false;
		}
		return true;
	});

	const offset = (query.page - 1) * query.limit;
	return {
		items: filtered.slice(offset, offset + query.limit),
		meta: {
			page: query.page,
			limit: query.limit,
			total: filtered.length,
		} as PaginationMeta,
	};
}

export async function listMentorCompensationAdjustments(
	mentorUserId: string,
	asOfDate: Date = new Date(),
) {
	const { items, correctionReasonByInterview } =
		await loadMentorEarningsLedgerData(mentorUserId, asOfDate);

	const adjustments: Array<{
		interviewId: string;
		type: "quality_incentive" | "dispute_deduction";
		amountPoisha: number;
		amountBdt: string;
		reason: string;
		occurredAt: string;
		releaseStage: InterviewReleaseStage;
	}> = [];

	for (const item of items) {
		if (item.qualityBonusPoisha > 0) {
			adjustments.push({
				interviewId: item.interviewId,
				type: "quality_incentive",
				amountPoisha: item.qualityBonusPoisha,
				amountBdt: formatBdt(item.qualityBonusPoisha),
				reason:
					"Detailed qualifying scorecard assessment note with zero upheld disputes.",
				occurredAt: item.completedAt,
				releaseStage: item.releaseStage,
			});
		}
		if (item.penaltyDeductionPoisha > 0) {
			adjustments.push({
				interviewId: item.interviewId,
				type: "dispute_deduction",
				amountPoisha: -item.penaltyDeductionPoisha,
				amountBdt: `-${formatBdt(item.penaltyDeductionPoisha)}`,
				reason:
					correctionReasonByInterview.get(item.interviewId) ??
					"Scorecard corrected following upheld quality review/dispute.",
				occurredAt: item.completedAt,
				releaseStage: item.releaseStage,
			});
		}
	}

	return {
		currency: "BDT" as const,
		items: adjustments,
		totals: {
			incentivesCount: adjustments.filter((a) => a.type === "quality_incentive")
				.length,
			deductionsCount: adjustments.filter((a) => a.type === "dispute_deduction")
				.length,
		},
	};
}

export async function listMentorPayments(
	mentorUserId: string,
	query: ListMentorPaymentsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(payments.userId, mentorUserId),
		eq(payments.paymentType, "mentor_payout"),
	];
	if (query.status) {
		conditions.push(eq(payments.status, query.status));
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

	return {
		items: rows.map((p) => {
			const meta = (p.metadata ?? {}) as Record<string, unknown>;
			return {
				id: p.id,
				provider: p.provider,
				providerRef: p.providerRef,
				amountPoisha: p.amountPoisha,
				amountBdt: formatBdt(p.amountPoisha),
				currency: p.currency,
				status: p.status,
				interviewsCount:
					typeof meta.interviewsCount === "number" ? meta.interviewsCount : 0,
				settledAt: p.settledAt?.toISOString() ?? null,
				createdAt: p.createdAt.toISOString(),
			};
		}),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function getMentorPaymentDetail(
	mentorUserId: string,
	paymentId: string,
) {
	const db = getDb();
	const [payment] = await db
		.select()
		.from(payments)
		.where(
			and(
				eq(payments.id, paymentId),
				eq(payments.userId, mentorUserId),
				eq(payments.paymentType, "mentor_payout"),
			),
		)
		.limit(1);

	if (!payment) {
		throw new AppError(404, "PAYMENT_NOT_FOUND", "Mentor payout not found.");
	}

	const meta = (payment.metadata ?? {}) as Record<string, unknown>;
	const coveredIds = Array.isArray(meta.coveredInterviewIds)
		? meta.coveredInterviewIds.filter(
				(id): id is string => typeof id === "string",
			)
		: [];

	const coveredInterviews =
		coveredIds.length > 0
			? await db
					.select({
						interviewId: mockInterviews.id,
						careerTrackName: careerTracks.name,
						scheduledStartAt: mockInterviews.scheduledStartAt,
						status: mockInterviews.status,
					})
					.from(mockInterviews)
					.innerJoin(
						careerTracks,
						eq(mockInterviews.careerTrackId, careerTracks.id),
					)
					.where(
						and(
							inArray(mockInterviews.id, coveredIds),
							eq(mockInterviews.interviewerUserId, mentorUserId),
						),
					)
			: [];

	return {
		id: payment.id,
		provider: payment.provider,
		providerRef: payment.providerRef,
		amountPoisha: payment.amountPoisha,
		amountBdt: formatBdt(payment.amountPoisha),
		currency: payment.currency,
		status: payment.status,
		settledAt: payment.settledAt?.toISOString() ?? null,
		createdAt: payment.createdAt.toISOString(),
		breakdown: {
			interviewsCount:
				typeof meta.interviewsCount === "number"
					? meta.interviewsCount
					: coveredInterviews.length,
			baseTotalPoisha:
				typeof meta.baseTotalPoisha === "number" ? meta.baseTotalPoisha : 0,
			qualityBonusTotalPoisha:
				typeof meta.qualityBonusTotalPoisha === "number"
					? meta.qualityBonusTotalPoisha
					: 0,
			penaltyDeductionTotalPoisha:
				typeof meta.penaltyDeductionTotalPoisha === "number"
					? meta.penaltyDeductionTotalPoisha
					: 0,
			compensationConfigVersion:
				typeof meta.compensationConfigVersion === "number"
					? meta.compensationConfigVersion
					: null,
			note: typeof meta.note === "string" ? meta.note : null,
		},
		coveredInterviews,
	};
}

export const mentorEarningsService = {
	classifyInterviewReleaseStage,
	buildMonthlyEarningsSeries,
	getMentorEarningsSummary,
	getMentorMonthlyEarnings,
	listMentorInterviewEarnings,
	listMentorCompensationAdjustments,
	listMentorPayments,
	getMentorPaymentDetail,
};
