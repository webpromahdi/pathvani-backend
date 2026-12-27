import crypto from "node:crypto";
import { and, asc, eq, gte, lte, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import {
	type PlannedTasksJson,
	plannedTasksJsonSchema,
	type SprintDay,
	sprintDays,
} from "../../db/schema/sprint.js";
import { isPassExpired } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	isSprintDayActive,
	isSprintDayExcludedFromPlanned,
} from "../scoring/consistency.service.js";
import { appendLedgerEntry } from "../scoring/score-ledger.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import {
	addCalendarDays,
	diffCalendarDays,
	toDhakaDateString,
} from "../scoring/scoring.types.js";
import {
	computeSprintWeekNumber,
	type InternalCompletedActivityPayload,
	type PlannedTaskItem,
	type PlannedTaskType,
	type RecordPreparationActivityInput,
	type RecordPreparationActivityResult,
	type StreakComputationResult,
} from "./sprint.types.js";

const MAX_FOCUSED_MINUTES_PER_DAY = 720;

const DEFAULT_TASK_TITLES: Readonly<Record<PlannedTaskType, string>> = {
	quest_mission: "Completed Career Quest Mission",
	independent_challenge: "Completed Independent Challenge",
	chapter_checkpoint: "Completed Chapter Checkpoint",
	daily_quest: "Completed Daily Quest",
	targeted_review: "Completed Targeted Review",
	peer_interview: "Completed Peer-to-Peer Mock Interview",
	peer_interviewer: "Completed Peer Interviewer Session",
	mentor_interview: "Completed Professional Mock Interview",
	diagnostic_review: "Reviewed Diagnostic Skill Map",
};

/**
 * Pure Streak calculator (Doc §4.13 & §7.17):
 * - Active days increment the streak (+1), even when performed on a rest or paused day.
 * - Rest days, self-declared exam/holiday pauses, and Admin-approved extended pauses
 *   preserve the streak across breaks without incrementing or resetting it.
 * - Missed planned days (or unexcused inactive calendar days) break the streak.
 * - While today (`effectiveAsOfDate`) is still in progress and not yet active,
 *   `currentStreak` is evaluated backward from yesterday so the learner does not
 *   prematurely lose their streak before finishing today's preparation.
 * - `longestStreak` is monotonic and never drops below `enrollment.longestStreak`.
 */
