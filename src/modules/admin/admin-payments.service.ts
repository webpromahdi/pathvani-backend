import crypto from "node:crypto";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	isNotNull,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { mockInterviews, scorecards } from "../../db/schema/interview.js";
import { payments } from "../../db/schema/payment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	computeRemainingDaysInDhaka,
	endOfDhakaDateUtc,
	enumerateDhakaDateKeys,
	getDhakaDateString,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	getActiveConfiguration,
	publishConfigurationVersion,
} from "../configuration/configuration.service.js";
import {
	type ConfigurationPayloadMap,
	DEFAULT_CONFIGURATION_PAYLOADS,
	mentorCompensationPayloadSchema,
	subscriptionPlansPayloadSchema,
} from "../configuration/configuration.validation.js";
import type {
	CreateMentorPayoutInput,
	ListAdminRefundsQuery,
	ListAdminSubscriptionsQuery,
	ListMentorPayoutsQuery,
	RevenueAnalyticsQuery,
	SubscriptionPricingQuery,
	UpdateSubscriptionPricingInput,
} from "./admin.validation.js";

function formatBdt(poisha: number): string {
	return (poisha / 100).toFixed(2);
}

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

function generatePayoutRef(): string {
	const ts = Date.now().toString(36).toUpperCase();
	const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
	return `MPAY-${ts}-${rand}`;
}

export interface RevenueTimeSeriesBucket {
	bucketDate: string;
	grossPassPoisha: number;
	grossPassBdt: string;
	refundedPoisha: number;
	refundedBdt: string;
	mentorPayoutPoisha: number;
	mentorPayoutBdt: string;
	netRevenuePoisha: number;
	netRevenueBdt: string;
	passPurchasesCount: number;
}

export function buildRevenueTimeSeries(input: {
	days: number;
	granularity: "day" | "month";
	asOfDate?: Date;
	transactions: ReadonlyArray<{
		paymentType:
			| "pass_purchase"
			| "pass_refund"
			| "mentor_payout"
			| "recruiter_fee";
		amountPoisha: number;
		settledAt: Date;
	}>;
}): RevenueTimeSeriesBucket[] {
	const asOf = input.asOfDate ?? new Date();
	const endKey = getDhakaDateString(asOf);
	const startKey = addDaysToDateKey(endKey, -(input.days - 1));
	const allDays = enumerateDhakaDateKeys(startKey, endKey);

	const bucketKeys: string[] = [];
	const seen = new Set<string>();
	for (const dayKey of allDays) {
		const key = input.granularity === "month" ? dayKey.slice(0, 7) : dayKey;
		if (!seen.has(key)) {
			seen.add(key);
			bucketKeys.push(key);
		}
	}

	const map = new Map<
		string,
		{
			grossPassPoisha: number;
			refundedPoisha: number;
			mentorPayoutPoisha: number;
			passPurchasesCount: number;
		}
	>();
	for (const key of bucketKeys) {
		map.set(key, {
			grossPassPoisha: 0,
			refundedPoisha: 0,
			mentorPayoutPoisha: 0,
			passPurchasesCount: 0,
		});
	}

	for (const tx of input.transactions) {
		const dayKey = getDhakaDateString(tx.settledAt);
		const key = input.granularity === "month" ? dayKey.slice(0, 7) : dayKey;
		const bucket = map.get(key);
		if (!bucket) continue;
		if (tx.paymentType === "pass_purchase") {
			bucket.grossPassPoisha += tx.amountPoisha;
			bucket.passPurchasesCount += 1;
		} else if (tx.paymentType === "pass_refund") {
			bucket.refundedPoisha += tx.amountPoisha;
		} else if (tx.paymentType === "mentor_payout") {
			bucket.mentorPayoutPoisha += tx.amountPoisha;
		}
	}

	return bucketKeys.map((bucketDate) => {
		const b = map.get(bucketDate) ?? {
			grossPassPoisha: 0,
			refundedPoisha: 0,
			mentorPayoutPoisha: 0,
			passPurchasesCount: 0,
		};
		const netRevenuePoisha =
			b.grossPassPoisha - b.refundedPoisha - b.mentorPayoutPoisha;
		return {
			bucketDate,
			grossPassPoisha: b.grossPassPoisha,
			grossPassBdt: formatBdt(b.grossPassPoisha),
			refundedPoisha: b.refundedPoisha,
			refundedBdt: formatBdt(b.refundedPoisha),
			mentorPayoutPoisha: b.mentorPayoutPoisha,
			mentorPayoutBdt: formatBdt(b.mentorPayoutPoisha),
			netRevenuePoisha,
			netRevenueBdt: formatBdt(netRevenuePoisha),
			passPurchasesCount: b.passPurchasesCount,
		};
	});
}

