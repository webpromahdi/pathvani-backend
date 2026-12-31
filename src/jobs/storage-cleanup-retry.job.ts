import { avatarStorageService } from "../lib/storage/avatar-storage.service.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const STORAGE_CLEANUP_RETRY_JOB_NAME = "storage_cleanup_retry";

export function buildStorageCleanupRetryRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	const hh = String(clock.hour).padStart(2, "0");
	const quarter = String(Math.floor(clock.minute / 15) * 15).padStart(2, "0");
	return `${STORAGE_CLEANUP_RETRY_JOB_NAME}:${clock.dateKey}T${hh}:${quarter}`;
}

export async function runStorageCleanupRetryJob(options?: {
	asOfDate?: Date;
	limit?: number;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildStorageCleanupRetryRunKey(asOfDate);
	const limit = options?.limit ?? 50;

	return runIdempotentJob({
		jobName: STORAGE_CLEANUP_RETRY_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: {
			asOfDate: asOfDate.toISOString(),
			limit,
		},
		execute: async () => {
			const result = await avatarStorageService.processPendingAvatarCleanups(
				asOfDate,
				{ limit },
			);
			return {
				itemsProcessed: result.scanned,
				itemsSucceeded: result.deleted,
				itemsFailed: result.requeued + result.exhausted,
				metadata: {
					scanned: result.scanned,
					deleted: result.deleted,
					requeued: result.requeued,
					exhausted: result.exhausted,
				},
			};
		},
	});
}

export const storageCleanupRetryJobDefinition: ScheduledJobDefinition = {
	jobName: STORAGE_CLEANUP_RETRY_JOB_NAME,
	shouldRunOnTick: (clock) => clock.minute % 15 === 10,
	runForDate: (asOfDate) => runStorageCleanupRetryJob({ asOfDate }),
};