export function computeEnrollmentStreak(params: {
	enrollment: Pick<
		Enrollment,
		"accessTier" | "status" | "passExpiresAt" | "longestStreak"
	>;
	sprintDaysList: readonly SprintDay[];
	activeDayLedgerDates?: ReadonlySet<string>;
	activeDayMinMinutes: number;
	asOfDate: Date;
}): StreakComputationResult {
	const {
		enrollment,
		sprintDaysList,
		activeDayLedgerDates = new Set<string>(),
		activeDayMinMinutes,
		asOfDate,
	} = params;

	const rawAsOfDateStr = toDhakaDateString(asOfDate);
	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";

	let effectiveAsOfDate = rawAsOfDateStr;
	if (passExpired && enrollment.passExpiresAt !== null) {
		const expiryStr = toDhakaDateString(enrollment.passExpiresAt);
		if (expiryStr < effectiveAsOfDate) {
			effectiveAsOfDate = expiryStr;
		}
	}

	const activeDates = new Set<string>();
	const protectedDates = new Set<string>();

	for (const day of sprintDaysList) {
		if (day.calendarDate > effectiveAsOfDate) {
			continue;
		}
		if (isSprintDayActive(day, activeDayMinMinutes)) {
			activeDates.add(day.calendarDate);
		}
		if (isSprintDayExcludedFromPlanned(day)) {
			protectedDates.add(day.calendarDate);
		}
	}

	for (const ledgerDate of activeDayLedgerDates) {
		if (ledgerDate <= effectiveAsOfDate) {
			activeDates.add(ledgerDate);
		}
	}

	const sortedActiveDates = Array.from(activeDates).sort();
	const earliestActiveDate = sortedActiveDates[0] ?? null;
	const lastActiveDate =
		sortedActiveDates[sortedActiveDates.length - 1] ?? null;
	const activeToday = activeDates.has(effectiveAsOfDate);

	if (!earliestActiveDate || !lastActiveDate) {
		return {
			currentStreak: 0,
			longestStreak: enrollment.longestStreak,
			activeToday: false,
			lastActiveDate: null,
			effectiveAsOfDate,
		};
	}

	// Compute longest streak walking chronologically from earliest to latest active date
	let computedLongest = 0;
	let running = 0;
	const totalSpan = diffCalendarDays(earliestActiveDate, lastActiveDate);
	for (let offset = 0; offset <= totalSpan; offset += 1) {
		const dateStr = addCalendarDays(earliestActiveDate, offset);
		if (activeDates.has(dateStr)) {
			running += 1;
			if (running > computedLongest) {
				computedLongest = running;
			}
		} else if (!protectedDates.has(dateStr)) {
			running = 0;
		}
	}

	// Compute current streak walking backward from effectiveAsOfDate (or yesterday if today is still open)
	let currentStreak = 0;
	let cursor = activeToday
		? effectiveAsOfDate
		: addCalendarDays(effectiveAsOfDate, -1);

	while (cursor >= earliestActiveDate) {
		if (activeDates.has(cursor)) {
			currentStreak += 1;
		} else if (!protectedDates.has(cursor)) {
			break;
		}
		cursor = addCalendarDays(cursor, -1);
	}

	return {
		currentStreak,
		longestStreak: Math.max(
			enrollment.longestStreak,
			computedLongest,
			currentStreak,
		),
		activeToday,
		lastActiveDate,
		effectiveAsOfDate,
	};
}

/**
 * Loads `sprint_days` and `active_day` Score Ledger dates, computes Streak,
 * and persists updated `currentStreak` & `longestStreak` onto `enrollments`.
 * Safe to invoke inside an active pg transaction (runs queries sequentially on `tx`).
 */
export async function syncEnrollmentStreak(
	enrollment: Enrollment,
	activeDayMinMinutes: number,
	asOfDate: Date = new Date(),
	dbOrTx: DbOrTx = getDb(),
): Promise<StreakComputationResult> {
	const sprintDaysList = await dbOrTx
		.select()
		.from(sprintDays)
		.where(eq(sprintDays.enrollmentId, enrollment.id))
		.orderBy(asc(sprintDays.calendarDate));

	const activeLedgerRows = await dbOrTx
		.select({ createdAt: scoreLedger.createdAt })
		.from(scoreLedger)
		.where(
			and(
				eq(scoreLedger.enrollmentId, enrollment.id),
				eq(scoreLedger.eventType, "active_day"),
			),
		);

	const activeDayLedgerDates = new Set<string>(
		activeLedgerRows.map((row) => toDhakaDateString(row.createdAt)),
	);

	const streak = computeEnrollmentStreak({
		enrollment,
		sprintDaysList,
		activeDayLedgerDates,
		activeDayMinMinutes,
		asOfDate,
	});

	if (
		streak.currentStreak !== enrollment.currentStreak ||
		streak.longestStreak !== enrollment.longestStreak
	) {
		await dbOrTx
			.update(enrollments)
			.set({
				currentStreak: streak.currentStreak,
				longestStreak: streak.longestStreak,
			})
			.where(eq(enrollments.id, enrollment.id));
	}

	return streak;
}

/**
 * Read-only helper to compute the up-to-date Streak summary for an enrollment.
 */