export interface MentorPayoutBreakdown {
	eligibleInterviewIds: string[];
	eligibleInterviewsCount: number;
	baseTotalPoisha: number;
	qualityBonusCount: number;
	qualityBonusTotalPoisha: number;
	penaltyCount: number;
	penaltyDeductionTotalPoisha: number;
	netPayablePoisha: number;
	netPayableBdt: string;
	currency: "BDT";
}

/**
 * Pure compensation calculator (Doc §5.3):
 * - Excludes already settled interviews to strictly prevent double payouts.
 * - Awards quality incentive bonus when mentor assessment notes meet threshold and no dispute correction occurred.
 * - Applies penalty deduction when a scorecard was corrected due to an upheld dispute.
 */
export function calculateMentorPayoutBreakdown(input: {
	config: ConfigurationPayloadMap["mentor_compensation"];
	settledInterviewIds: ReadonlySet<string>;
	completedInterviews: ReadonlyArray<{
		interviewId: string;
		assessmentNoteLength: number;
		wasDisputedAndCorrected: boolean;
	}>;
}): MentorPayoutBreakdown {
	const eligible = input.completedInterviews.filter(
		(i) => !input.settledInterviewIds.has(i.interviewId),
	);

	let baseTotalPoisha = 0;
	let qualityBonusCount = 0;
	let qualityBonusTotalPoisha = 0;
	let penaltyCount = 0;
	let penaltyDeductionTotalPoisha = 0;

	for (const item of eligible) {
		baseTotalPoisha += input.config.baseRatePerInterviewPoisha;
		if (item.wasDisputedAndCorrected) {
			penaltyCount += 1;
			penaltyDeductionTotalPoisha += Math.min(
				input.config.baseRatePerInterviewPoisha,
				input.config.disputedPenaltyDeductionPoisha,
			);
		} else if (
			item.assessmentNoteLength >= input.config.minScorecardNoteLengthForBonus
		) {
			qualityBonusCount += 1;
			qualityBonusTotalPoisha += input.config.qualityIncentiveBonusPoisha;
		}
	}

	const netPayablePoisha = Math.max(
		0,
		baseTotalPoisha + qualityBonusTotalPoisha - penaltyDeductionTotalPoisha,
	);

	return {
		eligibleInterviewIds: eligible.map((e) => e.interviewId),
		eligibleInterviewsCount: eligible.length,
		baseTotalPoisha,
		qualityBonusCount,
		qualityBonusTotalPoisha,
		penaltyCount,
		penaltyDeductionTotalPoisha,
		netPayablePoisha,
		netPayableBdt: formatBdt(netPayablePoisha),
		currency: input.config.currency,
	};
}

async function loadMentorCompensationConfig(dbOrTx?: DbOrTx) {
	try {
		const cfg = await getActiveConfiguration(
			"mentor_compensation",
			null,
			dbOrTx,
		);
		const parsed = mentorCompensationPayloadSchema.safeParse(cfg.payload);
		if (parsed.success) {
			return { configId: cfg.id, version: cfg.version, payload: parsed.data };
		}
	} catch {
		// Fall back to defaults
	}
	return {
		configId: null,
		version: 1,
		payload: DEFAULT_CONFIGURATION_PAYLOADS.mentor_compensation,
	};
}

// ============================================================================
// Financial Summary & Revenue Analytics
// ============================================================================

