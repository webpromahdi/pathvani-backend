import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	type ReviewRequest,
	reviewRequests,
} from "../../db/schema/governance.js";
import {
	interviewIssueReports,
	mentorProfiles,
	mockInterviews,
	peerInterviewRooms,
	peerRoomParticipants,
} from "../../db/schema/interview.js";
import { readinessPassports } from "../../db/schema/passport.js";
import { payments } from "../../db/schema/payment.js";
import { missionGenerations } from "../../db/schema/quest-mission.js";
import {
	addDaysToDateKey,
	endOfDhakaDateUtc,
	enumerateDhakaDateKeys,
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	adminNotificationRulesPayloadSchema,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../configuration/configuration.validation.js";
import type {
	EnrollmentTrendsQuery,
	PendingReviewsOverviewQuery,
	TodaysInterviewsQuery,
} from "./admin.validation.js";

export const IN_SCOPE_ADMIN_REVIEW_TYPES: readonly ReviewRequest["requestType"][] =
	[
		"mentor_screening",
		"score_dispute",
		"extended_pause",
		"subscription_extension",
		"technical_issue",
		"content_moderation",
		"fraud_investigation",
		"user_report",
		"payment_risk_review",
	] as const;

export interface EnrollmentTrendBucket {
	bucketDate: string;
	newEnrollments: number;
	diagnosticsCompleted: number;
	paidPassActivations: number;
}

export function buildEnrollmentTrendBuckets(input: {
	days: number;
	granularity: "day" | "week";
	asOfDate?: Date;
	enrollmentCreatedDates: readonly Date[];
	paidActivatedDates: readonly Date[];
	diagnosticCompletedDates: readonly Date[];
}): EnrollmentTrendBucket[] {
	const asOf = input.asOfDate ?? new Date();
	const endKey = getDhakaDateString(asOf);
	const startKey = addDaysToDateKey(endKey, -(input.days - 1));
	const allDays = enumerateDhakaDateKeys(startKey, endKey);

	const bucketKeys: string[] = [];
	const bucketKeySet = new Set<string>();
	for (const dayKey of allDays) {
		const bKey =
			input.granularity === "week" ? getMondayOfDhakaWeek(dayKey) : dayKey;
		if (!bucketKeySet.has(bKey)) {
			bucketKeySet.add(bKey);
			bucketKeys.push(bKey);
		}
	}

	const map = new Map<string, EnrollmentTrendBucket>();
	for (const key of bucketKeys) {
		map.set(key, {
			bucketDate: key,
			newEnrollments: 0,
			diagnosticsCompleted: 0,
			paidPassActivations: 0,
		});
	}

	const toBucketKey = (date: Date): string => {
		const dayKey = getDhakaDateString(date);
		return input.granularity === "week" ? getMondayOfDhakaWeek(dayKey) : dayKey;
	};

	for (const d of input.enrollmentCreatedDates) {
		const entry = map.get(toBucketKey(d));
		if (entry) entry.newEnrollments += 1;
	}
	for (const d of input.diagnosticCompletedDates) {
		const entry = map.get(toBucketKey(d));
		if (entry) entry.diagnosticsCompleted += 1;
	}
	for (const d of input.paidActivatedDates) {
		const entry = map.get(toBucketKey(d));
		if (entry) entry.paidPassActivations += 1;
	}

	return bucketKeys.map((k) => map.get(k) as EnrollmentTrendBucket);
}

export interface AttentionItem {
	dedupeKey: string;
	severity: "critical" | "warning" | "info";
	category:
		| "batch_capacity"
		| "mentor_calibration"
		| "payment_risk"
		| "technical_issue"
		| "system_health";
	title: string;
	message: string;
	targetType: string;
	targetId: string | null;
	metadata: Record<string, unknown>;
}

const SEVERITY_RANK: Record<AttentionItem["severity"], number> = {
	critical: 0,
	warning: 1,
	info: 2,
};

export function classifyAttentionItems(input: {
	nearFullBatches: ReadonlyArray<{
		id: string;
		code: string;
		name: string;
		enrolledCount: number;
		capacity: number;
	}>;
	expiringMentors: ReadonlyArray<{
		userId: string;
		fullName: string;
		calibrationExpiresAt: Date | null;
	}>;
	riskHeldPaymentsCount: number;
	openTechIssuesCount: number;
	failedDiagnosticsCount: number;
	batchWarningThresholdPercent: number;
	now?: Date;
}): AttentionItem[] {
	const now = input.now ?? new Date();
	const items: AttentionItem[] = [];

	if (input.riskHeldPaymentsCount > 0) {
		items.push({
			dedupeKey: `payment_risk:open:${getDhakaDateString(now)}`,
			severity: "critical",
			category: "payment_risk",
			title: `${input.riskHeldPaymentsCount} payment(s) awaiting manual risk review`,
			message:
				"One or more SSLCommerz transactions were held with risk_level >= 1 and require Platform Admin decision before pass activation.",
			targetType: "payment",
			targetId: null,
			metadata: { count: input.riskHeldPaymentsCount },
		});
	}

	for (const mentor of input.expiringMentors) {
		const isExpired =
			!mentor.calibrationExpiresAt ||
			mentor.calibrationExpiresAt.getTime() <= now.getTime();
		items.push({
			dedupeKey: `mentor_calibration:${mentor.userId}:${isExpired ? "expired" : "expiring"}`,
			severity: isExpired ? "critical" : "warning",
			category: "mentor_calibration",
			title: isExpired
				? `Mentor calibration expired: ${mentor.fullName}`
				: `Mentor calibration expiring soon: ${mentor.fullName}`,
			message: isExpired
				? `${mentor.fullName} cannot submit qualifying scorecards until recalibrated.`
				: `${mentor.fullName}'s calibration expires on ${mentor.calibrationExpiresAt?.toISOString().slice(0, 10)}.`,
			targetType: "user",
			targetId: mentor.userId,
			metadata: {
				calibrationExpiresAt:
					mentor.calibrationExpiresAt?.toISOString() ?? null,
				isExpired,
			},
		});
	}

	for (const batch of input.nearFullBatches) {
		if (batch.capacity <= 0) continue;
		const utilizationPercent =
			Math.round((batch.enrolledCount / batch.capacity) * 10000) / 100;
		if (utilizationPercent < input.batchWarningThresholdPercent) {
			continue;
		}
		const isFull = batch.enrolledCount >= batch.capacity;
		items.push({
			dedupeKey: `batch_capacity:${batch.id}:${isFull ? "full" : "high"}`,
			severity: isFull ? "warning" : "info",
			category: "batch_capacity",
			title: isFull
				? `Batch ${batch.code} is at full capacity`
				: `Batch ${batch.code} is at ${utilizationPercent}% capacity`,
			message: `${batch.name} has ${batch.enrolledCount}/${batch.capacity} enrolled learners. Create a new open Batch or expand capacity if needed.`,
			targetType: "batch",
			targetId: batch.id,
			metadata: {
				code: batch.code,
				enrolledCount: batch.enrolledCount,
				capacity: batch.capacity,
				utilizationPercent,
			},
		});
	}

	if (input.openTechIssuesCount > 0) {
		items.push({
			dedupeKey: `technical_issue:open:${getDhakaDateString(now)}`,
			severity: "warning",
			category: "technical_issue",
			title: `${input.openTechIssuesCount} open interview technical issue(s)`,
			message:
				"Learners or mentors reported live interview issues that may require a redo or peer makeup offer.",
			targetType: "interview_issue_report",
			targetId: null,
			metadata: { count: input.openTechIssuesCount },
		});
	}

	if (input.failedDiagnosticsCount > 0) {
		items.push({
			dedupeKey: `system_health:failed_diagnostics:${getDhakaDateString(now)}`,
			severity: "warning",
			category: "system_health",
			title: `${input.failedDiagnosticsCount} failed diagnostic analysis report(s)`,
			message:
				"Saved diagnostic submissions failed AI analysis and should be monitored for recovery.",
			targetType: "diagnostic_report",
			targetId: null,
			metadata: { count: input.failedDiagnosticsCount },
		});
	}

	items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
	return items;
}

async function loadNotificationRules() {
	try {
		const cfg = await getActiveConfiguration("admin_notification_rules", null);
		const parsed = adminNotificationRulesPayloadSchema.safeParse(cfg.payload);
		if (parsed.success) return parsed.data;
	} catch {
		// Fall back to versioned defaults if seed has not run yet
	}
	return DEFAULT_CONFIGURATION_PAYLOADS.admin_notification_rules;
}

function roundTwo(n: number): number {
	return Math.round(n * 100) / 100;
}

export async function getDashboardSummary(asOfDate: Date = new Date()) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);
	const todayStartUtc = startOfDhakaDateUtc(todayDhaka);
	const todayEndUtc = endOfDhakaDateUtc(todayDhaka);
	const thirtyDaysAgoUtc = startOfDhakaDateUtc(
		addDaysToDateKey(todayDhaka, -29),
	);

	const [
		learnerCounts,
		enrollmentStats,
		batchStats,
		mentorStats,
		todaysPeerRooms,
		todaysProInterviews,
		openReviewsCount,
		revenue30dRows,
		activePassportsCount,
	] = await Promise.all([
		db
			.select({
				total: count(),
				active: sql<number>`COUNT(*) FILTER (WHERE ${users.status} = 'active')`,
			})
			.from(users)
			.where(and(eq(users.role, "learner"), isNull(users.deletedAt))),
		db
			.select({
				totalEnrollments: count(),
				activePaidPasses: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND ${enrollments.status} = 'active' AND ${enrollments.passExpiresAt} > ${asOfDate})`,
				freeEnrollments: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'free')`,
				expiredPasses: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND (${enrollments.status} = 'expired' OR ${enrollments.passExpiresAt} <= ${asOfDate}))`,
				mockInterviewUnlockedCount: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.mockInterviewUnlocked} = true)`,
				avgReadiness: sql<string>`COALESCE(AVG(${enrollments.readinessScore}), 0)`,
			})
			.from(enrollments),
		db
			.select({
				total: count(),
				activeOrOpen: sql<number>`COUNT(*) FILTER (WHERE ${batches.status} IN ('open', 'active', 'full'))`,
				open: sql<number>`COUNT(*) FILTER (WHERE ${batches.status} = 'open')`,
			})
			.from(batches),
		db
			.select({
				totalMentors: count(),
				calibratedActive: sql<number>`COUNT(*) FILTER (WHERE ${mentorProfiles.isActive} = true AND ${mentorProfiles.isCalibrated} = true AND (${mentorProfiles.calibrationExpiresAt} IS NULL OR ${mentorProfiles.calibrationExpiresAt} > ${asOfDate}))`,
			})
			.from(mentorProfiles),
		db
			.select({ total: count() })
			.from(peerInterviewRooms)
			.where(
				and(
					gte(peerInterviewRooms.scheduledStartAt, todayStartUtc),
					lte(peerInterviewRooms.scheduledStartAt, todayEndUtc),
				),
			),
		db
			.select({ total: count() })
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.interviewType, "professional"),
					gte(mockInterviews.scheduledStartAt, todayStartUtc),
					lte(mockInterviews.scheduledStartAt, todayEndUtc),
				),
			),
		db
			.select({ total: count() })
			.from(reviewRequests)
			.where(
				and(
					inArray(reviewRequests.status, ["open", "in_review"]),
					inArray(reviewRequests.requestType, [...IN_SCOPE_ADMIN_REVIEW_TYPES]),
				),
			),
		db
			.select({
				grossPassPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_purchase' AND ${payments.status} = 'completed'), 0)`,
				refundedPoisha: sql<string>`COALESCE(SUM(${payments.amountPoisha}) FILTER (WHERE ${payments.paymentType} = 'pass_refund' AND ${payments.status} = 'completed'), 0)`,
			})
			.from(payments)
			.where(gte(payments.createdAt, thirtyDaysAgoUtc)),
		db
			.select({ total: count() })
			.from(readinessPassports)
			.where(eq(readinessPassports.status, "active")),
	]);

	const gross30d = Number(revenue30dRows[0]?.grossPassPoisha ?? 0);
	const refunded30d = Number(revenue30dRows[0]?.refundedPoisha ?? 0);
	const net30d = Math.max(0, gross30d - refunded30d);

	return {
		asOfDate: asOfDate.toISOString(),
		todayDhaka,
		learners: {
			total: Number(learnerCounts[0]?.total ?? 0),
			active: Number(learnerCounts[0]?.active ?? 0),
		},
		enrollments: {
			total: Number(enrollmentStats[0]?.totalEnrollments ?? 0),
			free: Number(enrollmentStats[0]?.freeEnrollments ?? 0),
			activePaidPasses: Number(enrollmentStats[0]?.activePaidPasses ?? 0),
			expiredPasses: Number(enrollmentStats[0]?.expiredPasses ?? 0),
			mockInterviewUnlocked: Number(
				enrollmentStats[0]?.mockInterviewUnlockedCount ?? 0,
			),
			averageReadinessScore: roundTwo(
				Number(enrollmentStats[0]?.avgReadiness ?? 0),
			),
		},
		batches: {
			total: Number(batchStats[0]?.total ?? 0),
			activeOrOpen: Number(batchStats[0]?.activeOrOpen ?? 0),
			open: Number(batchStats[0]?.open ?? 0),
		},
		mentors: {
			totalProfiles: Number(mentorStats[0]?.totalMentors ?? 0),
			calibratedActive: Number(mentorStats[0]?.calibratedActive ?? 0),
		},
		interviewsToday: {
			peerRooms: Number(todaysPeerRooms[0]?.total ?? 0),
			professionalBookings: Number(todaysProInterviews[0]?.total ?? 0),
		},
		pendingReviews: Number(openReviewsCount[0]?.total ?? 0),
		activePassports: Number(activePassportsCount[0]?.total ?? 0),
		revenueLast30Days: {
			currency: "BDT" as const,
			grossPassPoisha: gross30d,
			grossPassBdt: (gross30d / 100).toFixed(2),
			refundedPoisha: refunded30d,
			refundedBdt: (refunded30d / 100).toFixed(2),
			netRevenuePoisha: net30d,
			netRevenueBdt: (net30d / 100).toFixed(2),
		},
	};
}