export async function getEnrollmentStreakSummary(
	enrollment: Enrollment,
	sprintDaysList: readonly SprintDay[],
	activeDayMinMinutes: number,
	asOfDate: Date = new Date(),
	dbOrTx: DbOrTx = getDb(),
): Promise<StreakComputationResult> {
	const activeLedgerRows = await dbOrTx
		.select({ createdAt: scoreLedger.createdAt })
		.from(scoreLedger)
		.where(
			and(
				eq(scoreLedger.enrollmentId, enrollment.id),
				eq(scoreLedger.eventType, "active_day"),
			),
		);

	const activeDayLedgerDates = new Set<string>(
		activeLedgerRows.map((row) => toDhakaDateString(row.createdAt)),
	);

	return computeEnrollmentStreak({
		enrollment,
		sprintDaysList,
		activeDayLedgerDates,
		activeDayMinMinutes,
		asOfDate,
	});
}

/**
 * Checks whether a Sprint day qualifies as active under Doc §7.6:
 * - focusedMinutes >= activeDayMinMinutes (from scoring_weights config); OR
 * - completion of a Daily Quest AND at least one additional eligible practice task.
 */
function evaluateActiveDayQualification(params: {
	alreadyActive: boolean;
	focusedMinutes: number;
	plannedTasks: PlannedTasksJson;
	activeDayMinMinutes: number;
}): {
	isActiveDay: boolean;
	newlyQualifiedActiveDay: boolean;
	qualificationReason: RecordPreparationActivityResult["qualificationReason"];
} {
	const { alreadyActive, focusedMinutes, plannedTasks, activeDayMinMinutes } =
		params;

	if (alreadyActive) {
		return {
			isActiveDay: true,
			newlyQualifiedActiveDay: false,
			qualificationReason: "already_active",
		};
	}

	const qualifiedByMinutes = focusedMinutes >= activeDayMinMinutes;
	const completedTasks = plannedTasks.filter((task) => task.completed);
	const hasCompletedDailyQuest = completedTasks.some(
		(task) => task.taskType === "daily_quest",
	);
	const hasAdditionalPracticeTask = completedTasks.some(
		(task) => task.taskType !== "daily_quest",
	);
	const qualifiedByTasks = hasCompletedDailyQuest && hasAdditionalPracticeTask;

	if (qualifiedByMinutes && qualifiedByTasks) {
		return {
			isActiveDay: true,
			newlyQualifiedActiveDay: true,
			qualificationReason: "focused_minutes_and_tasks",
		};
	}
	if (qualifiedByMinutes) {
		return {
			isActiveDay: true,
			newlyQualifiedActiveDay: true,
			qualificationReason: "focused_minutes",
		};
	}
	if (qualifiedByTasks) {
		return {
			isActiveDay: true,
			newlyQualifiedActiveDay: true,
			qualificationReason: "daily_quest_plus_task",
		};
	}

	return {
		isActiveDay: false,
		newlyQualifiedActiveDay: false,
		qualificationReason: "not_yet_qualified",
	};
}

/**
 * Reusable preparation-activity hook (Stages 8, 9, 10, 11):
 * 1. Ensures the Asia/Dhaka `sprint_days` row exists for the activity calendar date.
 * 2. Increments `focusedMinutes` and/or marks matching `planned_tasks` items completed.
 * 3. Evaluates Doc §7.6 active-day qualification (`focusedMinutes >= activeDayMinMinutes`
 *    from versioned `scoring_weights` config, OR Daily Quest + additional practice task).
 * 4. Idempotently appends an immutable `active_day` row to `score_ledger` when qualified.
 * 5. Updates `enrollments.currentStreak` and `enrollments.longestStreak` (Doc §4.13).
 * 6. Recalculates Readiness / Consistency / Achievements via `recalculateEnrollmentScoring`.
 */
