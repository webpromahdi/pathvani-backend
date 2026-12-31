import {
	and,
	asc,
	count,
	desc,
	eq,
	ilike,
	inArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import { enrollments, type SkillMapJson } from "../../db/schema/enrollment.js";
import { squads } from "../../db/schema/interview.js";
import {
	missionAttempts,
	questMissions,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import { sprintDays } from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	computeRemainingDaysInDhaka,
	diffCalendarDaysInDhaka,
	getDhakaDateString,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	unlockThresholdsPayloadSchema,
} from "../configuration/configuration.validation.js";
import type {
	ListBatchMembersQuery,
	ListSupportLearnersQuery,
} from "./admin.validation.js";

function roundTwo(value: number): number {
	return Math.round(value * 100) / 100;
}

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

async function requireBatchRow(batchId: string) {
	const db = getDb();
	const [batch] = await db
		.select()
		.from(batches)
		.where(eq(batches.id, batchId))
		.limit(1);
	if (!batch) {
		throw new AppError(404, "BATCH_NOT_FOUND", "Batch not found.");
	}
	return batch;
}

async function loadUnlockThresholds(careerTrackId: string) {
	try {
		const cfg = await getActiveConfiguration(
			"unlock_thresholds",
			careerTrackId,
		);
		const parsed = unlockThresholdsPayloadSchema.safeParse(cfg.payload);
		if (parsed.success) return parsed.data;
	} catch {
		// Fall back to versioned defaults
	}
	return DEFAULT_CONFIGURATION_PAYLOADS.unlock_thresholds;
}

export interface SkillGapHeatmapRow {
	skillNodeId: string;
	name: string;
	slug: string;
	isMustHave: boolean;
	assessedLearnersCount: number;
	totalLearnersCount: number;
	averageAssessedMastery: number | null;
	gapRatePercent: number;
	statusCounts: {
		not_assessed: number;
		needs_improvement: number;
		developing: number;
		proficient: number;
		mastered: number;
	};
}

/**
 * Pure aggregator for Batch Skill-Gap Heatmap.
 * Excludes `not_assessed` from `averageAssessedMastery` so unassessed skills
 * are never distorted as zero-score weaknesses (Doc §8 Feature 2 & §4.10).
 */
export function computeBatchSkillGapHeatmap(input: {
	skills: ReadonlyArray<{
		id: string;
		name: string;
		slug: string;
		isMustHave: boolean;
	}>;
	enrollments: ReadonlyArray<{ skillMap: SkillMapJson | null }>;
}): SkillGapHeatmapRow[] {
	const totalLearners = input.enrollments.length;

	return input.skills.map((skill) => {
		const statusCounts = {
			not_assessed: 0,
			needs_improvement: 0,
			developing: 0,
			proficient: 0,
			mastered: 0,
		};
		let assessedSum = 0;
		let assessedCount = 0;

		for (const enroll of input.enrollments) {
			const entry = enroll.skillMap?.[skill.id];
			if (!entry || entry.status === "not_assessed") {
				statusCounts.not_assessed += 1;
				continue;
			}
			statusCounts[entry.status] += 1;
			assessedSum += Number(entry.masteryScore ?? 0);
			assessedCount += 1;
		}

		const gapCount = statusCounts.needs_improvement + statusCounts.developing;

		return {
			skillNodeId: skill.id,
			name: skill.name,
			slug: skill.slug,
			isMustHave: skill.isMustHave,
			assessedLearnersCount: assessedCount,
			totalLearnersCount: totalLearners,
			averageAssessedMastery:
				assessedCount > 0 ? roundTwo(assessedSum / assessedCount) : null,
			gapRatePercent:
				assessedCount > 0 ? roundTwo((gapCount / assessedCount) * 100) : 0,
			statusCounts,
		};
	});
}

export interface ReadinessDistributionResult {
	totalLearners: number;
	thresholds: {
		mockInterviewMinPreMentorScore: number;
		verifiedJobsContinuedReadinessScore: number;
		verifiedJobsInitialReadinessScore: number;
	};
	thresholdAttainment: {
		meetsPreMentorThresholdCount: number;
		meetsVerifiedJobsContinuedCount: number;
		meetsVerifiedJobsInitialCount: number;
		hasMentorScoreCount: number;
	};
	preMentorBuckets: Array<{
		label: string;
		min: number;
		max: number;
		count: number;
	}>;
	readinessBuckets: Array<{
		label: string;
		min: number;
		max: number;
		count: number;
	}>;
}

export function computeReadinessDistribution(input: {
	scores: ReadonlyArray<{
		preMentorScore: number;
		readinessScore: number;
		mentorScore: number | null;
	}>;
	thresholds: {
		mockInterviewMinPreMentorScore: number;
		verifiedJobsContinuedReadinessScore: number;
		verifiedJobsInitialReadinessScore: number;
	};
}): ReadinessDistributionResult {
	const preMentorBuckets = [
		{ label: "0-9", min: 0, max: 10, count: 0 },
		{ label: "10-19", min: 10, max: 20, count: 0 },
		{ label: "20-29", min: 20, max: 30, count: 0 },
		{ label: "30-39", min: 30, max: 40, count: 0 },
		{ label: "40-50", min: 40, max: 51, count: 0 },
		{ label: "51-60", min: 51, max: 61, count: 0 },
	];

	const readinessBuckets = [
		{ label: "0-39", min: 0, max: 40, count: 0 },
		{ label: "40-59", min: 40, max: 60, count: 0 },
		{ label: "60-79", min: 60, max: 80, count: 0 },
		{ label: "80-89", min: 80, max: 90, count: 0 },
		{ label: "90-100", min: 90, max: 101, count: 0 },
	];

	let meetsPreMentor = 0;
	let meetsJobsContinued = 0;
	let meetsJobsInitial = 0;
	let hasMentorScore = 0;

	for (const row of input.scores) {
		if (row.preMentorScore >= input.thresholds.mockInterviewMinPreMentorScore) {
			meetsPreMentor += 1;
		}
		if (row.mentorScore !== null) {
			hasMentorScore += 1;
		}
		if (
			row.readinessScore >= input.thresholds.verifiedJobsContinuedReadinessScore
		) {
			meetsJobsContinued += 1;
		}
		if (
			row.readinessScore >= input.thresholds.verifiedJobsInitialReadinessScore
		) {
			meetsJobsInitial += 1;
		}

		for (const bucket of preMentorBuckets) {
			if (row.preMentorScore >= bucket.min && row.preMentorScore < bucket.max) {
				bucket.count += 1;
				break;
			}
		}
		for (const bucket of readinessBuckets) {
			if (row.readinessScore >= bucket.min && row.readinessScore < bucket.max) {
				bucket.count += 1;
				break;
			}
		}
	}

	return {
		totalLearners: input.scores.length,
		thresholds: input.thresholds,
		thresholdAttainment: {
			meetsPreMentorThresholdCount: meetsPreMentor,
			meetsVerifiedJobsContinuedCount: meetsJobsContinued,
			meetsVerifiedJobsInitialCount: meetsJobsInitial,
			hasMentorScoreCount: hasMentorScore,
		},
		preMentorBuckets,
		readinessBuckets,
	};
}

export type SupportReasonCode =
	| "LOW_STREAK_INACTIVE"
	| "CHECKPOINT_REPEATED_FAILURE"
	| "OVERDUE_REVIEWS"
	| "LOW_PRACTICE_CREDITS"
	| "PRE_MENTOR_STALLED"
	| "PASS_EXPIRING_SOON";

export interface SupportLearnerItem {
	enrollmentId: string;
	userId: string;
	fullName: string;
	email: string | null;
	preMentorScore: number;
	readinessScore: number;
	currentStreak: number;
	practiceCredits: number;
	daysRemainingOnPass: number | null;
	riskScore: number;
	reasonCodes: SupportReasonCode[];
}

export function identifyLearnersRequiringSupport(input: {
	preMentorThreshold: number;
	now?: Date;
	candidates: ReadonlyArray<{
		enrollmentId: string;
		userId: string;
		fullName: string;
		email: string | null;
		preMentorScore: number;
		readinessScore: number;
		currentStreak: number;
		practiceCredits: number;
		passExpiresAt: Date | null;
		failedCheckpointsCount: number;
		overdueReviewCount: number;
		daysSinceLastActivity: number | null;
	}>;
}): SupportLearnerItem[] {
	const now = input.now ?? new Date();
	const flagged: SupportLearnerItem[] = [];

	for (const c of input.candidates) {
		const reasons: SupportReasonCode[] = [];
		let riskScore = 0;

		if (
			c.currentStreak === 0 &&
			(c.daysSinceLastActivity === null || c.daysSinceLastActivity >= 7)
		) {
			reasons.push("LOW_STREAK_INACTIVE");
			riskScore += 25;
		}
		if (c.failedCheckpointsCount >= 2) {
			reasons.push("CHECKPOINT_REPEATED_FAILURE");
			riskScore += 25;
		}
		if (c.overdueReviewCount >= 3) {
			reasons.push("OVERDUE_REVIEWS");
			riskScore += 15;
		}
		if (c.practiceCredits <= 1) {
			reasons.push("LOW_PRACTICE_CREDITS");
			riskScore += 15;
		}
		if (c.preMentorScore < input.preMentorThreshold * 0.6) {
			reasons.push("PRE_MENTOR_STALLED");
			riskScore += 15;
		}
		const daysRemaining = c.passExpiresAt
			? computeRemainingDaysInDhaka(c.passExpiresAt, now)
			: null;
		if (
			daysRemaining !== null &&
			daysRemaining > 0 &&
			daysRemaining <= 14 &&
			c.preMentorScore < input.preMentorThreshold
		) {
			reasons.push("PASS_EXPIRING_SOON");
			riskScore += 20;
		}

		if (reasons.length > 0) {
			flagged.push({
				enrollmentId: c.enrollmentId,
				userId: c.userId,
				fullName: c.fullName,
				email: c.email,
				preMentorScore: roundTwo(c.preMentorScore),
				readinessScore: roundTwo(c.readinessScore),
				currentStreak: c.currentStreak,
				practiceCredits: c.practiceCredits,
				daysRemainingOnPass: daysRemaining,
				riskScore: Math.min(100, riskScore),
				reasonCodes: reasons,
			});
		}
	}

	flagged.sort((a, b) => b.riskScore - a.riskScore);
	return flagged;
}

export async function getBatchMembersAndCapacity(
	batchId: string,
	query: ListBatchMembersQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);

	const conditions: SQL[] = [eq(enrollments.batchId, batchId)];
	if (query.status) {
		conditions.push(eq(enrollments.status, query.status));
	}
	if (query.squadId) {
		conditions.push(eq(enrollments.squadId, query.squadId));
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

	const orderColumn =
		query.sortBy === "preMentorScore"
			? enrollments.preMentorScore
			: query.sortBy === "currentStreak"
				? enrollments.currentStreak
				: query.sortBy === "joinedAt"
					? enrollments.batchJoinedAt
					: enrollments.readinessScore;
	const orderDir =
		query.sortOrder === "asc" ? asc(orderColumn) : desc(orderColumn);

	const [totalAllRows, filteredCountRows, memberRows] = await Promise.all([
		db
			.select({ total: count() })
			.from(enrollments)
			.where(eq(enrollments.batchId, batchId)),
		db
			.select({ total: count() })
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(whereClause),
		db
			.select({
				enrollmentId: enrollments.id,
				userId: enrollments.userId,
				fullName: users.fullName,
				email: users.email,
				userStatus: users.status,
				accessTier: enrollments.accessTier,
				enrollmentStatus: enrollments.status,
				passStartedAt: enrollments.passStartedAt,
				passExpiresAt: enrollments.passExpiresAt,
				batchJoinedAt: enrollments.batchJoinedAt,
				squadId: enrollments.squadId,
				squadName: squads.name,
				preMentorScore: enrollments.preMentorScore,
				mentorScore: enrollments.mentorScore,
				readinessScore: enrollments.readinessScore,
				mockInterviewUnlocked: enrollments.mockInterviewUnlocked,
				verifiedJobsUnlocked: enrollments.verifiedJobsUnlocked,
				xpTotal: enrollments.xpTotal,
				practiceCredits: enrollments.practiceCredits,
				currentStreak: enrollments.currentStreak,
			})
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.leftJoin(squads, eq(enrollments.squadId, squads.id))
			.where(whereClause)
			.orderBy(orderDir, asc(enrollments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const totalEnrolled = Number(totalAllRows[0]?.total ?? 0);
	const filteredTotal = Number(filteredCountRows[0]?.total ?? 0);

	return {
		batch: {
			id: batch.id,
			code: batch.code,
			name: batch.name,
			careerTrackId: batch.careerTrackId,
			status: batch.status,
			capacity: batch.capacity,
			enrolledCount: totalEnrolled,
			remainingCapacity: Math.max(0, batch.capacity - totalEnrolled),
			utilizationPercent:
				batch.capacity > 0
					? roundTwo((totalEnrolled / batch.capacity) * 100)
					: 0,
			startDate: batch.startDate,
			endDate: batch.endDate,
		},
		items: memberRows.map((m) => ({
			...m,
			preMentorScore: Number(m.preMentorScore),
			mentorScore: m.mentorScore !== null ? Number(m.mentorScore) : null,
			readinessScore: Number(m.readinessScore),
			daysRemainingOnPass: m.passExpiresAt
				? computeRemainingDaysInDhaka(m.passExpiresAt, asOfDate)
				: 0,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: filteredTotal,
		} as PaginationMeta,
	};
}

export async function getBatchProgressAnalytics(
	batchId: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);
	const todayDhaka = getDhakaDateString(asOfDate);
	const sevenDaysAgoDhaka = addDaysToDateKey(todayDhaka, -6);

	const [trackRows, memberRows] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, batch.careerTrackId))
			.limit(1),
		db.select().from(enrollments).where(eq(enrollments.batchId, batchId)),
	]);

	const enrollmentIds = memberRows.map((m) => m.id);
	const [diagCountRows, activeLast7DaysRows] =
		enrollmentIds.length > 0
			? await Promise.all([
					db
						.select({ total: count() })
						.from(diagnosticReports)
						.where(
							and(
								inArray(diagnosticReports.enrollmentId, enrollmentIds),
								eq(diagnosticReports.analysisStatus, "completed"),
							),
						),
					db
						.select({
							distinctActive: sql<number>`COUNT(DISTINCT ${sprintDays.enrollmentId})`,
						})
						.from(sprintDays)
						.where(
							and(
								inArray(sprintDays.enrollmentId, enrollmentIds),
								eq(sprintDays.isActiveDay, true),
								sql`${sprintDays.calendarDate} >= ${sevenDaysAgoDhaka}`,
							),
						),
				])
			: [[{ total: 0 }], [{ distinctActive: 0 }]];

	const total = memberRows.length;
	let activePasses = 0;
	let mockUnlocked = 0;
	let jobsUnlocked = 0;
	let sprintConfigured = 0;
	let preMentorSum = 0;
	let readinessSum = 0;
	let mentorSum = 0;
	let mentorCount = 0;
	let streakSum = 0;

	for (const m of memberRows) {
		if (hasActivePaidPass(m, asOfDate)) activePasses += 1;
		if (m.mockInterviewUnlocked) mockUnlocked += 1;
		if (m.verifiedJobsUnlocked) jobsUnlocked += 1;
		if (m.sprintSetupCompletedAt) sprintConfigured += 1;
		preMentorSum += Number(m.preMentorScore);
		readinessSum += Number(m.readinessScore);
		if (m.mentorScore !== null) {
			mentorSum += Number(m.mentorScore);
			mentorCount += 1;
		}
		streakSum += m.currentStreak;
	}

	const diagnosticsCompleted = Number(diagCountRows[0]?.total ?? 0);
	const weeklyActiveLearners = Number(
		activeLast7DaysRows[0]?.distinctActive ?? 0,
	);

	return {
		batch: {
			id: batch.id,
			code: batch.code,
			name: batch.name,
			status: batch.status,
			capacity: batch.capacity,
			careerTrack: trackRows[0] ?? null,
		},
		totals: {
			enrolledCount: total,
			activePaidPassCount: activePasses,
			diagnosticsCompletedCount: diagnosticsCompleted,
			sprintConfiguredCount: sprintConfigured,
			weeklyActiveLearnersCount: weeklyActiveLearners,
			mockInterviewUnlockedCount: mockUnlocked,
			verifiedJobsUnlockedCount: jobsUnlocked,
		},
		rates: {
			capacityUtilizationPercent:
				batch.capacity > 0 ? roundTwo((total / batch.capacity) * 100) : 0,
			diagnosticCompletionPercent:
				total > 0 ? roundTwo((diagnosticsCompleted / total) * 100) : 0,
			weeklyActiveRatePercent:
				total > 0 ? roundTwo((weeklyActiveLearners / total) * 100) : 0,
			mockInterviewUnlockRatePercent:
				total > 0 ? roundTwo((mockUnlocked / total) * 100) : 0,
		},
		averages: {
			preMentorScore: total > 0 ? roundTwo(preMentorSum / total) : 0,
			mentorScore: mentorCount > 0 ? roundTwo(mentorSum / mentorCount) : null,
			readinessScore: total > 0 ? roundTwo(readinessSum / total) : 0,
			currentStreak: total > 0 ? roundTwo(streakSum / total) : 0,
		},
	};
}

export async function getBatchSkillGapHeatmap(batchId: string) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);

	const [rootSkills, memberRows] = await Promise.all([
		db
			.select({
				id: skillNodes.id,
				name: skillNodes.name,
				slug: skillNodes.slug,
				isMustHave: skillNodes.isMustHave,
			})
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.careerTrackId, batch.careerTrackId),
					eq(skillNodes.nodeType, "skill"),
				),
			)
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
		db
			.select({ skillMap: enrollments.skillMap })
			.from(enrollments)
			.where(eq(enrollments.batchId, batchId)),
	]);

	const skills = computeBatchSkillGapHeatmap({
		skills: rootSkills,
		enrollments: memberRows,
	});

	return {
		batchId: batch.id,
		careerTrackId: batch.careerTrackId,
		totalLearners: memberRows.length,
		skills,
	};
}

