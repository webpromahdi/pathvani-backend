import { paymentService } from "../modules/payment/payment.service.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const PENDING_PAYMENT_RECONCILIATION_JOB_NAME =
	"pending_payment_reconciliation";

export function buildPendingPaymentRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	const hh = String(clock.hour).padStart(2, "0");
	const bucketMinute = String(Math.floor(clock.minute / 15) * 15).padStart(
		2,
		"0",
	);
	return `${PENDING_PAYMENT_RECONCILIATION_JOB_NAME}:${clock.dateKey}T${hh}:${bucketMinute}`;
}

export async function runPendingPaymentReconciliationJob(options?: {
	asOfDate?: Date;
	limit?: number;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildPendingPaymentRunKey(asOfDate);

	return runIdempotentJob({
		jobName: PENDING_PAYMENT_RECONCILIATION_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: { asOfDate: asOfDate.toISOString(), limit: options?.limit ?? 50 },
		execute: async () => {
			const result = await paymentService.reconcilePendingPayments(asOfDate, {
				limit: options?.limit ?? 50,
			});
			return {
				itemsProcessed: result.processedCount,
				itemsSucceeded: Math.max(0, result.processedCount - result.errorCount),
				itemsFailed: result.errorCount,
				metadata: {
					settledCount: result.settledCount,
					heldForRiskCount: result.heldForRiskCount,
					failedCount: result.failedCount,
					expiredCount: result.expiredCount,
					unchangedCount: result.unchangedCount,
				},
			};
		},
	});
}

export const pendingPaymentReconciliationJobDefinition: ScheduledJobDefinition =
	{
		jobName: PENDING_PAYMENT_RECONCILIATION_JOB_NAME,
		shouldRunOnTick: (clock) => clock.minute % 15 === 0,
		runForDate: (asOfDate) => runPendingPaymentReconciliationJob({ asOfDate }),
	};
