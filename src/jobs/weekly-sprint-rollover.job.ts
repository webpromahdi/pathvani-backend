import { and, asc, eq, gt, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { enrollments } from "../db/schema/enrollment.js";
import {
	sprintDays,
	sprintGenerations,
	sprintPauses,
} from "../db/schema/sprint.js";
import { hasActivePaidPass } from "../middleware/require-enrollment.js";
import { recordAuditLog } from "../modules/audit-log/audit-log.service.js";
import { paymentService } from "../modules/payment/payment.service.js";
import {
	computeSprintWeekNumber,
	getDhakaWeekBoundsForDate,
} from "../modules/sprint/sprint.types.js";
import { mergeSprintPreferencesIntoIntakeProfile } from "../modules/sprint/sprint-preferences.helper.js";
import {
	addDaysToDateKey,
	enumerateDhakaDateKeys,
	getMondayOfDhakaWeek,
} from "../utils/dhaka-date.js";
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

export interface SingleEnrollmentRolloverResult {
	enrollmentId: string;
	targetMondayDate: string;
	generated: boolean;
	skippedReason?:
		| "not_found"
		| "inactive_or_expired"
		| "setup_not_completed"
		| "already_generated"
		| "diagnostic_incomplete";
	promotedPendingSchedule: boolean;
	pausedDaysPreserved: number;
	discardedDailyQuestsCount: number;
	carryoverFocusSkillCount: number;
}

/**
 * Rolls over a single active paid enrollment into the target Monday–Sunday Asia/Dhaka week:
 * 1. Promotes due `pending_schedule_change` (`effectiveWeekStartDate <= targetMondayDate`) into `intake_profile` & clears it.
 * 2. Idempotently skips if target week already has persisted `sprint_days` or completed generation.
 * 3. Discards missed `daily_quest` tasks from the prior week (zero Daily Quest backlog!).
 * 4. Collects incomplete non-daily-quest skill IDs for focus carryover while retaining mandatory checkpoints automatically.
 * 5. Pre-marks any overlapping active/scheduled/approved `sprint_pauses` on target week's `sprint_days`.
 * 6. Invokes `sprintService.generateWeeklySprint` (`triggerSource: "weekly_rollover"`).
 */
export async function rolloverSingleEnrollmentForWeek(
	enrollmentId: string,
	targetMondayDate: string,
	asOfDate: Date = new Date(),
): Promise<SingleEnrollmentRolloverResult> {
	const db = getDb();
	const normalizedMonday = getMondayOfDhakaWeek(targetMondayDate);
	const targetSunday = addDaysToDateKey(normalizedMonday, 6);
	const targetWeekDates = enumerateDhakaDateKeys(
		normalizedMonday,
		targetSunday,
	);

	// 1. Lock enrollment, validate active paid pass + setup completed, promote due pending_schedule_change
	const prepResult = await db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const locked = rows[0];
		if (!locked) {
			return { status: "not_found" as const };
		}
		if (!hasActivePaidPass(locked, asOfDate)) {
			return { status: "inactive_or_expired" as const };
		}
		if (!locked.sprintSetupCompletedAt) {
			return { status: "setup_not_completed" as const };
		}

		let working = locked;
		let promotedPendingSchedule = false;

		if (
			locked.pendingScheduleChange &&
			locked.pendingScheduleChange.effectiveWeekStartDate <= normalizedMonday
		) {
			const pending = locked.pendingScheduleChange;
			const nextIntake = mergeSprintPreferencesIntoIntakeProfile(
				locked.intakeProfile,
				{
					preferredStudyDays: pending.preferredStudyDays,
					dailyMinutes: pending.dailyMinutes,
					dailyMinuteOverrides: pending.dailyMinuteOverrides,
					preferredPace: pending.preferredPace,
					preparationGoal: pending.preparationGoal,
					upcomingInterviewDate: pending.upcomingInterviewDate,
				},
			);

			const updatedRows = await tx
				.update(enrollments)
				.set({
					intakeProfile: nextIntake,
					pendingScheduleChange: null,
				})
				.where(eq(enrollments.id, locked.id))
				.returning();

			working = updatedRows[0] ?? locked;
			promotedPendingSchedule = true;

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: null,
					targetType: "enrollment",
					targetId: locked.id,
					action: "sprint.pending_schedule_promoted",
					metadata: {
						effectiveWeekStartDate: pending.effectiveWeekStartDate,
						promotedForWeekStartDate: normalizedMonday,
						preferredStudyDays: pending.preferredStudyDays,
						dailyMinutes: pending.dailyMinutes,
						preferredPace: pending.preferredPace,
					},
				},
				tx,
			);
		}

		const existingTargetDays = await tx
			.select({ id: sprintDays.id })
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, working.id),
					inArray(sprintDays.calendarDate, targetWeekDates),
				),
			)
			.limit(1);
		const existingCompletedGen = await tx
			.select({ id: sprintGenerations.id })
			.from(sprintGenerations)
			.where(
				and(
					eq(sprintGenerations.enrollmentId, working.id),
					eq(sprintGenerations.weekStartDate, normalizedMonday),
					eq(sprintGenerations.status, "completed"),
				),
			)
			.limit(1);

		if (existingTargetDays.length > 0 || existingCompletedGen.length > 0) {
			return {
				status: "already_generated" as const,
				promotedPendingSchedule,
			};
		}

		// Preserve overlapping approved/scheduled/active sprint_pauses spanning into the new week
		const overlappingPauses = await tx
			.select()
			.from(sprintPauses)
			.where(
				and(
					eq(sprintPauses.enrollmentId, working.id),
					inArray(sprintPauses.lifecycleState, [
						"active",
						"scheduled",
						"approved",
					]),
					lte(sprintPauses.startDate, targetSunday),
					gte(sprintPauses.endDate, normalizedMonday),
				),
			);

		let pausedDaysPreserved = 0;
		for (const pause of overlappingPauses) {
			let clipStart = pause.startDate;
			if (clipStart.localeCompare(normalizedMonday) < 0) {
				clipStart = normalizedMonday;
			}
			let clipEnd = pause.endDate;
			if (clipEnd.localeCompare(targetSunday) > 0) {
				clipEnd = targetSunday;
			}
			const dayType =
				pause.reasonType === "examination"
					? "exam_pause"
					: pause.reasonType === "holiday"
						? "holiday_pause"
						: pause.reasonType === "extended"
							? "extended_pause"
							: "rest";
			const pauseStatus =
				pause.reasonType === "extended" ? "approved" : "self_declared";

			for (const dateKey of enumerateDhakaDateKeys(clipStart, clipEnd)) {
				await tx
					.insert(sprintDays)
					.values({
						enrollmentId: working.id,
						userId: working.userId,
						calendarDate: dateKey,
						sprintWeekNumber: computeSprintWeekNumber(working, dateKey),
						dayType,
						pauseStatus,
						pauseReviewRequestId: pause.reviewRequestId,
						pauseRecordId: pause.id,
						note: pause.note,
						plannedTasks: [],
						focusedMinutes: 0,
						isActiveDay: false,
					})
					.onConflictDoNothing({
						target: [sprintDays.enrollmentId, sprintDays.calendarDate],
					});
				pausedDaysPreserved += 1;
			}
		}

		return {
			status: "ready" as const,
			enrollment: working,
			promotedPendingSchedule,
			pausedDaysPreserved,
		};
	});

	if (prepResult.status !== "ready") {
		return {
			enrollmentId,
			targetMondayDate: normalizedMonday,
			generated: false,
			skippedReason: prepResult.status,
			promotedPendingSchedule: Boolean(
				"promotedPendingSchedule" in prepResult &&
					prepResult.promotedPendingSchedule,
			),
			pausedDaysPreserved: 0,
			discardedDailyQuestsCount: 0,
			carryoverFocusSkillCount: 0,
		};
	}

	// 2. Inspect previous week for carryover weak concepts while discarding missed Daily Quests
	const prevMonday = addDaysToDateKey(normalizedMonday, -7);
	const prevSunday = addDaysToDateKey(normalizedMonday, -1);
	const prevWeekDays = await db
		.select()
		.from(sprintDays)
		.where(
			and(
				eq(sprintDays.enrollmentId, enrollmentId),
				gte(sprintDays.calendarDate, prevMonday),
				lte(sprintDays.calendarDate, prevSunday),
			),
		)
		.orderBy(asc(sprintDays.calendarDate));

	let discardedDailyQuestsCount = 0;
	const carryoverFocusSkillIds = new Set<string>();

	for (const day of prevWeekDays) {
		for (const task of day.plannedTasks ?? []) {
			if (task.completed) {
				continue;
			}
			// Zero Daily Quest backlog: discard missed daily_quest items completely
			if (task.taskType === "daily_quest") {
				discardedDailyQuestsCount += 1;
				continue;
			}
			if (task.skillNodeId) {
				carryoverFocusSkillIds.add(task.skillNodeId);
			}
		}
	}

	// Dynamic import avoids circular initialization between sprint.service.ts and jobs
	const { generateWeeklySprint } = await import(
		"../modules/sprint/sprint.service.js"
	);

	try {
		await generateWeeklySprint(
			prepResult.enrollment,
			{
				weekStartDate: normalizedMonday,
				regenerate: false,
				idempotencyKey: `weekly_rollover:${enrollmentId}:${normalizedMonday}`,
			},
			asOfDate,
			{
				triggerSource: "weekly_rollover",
				skipAiQuotaCheck: true,
				carryoverFocusSkillIds,
			},
		);
	} catch (error) {
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			(error as { code?: unknown }).code === "DIAGNOSTIC_REQUIRED"
		) {
			return {
				enrollmentId,
				targetMondayDate: normalizedMonday,
				generated: false,
				skippedReason: "diagnostic_incomplete",
				promotedPendingSchedule: prepResult.promotedPendingSchedule,
				pausedDaysPreserved: prepResult.pausedDaysPreserved,
				discardedDailyQuestsCount,
				carryoverFocusSkillCount: carryoverFocusSkillIds.size,
			};
		}
		throw error;
	}

	return {
		enrollmentId,
		targetMondayDate: normalizedMonday,
		generated: true,
		promotedPendingSchedule: prepResult.promotedPendingSchedule,
		pausedDaysPreserved: prepResult.pausedDaysPreserved,
		discardedDailyQuestsCount,
		carryoverFocusSkillCount: carryoverFocusSkillIds.size,
	};
}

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
			const conditions = [
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				gt(enrollments.passExpiresAt, asOfDate),
				isNotNull(enrollments.sprintSetupCompletedAt),
			];
			if (options?.enrollmentId) {
				conditions.push(eq(enrollments.id, options.enrollmentId));
			}

			const eligibleRows = await db
				.select({ id: enrollments.id })
				.from(enrollments)
				.where(and(...conditions));

			let itemsSucceeded = 0;
			let itemsFailed = 0;
			let generatedCount = 0;
			let skippedCount = 0;
			let promotedSchedulesCount = 0;
			const failedEnrollmentErrors: Array<{
				enrollmentId: string;
				message: string;
			}> = [];

			// Step 2: Isolated per-enrollment rollover loop
			for (const row of eligibleRows) {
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
							error instanceof Error ? error.message.slice(0, 200) : "Unknown",
					});
				}
			}

			return {
				itemsProcessed: eligibleRows.length,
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

export { getDhakaWeekBoundsForDate };