export async function getBatchCareerQuestProgress(batchId: string) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);

	const memberRows = await db
		.select({
			id: enrollments.id,
			xpTotal: enrollments.xpTotal,
			currentStreak: enrollments.currentStreak,
		})
		.from(enrollments)
		.where(eq(enrollments.batchId, batchId));

	const enrollmentIds = memberRows.map((m) => m.id);
	if (enrollmentIds.length === 0) {
		return {
			batchId: batch.id,
			enrolledCount: 0,
			attempts: {
				totalEvaluated: 0,
				independentCount: 0,
				assistedCount: 0,
				passedCount: 0,
				averageScore: 0,
			},
			byMissionType: {},
			reviewQueue: { due: 0, upcoming: 0, completed: 0 },
			averageXp: 0,
		};
	}

	const [attemptStats, reviewStats] = await Promise.all([
		db
			.select({
				missionType: questMissions.missionType,
				total: count(),
				passedCount: sql<number>`COUNT(*) FILTER (WHERE ${missionAttempts.passed} = true)`,
				independentCount: sql<number>`COUNT(*) FILTER (WHERE ${missionAttempts.isIndependent} = true)`,
				avgScore: sql<string>`COALESCE(AVG(${missionAttempts.score}), 0)`,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					inArray(missionAttempts.enrollmentId, enrollmentIds),
					eq(missionAttempts.status, "evaluated"),
				),
			)
			.groupBy(questMissions.missionType),
		db
			.select({
				status: targetedReviewItems.status,
				total: count(),
			})
			.from(targetedReviewItems)
			.where(inArray(targetedReviewItems.enrollmentId, enrollmentIds))
			.groupBy(targetedReviewItems.status),
	]);

	let totalEvaluated = 0;
	let independentCount = 0;
	let passedCount = 0;
	let weightedScoreSum = 0;
	const byMissionType: Record<
		string,
		{
			evaluated: number;
			passed: number;
			passRatePercent: number;
			averageScore: number;
		}
	> = {};

	for (const row of attemptStats) {
		const evaluated = Number(row.total);
		const passed = Number(row.passedCount ?? 0);
		const avg = Number(row.avgScore ?? 0);
		totalEvaluated += evaluated;
		passedCount += passed;
		independentCount += Number(row.independentCount ?? 0);
		weightedScoreSum += avg * evaluated;
		byMissionType[row.missionType] = {
			evaluated,
			passed,
			passRatePercent: evaluated > 0 ? roundTwo((passed / evaluated) * 100) : 0,
			averageScore: roundTwo(avg),
		};
	}

	const reviewQueue = { due: 0, upcoming: 0, completed: 0 };
	for (const r of reviewStats) {
		if (r.status in reviewQueue) {
			reviewQueue[r.status] = Number(r.total);
		}
	}

	const totalXp = memberRows.reduce((sum, m) => sum + m.xpTotal, 0);

	return {
		batchId: batch.id,
		enrolledCount: memberRows.length,
		attempts: {
			totalEvaluated,
			independentCount,
			assistedCount: Math.max(0, totalEvaluated - independentCount),
			passedCount,
			averageScore:
				totalEvaluated > 0 ? roundTwo(weightedScoreSum / totalEvaluated) : 0,
		},
		byMissionType,
		reviewQueue,
		averageXp: roundTwo(totalXp / memberRows.length),
	};
}

