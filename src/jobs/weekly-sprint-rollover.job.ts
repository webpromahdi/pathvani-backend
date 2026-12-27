import { and, asc, eq, gt, isNotNull, type SQL } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { enrollments } from "../db/schema/enrollment.js";
import { paymentService } from "../modules/payment/payment.service.js";
import {
	rolloverSingleEnrollmentForWeek,
	type SingleEnrollmentRolloverResult,
} from "../modules/sprint/sprint.service.js";
import { getDhakaWeekBoundsForDate } from "../modules/sprint/sprint.types.js";
import { getMondayOfDhakaWeek } from "../utils/dhaka-date.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";
import { runPauseLifecyclePass } from "./pause-lifecycle.job.js";

export const WEEKLY_ROLLOVER_JOB_NAME = "weekly_sprint_rollover";

export function buildWeeklyRolloverRunKey(mondayDateKey: string): string {
	return `${WEEKLY_ROLLOVER_JOB_NAME}:${mondayDateKey}`;
}

export type { SingleEnrollmentRolloverResult };
export { getDhakaWeekBoundsForDate, rolloverSingleEnrollmentForWeek };

export async function runWeeklySprintRolloverJob(options?: {
	targetMondayDate?: string;
	enrollmentId?: string;
	asOfDate?: Date;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const clock = getDhakaClockParts(asOfDate);
	const targetMondayDate = options?.targetMondayDate
		? getMondayOfDhakaWeek(options.targetMondayDate)
		: clock.mondayDateKey;

	const runKey =
		options?.runKey ??
		(options?.enrollmentId
			? `${WEEKLY_ROLLOVER_JOB_NAME}:${targetMondayDate}:${options.enrollmentId}`
			: buildWeeklyRolloverRunKey(targetMondayDate));

	return runIdempotentJob({
		jobName: WEEKLY_ROLLOVER_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: {
			targetMondayDate,
			enrollmentId: options?.enrollmentId ?? null,
		},
		execute: async () => {
			// Step 1: Ensure elapsed passes are expired & midnight pauses are transitioned first
			const expiryResult =
				await paymentService.syncExpiredEnrollmentPasses(asOfDate);
			const pauseResult = await runPauseLifecyclePass(asOfDate);

			const db = getDb();
			const baseConditions: SQL[] = [
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				gt(enrollments.passExpiresAt, asOfDate),
				isNotNull(enrollments.sprintSetupCompletedAt),
			];
			if (options?.enrollmentId) {
				baseConditions.push(eq(enrollments.id, options.enrollmentId));
			}

			const BATCH_SIZE = 50;
			const CONCURRENCY = 4;
			let lastEnrollmentId: string | null = null;
			let itemsProcessed = 0;
			let itemsSucceeded = 0;
			let itemsFailed = 0;
			let generatedCount = 0;
			let skippedCount = 0;
			let promotedSchedulesCount = 0;
			const failedEnrollmentErrors: Array<{
				enrollmentId: string;
				message: string;
			}> = [];

			// Step 2: Cursor-paginated batches with bounded concurrency
			while (true) {
				const pageConditions: SQL[] = lastEnrollmentId
					? [...baseConditions, gt(enrollments.id, lastEnrollmentId)]
					: baseConditions;
				const batchRows: Array<{ id: string }> = await db
					.select({ id: enrollments.id })
					.from(enrollments)
					.where(and(...pageConditions))
					.orderBy(asc(enrollments.id))
					.limit(BATCH_SIZE);

				if (batchRows.length === 0) {
					break;
				}
				itemsProcessed += batchRows.length;
				const lastRow = batchRows[batchRows.length - 1];
				lastEnrollmentId = lastRow?.id ?? null;

				for (let i = 0; i < batchRows.length; i += CONCURRENCY) {
					const chunk = batchRows.slice(i, i + CONCURRENCY);
					await Promise.all(
						chunk.map(async (row) => {
							try {
								const outcome = await rolloverSingleEnrollmentForWeek(
									row.id,
									targetMondayDate,
									asOfDate,
								);
								itemsSucceeded += 1;
								if (outcome.generated) {
									generatedCount += 1;
								} else {
									skippedCount += 1;
								}
								if (outcome.promotedPendingSchedule) {
									promotedSchedulesCount += 1;
								}
							} catch (error) {
								itemsFailed += 1;
								failedEnrollmentErrors.push({
									enrollmentId: row.id,
									message:
										error instanceof Error
											? error.message.slice(0, 200)
											: "Unknown",
								});
							}
						}),
					);
				}

				if (batchRows.length < BATCH_SIZE || !lastEnrollmentId) {
					break;
				}
			}

			return {
				itemsProcessed,
				itemsSucceeded,
				itemsFailed,
				metadata: {
					targetMondayDate,
					expiredPassesSynced: expiryResult.expiredEnrollmentIds.length,
					pausesActivated: pauseResult.activatedCount,
					pausesCompleted: pauseResult.completedCount,
					generatedCount,
					skippedCount,
					promotedSchedulesCount,
					failedEnrollmentErrors: failedEnrollmentErrors.slice(0, 10),
				},
			};
		},
	});
}

export const weeklySprintRolloverJobDefinition: ScheduledJobDefinition = {
	jobName: WEEKLY_ROLLOVER_JOB_NAME,
	// Monday 00:05 Asia/Dhaka + daily 00:15 catch-up sweep (idempotent via Monday run_key!)
	shouldRunOnTick: (clock) =>
		(clock.isoWeekday === 1 && clock.hour === 0 && clock.minute === 5) ||
		(clock.hour === 0 && clock.minute === 15),
	runForDate: (asOfDate) => runWeeklySprintRolloverJob({ asOfDate }),
};
