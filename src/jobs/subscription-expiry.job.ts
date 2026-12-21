import { paymentService } from "../modules/payment/payment.service.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const SUBSCRIPTION_EXPIRY_JOB_NAME = "subscription_expiry_sync";

export function buildSubscriptionExpiryRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	const hh = String(clock.hour).padStart(2, "0");
	return `${SUBSCRIPTION_EXPIRY_JOB_NAME}:${clock.dateKey}T${hh}`;
}

export async function runSubscriptionExpiryJob(options?: {
	asOfDate?: Date;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildSubscriptionExpiryRunKey(asOfDate);

	return runIdempotentJob({
		jobName: SUBSCRIPTION_EXPIRY_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: { asOfDate: asOfDate.toISOString() },
		execute: async () => {
			const result = await paymentService.syncExpiredEnrollmentPasses(asOfDate);
			return {
				itemsProcessed: result.processedCount,
				itemsSucceeded: result.expiredEnrollmentIds.length,
				itemsFailed: Math.max(
					0,
					result.processedCount - result.expiredEnrollmentIds.length,
				),
				metadata: {
					expiredCount: result.expiredEnrollmentIds.length,
				},
			};
		},
	});
}

export const subscriptionExpiryJobDefinition: ScheduledJobDefinition = {
	jobName: SUBSCRIPTION_EXPIRY_JOB_NAME,
	shouldRunOnTick: (clock) => clock.minute === 2,
	runForDate: (asOfDate) => runSubscriptionExpiryJob({ asOfDate }),
};
