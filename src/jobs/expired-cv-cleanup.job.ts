import { cvStorageService } from "../lib/storage/cv-storage.service.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const EXPIRED_CV_CLEANUP_JOB_NAME = "expired_cv_cleanup";

export function buildExpiredCvCleanupRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	const hh = String(clock.hour).padStart(2, "0");
	return `${EXPIRED_CV_CLEANUP_JOB_NAME}:${clock.dateKey}T${hh}`;
}

export async function runExpiredCvCleanupJob(options?: {
	asOfDate?: Date;
	limit?: number;
	enrollmentId?: string;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildExpiredCvCleanupRunKey(asOfDate);
	const limit = options?.limit ?? 100;

	return runIdempotentJob({
		jobName: EXPIRED_CV_CLEANUP_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: {
			asOfDate: asOfDate.toISOString(),
			limit,
			...(options?.enrollmentId ? { enrollmentId: options.enrollmentId } : {}),
		},
		execute: async () => {
			const result = await cvStorageService.cleanupExpiredCvAssets(asOfDate, {
				limit,
				enrollmentId: options?.enrollmentId,
			});
			return {
				itemsProcessed: result.scanned,
				itemsSucceeded: result.deleted,
				itemsFailed: result.failedEnrollmentIds.length,
				metadata: {
					scanned: result.scanned,
					deleted: result.deleted,
					failedCount: result.failedEnrollmentIds.length,
				},
			};
		},
	});
}

export const expiredCvCleanupJobDefinition: ScheduledJobDefinition = {
	jobName: EXPIRED_CV_CLEANUP_JOB_NAME,
	shouldRunOnTick: (clock) => clock.minute === 15,
	runForDate: (asOfDate) => runExpiredCvCleanupJob({ asOfDate }),
};
