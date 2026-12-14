import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type Enrollment,
	enrollments,
	type IntakeProfileJson,
	intakeProfileJsonSchema,
} from "../../db/schema/enrollment.js";
import { type SprintDay, sprintDays } from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import {
	addCalendarDays,
	diffCalendarDays,
	roundTo2,
	toDhakaDateString,
} from "../scoring/scoring.types.js";
import {
	computeSprintWeekNumber,
	type DhakaWeekBounds,
	getDayNameFromIsoWeekday,
	getDhakaWeekBoundsForDate,
	getDhakaWeekBoundsForWeekNumber,
	getIsoDayOfWeek,
	type RecordPreparationActivityResult,
	type SprintDayView,
	type SprintPersonalizationSummary,
	type SprintRangeResponse,
	type SprintWeekResponse,
	type SprintWeekSummaryMetrics,
	type UpdateSprintScheduleResult,
} from "./sprint.types.js";
import type {
	GenerateSprintBody,
	GetSprintDaysQuery,
	LogPreparationActivityBody,
	UpdateSprintScheduleBody,
} from "./sprint.validation.js";
import {
	getEnrollmentStreakSummary,
	recordPreparationActivity,
} from "./sprint-activity.service.js";
import {
	buildPauseQuotaSummary,
	cancelSelfDeclaredPause,
	declareSelfPause,
	formatSprintDayView,
	getEnrollmentPauseSummary,
	listAdminExtendedPauseRequests,
	listEnrollmentExtendedPauseRequests,
	reviewExtendedPauseRequest,
	submitExtendedPauseRequest,
} from "./sprint-pause.service.js";
import {
	buildWeeklySprintPlan,
	loadSprintPlanningContext,
} from "./sprint-planner.service.js";

function buildUnpersistedDayPlaceholder(
	calendarDate: string,
	sprintWeekNumber: number,
): SprintDayView {
	const isoDow = getIsoDayOfWeek(calendarDate);
	return {
		id: null,
		calendarDate,
		dayOfWeek: isoDow,
		dayName: getDayNameFromIsoWeekday(isoDow),
		sprintWeekNumber,
		dayType: "rest",
		pauseStatus: "none",
		pauseReviewRequestId: null,
		excludedFromConsistency: true,
		suspendsFreshnessDecay: false,
		plannedTasks: [],
		completedTasksCount: 0,
		totalTasksCount: 0,
		focusedMinutes: 0,
		isActiveDay: false,
		scoreConfigId: null,
		dailyScoreSnapshot: null,
		persisted: false,
	};
}

function computeSprintMetrics(
	days: readonly SprintDayView[],
): SprintWeekSummaryMetrics {
	let plannedDaysCount = 0;
	let restDaysCount = 0;
	let pausedDaysCount = 0;
	let pendingPauseDaysCount = 0;
	let activeDaysCount = 0;
	let totalFocusedMinutes = 0;
	let totalTasksCount = 0;
	let completedTasksCount = 0;

	for (const day of days) {
		if (day.persisted) {
			if (day.dayType === "planned") {
				plannedDaysCount += 1;
			} else if (day.dayType === "rest") {
				restDaysCount += 1;
			} else if (
				day.dayType === "extended_pause" &&
				day.pauseStatus === "pending_approval"
			) {
				pendingPauseDaysCount += 1;
			} else if (day.excludedFromConsistency) {
				pausedDaysCount += 1;
			} else {
				plannedDaysCount += 1;
			}
		}

		if (day.isActiveDay) {
			activeDaysCount += 1;
		}
		totalFocusedMinutes += day.focusedMinutes;
		totalTasksCount += day.totalTasksCount;
		completedTasksCount += day.completedTasksCount;
	}

	const taskCompletionRatePercent =
		totalTasksCount > 0
			? roundTo2((completedTasksCount / totalTasksCount) * 100)
			: 0;

	return {
		totalDays: days.length,
		plannedDaysCount,
		restDaysCount,
		pausedDaysCount,
		pendingPauseDaysCount,
		activeDaysCount,
		totalFocusedMinutes,
		totalTasksCount,
		completedTasksCount,
		taskCompletionRatePercent,
	};
}