export async function recordPreparationActivity(
	input: RecordPreparationActivityInput,
	dbOrTx?: DbOrTx,
): Promise<RecordPreparationActivityResult> {
	const occurredAt = input.occurredAt ?? new Date();
	const calendarDate = input.calendarDate ?? toDhakaDateString(occurredAt);
	const addedFocusedMinutes = Math.max(
		0,
		Math.floor(input.focusedMinutesDelta ?? 0),
	);

	const execute = async (
		tx: DbOrTx,
	): Promise<RecordPreparationActivityResult> => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, input.enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		if (input.userId && enrollment.userId !== input.userId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have permission to record activity on this enrollment.",
			);
		}

		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
			tx,
		);
		const activeDayMinMinutes =
			scoringWeightsConfig.payload.activeDayMinMinutes;

		// Ensure sprint_days row exists for (enrollmentId, calendarDate) without race conditions
		await tx
			.insert(sprintDays)
			.values({
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				calendarDate,
				sprintWeekNumber: computeSprintWeekNumber(enrollment, calendarDate),
				dayType: "planned",
				pauseStatus: "none",
				plannedTasks: [],
				focusedMinutes: 0,
				isActiveDay: false,
				scoreConfigId: scoringWeightsConfig.id,
			})
			.onConflictDoNothing({
				target: [sprintDays.enrollmentId, sprintDays.calendarDate],
			});

		const dayRows = await tx
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, enrollment.id),
					eq(sprintDays.calendarDate, calendarDate),
				),
			)
			.for("update")
			.limit(1);

		const existingDay = dayRows[0];
		if (!existingDay) {
			throw new AppError(
				500,
				"SPRINT_DAY_UPSERT_FAILED",
				"Failed to load Sprint day for activity recording.",
			);
		}

		const nextFocusedMinutes = Math.min(
			MAX_FOCUSED_MINUTES_PER_DAY,
			existingDay.focusedMinutes + addedFocusedMinutes,
		);

		const nextTasks: PlannedTaskItem[] = (existingDay.plannedTasks ?? []).map(
			(task) => ({ ...task }),
		);
		let completedTask: PlannedTaskItem | null = null;

		if (input.completedTaskId) {
			const matched = nextTasks.find(
				(task) => task.id === input.completedTaskId,
			);
			if (!matched) {
				throw new AppError(
					404,
					"SPRINT_TASK_NOT_FOUND",
					`Planned task "${input.completedTaskId}" was not found on ${calendarDate}.`,
				);
			}
			if (
				input.blockDeferredTasks &&
				matched.availableInCurrentPhase === false
			) {
				throw new AppError(
					409,
					"ACTIVITY_MODULE_NOT_AVAILABLE",
					matched.availabilityNote ??
						"This activity belongs to a future Pathvani module and cannot be completed manually.",
				);
			}
			if (
				input.blockDeferredTasks &&
				matched.taskType !== "diagnostic_review"
			) {
				throw new AppError(
					409,
					"ACTIVITY_REQUIRES_OWNING_MODULE",
					"Complete this activity inside its owning Pathvani module (Career Quest or Mock Interviews) so it is verified server-side.",
				);
			}
			matched.completed = true;
			matched.status = "completed";
			matched.completedAt = occurredAt.toISOString();
			if (input.completedTaskReferenceId && !matched.referenceId) {
				matched.referenceId = input.completedTaskReferenceId;
			}
			completedTask = matched;
		} else if (input.completedTaskType) {
			// Match existing incomplete task of same type + referenceId first
			let matched = nextTasks.find(
				(task) =>
					!task.completed &&
					task.taskType === input.completedTaskType &&
					(input.completedTaskReferenceId
						? task.referenceId === input.completedTaskReferenceId
						: true),
			);

			// Fallback: match an incomplete placeholder task of the same type without referenceId
			if (!matched && input.completedTaskReferenceId) {
				matched = nextTasks.find(
					(task) =>
						!task.completed &&
						task.taskType === input.completedTaskType &&
						task.referenceId === undefined,
				);
			}

			// Fallback: check if an already-completed task with exact referenceId exists (idempotency)
			if (!matched && input.completedTaskReferenceId) {
				matched = nextTasks.find(
					(task) =>
						task.taskType === input.completedTaskType &&
						task.referenceId === input.completedTaskReferenceId,
				);
			}

			if (matched) {
				if (
					input.blockDeferredTasks &&
					matched.availableInCurrentPhase === false
				) {
					throw new AppError(
						409,
						"ACTIVITY_MODULE_NOT_AVAILABLE",
						matched.availabilityNote ??
							"This activity belongs to a future Pathvani module and cannot be completed manually.",
					);
				}
				if (
					input.blockDeferredTasks &&
					matched.taskType !== "diagnostic_review"
				) {
					throw new AppError(
						409,
						"ACTIVITY_REQUIRES_OWNING_MODULE",
						"Complete this activity inside its owning Pathvani module (Career Quest or Mock Interviews) so it is verified server-side.",
					);
				}
				matched.completed = true;
				matched.status = "completed";
				matched.completedAt = occurredAt.toISOString();
				if (input.completedTaskReferenceId && !matched.referenceId) {
					matched.referenceId = input.completedTaskReferenceId;
				}
				completedTask = matched;
			} else {
				if (
					input.blockDeferredTasks &&
					input.completedTaskType !== "diagnostic_review"
				) {
					throw new AppError(
						409,
						"ACTIVITY_MODULE_NOT_AVAILABLE",
						"This activity type launches in an upcoming Pathvani milestone and cannot be manually completed.",
					);
				}
				const addedTask: PlannedTaskItem = {
					id: crypto.randomUUID(),
					taskType: input.completedTaskType,
					title:
						input.completedTaskTitle ??
						DEFAULT_TASK_TITLES[input.completedTaskType],
					...(input.completedTaskReferenceId
						? { referenceId: input.completedTaskReferenceId }
						: {}),
					completed: true,
					status: "completed",
					completedAt: occurredAt.toISOString(),
				};
				nextTasks.push(addedTask);
				completedTask = addedTask;
			}
		}

		const validatedTasks = plannedTasksJsonSchema.parse(nextTasks);

		const qualification = evaluateActiveDayQualification({
			alreadyActive: existingDay.isActiveDay,
			focusedMinutes: nextFocusedMinutes,
			plannedTasks: validatedTasks,
			activeDayMinMinutes,
		});

		const updatedDayRows = await tx
			.update(sprintDays)
			.set({
				focusedMinutes: nextFocusedMinutes,
				plannedTasks: validatedTasks,
				isActiveDay: qualification.isActiveDay,
				scoreConfigId: existingDay.scoreConfigId ?? scoringWeightsConfig.id,
			})
			.where(eq(sprintDays.id, existingDay.id))
			.returning();

		const updatedDay = updatedDayRows[0] ?? existingDay;

		// Append-only active_day Score Ledger recording (idempotent per Sprint day / Asia/Dhaka date)
		let activeDayLedgerEntryId: string | null = null;
		if (qualification.isActiveDay) {
			const dayStartUtc = new Date(`${calendarDate}T00:00:00+06:00`);
			const dayEndUtc = new Date(`${calendarDate}T23:59:59.999+06:00`);

			const existingLedgerRows = await tx
				.select({ id: scoreLedger.id })
				.from(scoreLedger)
				.where(
					and(
						eq(scoreLedger.enrollmentId, enrollment.id),
						eq(scoreLedger.eventType, "active_day"),
						or(
							eq(scoreLedger.sprintDayId, updatedDay.id),
							and(
								gte(scoreLedger.createdAt, dayStartUtc),
								lte(scoreLedger.createdAt, dayEndUtc),
							),
						),
					),
				)
				.limit(1);

			if (existingLedgerRows[0]) {
				activeDayLedgerEntryId = existingLedgerRows[0].id;
			} else {
				const completedCount = validatedTasks.filter((t) => t.completed).length;
				const ledgerEntry = await appendLedgerEntry(
					{
						enrollmentId: enrollment.id,
						userId: enrollment.userId,
						careerTrackId: enrollment.careerTrackId,
						configId: scoringWeightsConfig.id,
						eventType: "active_day",
						sprintDayId: updatedDay.id,
						normalizedScore: 100,
						pointsDelta: 0,
						evidence: {
							summary:
								input.summary ??
								`Qualified active preparation day on ${calendarDate} (${qualification.qualificationReason}).`,
							calculationInputs: {
								calendarDate,
								source: input.source,
								focusedMinutes: nextFocusedMinutes,
								activeDayMinMinutes,
								completedTasksCount: completedCount,
								qualifiedBy: qualification.qualificationReason,
								...(completedTask
									? {
											completedTaskId: completedTask.id,
											completedTaskType: completedTask.taskType,
											completedTaskReferenceId:
												completedTask.referenceId ?? null,
										}
									: {}),
							},
						},
					},
					tx,
				);
				activeDayLedgerEntryId = ledgerEntry.id;
			}
		}

		// Recompute and persist Streak (currentStreak, longestStreak)
		const streak = await syncEnrollmentStreak(
			enrollment,
			activeDayMinMinutes,
			occurredAt,
			tx,
		);

		// Recalculate Consistency, Readiness Score, Eligibility Gates & Achievements
		const scoringRecalculation = input.skipScoreRecalculation
			? null
			: await recalculateEnrollmentScoring(enrollment.id, {
					asOfDate: occurredAt,
					dbOrTx: tx,
				});

		return {
			enrollmentId: enrollment.id,
			calendarDate,
			sprintDay: updatedDay,
			activeDayMinMinutes,
			addedFocusedMinutes,
			completedTask,
			isActiveDay: qualification.isActiveDay,
			newlyQualifiedActiveDay: qualification.newlyQualifiedActiveDay,
			qualificationReason: qualification.qualificationReason,
			activeDayLedgerEntryId,
			streak,
			scoringRecalculation,
		};
	};

	if (dbOrTx) {
		return execute(dbOrTx);
	}

	const db = getDb();
	return db.transaction(async (tx) => execute(tx));
}

