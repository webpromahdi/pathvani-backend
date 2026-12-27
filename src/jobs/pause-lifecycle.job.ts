import { and, eq, gte, inArray, lt, lte } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { enrollments } from "../db/schema/enrollment.js";
import { sprintPauses } from "../db/schema/sprint.js";
import { getActiveConfiguration } from "../modules/configuration/configuration.service.js";
import { recalculateEnrollmentScoring } from "../modules/scoring/scoring.service.js";
import { syncEnrollmentStreak } from "../modules/sprint/sprint-activity.service.js";
import { getDhakaDateString } from "../utils/dhaka-date.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const PAUSE_LIFECYCLE_JOB_NAME = "pause_auto_resume";

export function buildPauseLifecycleRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	return `${PAUSE_LIFECYCLE_JOB_NAME}:${clock.dateKey}`;
}

export interface PauseLifecyclePassResult {
	activatedCount: number;
	completedCount: number;
	affectedEnrollmentIds: string[];
	failedEnrollmentIds: string[];
}

/**
 * Transitions `sprint_pauses` across midnight Asia/Dhaka boundaries:
 * - `scheduled`/`approved` with `startDate <= todayDhaka <= endDate` -> `active`
 * - `active`/`scheduled`/`approved` with `endDate < todayDhaka` -> `completed`
 * Refreshes Streak & Scoring for every affected enrollment cleanly.
 */
export async function runPauseLifecyclePass(
	asOfDate: Date = new Date(),
	options?: { enrollmentId?: string },
): Promise<PauseLifecyclePassResult> {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);
	const enrollmentFilter = options?.enrollmentId
		? eq(sprintPauses.enrollmentId, options.enrollmentId)
		: undefined;

	const [toActivate, toComplete] = await Promise.all([
		db
			.select()
			.from(sprintPauses)
			.where(
				and(
					inArray(sprintPauses.lifecycleState, ["scheduled", "approved"]),
					lte(sprintPauses.startDate, todayDhaka),
					gte(sprintPauses.endDate, todayDhaka),
					...(enrollmentFilter ? [enrollmentFilter] : []),
				),
			),
		db
			.select()
			.from(sprintPauses)
			.where(
				and(
					inArray(sprintPauses.lifecycleState, [
						"active",
						"scheduled",
						"approved",
					]),
					lt(sprintPauses.endDate, todayDhaka),
					...(enrollmentFilter ? [enrollmentFilter] : []),
				),
			),
	]);

	const affectedEnrollmentIds = new Set<string>();
	let activatedCount = 0;
	let completedCount = 0;

	if (toActivate.length > 0) {
		const ids = toActivate.map((p) => p.id);
		await db
			.update(sprintPauses)
			.set({ lifecycleState: "active" })
			.where(inArray(sprintPauses.id, ids));
		activatedCount = ids.length;
		for (const p of toActivate) {
			affectedEnrollmentIds.add(p.enrollmentId);
		}
	}

	if (toComplete.length > 0) {
		const ids = toComplete.map((p) => p.id);
		await db
			.update(sprintPauses)
			.set({ lifecycleState: "completed" })
			.where(inArray(sprintPauses.id, ids));
		completedCount = ids.length;
		for (const p of toComplete) {
			affectedEnrollmentIds.add(p.enrollmentId);
		}
	}

	const failedEnrollmentIds: string[] = [];

	for (const enrollmentId of affectedEnrollmentIds) {
		try {
			const enrollmentRows = await db
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, enrollmentId))
				.limit(1);
			const enrollment = enrollmentRows[0];
			if (!enrollment) {
				continue;
			}
			const scoringConfig = await getActiveConfiguration(
				"scoring_weights",
				enrollment.careerTrackId,
			);
			await syncEnrollmentStreak(
				enrollment,
				scoringConfig.payload.activeDayMinMinutes,
				asOfDate,
			);
			await recalculateEnrollmentScoring(enrollment.id, { asOfDate });
		} catch {
			failedEnrollmentIds.push(enrollmentId);
		}
	}

	return {
		activatedCount,
		completedCount,
		affectedEnrollmentIds: Array.from(affectedEnrollmentIds),
		failedEnrollmentIds,
	};
}

export async function runPauseLifecycleJob(options?: {
	asOfDate?: Date;
	runKey?: string;
	force?: boolean;
	enrollmentId?: string;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey = options?.runKey ?? buildPauseLifecycleRunKey(asOfDate);

	return runIdempotentJob({
		jobName: PAUSE_LIFECYCLE_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: {
			todayDhaka: getDhakaDateString(asOfDate),
			...(options?.enrollmentId ? { enrollmentId: options.enrollmentId } : {}),
		},
		execute: async () => {
			const result = await runPauseLifecyclePass(asOfDate, {
				enrollmentId: options?.enrollmentId,
			});
			const totalItems = result.activatedCount + result.completedCount;
			return {
				itemsProcessed: totalItems,
				itemsSucceeded: Math.max(
					0,
					totalItems - result.failedEnrollmentIds.length,
				),
				itemsFailed: result.failedEnrollmentIds.length,
				metadata: {
					activatedCount: result.activatedCount,
					completedCount: result.completedCount,
					affectedEnrollmentsCount: result.affectedEnrollmentIds.length,
				},
			};
		},
	});
}

export const pauseLifecycleJobDefinition: ScheduledJobDefinition = {
	jobName: PAUSE_LIFECYCLE_JOB_NAME,
	shouldRunOnTick: (clock) => clock.hour === 0 && clock.minute === 2,
	runForDate: (asOfDate) => runPauseLifecycleJob({ asOfDate }),
};
