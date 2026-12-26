import { and, eq, gt } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { enrollments } from "../db/schema/enrollment.js";
import { careerQuestReviewService } from "../modules/career-quest/career-quest-review.service.js";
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
	failedEnrollmentIds: string[];
}

/**
 * Daily Asia/Dhaka maintenance pass for Career Quest:
 * - Promotes `upcoming` Targeted Review items whose `scheduledFor <= todayDhaka` to `due`
 * - Enqueues `skill_freshness` review items for any decayed skills across active paid enrollments
 * - Keeps `enrollments.skillMap[nodeId].reviewQueue` synchronized for Scoring & Sprint consumers
 */
export async function runCareerQuestDailyMaintenancePass(
	asOfDate: Date = new Date(),
): Promise<CareerQuestMaintenancePassResult> {
	const db = getDb();
	const activeEnrollments = await db
		.select()
		.from(enrollments)
		.where(
			and(
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				gt(enrollments.passExpiresAt, asOfDate),
			),
		);

	const failedEnrollmentIds: string[] = [];
	for (const enrollment of activeEnrollments) {
		try {
			await careerQuestReviewService.syncTargetedReviewItems(
				enrollment,
				asOfDate,
				db,
			);
		} catch {
			failedEnrollmentIds.push(enrollment.id);
		}
	}

	return {
		processedEnrollments: activeEnrollments.length,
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