function isSprintDayLockedForRegeneration(day: SprintDay): boolean {
	if (day.isActiveDay || day.focusedMinutes > 0) {
		return true;
	}
	if ((day.plannedTasks ?? []).some((task) => task.completed)) {
		return true;
	}
	if (
		day.pauseStatus === "self_declared" ||
		day.pauseStatus === "pending_approval" ||
		day.pauseStatus === "approved"
	) {
		return true;
	}
	return false;
}

async function assembleSprintWeekResponse(params: {
	enrollment: Enrollment;
	weekBounds: DhakaWeekBounds;
	asOfDate: Date;
	personalization?: SprintPersonalizationSummary;
	generationMeta?: SprintWeekResponse["generationMeta"];
}): Promise<SprintWeekResponse> {
	const { enrollment, weekBounds, asOfDate, personalization, generationMeta } =
		params;
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);

	const [allSprintDays, scoringWeightsConfig] = await Promise.all([
		db
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate)),
		getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
	]);

	const activeDayMinMinutes = scoringWeightsConfig.payload.activeDayMinMinutes;

	const [streak, pauseQuotas] = await Promise.all([
		getEnrollmentStreakSummary(
			enrollment,
			allSprintDays,
			activeDayMinMinutes,
			asOfDate,
		),
		buildPauseQuotaSummary(enrollment, allSprintDays, asOfDate),
	]);

	const dayByDate = new Map<string, SprintDay>(
		allSprintDays.map((day) => [day.calendarDate, day]),
	);

	const weekDays: SprintDayView[] = weekBounds.calendarDates.map((dateStr) => {
		const persisted = dayByDate.get(dateStr);
		if (persisted) {
			return formatSprintDayView(persisted);
		}
		return buildUnpersistedDayPlaceholder(
			dateStr,
			computeSprintWeekNumber(enrollment, dateStr),
		);
	});

	const metrics = computeSprintMetrics(weekDays);
	const isCurrentWeek =
		todayDhaka >= weekBounds.weekStartDate &&
		todayDhaka <= weekBounds.weekEndDate;

	return {
		enrollmentId: enrollment.id,
		userId: enrollment.userId,
		careerTrackId: enrollment.careerTrackId,
		timezone: "Asia/Dhaka",
		week: {
			sprintWeekNumber: weekBounds.sprintWeekNumber,
			weekStartDate: weekBounds.weekStartDate,
			weekEndDate: weekBounds.weekEndDate,
			isCurrentWeek,
		},
		schedulePreferences: {
			weeklyStudyDays: enrollment.intakeProfile?.weeklyStudyDays ?? 5,
			preferredPace: enrollment.intakeProfile?.preferredPace ?? "standard",
			targetRole: enrollment.intakeProfile?.targetRole ?? null,
			goals: enrollment.intakeProfile?.goals ?? null,
		},
		accessState: {
			accessTier: enrollment.accessTier,
			status: enrollment.status,
			hasActivePaidPass: hasActivePaidPass(enrollment, asOfDate),
			passStartedAt: enrollment.passStartedAt,
			passExpiresAt: enrollment.passExpiresAt,
			mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
		},
		streak,
		activeDayMinMinutes,
		metrics,
		days: weekDays,
		pauseQuotas,
		...(personalization ? { personalization } : {}),
		...(generationMeta ? { generationMeta } : {}),
	};
}

/**
 * Generates (or regenerates unlocked upcoming days for) a personalized weekly Sprint
 * in Asia/Dhaka calendar dates (Doc Feature 3). Gated behind an active 3-Month Pass.
 */