export async function getBatchReadinessDistribution(batchId: string) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);
	const [thresholds, memberRows] = await Promise.all([
		loadUnlockThresholds(batch.careerTrackId),
		db
			.select({
				preMentorScore: enrollments.preMentorScore,
				readinessScore: enrollments.readinessScore,
				mentorScore: enrollments.mentorScore,
			})
			.from(enrollments)
			.where(eq(enrollments.batchId, batchId)),
	]);

	const distribution = computeReadinessDistribution({
		scores: memberRows.map((r) => ({
			preMentorScore: Number(r.preMentorScore),
			readinessScore: Number(r.readinessScore),
			mentorScore: r.mentorScore !== null ? Number(r.mentorScore) : null,
		})),
		thresholds: {
			mockInterviewMinPreMentorScore: thresholds.mockInterviewMinPreMentorScore,
			verifiedJobsContinuedReadinessScore:
				thresholds.verifiedJobsContinuedReadinessScore,
			verifiedJobsInitialReadinessScore:
				thresholds.verifiedJobsInitialReadinessScore,
		},
	});

	return {
		batchId: batch.id,
		careerTrackId: batch.careerTrackId,
		...distribution,
	};
}

export async function getBatchLearnersRequiringSupport(
	batchId: string,
	query: ListSupportLearnersQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const batch = await requireBatchRow(batchId);
	const todayDhaka = getDhakaDateString(asOfDate);

	const [thresholds, memberRows] = await Promise.all([
		loadUnlockThresholds(batch.careerTrackId),
		db
			.select({
				enrollmentId: enrollments.id,
				userId: enrollments.userId,
				fullName: users.fullName,
				email: users.email,
				preMentorScore: enrollments.preMentorScore,
				readinessScore: enrollments.readinessScore,
				currentStreak: enrollments.currentStreak,
				practiceCredits: enrollments.practiceCredits,
				passExpiresAt: enrollments.passExpiresAt,
			})
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(eq(enrollments.batchId, batchId)),
	]);

	const enrollmentIds = memberRows.map((m) => m.enrollmentId);
	if (enrollmentIds.length === 0) {
		return {
			batchId: batch.id,
			items: [],
			meta: {
				page: query.page,
				limit: query.limit,
				total: 0,
			} as PaginationMeta,
		};
	}

	const [failedCheckpointsRows, overdueReviewsRows, lastActiveRows] =
		await Promise.all([
			db
				.select({
					enrollmentId: missionAttempts.enrollmentId,
					failedCount: count(),
				})
				.from(missionAttempts)
				.innerJoin(
					questMissions,
					eq(missionAttempts.missionId, questMissions.id),
				)
				.where(
					and(
						inArray(missionAttempts.enrollmentId, enrollmentIds),
						eq(questMissions.missionType, "chapter_checkpoint"),
						eq(missionAttempts.status, "evaluated"),
						eq(missionAttempts.passed, false),
					),
				)
				.groupBy(missionAttempts.enrollmentId),
			db
				.select({
					enrollmentId: targetedReviewItems.enrollmentId,
					dueCount: count(),
				})
				.from(targetedReviewItems)
				.where(
					and(
						inArray(targetedReviewItems.enrollmentId, enrollmentIds),
						eq(targetedReviewItems.status, "due"),
					),
				)
				.groupBy(targetedReviewItems.enrollmentId),
			db
				.select({
					enrollmentId: sprintDays.enrollmentId,
					lastActiveDate: sql<string | null>`MAX(${sprintDays.calendarDate})`,
				})
				.from(sprintDays)
				.where(
					and(
						inArray(sprintDays.enrollmentId, enrollmentIds),
						eq(sprintDays.isActiveDay, true),
					),
				)
				.groupBy(sprintDays.enrollmentId),
		]);

	const failedMap = new Map(
		failedCheckpointsRows.map((r) => [r.enrollmentId, Number(r.failedCount)]),
	);
	const overdueMap = new Map(
		overdueReviewsRows.map((r) => [r.enrollmentId, Number(r.dueCount)]),
	);
	const lastActiveMap = new Map(
		lastActiveRows.map((r) => [r.enrollmentId, r.lastActiveDate]),
	);

	const flagged = identifyLearnersRequiringSupport({
		preMentorThreshold: thresholds.mockInterviewMinPreMentorScore,
		now: asOfDate,
		candidates: memberRows.map((m) => {
			const lastActiveDate = lastActiveMap.get(m.enrollmentId) ?? null;
			const daysSinceLastActivity = lastActiveDate
				? Math.max(0, diffCalendarDaysInDhaka(lastActiveDate, todayDhaka))
				: null;
			return {
				enrollmentId: m.enrollmentId,
				userId: m.userId,
				fullName: m.fullName,
				email: m.email,
				preMentorScore: Number(m.preMentorScore),
				readinessScore: Number(m.readinessScore),
				currentStreak: m.currentStreak,
				practiceCredits: m.practiceCredits,
				passExpiresAt: m.passExpiresAt,
				failedCheckpointsCount: failedMap.get(m.enrollmentId) ?? 0,
				overdueReviewCount: overdueMap.get(m.enrollmentId) ?? 0,
				daysSinceLastActivity,
			};
		}),
	});

	const filtered = query.reasonCode
		? flagged.filter((item) =>
				item.reasonCodes.includes(query.reasonCode as SupportReasonCode),
			)
		: flagged;

	const total = filtered.length;
	const offset = (query.page - 1) * query.limit;

	return {
		batchId: batch.id,
		items: filtered.slice(offset, offset + query.limit),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		} as PaginationMeta,
	};
}

export const adminBatchesService = {
	getBatchMembersAndCapacity,
	getBatchProgressAnalytics,
	getBatchSkillGapHeatmap,
	getBatchCareerQuestProgress,
	getBatchReadinessDistribution,
	getBatchLearnersRequiringSupport,
};
