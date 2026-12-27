import { and, asc, eq, gt } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { type Enrollment, enrollments } from "../db/schema/enrollment.js";
import type { DbOrTx } from "../modules/audit-log/audit-log.service.js";
import { careerQuestAiService } from "../modules/career-quest/career-quest-ai.service.js";
import { careerQuestDailyService } from "../modules/career-quest/career-quest-daily.service.js";
import { careerQuestReviewService } from "../modules/career-quest/career-quest-review.service.js";
import { recalculateEnrollmentScoring } from "../modules/scoring/scoring.service.js";
import { getDhakaDateString } from "../utils/dhaka-date.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const CAREER_QUEST_DAILY_MAINTENANCE_JOB_NAME =
	"career_quest_daily_maintenance";

export function buildCareerQuestMaintenanceRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	return `${CAREER_QUEST_DAILY_MAINTENANCE_JOB_NAME}:${clock.dateKey}`;
}

export interface CareerQuestMaintenancePassResult {
	processedEnrollments: number;
	freshnessDecayEntriesCreated: number;
	dailySnapshotsSaved: number;
	dailyQuestsPreGenerated: number;
	staleGenerationsRecovered: number;
	failedEnrollmentIds: string[];
}

export interface ProcessEnrollmentDailyMaintenanceDeps {
	recalculate: typeof recalculateEnrollmentScoring;
	syncReviews: typeof careerQuestReviewService.syncTargetedReviewItems;
}

/**
 * Per-enrollment transactional maintenance tick:
 * 1. Recalculate Skill Freshness decay, append idempotent `freshness_decay` ledger rows,
 *    and save today's `daily_score_snapshot`.
 * 2. Forward the freshly decayed `skillMap` directly into `syncTargetedReviewItems`
 *    so newly decayed skills enqueue `skill_freshness` reviews on the same morning tick.
 */
export async function processEnrollmentDailyMaintenance(
	enrollment: Enrollment,
	asOfDate: Date,
	tx: DbOrTx,
	deps: ProcessEnrollmentDailyMaintenanceDeps = {
		recalculate: recalculateEnrollmentScoring,
		syncReviews: careerQuestReviewService.syncTargetedReviewItems,
	},
): Promise<{
	freshnessDecayEntriesCreated: number;
	dailySnapshotsSaved: number;
}> {
	const recalc = await deps.recalculate(enrollment.id, {
		asOfDate,
		recordFreshnessDecayEvents: true,
		saveDailySnapshot: true,
		dbOrTx: tx,
	});

	const refreshedEnrollment: Enrollment = {
		...enrollment,
		skillMap: recalc.snapshot.mastery.skillMap,
	};

	await deps.syncReviews(refreshedEnrollment, asOfDate, tx);

	return {
		freshnessDecayEntriesCreated: recalc.persisted.freshnessDecayEntriesCreated,
		dailySnapshotsSaved: recalc.persisted.dailySnapshotSaved ? 1 : 0,
	};
}

/**
 * Daily Asia/Dhaka maintenance pass for Career Quest:
 * - Recalculates Skill Freshness decay (`freshness_decay` ledger entries) & `daily_score_snapshot`
 * - Promotes `upcoming` Targeted Review items whose `scheduledFor <= todayDhaka` to `due`
 * - Enqueues `skill_freshness` review items for any decayed skills across active paid enrollments
 * - Keeps `enrollments.skillMap[nodeId].reviewQueue` synchronized under `FOR UPDATE` locks
 * - Pre-generates today's shared Daily Quest per active Batch / Career Track (F-23)
 */