export async function generateWeeklySprint(
	enrollment: Enrollment,
	input: GenerateSprintBody,
	asOfDate: Date = new Date(),
): Promise<SprintWeekResponse> {
	if (!hasActivePaidPass(enrollment, asOfDate)) {
		throw new AppError(
			403,
			"PAID_PASS_REQUIRED",
			"An active 3-Month Pass is required to generate a personalized weekly Sprint.",
		);
	}

	const todayDhaka = toDhakaDateString(asOfDate);
	const passExpiryDate = enrollment.passExpiresAt
		? toDhakaDateString(enrollment.passExpiresAt)
		: null;

	const weekBounds =
		input.weekNumber !== undefined
			? getDhakaWeekBoundsForWeekNumber(enrollment, input.weekNumber)
			: input.weekStartDate !== undefined
				? getDhakaWeekBoundsForDate(enrollment, input.weekStartDate)
				: getDhakaWeekBoundsForDate(enrollment, todayDhaka);

	if (weekBounds.weekEndDate < todayDhaka) {
		throw new AppError(
			422,
			"SPRINT_WEEK_IN_PAST",
			`Sprint week ${weekBounds.weekStartDate} to ${weekBounds.weekEndDate} has already ended and cannot be generated retroactively.`,
		);
	}

	if (passExpiryDate && weekBounds.weekStartDate > passExpiryDate) {
		throw new AppError(
			403,
			"PASS_EXPIRES_BEFORE_SPRINT_WEEK",
			`Cannot generate a Sprint week starting on ${weekBounds.weekStartDate} because your 3-Month Pass expires on ${passExpiryDate}.`,
		);
	}

	const db = getDb();
	const [existingWeekDays, planningContext] = await Promise.all([
		db
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, enrollment.id),
					inArray(sprintDays.calendarDate, weekBounds.calendarDates),
				),
			)
			.orderBy(asc(sprintDays.calendarDate)),
		loadSprintPlanningContext(enrollment, weekBounds, asOfDate),
	]);

	const existingByDate = new Map<string, SprintDay>(
		existingWeekDays.map((day) => [day.calendarDate, day]),
	);

	// Identify dates that must not be mutated (past dates, post-expiry dates, active/paused days)
	const lockedDates = new Set<string>();
	for (const dateStr of weekBounds.calendarDates) {
		if (dateStr < todayDhaka) {
			lockedDates.add(dateStr);
			continue;
		}
		if (passExpiryDate && dateStr > passExpiryDate) {
			lockedDates.add(dateStr);
			continue;
		}
		const existing = existingByDate.get(dateStr);
		if (existing) {
			if (!input.regenerate || isSprintDayLockedForRegeneration(existing)) {
				lockedDates.add(dateStr);
			}
		}
	}

	const planDraft = buildWeeklySprintPlan({
		enrollment,
		weekBounds,
		context: planningContext,
		preferredStudyDays: input.preferredStudyDays,
		lockedDates,
	});

	let createdDaysCount = 0;
	let updatedDaysCount = 0;
	let preservedDaysCount = 0;
	let skippedPastDaysCount = 0;
	let skippedPostExpiryDaysCount = 0;

	await db.transaction(async (tx) => {
		const lockedEnrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.for("update")
			.limit(1);

		const lockedEnrollment = lockedEnrollmentRows[0];
		if (!lockedEnrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (!hasActivePaidPass(lockedEnrollment, asOfDate)) {
			throw new AppError(
				403,
				"PASS_EXPIRED",
				"Your 3-Month Pass has expired. Purchase a new pass to resume paid preparation.",
			);
		}

		const txExistingRows = await tx
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, lockedEnrollment.id),
					inArray(sprintDays.calendarDate, weekBounds.calendarDates),
				),
			);

		const txExistingByDate = new Map<string, SprintDay>(
			txExistingRows.map((day) => [day.calendarDate, day]),
		);

		for (const draftDay of planDraft.days) {
			const { calendarDate } = draftDay;
			const existing = txExistingByDate.get(calendarDate);

			if (calendarDate < todayDhaka) {
				if (existing) {
					preservedDaysCount += 1;
				} else {
					skippedPastDaysCount += 1;
				}
				continue;
			}

			if (passExpiryDate && calendarDate > passExpiryDate) {
				if (existing) {
					preservedDaysCount += 1;
				} else {
					skippedPostExpiryDaysCount += 1;
				}
				continue;
			}

			const sprintWeekNumber = computeSprintWeekNumber(
				lockedEnrollment,
				calendarDate,
			);

			if (existing) {
				if (!input.regenerate || isSprintDayLockedForRegeneration(existing)) {
					preservedDaysCount += 1;
					continue;
				}

				await tx
					.update(sprintDays)
					.set({
						sprintWeekNumber,
						dayType: draftDay.dayType,
						pauseStatus: "none",
						pauseReviewRequestId: null,
						plannedTasks: draftDay.plannedTasks,
						scoreConfigId: planDraft.scoringWeightsConfigId,
					})
					.where(eq(sprintDays.id, existing.id));
				updatedDaysCount += 1;
			} else {
				await tx.insert(sprintDays).values({
					enrollmentId: lockedEnrollment.id,
					userId: lockedEnrollment.userId,
					calendarDate,
					sprintWeekNumber,
					dayType: draftDay.dayType,
					pauseStatus: "none",
					pauseReviewRequestId: null,
					plannedTasks: draftDay.plannedTasks,
					focusedMinutes: 0,
					isActiveDay: false,
					scoreConfigId: planDraft.scoringWeightsConfigId,
				});
				createdDaysCount += 1;
			}
		}

		if (createdDaysCount > 0 || updatedDaysCount > 0) {
			await recalculateEnrollmentScoring(lockedEnrollment.id, {
				asOfDate,
				dbOrTx: tx,
			});
		}
	});

	return assembleSprintWeekResponse({
		enrollment,
		weekBounds,
		asOfDate,
		personalization: planDraft.personalization,
		generationMeta: {
			createdDaysCount,
			updatedDaysCount,
			preservedDaysCount,
			skippedPastDaysCount,
			skippedPostExpiryDaysCount,
			regenerated: input.regenerate,
		},
	});
}

