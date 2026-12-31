import {
	careerQuestDailyMaintenanceJobDefinition,
	runCareerQuestDailyMaintenanceJob,
} from "./career-quest-daily-maintenance.job.js";
import {
	expiredCvCleanupJobDefinition,
	runExpiredCvCleanupJob,
} from "./expired-cv-cleanup.job.js";
import {
	interviewMaintenanceJobDefinition,
	runInterviewMaintenanceJob,
} from "./interview-maintenance.job.js";
import {
	startInterviewTimerWorker,
	stopInterviewTimerWorker,
} from "./interview-timer.worker.js";
import {
	type IdempotentJobResult,
	type ScheduledJobDefinition,
	startJobScheduler,
	stopJobScheduler,
} from "./job-runner.js";
import {
	pauseLifecycleJobDefinition,
	runPauseLifecycleJob,
} from "./pause-lifecycle.job.js";
import {
	pendingPaymentReconciliationJobDefinition,
	runPendingPaymentReconciliationJob,
} from "./pending-payment-reconciliation.job.js";
import {
	runStaleDiagnosticRecoveryJob,
	staleDiagnosticRecoveryJobDefinition,
} from "./stale-diagnostic-recovery.job.js";
import {
	runStorageCleanupRetryJob,
	storageCleanupRetryJobDefinition,
} from "./storage-cleanup-retry.job.js";
import {
	runSubscriptionExpiryJob,
	subscriptionExpiryJobDefinition,
} from "./subscription-expiry.job.js";
import {
	rolloverSingleEnrollmentForWeek,
	runWeeklySprintRolloverJob,
	weeklySprintRolloverJobDefinition,
} from "./weekly-sprint-rollover.job.js";

export const REGISTERED_JOBS: readonly ScheduledJobDefinition[] = [
	subscriptionExpiryJobDefinition,
	pauseLifecycleJobDefinition,
	weeklySprintRolloverJobDefinition,
	pendingPaymentReconciliationJobDefinition,
	careerQuestDailyMaintenanceJobDefinition,
	expiredCvCleanupJobDefinition,
	storageCleanupRetryJobDefinition,
	staleDiagnosticRecoveryJobDefinition,
	interviewMaintenanceJobDefinition,
];

/**
 * Starts the zero-dependency Asia/Dhaka background scheduler when
 * `ENABLE_BACKGROUND_JOBS` is true (disabled automatically in `NODE_ENV=test`).
 */
export function startBackgroundJobs(): boolean {
	startInterviewTimerWorker();
	return startJobScheduler(REGISTERED_JOBS, {
		onStartupCatchup: async (asOfDate) => {
			await runSubscriptionExpiryJob({ asOfDate });
			await runPauseLifecycleJob({ asOfDate });
			await runWeeklySprintRolloverJob({ asOfDate });
			await runPendingPaymentReconciliationJob({ asOfDate });
			await runCareerQuestDailyMaintenanceJob({ asOfDate });
			await runExpiredCvCleanupJob({ asOfDate });
			await runStorageCleanupRetryJob({ asOfDate });
			await runStaleDiagnosticRecoveryJob({ asOfDate });
			await runInterviewMaintenanceJob({ asOfDate });
		},
	});
}

export function stopBackgroundJobs(): void {
	stopInterviewTimerWorker();
	stopJobScheduler();
}

export async function triggerWeeklyRollover(options?: {
	targetMondayDate?: string;
	enrollmentId?: string;
	asOfDate?: Date;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runWeeklySprintRolloverJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerSubscriptionExpirySync(options?: {
	asOfDate?: Date;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runSubscriptionExpiryJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerPauseLifecycleSync(options?: {
	asOfDate?: Date;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runPauseLifecycleJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerPendingPaymentReconciliation(options?: {
	asOfDate?: Date;
	limit?: number;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runPendingPaymentReconciliationJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerCareerQuestDailyMaintenance(options?: {
	asOfDate?: Date;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runCareerQuestDailyMaintenanceJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerExpiredCvCleanup(options?: {
	asOfDate?: Date;
	limit?: number;
	enrollmentId?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runExpiredCvCleanupJob({
		...options,
		force: options?.force ?? true,
	});
}

export async function triggerStaleDiagnosticRecovery(options?: {
	asOfDate?: Date;
	limit?: number;
	enrollmentId?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	return runStaleDiagnosticRecoveryJob({
		...options,
		force: options?.force ?? true,
	});
}

export { rolloverSingleEnrollmentForWeek };