export async function getFinancialSummaryAdmin(asOfDate: Date = new Date()) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);
	const monthStartUtc = startOfDhakaDateUtc(`${todayDhaka.slice(0, 7)}-01`);

	const [allTimeAgg, currentMonthAgg, pendingRiskAgg, subscriptionAgg] =
		await Promise.all([
			db
				.select({
					grossPassPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_purchase' AND ${payments.status} = 'completed'), 0)`,
					passPurchasesCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.paymentType} = 'pass_purchase' AND ${payments.status} = 'completed')`,
					refundedPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_refund' AND ${payments.status} = 'completed'), 0)`,
					refundsCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.paymentType} = 'pass_refund' AND ${payments.status} = 'completed')`,
					mentorPayoutPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'mentor_payout' AND ${payments.status} = 'completed'), 0)`,
					mentorPayoutsCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.paymentType} = 'mentor_payout' AND ${payments.status} = 'completed')`,
				})
				.from(payments),
			db
				.select({
					grossPassPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_purchase' AND ${payments.status} = 'completed'), 0)`,
					refundedPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_refund' AND ${payments.status} = 'completed'), 0)`,
					mentorPayoutPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'mentor_payout' AND ${payments.status} = 'completed'), 0)`,
				})
				.from(payments)
				.where(gte(payments.settledAt, monthStartUtc)),
			db
				.select({
					pendingCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.status} = 'pending')`,
					riskHeldCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.status} = 'pending' AND (${payments.metadata}->>'riskReviewRequired') = 'true')`,
					pendingRefundRequestsCount: sql<number>`COUNT(*) FILTER (WHERE ${payments.paymentType} = 'pass_purchase' AND (${payments.metadata}->'refundRequest'->>'status') = 'pending')`,
				})
				.from(payments),
			db
				.select({
					activePasses: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND ${enrollments.status} = 'active' AND ${enrollments.passExpiresAt} > ${asOfDate})`,
					expiredPasses: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND (${enrollments.status} = 'expired' OR ${enrollments.passExpiresAt} <= ${asOfDate}))`,
				})
				.from(enrollments),
		]);

	const grossAll = Number(allTimeAgg[0]?.grossPassPoisha ?? 0);
	const refundedAll = Number(allTimeAgg[0]?.refundedPoisha ?? 0);
	const payoutAll = Number(allTimeAgg[0]?.mentorPayoutPoisha ?? 0);
	const netAll = grossAll - refundedAll - payoutAll;

	const grossMonth = Number(currentMonthAgg[0]?.grossPassPoisha ?? 0);
	const refundedMonth = Number(currentMonthAgg[0]?.refundedPoisha ?? 0);
	const payoutMonth = Number(currentMonthAgg[0]?.mentorPayoutPoisha ?? 0);
	const netMonth = grossMonth - refundedMonth - payoutMonth;

	return {
		asOfDate: asOfDate.toISOString(),
		currency: "BDT" as const,
		allTime: {
			grossPassPoisha: grossAll,
			grossPassBdt: formatBdt(grossAll),
			passPurchasesCount: Number(allTimeAgg[0]?.passPurchasesCount ?? 0),
			refundedPoisha: refundedAll,
			refundedBdt: formatBdt(refundedAll),
			refundsCount: Number(allTimeAgg[0]?.refundsCount ?? 0),
			mentorPayoutPoisha: payoutAll,
			mentorPayoutBdt: formatBdt(payoutAll),
			mentorPayoutsCount: Number(allTimeAgg[0]?.mentorPayoutsCount ?? 0),
			netRevenuePoisha: netAll,
			netRevenueBdt: formatBdt(netAll),
		},
		currentMonth: {
			month: todayDhaka.slice(0, 7),
			grossPassPoisha: grossMonth,
			grossPassBdt: formatBdt(grossMonth),
			refundedPoisha: refundedMonth,
			refundedBdt: formatBdt(refundedMonth),
			mentorPayoutPoisha: payoutMonth,
			mentorPayoutBdt: formatBdt(payoutMonth),
			netRevenuePoisha: netMonth,
			netRevenueBdt: formatBdt(netMonth),
		},
		operations: {
			pendingPaymentsCount: Number(pendingRiskAgg[0]?.pendingCount ?? 0),
			riskHeldPaymentsCount: Number(pendingRiskAgg[0]?.riskHeldCount ?? 0),
			pendingRefundRequestsCount: Number(
				pendingRiskAgg[0]?.pendingRefundRequestsCount ?? 0,
			),
			activePassesCount: Number(subscriptionAgg[0]?.activePasses ?? 0),
			expiredPassesCount: Number(subscriptionAgg[0]?.expiredPasses ?? 0),
		},
	};
}

export async function getRevenueAnalyticsAdmin(
	query: RevenueAnalyticsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const endKey = getDhakaDateString(asOfDate);
	const startKey = addDaysToDateKey(endKey, -(query.days - 1));
	const windowStartUtc = startOfDhakaDateUtc(startKey);
	const windowEndUtc = endOfDhakaDateUtc(endKey);

	const [txRows, byProviderRows, byTrackRows] = await Promise.all([
		db
			.select({
				paymentType: payments.paymentType,
				amountPoisha: payments.amountPoisha,
				settledAt: payments.settledAt,
			})
			.from(payments)
			.where(
				and(
					eq(payments.status, "completed"),
					isNotNull(payments.settledAt),
					gte(payments.settledAt, windowStartUtc),
					lte(payments.settledAt, windowEndUtc),
				),
			),
		db
			.select({
				provider: payments.provider,
				transactionsCount: count(),
				totalPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}), 0)`,
			})
			.from(payments)
			.where(
				and(
					eq(payments.paymentType, "pass_purchase"),
					eq(payments.status, "completed"),
					gte(payments.settledAt, windowStartUtc),
					lte(payments.settledAt, windowEndUtc),
				),
			)
			.groupBy(payments.provider),
		db
			.select({
				careerTrackId: careerTracks.id,
				careerTrackName: careerTracks.name,
				purchasesCount: count(),
				totalPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}), 0)`,
			})
			.from(payments)
			.innerJoin(enrollments, eq(payments.enrollmentId, enrollments.id))
			.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
			.where(
				and(
					eq(payments.paymentType, "pass_purchase"),
					eq(payments.status, "completed"),
					gte(payments.settledAt, windowStartUtc),
					lte(payments.settledAt, windowEndUtc),
				),
			)
			.groupBy(careerTracks.id, careerTracks.name),
	]);

	const series = buildRevenueTimeSeries({
		days: query.days,
		granularity: query.granularity,
		asOfDate,
		transactions: txRows
			.filter((r): r is typeof r & { settledAt: Date } => r.settledAt !== null)
			.map((r) => ({
				paymentType: r.paymentType,
				amountPoisha: r.amountPoisha,
				settledAt: r.settledAt,
			})),
	});

	return {
		startDate: startKey,
		endDate: endKey,
		granularity: query.granularity,
		currency: "BDT" as const,
		series,
		byProvider: byProviderRows.map((p) => {
			const poisha = Number(p.totalPoisha ?? 0);
			return {
				provider: p.provider,
				transactionsCount: Number(p.transactionsCount),
				totalPoisha: poisha,
				totalBdt: formatBdt(poisha),
			};
		}),
		byCareerTrack: byTrackRows.map((t) => {
			const poisha = Number(t.totalPoisha ?? 0);
			return {
				careerTrackId: t.careerTrackId,
				careerTrackName: t.careerTrackName,
				purchasesCount: Number(t.purchasesCount),
				totalPoisha: poisha,
				totalBdt: formatBdt(poisha),
			};
		}),
	};
}

// ============================================================================
// Subscriptions Directory, Refunds Queue & Subscription Pricing
// ============================================================================

export async function listSubscriptionsAdmin(
	query: ListAdminSubscriptionsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const conditions: SQL[] = [eq(enrollments.accessTier, "paid_pass")];

	if (query.careerTrackId) {
		conditions.push(eq(enrollments.careerTrackId, query.careerTrackId));
	}
	if (query.batchId) {
		conditions.push(eq(enrollments.batchId, query.batchId));
	}
	if (query.passState === "active") {
		conditions.push(
			and(
				eq(enrollments.status, "active"),
				sql`${enrollments.passExpiresAt} > ${asOfDate}`,
			) as SQL,
		);
	} else if (query.passState === "expired") {
		conditions.push(
			or(
				eq(enrollments.status, "expired"),
				sql`${enrollments.passExpiresAt} <= ${asOfDate}`,
			) as SQL,
		);
	} else if (query.passState === "expiring_soon") {
		const in14Days = new Date(asOfDate.getTime() + 14 * 24 * 60 * 60 * 1000);
		conditions.push(
			and(
				eq(enrollments.status, "active"),
				sql`${enrollments.passExpiresAt} > ${asOfDate}`,
				lte(enrollments.passExpiresAt, in14Days),
			) as SQL,
		);
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(whereClause),
		db
			.select({
				enrollmentId: enrollments.id,
				userId: enrollments.userId,
				learnerName: users.fullName,
				learnerEmail: users.email,
				careerTrackId: enrollments.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: enrollments.batchId,
				batchCode: batches.code,
				status: enrollments.status,
				passStartedAt: enrollments.passStartedAt,
				passExpiresAt: enrollments.passExpiresAt,
				readinessScore: enrollments.readinessScore,
				mockInterviewUnlocked: enrollments.mockInterviewUnlocked,
			})
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
			.leftJoin(batches, eq(enrollments.batchId, batches.id))
			.where(whereClause)
			.orderBy(desc(enrollments.passStartedAt), desc(enrollments.updatedAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r,
			readinessScore: Number(r.readinessScore),
			daysRemaining: computeRemainingDaysInDhaka(r.passExpiresAt, asOfDate),
			isExpired:
				r.status === "expired" ||
				!r.passExpiresAt ||
				r.passExpiresAt.getTime() <= asOfDate.getTime(),
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function listRefundRequestsAdmin(query: ListAdminRefundsQuery) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(payments.paymentType, "pass_purchase"),
		sql`${payments.metadata}->'refundRequest' IS NOT NULL`,
	];

	if (query.refundStatus) {
		conditions.push(
			sql`(${payments.metadata}->'refundRequest'->>'status') = ${query.refundStatus}`,
		);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(payments).where(whereClause),
		db
			.select({
				id: payments.id,
				userId: payments.userId,
				learnerName: users.fullName,
				learnerEmail: users.email,
				enrollmentId: payments.enrollmentId,
				provider: payments.provider,
				providerRef: payments.providerRef,
				amountPoisha: payments.amountPoisha,
				currency: payments.currency,
				status: payments.status,
				settledAt: payments.settledAt,
				metadata: payments.metadata,
				createdAt: payments.createdAt,
			})
			.from(payments)
			.innerJoin(users, eq(payments.userId, users.id))
			.where(whereClause)
			.orderBy(desc(payments.updatedAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			paymentId: r.id,
			userId: r.userId,
			learnerName: r.learnerName,
			learnerEmail: r.learnerEmail,
			enrollmentId: r.enrollmentId,
			provider: r.provider,
			providerRef: r.providerRef,
			amountPoisha: r.amountPoisha,
			amountBdt: formatBdt(r.amountPoisha),
			currency: r.currency,
			paymentStatus: r.status,
			settledAt: r.settledAt,
			refundRequest:
				(r.metadata as Record<string, unknown>)?.refundRequest ?? null,
			refundPaymentId:
				(r.metadata as Record<string, unknown>)?.refundPaymentId ?? null,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function getSubscriptionPricingAdmin(
	query: SubscriptionPricingQuery,
) {
	const cfg = await getActiveConfiguration(
		"subscription_plans",
		query.careerTrackId ?? null,
	);
	const parsed = subscriptionPlansPayloadSchema.parse(cfg.payload);
	return {
		configId: cfg.id,
		version: cfg.version,
		careerTrackId: cfg.careerTrackId,
		effectiveFrom: cfg.effectiveFrom,
		payload: parsed,
	};
}

export async function updateSubscriptionPricingAdmin(
	actorAdminUserId: string,
	input: UpdateSubscriptionPricingInput,
) {
	const created = await publishConfigurationVersion(actorAdminUserId, {
		configType: "subscription_plans",
		careerTrackId: input.careerTrackId ?? null,
		payload: input.payload,
		...(input.effectiveFrom ? { effectiveFrom: input.effectiveFrom } : {}),
	});

	return {
		configId: created.id,
		version: created.version,
		careerTrackId: created.careerTrackId,
		effectiveFrom: created.effectiveFrom,
		payload: created.payload,
	};
}

// ============================================================================
// Mentor Compensation & Staged Payouts (Doc §5.3)
// ============================================================================

async function loadMentorPayoutState(mentorUserId?: string, dbOrTx?: DbOrTx) {
	const db = dbOrTx ?? getDb();
	const compConfig = await loadMentorCompensationConfig(dbOrTx);

	const mentorFilter = mentorUserId
		? and(eq(users.role, "mentor"), eq(users.id, mentorUserId))
		: eq(users.role, "mentor");

	const mentorUsers = await db
		.select({
			id: users.id,
			fullName: users.fullName,
			email: users.email,
			mentorProfile: users.mentorProfile,
		})
		.from(users)
		.where(mentorFilter)
		.orderBy(asc(users.fullName));

	if (mentorUsers.length === 0) {
		return { compConfig, summaries: [] };
	}

	const mentorIds = mentorUsers.map((m) => m.id);
	const completedInterviews = await db
		.select({
			interviewId: mockInterviews.id,
			mentorUserId: mockInterviews.interviewerUserId,
			scheduledEndAt: mockInterviews.scheduledEndAt,
		})
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.interviewType, "professional"),
				eq(mockInterviews.status, "completed"),
				inArray(mockInterviews.interviewerUserId, mentorIds),
			),
		);

	const existingPayouts = await db
		.select({
			userId: payments.userId,
			status: payments.status,
			amountPoisha: payments.amountPoisha,
			metadata: payments.metadata,
		})
		.from(payments)
		.where(
			and(
				eq(payments.paymentType, "mentor_payout"),
				inArray(payments.userId, mentorIds),
				inArray(payments.status, ["pending", "completed"]),
			),
		);

	const interviewIds = completedInterviews.map((i) => i.interviewId);
	const scorecardRows =
		interviewIds.length > 0
			? await db
					.select({
						interviewId: scorecards.interviewId,
						assessmentNote: scorecards.assessmentNote,
						supersedesId: scorecards.supersedesId,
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
	for (const sc of scorecardRows) {
		if (!sc.interviewId) continue;
		if (sc.supersedesId) {
			correctedInterviewIds.add(sc.interviewId);
		} else {
			noteLenByInterview.set(sc.interviewId, sc.assessmentNote.trim().length);
		}
	}

	const settledIdsByMentor = new Map<string, Set<string>>();
	const paidPoishaByMentor = new Map<string, number>();
	for (const payout of existingPayouts) {
		const meta = (payout.metadata ?? {}) as Record<string, unknown>;
		const covered = Array.isArray(meta.coveredInterviewIds)
			? meta.coveredInterviewIds.filter(
					(id): id is string => typeof id === "string",
				)
			: [];
		const set = settledIdsByMentor.get(payout.userId) ?? new Set<string>();
		for (const id of covered) set.add(id);
		settledIdsByMentor.set(payout.userId, set);

		if (payout.status === "completed") {
			paidPoishaByMentor.set(
				payout.userId,
				(paidPoishaByMentor.get(payout.userId) ?? 0) + payout.amountPoisha,
			);
		}
	}

	const interviewsByMentor = new Map<string, typeof completedInterviews>();
	for (const row of completedInterviews) {
		const list = interviewsByMentor.get(row.mentorUserId) ?? [];
		list.push(row);
		interviewsByMentor.set(row.mentorUserId, list);
	}

	const summaries = mentorUsers.map((m) => {
		const myCompleted = interviewsByMentor.get(m.id) ?? [];
		const settledSet = settledIdsByMentor.get(m.id) ?? new Set<string>();
		const breakdown = calculateMentorPayoutBreakdown({
			config: compConfig.payload,
			settledInterviewIds: settledSet,
			completedInterviews: myCompleted.map((i) => ({
				interviewId: i.interviewId,
				assessmentNoteLength: noteLenByInterview.get(i.interviewId) ?? 0,
				wasDisputedAndCorrected: correctedInterviewIds.has(i.interviewId),
			})),
		});
		const totalPaidPoisha = paidPoishaByMentor.get(m.id) ?? 0;

		return {
			mentorUserId: m.id,
			fullName: m.fullName,
			email: m.email,
			payoutMethod: m.mentorProfile?.payoutMethod ?? null,
			completedInterviewsTotal: myCompleted.length,
			alreadySettledInterviewsCount: settledSet.size,
			totalPaidPoisha,
			totalPaidBdt: formatBdt(totalPaidPoisha),
			unsettled: breakdown,
		};
	});

	return { compConfig, summaries };
}

export async function getMentorPayoutSummaryAdmin() {
	const { compConfig, summaries } = await loadMentorPayoutState();
	const totalUnsettledPoisha = summaries.reduce(
		(sum, s) => sum + s.unsettled.netPayablePoisha,
		0,
	);
	const totalPaidPoisha = summaries.reduce(
		(sum, s) => sum + s.totalPaidPoisha,
		0,
	);

	return {
		compensationConfig: compConfig,
		totals: {
			mentorsCount: summaries.length,
			totalUnsettledPoisha,
			totalUnsettledBdt: formatBdt(totalUnsettledPoisha),
			totalPaidPoisha,
			totalPaidBdt: formatBdt(totalPaidPoisha),
		},
		mentors: summaries,
	};
}

export async function listMentorPayoutsAdmin(query: ListMentorPayoutsQuery) {
	const db = getDb();
	const conditions: SQL[] = [eq(payments.paymentType, "mentor_payout")];
	if (query.mentorUserId) {
		conditions.push(eq(payments.userId, query.mentorUserId));
	}
	if (query.status) {
		conditions.push(eq(payments.status, query.status));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(payments).where(whereClause),
		db
			.select({
				id: payments.id,
				userId: payments.userId,
				mentorName: users.fullName,
				mentorEmail: users.email,
				provider: payments.provider,
				providerRef: payments.providerRef,
				amountPoisha: payments.amountPoisha,
				currency: payments.currency,
				status: payments.status,
				settledAt: payments.settledAt,
				metadata: payments.metadata,
				createdAt: payments.createdAt,
			})
			.from(payments)
			.innerJoin(users, eq(payments.userId, users.id))
			.where(whereClause)
			.orderBy(desc(payments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r,
			amountBdt: formatBdt(r.amountPoisha),
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function createMentorPayoutAdmin(
	actorAdminUserId: string,
	input: CreateMentorPayoutInput,
) {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		// Serialize payouts per mentor to guarantee zero double-settlement races
		const lockKey = `mentor_payout:${input.mentorUserId}`;
		await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

		const [mentor] = await tx
			.select({ id: users.id, role: users.role, fullName: users.fullName })
			.from(users)
			.where(and(eq(users.id, input.mentorUserId), eq(users.role, "mentor")))
			.limit(1);

		if (!mentor) {
			throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
		}

		const { compConfig, summaries } = await loadMentorPayoutState(
			input.mentorUserId,
			tx,
		);
		const summary = summaries[0];
		if (!summary || summary.unsettled.eligibleInterviewsCount === 0) {
			throw new AppError(
				409,
				"NO_ELIGIBLE_INTERVIEWS_FOR_PAYOUT",
				"This mentor has no unsettled completed qualifying interviews eligible for payout.",
			);
		}

		if (summary.unsettled.netPayablePoisha <= 0) {
			throw new AppError(
				409,
				"ZERO_PAYOUT_AMOUNT",
				"Calculated net payout amount is 0 poisha.",
			);
		}

		const providerRef = input.providerRef ?? generatePayoutRef();
		const payoutStatus = input.markCompletedImmediately
			? "completed"
			: "pending";

		const [created] = await tx
			.insert(payments)
			.values({
				userId: mentor.id,
				paymentType: "mentor_payout",
				provider: input.provider,
				providerRef,
				amountPoisha: summary.unsettled.netPayablePoisha,
				currency: "BDT",
				status: payoutStatus,
				settledAt: payoutStatus === "completed" ? now : null,
				metadata: {
					coveredInterviewIds: summary.unsettled.eligibleInterviewIds,
					interviewsCount: summary.unsettled.eligibleInterviewsCount,
					baseTotalPoisha: summary.unsettled.baseTotalPoisha,
					qualityBonusTotalPoisha: summary.unsettled.qualityBonusTotalPoisha,
					penaltyDeductionTotalPoisha:
						summary.unsettled.penaltyDeductionTotalPoisha,
					compensationConfigVersion: compConfig.version,
					note: input.note,
					initiatedByAdminId: actorAdminUserId,
				},
			})
			.returning();

		if (!created) {
			throw new AppError(
				500,
				"MENTOR_PAYOUT_CREATE_FAILED",
				"Failed to record mentor payout transaction.",
			);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "payment",
				targetId: created.id,
				action: "mentor_payout.recorded",
				metadata: {
					mentorUserId: mentor.id,
					provider: created.provider,
					providerRef: created.providerRef,
					amountPoisha: created.amountPoisha,
					interviewsCount: summary.unsettled.eligibleInterviewsCount,
					status: created.status,
				},
			},
			tx,
		);

		return {
			payout: {
				...created,
				amountBdt: formatBdt(created.amountPoisha),
			},
			breakdown: summary.unsettled,
		};
	});
}

export const adminPaymentsService = {
	getFinancialSummaryAdmin,
	getRevenueAnalyticsAdmin,
	listSubscriptionsAdmin,
	listRefundRequestsAdmin,
	getSubscriptionPricingAdmin,
	updateSubscriptionPricingAdmin,
	getMentorPayoutSummaryAdmin,
	listMentorPayoutsAdmin,
	createMentorPayoutAdmin,
};