/**
 * Retrieves the learner's current Asia/Dhaka week Sprint.
 */
export async function getCurrentWeekSprint(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<SprintWeekResponse> {
	const todayDhaka = toDhakaDateString(asOfDate);
	const weekBounds = getDhakaWeekBoundsForDate(enrollment, todayDhaka);
	return assembleSprintWeekResponse({ enrollment, weekBounds, asOfDate });
}

/**
 * Retrieves a specific Sprint week by 1-based `weekNumber`.
 */
export async function getSprintWeekByNumber(
	enrollment: Enrollment,
	weekNumber: number,
	asOfDate: Date = new Date(),
): Promise<SprintWeekResponse> {
	const weekBounds = getDhakaWeekBoundsForWeekNumber(enrollment, weekNumber);
	return assembleSprintWeekResponse({ enrollment, weekBounds, asOfDate });
}

/**
 * Retrieves Sprint days by flexible query:
 * - `weekNumber` -> full 7-day Monday–Sunday SprintWeekResponse
 * - `weekStartDate` -> full 7-day Monday–Sunday SprintWeekResponse
 * - `startDate` & `endDate` -> SprintRangeResponse
 * - empty -> current week SprintWeekResponse
 */
export async function getSprintDaysByQuery(
	enrollment: Enrollment,
	query: GetSprintDaysQuery,
	asOfDate: Date = new Date(),
): Promise<SprintWeekResponse | SprintRangeResponse> {
	if (query.weekNumber !== undefined) {
		return getSprintWeekByNumber(enrollment, query.weekNumber, asOfDate);
	}

	if (query.weekStartDate !== undefined) {
		const weekBounds = getDhakaWeekBoundsForDate(
			enrollment,
			query.weekStartDate,
		);
		return assembleSprintWeekResponse({ enrollment, weekBounds, asOfDate });
	}

	if (query.startDate && query.endDate) {
		const db = getDb();
		const [rangeDays, allSprintDays, scoringWeightsConfig] = await Promise.all([
			db
				.select()
				.from(sprintDays)
				.where(
					and(
						eq(sprintDays.enrollmentId, enrollment.id),
						gte(sprintDays.calendarDate, query.startDate),
						lte(sprintDays.calendarDate, query.endDate),
					),
				)
				.orderBy(asc(sprintDays.calendarDate)),
			db
				.select()
				.from(sprintDays)
				.where(eq(sprintDays.enrollmentId, enrollment.id))
				.orderBy(asc(sprintDays.calendarDate)),
			getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
		]);

		const activeDayMinMinutes =
			scoringWeightsConfig.payload.activeDayMinMinutes;
		const streak = await getEnrollmentStreakSummary(
			enrollment,
			allSprintDays,
			activeDayMinMinutes,
			asOfDate,
		);

		const dayViews = rangeDays.map(formatSprintDayView);
		const metrics = computeSprintMetrics(dayViews);
		const totalCalendarDays =
			diffCalendarDays(query.startDate, query.endDate) + 1;

		return {
			enrollmentId: enrollment.id,
			userId: enrollment.userId,
			careerTrackId: enrollment.careerTrackId,
			timezone: "Asia/Dhaka",
			range: {
				startDate: query.startDate,
				endDate: query.endDate,
				totalCalendarDays,
			},
			streak,
			activeDayMinMinutes,
			metrics,
			days: dayViews,
		};
	}

	return getCurrentWeekSprint(enrollment, asOfDate);
}

/**
 * Updates learner's preparation pace & weekly study schedule (`intake_profile`)
 * and optionally re-balances upcoming unstarted Sprint days without ever bypassing
 * mandatory Chapter Checkpoint or eligibility assessment requirements (Doc Feature 3).
 */
export async function updateSprintSchedule(
	enrollment: Enrollment,
	input: UpdateSprintScheduleBody,
	asOfDate: Date = new Date(),
): Promise<UpdateSprintScheduleResult> {
	if (!hasActivePaidPass(enrollment, asOfDate)) {
		throw new AppError(
			403,
			"PAID_PASS_REQUIRED",
			"An active 3-Month Pass is required to adjust your Sprint schedule.",
		);
	}

	const db = getDb();
	const existingProfile = enrollment.intakeProfile ?? {};
	const mergedRaw: Record<string, unknown> = { ...existingProfile };

	if (input.weeklyStudyDays !== undefined) {
		mergedRaw.weeklyStudyDays = input.weeklyStudyDays;
	} else if (input.preferredStudyDays !== undefined) {
		mergedRaw.weeklyStudyDays = input.preferredStudyDays.length;
	}

	if (input.preferredPace !== undefined) {
		mergedRaw.preferredPace = input.preferredPace;
	}

	if (input.goals !== undefined) {
		if (input.goals === null) {
			delete mergedRaw.goals;
		} else {
			mergedRaw.goals = input.goals;
		}
	}

	const nextProfile: IntakeProfileJson =
		intakeProfileJsonSchema.parse(mergedRaw);

	const updatedRows = await db
		.update(enrollments)
		.set({ intakeProfile: nextProfile })
		.where(eq(enrollments.id, enrollment.id))
		.returning();

	const updatedEnrollment = updatedRows[0];
	if (!updatedEnrollment) {
		throw new AppError(
			500,
			"ENROLLMENT_UPDATE_FAILED",
			"Failed to update Sprint schedule preferences.",
		);
	}

	const todayDhaka = toDhakaDateString(asOfDate);
	const passExpiryDate = updatedEnrollment.passExpiresAt
		? toDhakaDateString(updatedEnrollment.passExpiresAt)
		: null;
	const currentWeekBounds = getDhakaWeekBoundsForDate(
		updatedEnrollment,
		todayDhaka,
	);

	let currentWeekUpdated = false;
	let currentWeekSprint: SprintWeekResponse;

	if (input.applyToCurrentWeek) {
		const existingCurrentRows = await db
			.select({ id: sprintDays.id })
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, updatedEnrollment.id),
					inArray(sprintDays.calendarDate, currentWeekBounds.calendarDates),
				),
			)
			.limit(1);

		if (
			existingCurrentRows.length > 0 &&
			(!passExpiryDate || currentWeekBounds.weekStartDate <= passExpiryDate)
		) {
			currentWeekSprint = await generateWeeklySprint(
				updatedEnrollment,
				{
					weekStartDate: currentWeekBounds.weekStartDate,
					preferredStudyDays: input.preferredStudyDays,
					regenerate: true,
				},
				asOfDate,
			);
			currentWeekUpdated =
				(currentWeekSprint.generationMeta?.createdDaysCount ?? 0) +
					(currentWeekSprint.generationMeta?.updatedDaysCount ?? 0) >
				0;
		} else {
			currentWeekSprint = await getCurrentWeekSprint(
				updatedEnrollment,
				asOfDate,
			);
		}
	} else {
		currentWeekSprint = await getCurrentWeekSprint(updatedEnrollment, asOfDate);
	}

	let nextWeekUpdated = false;
	if (input.applyToNextWeek) {
		const nextWeekStart = addCalendarDays(currentWeekBounds.weekStartDate, 7);
		if (!passExpiryDate || nextWeekStart <= passExpiryDate) {
			const nextWeekResult = await generateWeeklySprint(
				updatedEnrollment,
				{
					weekStartDate: nextWeekStart,
					preferredStudyDays: input.preferredStudyDays,
					regenerate: true,
				},
				asOfDate,
			);
			nextWeekUpdated =
				(nextWeekResult.generationMeta?.createdDaysCount ?? 0) +
					(nextWeekResult.generationMeta?.updatedDaysCount ?? 0) >
				0;
		}
	}

	return {
		enrollmentId: updatedEnrollment.id,
		intakeProfile: nextProfile,
		mandatoryAssessmentsPreserved: true,
		currentWeekUpdated,
		nextWeekUpdated,
		currentWeekSprint,
	};
}