export async function runCareerQuestDailyMaintenancePass(
	asOfDate: Date = new Date(),
): Promise<CareerQuestMaintenancePassResult> {
	const db = getDb();
	const BATCH_SIZE = 50;
	const CONCURRENCY = 4;
	const failedEnrollmentIds: string[] = [];
	const preGeneratedScopes = new Set<string>();
	let freshnessDecayEntriesCreated = 0;
	let dailySnapshotsSaved = 0;
	let dailyQuestsPreGenerated = 0;
	let processedEnrollments = 0;
	let lastEnrollmentId: string | null = null;

	while (true) {
		const conditions = [
			eq(enrollments.accessTier, "paid_pass"),
			eq(enrollments.status, "active"),
			gt(enrollments.passExpiresAt, asOfDate),
		];
		if (lastEnrollmentId) {
			conditions.push(gt(enrollments.id, lastEnrollmentId));
		}

		const batch = await db
			.select()
			.from(enrollments)
			.where(and(...conditions))
			.orderBy(asc(enrollments.id))
			.limit(BATCH_SIZE);

		if (batch.length === 0) {
			break;
		}
		processedEnrollments += batch.length;
		lastEnrollmentId = batch[batch.length - 1]?.id ?? null;

		for (let i = 0; i < batch.length; i += CONCURRENCY) {
			const chunk = batch.slice(i, i + CONCURRENCY);
			await Promise.all(
				chunk.map(async (enrollment) => {
					try {
						const txMetrics = await db.transaction(async (tx) =>
							processEnrollmentDailyMaintenance(enrollment, asOfDate, tx),
						);
						freshnessDecayEntriesCreated +=
							txMetrics.freshnessDecayEntriesCreated;
						dailySnapshotsSaved += txMetrics.dailySnapshotsSaved;

						const dqScope = `${enrollment.careerTrackId}:${enrollment.batchId ?? "track"}`;
						if (!preGeneratedScopes.has(dqScope)) {
							preGeneratedScopes.add(dqScope);
							const mission =
								await careerQuestDailyService.resolveOrCreateDailyQuestMission({
									enrollment,
									actorUserId: enrollment.userId,
									asOfDate,
									allowGeneration: true,
								});
							if (mission) {
								dailyQuestsPreGenerated += 1;
							}
						}
					} catch {
						failedEnrollmentIds.push(enrollment.id);
					}
				}),
			);
		}

		if (batch.length < BATCH_SIZE || !lastEnrollmentId) {
			break;
		}
	}

	const staleRecovery =
		await careerQuestAiService.recoverStaleMissionGenerations(asOfDate);

	return {
		processedEnrollments,
		freshnessDecayEntriesCreated,
		dailySnapshotsSaved,
		dailyQuestsPreGenerated,
		staleGenerationsRecovered: staleRecovery.recoveredIds.length,
		failedEnrollmentIds,
	};
}

export async function runCareerQuestDailyMaintenanceJob(options?: {
	asOfDate?: Date;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildCareerQuestMaintenanceRunKey(asOfDate);

	return runIdempotentJob({
		jobName: CAREER_QUEST_DAILY_MAINTENANCE_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: { todayDhaka: getDhakaDateString(asOfDate) },
		execute: async () => {
			const result = await runCareerQuestDailyMaintenancePass(asOfDate);
			return {
				itemsProcessed: result.processedEnrollments,
				itemsSucceeded: Math.max(
					0,
					result.processedEnrollments - result.failedEnrollmentIds.length,
				),
				itemsFailed: result.failedEnrollmentIds.length,
				metadata: {
					processedEnrollments: result.processedEnrollments,
					freshnessDecayEntriesCreated: result.freshnessDecayEntriesCreated,
					dailySnapshotsSaved: result.dailySnapshotsSaved,
					staleGenerationsRecovered: result.staleGenerationsRecovered,
					failedCount: result.failedEnrollmentIds.length,
				},
			};
		},
	});
}

export const careerQuestDailyMaintenanceJobDefinition: ScheduledJobDefinition =
	{
		jobName: CAREER_QUEST_DAILY_MAINTENANCE_JOB_NAME,
		shouldRunOnTick: (clock) => clock.hour === 0 && clock.minute === 8,
		runForDate: (asOfDate) => runCareerQuestDailyMaintenanceJob({ asOfDate }),
	};