export async function getActiveLearnersByCareerTrack(
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const [tracks, statsRows] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
				category: careerTracks.category,
				isActive: careerTracks.isActive,
			})
			.from(careerTracks)
			.orderBy(asc(careerTracks.name)),
		db
			.select({
				careerTrackId: enrollments.careerTrackId,
				totalEnrollments: count(),
				activePaidLearners: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND ${enrollments.status} = 'active' AND ${enrollments.passExpiresAt} > ${asOfDate})`,
				freeLearners: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'free')`,
				expiredLearners: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.accessTier} = 'paid_pass' AND (${enrollments.status} = 'expired' OR ${enrollments.passExpiresAt} <= ${asOfDate}))`,
				mockInterviewUnlockedCount: sql<number>`COUNT(*) FILTER (WHERE ${enrollments.mockInterviewUnlocked} = true)`,
				avgPreMentorScore: sql<string>`COALESCE(AVG(${enrollments.preMentorScore}), 0)`,
				avgReadinessScore: sql<string>`COALESCE(AVG(${enrollments.readinessScore}), 0)`,
			})
			.from(enrollments)
			.groupBy(enrollments.careerTrackId),
	]);

	const statsMap = new Map(statsRows.map((r) => [r.careerTrackId, r]));

	return tracks.map((track) => {
		const row = statsMap.get(track.id);
		return {
			careerTrackId: track.id,
			name: track.name,
			slug: track.slug,
			category: track.category,
			isActive: track.isActive,
			totalEnrollments: Number(row?.totalEnrollments ?? 0),
			activePaidLearners: Number(row?.activePaidLearners ?? 0),
			freeLearners: Number(row?.freeLearners ?? 0),
			expiredLearners: Number(row?.expiredLearners ?? 0),
			mockInterviewUnlockedCount: Number(row?.mockInterviewUnlockedCount ?? 0),
			averagePreMentorScore: roundTwo(Number(row?.avgPreMentorScore ?? 0)),
			averageReadinessScore: roundTwo(Number(row?.avgReadinessScore ?? 0)),
		};
	});
}

export async function getEnrollmentTrends(
	query: EnrollmentTrendsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const endKey = getDhakaDateString(asOfDate);
	const startKey = addDaysToDateKey(endKey, -(query.days - 1));
	const windowStartUtc = startOfDhakaDateUtc(startKey);
	const windowEndUtc = endOfDhakaDateUtc(endKey);

	const enrollmentConditions = [
		gte(enrollments.createdAt, windowStartUtc),
		lte(enrollments.createdAt, windowEndUtc),
	];
	const paidConditions = [
		isNotNull(enrollments.passStartedAt),
		gte(enrollments.passStartedAt, windowStartUtc),
		lte(enrollments.passStartedAt, windowEndUtc),
	];
	const diagConditions = [
		eq(diagnosticReports.analysisStatus, "completed"),
		isNotNull(diagnosticReports.analysisCompletedAt),
		gte(diagnosticReports.analysisCompletedAt, windowStartUtc),
		lte(diagnosticReports.analysisCompletedAt, windowEndUtc),
	];

	if (query.careerTrackId) {
		enrollmentConditions.push(
			eq(enrollments.careerTrackId, query.careerTrackId),
		);
		paidConditions.push(eq(enrollments.careerTrackId, query.careerTrackId));
		diagConditions.push(
			eq(diagnosticReports.careerTrackId, query.careerTrackId),
		);
	}

	const [createdRows, paidRows, diagRows] = await Promise.all([
		db
			.select({ createdAt: enrollments.createdAt })
			.from(enrollments)
			.where(and(...enrollmentConditions)),
		db
			.select({ passStartedAt: enrollments.passStartedAt })
			.from(enrollments)
			.where(and(...paidConditions)),
		db
			.select({ completedAt: diagnosticReports.analysisCompletedAt })
			.from(diagnosticReports)
			.where(and(...diagConditions)),
	]);

	const series = buildEnrollmentTrendBuckets({
		days: query.days,
		granularity: query.granularity,
		asOfDate,
		enrollmentCreatedDates: createdRows.map((r) => r.createdAt),
		paidActivatedDates: paidRows
			.map((r) => r.passStartedAt)
			.filter((d): d is Date => d !== null),
		diagnosticCompletedDates: diagRows
			.map((r) => r.completedAt)
			.filter((d): d is Date => d !== null),
	});

	const totalNewEnrollments = series.reduce((s, b) => s + b.newEnrollments, 0);
	const totalPaidActivations = series.reduce(
		(s, b) => s + b.paidPassActivations,
		0,
	);
	const totalDiagnosticsCompleted = series.reduce(
		(s, b) => s + b.diagnosticsCompleted,
		0,
	);

	return {
		startDate: startKey,
		endDate: endKey,
		granularity: query.granularity,
		totals: {
			newEnrollments: totalNewEnrollments,
			diagnosticsCompleted: totalDiagnosticsCompleted,
			paidPassActivations: totalPaidActivations,
			conversionRatePercent:
				totalNewEnrollments > 0
					? roundTwo((totalPaidActivations / totalNewEnrollments) * 100)
					: 0,
		},
		series,
	};
}

export async function getTodaysInterviews(
	query: TodaysInterviewsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const targetDate = query.date ?? getDhakaDateString(asOfDate);
	const dayStartUtc = startOfDhakaDateUtc(targetDate);
	const dayEndUtc = endOfDhakaDateUtc(targetDate);

	const peerConditions = [
		gte(peerInterviewRooms.scheduledStartAt, dayStartUtc),
		lte(peerInterviewRooms.scheduledStartAt, dayEndUtc),
	];
	const proConditions = [
		eq(mockInterviews.interviewType, "professional"),
		gte(mockInterviews.scheduledStartAt, dayStartUtc),
		lte(mockInterviews.scheduledStartAt, dayEndUtc),
	];

	if (query.careerTrackId) {
		peerConditions.push(
			eq(peerInterviewRooms.careerTrackId, query.careerTrackId),
		);
		proConditions.push(eq(mockInterviews.careerTrackId, query.careerTrackId));
	}

	const [peerRooms, proRows] = await Promise.all([
		db
			.select({
				id: peerInterviewRooms.id,
				roomLabel: peerInterviewRooms.roomLabel,
				mode: peerInterviewRooms.mode,
				careerTrackId: peerInterviewRooms.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: peerInterviewRooms.batchId,
				capacity: peerInterviewRooms.capacity,
				status: peerInterviewRooms.status,
				scheduleStatus: peerInterviewRooms.scheduleStatus,
				scheduledStartAt: peerInterviewRooms.scheduledStartAt,
				cutoffAt: peerInterviewRooms.cutoffAt,
			})
			.from(peerInterviewRooms)
			.innerJoin(
				careerTracks,
				eq(peerInterviewRooms.careerTrackId, careerTracks.id),
			)
			.where(and(...peerConditions))
			.orderBy(asc(peerInterviewRooms.scheduledStartAt)),
		db
			.select({
				id: mockInterviews.id,
				careerTrackId: mockInterviews.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: mockInterviews.batchId,
				candidateUserId: mockInterviews.candidateUserId,
				interviewerUserId: mockInterviews.interviewerUserId,
				status: mockInterviews.status,
				scheduledStartAt: mockInterviews.scheduledStartAt,
				scheduledEndAt: mockInterviews.scheduledEndAt,
				candidateJoinedAt: mockInterviews.candidateJoinedAt,
				interviewerJoinedAt: mockInterviews.interviewerJoinedAt,
			})
			.from(mockInterviews)
			.innerJoin(
				careerTracks,
				eq(mockInterviews.careerTrackId, careerTracks.id),
			)
			.where(and(...proConditions))
			.orderBy(asc(mockInterviews.scheduledStartAt)),
	]);

	const roomIds = peerRooms.map((r) => r.id);
	const participantCounts =
		roomIds.length > 0
			? await db
					.select({
						roomId: peerRoomParticipants.roomId,
						joinedCount: count(),
						readyCount: sql<number>`COUNT(*) FILTER (WHERE ${peerRoomParticipants.lobbyStatus} = 'ready')`,
					})
					.from(peerRoomParticipants)
					.where(inArray(peerRoomParticipants.roomId, roomIds))
					.groupBy(peerRoomParticipants.roomId)
			: [];
	const participantMap = new Map(participantCounts.map((p) => [p.roomId, p]));

	const userIds = Array.from(
		new Set(
			proRows
				.flatMap((r) => [r.candidateUserId, r.interviewerUserId])
				.filter((id): id is string => id !== null),
		),
	);
	const userRows =
		userIds.length > 0
			? await db
					.select({ id: users.id, fullName: users.fullName })
					.from(users)
					.where(inArray(users.id, userIds))
			: [];
	const userNameById = new Map(userRows.map((u) => [u.id, u.fullName]));

	return {
		date: targetDate,
		summary: {
			peerRoomsTotal: peerRooms.length,
			peerRoomsLive: peerRooms.filter((r) => r.status === "in_progress").length,
			peerRoomsCompleted: peerRooms.filter((r) => r.status === "completed")
				.length,
			professionalTotal: proRows.length,
			professionalLive: proRows.filter((r) => r.status === "in_progress")
				.length,
			professionalCompleted: proRows.filter((r) => r.status === "completed")
				.length,
		},
		peerRooms: peerRooms.map((r) => {
			const counts = participantMap.get(r.id);
			return {
				...r,
				joinedCount: Number(counts?.joinedCount ?? 0),
				readyCount: Number(counts?.readyCount ?? 0),
			};
		}),
		professionalInterviews: proRows.map((r) => ({
			...r,
			candidateName: r.candidateUserId
				? (userNameById.get(r.candidateUserId) ?? null)
				: null,
			mentorName: userNameById.get(r.interviewerUserId) ?? null,
		})),
	};
}

export async function getPendingReviewsOverview(
	query: PendingReviewsOverviewQuery,
) {
	const db = getDb();
	const activeFilter = and(
		inArray(reviewRequests.status, ["open", "in_review"]),
		inArray(reviewRequests.requestType, [...IN_SCOPE_ADMIN_REVIEW_TYPES]),
	);

	const [grouped, recentOpen] = await Promise.all([
		db
			.select({
				requestType: reviewRequests.requestType,
				status: reviewRequests.status,
				total: count(),
			})
			.from(reviewRequests)
			.where(activeFilter)
			.groupBy(reviewRequests.requestType, reviewRequests.status),
		db
			.select({
				id: reviewRequests.id,
				requestType: reviewRequests.requestType,
				targetType: reviewRequests.targetType,
				targetId: reviewRequests.targetId,
				status: reviewRequests.status,
				reason: reviewRequests.reason,
				submittedByUserId: reviewRequests.submittedByUserId,
				submittedByName: users.fullName,
				assignedAdminId: reviewRequests.assignedAdminId,
				createdAt: reviewRequests.createdAt,
			})
			.from(reviewRequests)
			.innerJoin(users, eq(reviewRequests.submittedByUserId, users.id))
			.where(activeFilter)
			.orderBy(asc(reviewRequests.createdAt))
			.limit(query.limit),
	]);

	const countsByType: Record<string, { open: number; inReview: number }> = {};
	let totalOpen = 0;
	let totalInReview = 0;
	for (const row of grouped) {
		const bucket = countsByType[row.requestType] ?? { open: 0, inReview: 0 };
		if (row.status === "open") {
			bucket.open += Number(row.total);
			totalOpen += Number(row.total);
		} else if (row.status === "in_review") {
			bucket.inReview += Number(row.total);
			totalInReview += Number(row.total);
		}
		countsByType[row.requestType] = bucket;
	}

	return {
		totals: {
			totalPending: totalOpen + totalInReview,
			open: totalOpen,
			inReview: totalInReview,
		},
		countsByType,
		oldestPendingItems: recentOpen,
	};
}

export async function getAdministrativeAttentionItems(
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const rules = await loadNotificationRules();
	const expiryHorizon = new Date(
		asOfDate.getTime() +
			rules.mentorCalibrationExpiryLeadDays * 24 * 60 * 60 * 1000,
	);

	const [
		openBatches,
		expiringMentorRows,
		riskPaymentsRows,
		openTechIssueRows,
		failedDiagRows,
		failedMissionGenRows,
	] = await Promise.all([
		db
			.select({
				id: batches.id,
				code: batches.code,
				name: batches.name,
				capacity: batches.capacity,
				enrolledCount: sql<number>`COUNT(${enrollments.id})`,
			})
			.from(batches)
			.leftJoin(enrollments, eq(enrollments.batchId, batches.id))
			.where(inArray(batches.status, ["open", "active", "full"]))
			.groupBy(batches.id),
		db
			.select({
				userId: mentorProfiles.userId,
				fullName: users.fullName,
				calibrationExpiresAt: mentorProfiles.calibrationExpiresAt,
			})
			.from(mentorProfiles)
			.innerJoin(users, eq(mentorProfiles.userId, users.id))
			.where(
				and(
					eq(mentorProfiles.isActive, true),
					sql`(${mentorProfiles.isCalibrated} = false OR ${mentorProfiles.calibrationExpiresAt} IS NULL OR ${mentorProfiles.calibrationExpiresAt} <= ${expiryHorizon})`,
				),
			),
		db
			.select({ total: count() })
			.from(payments)
			.where(
				and(
					eq(payments.status, "pending"),
					sql`(${payments.metadata}->>'riskReviewRequired') = 'true'`,
				),
			),
		db
			.select({ total: count() })
			.from(interviewIssueReports)
			.where(eq(interviewIssueReports.status, "open")),
		db
			.select({ total: count() })
			.from(diagnosticReports)
			.where(eq(diagnosticReports.analysisStatus, "failed")),
		db
			.select({ total: count() })
			.from(missionGenerations)
			.where(eq(missionGenerations.status, "failed")),
	]);

	const items = classifyAttentionItems({
		nearFullBatches: openBatches.map((b) => ({
			id: b.id,
			code: b.code,
			name: b.name,
			capacity: b.capacity,
			enrolledCount: Number(b.enrolledCount ?? 0),
		})),
		expiringMentors: expiringMentorRows,
		riskHeldPaymentsCount: Number(riskPaymentsRows[0]?.total ?? 0),
		openTechIssuesCount: Number(openTechIssueRows[0]?.total ?? 0),
		failedDiagnosticsCount:
			Number(failedDiagRows[0]?.total ?? 0) +
			Number(failedMissionGenRows[0]?.total ?? 0),
		batchWarningThresholdPercent: rules.batchCapacityWarningPercent,
		now: asOfDate,
	});

	return {
		generatedAt: asOfDate.toISOString(),
		thresholds: {
			batchCapacityWarningPercent: rules.batchCapacityWarningPercent,
			mentorCalibrationExpiryLeadDays: rules.mentorCalibrationExpiryLeadDays,
		},
		total: items.length,
		criticalCount: items.filter((i) => i.severity === "critical").length,
		warningCount: items.filter((i) => i.severity === "warning").length,
		items,
	};
}

export const adminOverviewService = {
	getDashboardSummary,
	getActiveLearnersByCareerTrack,
	getEnrollmentTrends,
	getTodaysInterviews,
	getPendingReviewsOverview,
	getAdministrativeAttentionItems,
};