/**
 * Learner HTTP entry point for logging focused study time or planned-task completion
 * on today's Asia/Dhaka Sprint day. Delegates to the reusable `recordPreparationActivity` hook.
 */
export async function logLearnerPreparationActivity(
	enrollment: Enrollment,
	learnerUserId: string,
	input: LogPreparationActivityBody,
	asOfDate: Date = new Date(),
): Promise<RecordPreparationActivityResult> {
	if (!hasActivePaidPass(enrollment, asOfDate)) {
		throw new AppError(
			403,
			"PAID_PASS_REQUIRED",
			"An active 3-Month Pass is required to record paid Sprint preparation activity.",
		);
	}

	const todayDhaka = toDhakaDateString(asOfDate);
	const targetDate = input.calendarDate ?? todayDhaka;
	if (targetDate !== todayDhaka) {
		throw new AppError(
			422,
			"INVALID_ACTIVITY_DATE",
			`Preparation activity can only be recorded for today's Asia/Dhaka date (${todayDhaka}).`,
		);
	}

	return recordPreparationActivity({
		enrollmentId: enrollment.id,
		userId: learnerUserId,
		occurredAt: asOfDate,
		calendarDate: targetDate,
		focusedMinutesDelta: input.focusedMinutesDelta,
		completedTaskId: input.completedTaskId,
		completedTaskType: input.completedTaskType,
		completedTaskReferenceId: input.completedTaskReferenceId,
		completedTaskTitle: input.completedTaskTitle,
		source:
			input.completedTaskId || input.completedTaskType
				? "sprint_task"
				: "self_study",
		summary: input.summary,
	});
}

export const sprintService = {
	generateWeeklySprint,
	getCurrentWeekSprint,
	getSprintWeekByNumber,
	getSprintDaysByQuery,
	updateSprintSchedule,
	logLearnerPreparationActivity,
	recordPreparationActivity,
	getEnrollmentPauseSummary,
	declareSelfPause,
	cancelSelfDeclaredPause,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauseRequests,
	listAdminExtendedPauseRequests,
	reviewExtendedPauseRequest,
};