/**
 * Internal verified-module completion hook (WORKFLOW.md §22.4).
 * Future Career Quest, Chapter Checkpoint, Daily Quest, and Mock Interview services
 * invoke this inside their own DB transaction to synchronize Sprint progress without
 * tripping the direct-client deferred-module guard.
 */
export async function recordCompletedActivityInternal(
	tx: DbOrTx,
	payload: InternalCompletedActivityPayload,
): Promise<RecordPreparationActivityResult> {
	const sourceMap: Readonly<
		Record<PlannedTaskType, RecordPreparationActivityInput["source"]>
	> = {
		quest_mission: "quest_mission",
		independent_challenge: "quest_mission",
		chapter_checkpoint: "chapter_checkpoint",
		daily_quest: "daily_quest",
		targeted_review: "targeted_review",
		peer_interview: "peer_interview",
		peer_interviewer: "peer_interview",
		mentor_interview: "mentor_interview",
		diagnostic_review: "sprint_task",
	};

	return recordPreparationActivity(
		{
			enrollmentId: payload.enrollmentId,
			occurredAt: payload.completedAt ?? new Date(),
			calendarDate: payload.calendarDateDhaka,
			focusedMinutesDelta: payload.minutesSpent ?? 0,
			completedTaskId: payload.taskId,
			completedTaskType: payload.taskType,
			completedTaskReferenceId: payload.sourceEntityId,
			completedTaskTitle: payload.taskTitle,
			source: sourceMap[payload.taskType],
			summary: payload.summary,
			skipScoreRecalculation: payload.skipScoreRecalculation,
			blockDeferredTasks: false,
		},
		tx,
	);
}

export const sprintActivityService = {
	computeEnrollmentStreak,
	syncEnrollmentStreak,
	getEnrollmentStreakSummary,
	recordPreparationActivity,
	recordCompletedActivityInternal,
};
