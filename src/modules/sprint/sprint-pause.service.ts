import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	lte,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import {
	type ReviewRequest,
	reviewRequests,
} from "../../db/schema/governance.js";
import {
	type SprintDay,
	type SprintPause,
	sprintDays,
	sprintPauses,
} from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	enumerateDhakaDateKeys,
	getIsoWeekdayOfDateKey,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	getActiveConfiguration,
	type TypedConfiguration,
} from "../configuration/configuration.service.js";
import { isSprintDayExcludedFromPlanned } from "../scoring/consistency.service.js";
import { isFreshnessPauseDay } from "../scoring/mastery.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import {
	addCalendarDays,
	roundTo2,
	toDhakaDateString,
} from "../scoring/scoring.types.js";
import {
	type CancelSelfPauseResult,
	computeSprintWeekNumber,
	type DeclareSelfPauseResult,
	type ExtendedPauseCategory,
	type ExtendedPauseRequestPayload,
	type ExtendedPauseRequestView,
	enumerateCalendarDates,
	getDayNameFromIsoWeekday,
	getDhakaWeekBoundsForDate,
	getIsoDayOfWeek,
	getMondayOfWeek,
	type PauseQuotaSummary,
	type ResumePreparationResult,
	type ReviewExtendedPauseResult,
	type SelfDeclaredPauseDayType,
	type SprintDayView,
	type SubmitExtendedPauseResult,
} from "./sprint.types.js";
import type {
	DeclareSelfPauseBody,
	ListAdminExtendedPausesQuery,
	ListEnrollmentExtendedPausesQuery,
	RequestExtendedPauseBody,
	ResumePauseBody,
	ReviewExtendedPauseBody,
} from "./sprint.validation.js";
import { syncEnrollmentStreak } from "./sprint-activity.service.js";
import { normalizeSprintPreferencesFromEnrollment } from "./sprint-preferences.helper.js";
import { rebalanceRemainingWeekDays } from "./sprint-scheduler.helper.js";
import {
	buildPauseOverviewDto,
	formatSprintPauseRecordDto,
} from "./sprint-week-assembler.helper.js";

const EXTENDED_PAUSE_POLICY_NOTICE =
	"Your extended pause request is pending Platform Admin review. Once approved, approved pause days suspend Skill Freshness decay and are excluded from Consistency calculations. Approved pauses never extend the 3-Month Pass expiry date; subscription extensions are handled separately.";

export function formatSprintDayView(day: SprintDay): SprintDayView {
	return formatSprintDayViewForDate(day, toDhakaDateString(new Date()));
}

export function formatSprintDayViewForDate(
	day: SprintDay,
	todayDhaka: string,
): SprintDayView {
	const isoDow = getIsoDayOfWeek(day.calendarDate);
	const tasks = day.plannedTasks ?? [];
	const completedTasksCount = tasks.filter((t) => t.completed).length;
	const plannedMinutes = tasks.reduce(
		(sum, t) => sum + (t.estimatedMinutes ?? 15),
		0,
	);
	const isPendingPause =
		day.dayType === "extended_pause" && day.pauseStatus === "pending_approval";
	const isPaused =
		day.dayType === "exam_pause" ||
		day.dayType === "holiday_pause" ||
		(day.dayType === "extended_pause" && day.pauseStatus === "approved");

	const dayVisualState = isPendingPause
		? "pending_pause"
		: isPaused
			? "paused"
			: day.dayType === "rest"
				? "rest"
				: tasks.length > 0 && completedTasksCount >= tasks.length
					? "completed"
					: day.calendarDate === todayDhaka
						? "today"
						: day.calendarDate < todayDhaka
							? completedTasksCount > 0 || day.isActiveDay
								? "partial"
								: tasks.length > 0
									? "missed"
									: "past_unenrolled"
							: "upcoming";

	const daySummary =
		day.daySummary && day.daySummary.trim().length > 0
			? day.daySummary
			: isPaused
				? day.dayType === "exam_pause"
					? "Examination pause"
					: day.dayType === "holiday_pause"
						? "Holiday pause"
						: "Approved extended pause"
				: day.dayType === "rest"
					? "Rest day"
					: (tasks[0]?.skillName ?? tasks[0]?.title ?? "Scheduled preparation");

	return {
		id: day.id,
		calendarDate: day.calendarDate,
		dayOfWeek: isoDow,
		dayName: getDayNameFromIsoWeekday(isoDow),
		sprintWeekNumber: day.sprintWeekNumber,
		dayType: day.dayType,
		pauseStatus: day.pauseStatus,
		pauseReviewRequestId: day.pauseReviewRequestId,
		pauseRecordId: day.pauseRecordId ?? null,
		excludedFromConsistency: isSprintDayExcludedFromPlanned(day),
		suspendsFreshnessDecay: isFreshnessPauseDay(day),
		plannedTasks: tasks,
		completedTasksCount,
		totalTasksCount: tasks.length,
		plannedMinutes,
		plannedBudgetMinutes:
			day.plannedBudgetMinutes > 0 ? day.plannedBudgetMinutes : plannedMinutes,
		focusedMinutes: day.focusedMinutes,
		isActiveDay: day.isActiveDay,
		scoreConfigId: day.scoreConfigId,
		dailyScoreSnapshot: day.dailyScoreSnapshot ?? null,
		persisted: true,
		daySummary,
		dayVisualState,
		hasConfirmedAppointment: tasks.some((t) => Boolean(t.appointment)),
		resumedEarly: day.resumedEarly,
		note: day.note ?? null,
	};
}

function parseExtendedPausePayload(
	review: ReviewRequest,
): ExtendedPauseRequestPayload {
	const raw = review.payload ?? {};
	const startDate = typeof raw.startDate === "string" ? raw.startDate : "";
	const endDate = typeof raw.endDate === "string" ? raw.endDate : startDate;
	const calendarDates = Array.isArray(raw.calendarDates)
		? raw.calendarDates.filter((d): d is string => typeof d === "string")
		: startDate && endDate
			? enumerateCalendarDates(startDate, endDate)
			: [];
	const validCategories: readonly ExtendedPauseCategory[] = [
		"medical",
		"exam",
		"holiday",
		"family_emergency",
		"travel",
		"other",
	];
	const pauseCategory =
		typeof raw.pauseCategory === "string" &&
		validCategories.includes(raw.pauseCategory as ExtendedPauseCategory)
			? (raw.pauseCategory as ExtendedPauseCategory)
			: "other";

	return {
		enrollmentId:
			typeof raw.enrollmentId === "string" ? raw.enrollmentId : review.targetId,
		careerTrackId:
			typeof raw.careerTrackId === "string" ? raw.careerTrackId : "",
		startDate,
		endDate,
		requestedDays:
			typeof raw.requestedDays === "number"
				? raw.requestedDays
				: calendarDates.length,
		calendarDates,
		pauseCategory,
		passExpiresAt:
			typeof raw.passExpiresAt === "string" ? raw.passExpiresAt : null,
		doesNotExtendPassExpiry: true,
		priorDayStates: Array.isArray(raw.priorDayStates)
			? (raw.priorDayStates as ExtendedPauseRequestPayload["priorDayStates"])
			: undefined,
	};
}

function formatExtendedPauseRequestView(
	review: ReviewRequest,
	extras?: {
		learner?: ExtendedPauseRequestView["learner"];
		enrollment?: ExtendedPauseRequestView["enrollment"];
	},
): ExtendedPauseRequestView {
	const payload = parseExtendedPausePayload(review);
	const view: ExtendedPauseRequestView = {
		id: review.id,
		requestType: review.requestType,
		status: review.status,
		enrollmentId: payload.enrollmentId,
		submittedByUserId: review.submittedByUserId,
		reason: review.reason,
		pauseCategory: payload.pauseCategory,
		startDate: payload.startDate,
		endDate: payload.endDate,
		requestedDays: payload.requestedDays,
		calendarDates: payload.calendarDates,
		doesNotExtendPassExpiry: true,
		assignedAdminId: review.assignedAdminId,
		resolutionNote: review.resolutionNote,
		resolvedAt: review.resolvedAt,
		createdAt: review.createdAt,
		updatedAt: review.updatedAt,
	};

	if (extras?.learner !== undefined) {
		view.learner = extras.learner;
	}
	if (extras?.enrollment !== undefined) {
		view.enrollment = extras.enrollment;
	}

	return view;
}

function computeMaxContiguousRunTouchingDates(
	allPauseDates: ReadonlySet<string>,
	requestedDates: readonly string[],
): number {
	let maxRun = 0;
	for (const seed of requestedDates) {
		if (!allPauseDates.has(seed)) {
			continue;
		}
		let start = seed;
		while (allPauseDates.has(addCalendarDays(start, -1))) {
			start = addCalendarDays(start, -1);
		}
		let end = seed;
		while (allPauseDates.has(addCalendarDays(end, 1))) {
			end = addCalendarDays(end, 1);
		}
		let run = 1;
		let cursor = start;
		while (cursor < end) {
			cursor = addCalendarDays(cursor, 1);
			run += 1;
		}
		if (run > maxRun) {
			maxRun = run;
		}
	}
	return maxRun;
}

function isDateWithinPassWindow(
	calendarDate: string,
	passStartDate: string | null,
	passExpiryDate: string | null,
): boolean {
	if (passStartDate && calendarDate < passStartDate) {
		return false;
	}
	if (passExpiryDate && calendarDate > passExpiryDate) {
		return false;
	}
	return true;
}

function resolveSelfPauseDayType(input: DeclareSelfPauseBody): {
	dayType: SelfDeclaredPauseDayType;
	reasonType: SprintPause["reasonType"];
} {
	if (input.dayType) {
		const reasonType: SprintPause["reasonType"] =
			input.dayType === "exam_pause"
				? "examination"
				: input.dayType === "holiday_pause"
					? "holiday"
					: "rest";
		return { dayType: input.dayType, reasonType };
	}
	if (input.reasonType === "holiday") {
		return { dayType: "holiday_pause", reasonType: "holiday" };
	}
	return { dayType: "exam_pause", reasonType: "examination" };
}

function countPreparationDaysInRange(
	calendarDates: readonly string[],
	preferredStudyDays: readonly number[],
): number {
	const studySet = new Set<number>(preferredStudyDays);
	let total = 0;
	for (const dateKey of calendarDates) {
		if (studySet.has(getIsoWeekdayOfDateKey(dateKey))) {
			total += 1;
		}
	}
	return total;
}

async function assertNoOverlappingPausesInTx(
	tx: DbOrTx,
	enrollmentId: string,
	startDate: string,
	endDate: string,
): Promise<void> {
	const overlapping = await tx
		.select()
		.from(sprintPauses)
		.where(
			and(
				eq(sprintPauses.enrollmentId, enrollmentId),
				inArray(sprintPauses.lifecycleState, [
					"active",
					"scheduled",
					"approved",
					"approval_pending",
				]),
				lte(sprintPauses.startDate, endDate),
				gte(sprintPauses.endDate, startDate),
			),
		)
		.for("update")
		.limit(1);

	const conflict = overlapping[0];
	if (conflict) {
		throw new AppError(
			409,
			"PAUSE_OVERLAP",
			`Requested pause dates (${startDate} to ${endDate}) overlap with an existing ${conflict.lifecycleState} pause (${conflict.startDate} to ${conflict.endDate}).`,
			[{ path: "pauseId", message: conflict.id }],
		);
	}
}

export interface BuildBulkPausedSprintDayRowsParams {
	enrollment: Enrollment;
	dates: readonly string[];
	dayType: SprintDay["dayType"];
	pauseStatus: SprintDay["pauseStatus"];
	pauseReviewRequestId: string | null;
	pauseRecordId: string | null;
	scoreConfigId: string;
	note: string | null;
	existingNotesByDate?: ReadonlyMap<string, string | null>;
}

export function buildBulkPausedSprintDayRows(
	params: BuildBulkPausedSprintDayRowsParams,
) {
	return params.dates.map((dateStr) => ({
		enrollmentId: params.enrollment.id,
		userId: params.enrollment.userId,
		calendarDate: dateStr,
		sprintWeekNumber: computeSprintWeekNumber(params.enrollment, dateStr),
		dayType: params.dayType,
		pauseStatus: params.pauseStatus,
		pauseReviewRequestId: params.pauseReviewRequestId,
		pauseRecordId: params.pauseRecordId,
		note: params.note ?? params.existingNotesByDate?.get(dateStr) ?? null,
		plannedTasks: [],
		focusedMinutes: 0,
		isActiveDay: false,
		scoreConfigId: params.scoreConfigId,
	}));
}

/**
 * Computes versioned `pause_limits` usage & remaining quotas for an enrollment.
 */
export async function buildPauseQuotaSummary(
	enrollment: Enrollment,
	sprintDaysList: readonly SprintDay[],
	asOfDate: Date = new Date(),
	pausesList?: readonly SprintPause[],
	preloadedPauseLimitsConfig?: TypedConfiguration<"pause_limits">,
): Promise<PauseQuotaSummary> {
	const pauseLimitsConfig =
		preloadedPauseLimitsConfig ??
		(await getActiveConfiguration("pause_limits", enrollment.careerTrackId));
	const limits = pauseLimitsConfig.payload;
	const todayDhaka = toDhakaDateString(asOfDate);
	const currentWeek = getDhakaWeekBoundsForDate(enrollment, todayDhaka);
	const passStartDate = enrollment.passStartedAt
		? toDhakaDateString(enrollment.passStartedAt)
		: null;
	const passExpiryDate = enrollment.passExpiresAt
		? toDhakaDateString(enrollment.passExpiresAt)
		: null;

	const effectivePauses =
		pausesList ??
		(await getDb()
			.select()
			.from(sprintPauses)
			.where(eq(sprintPauses.enrollmentId, enrollment.id))
			.orderBy(desc(sprintPauses.createdAt)));

	let selfDeclaredRestDaysUsed = 0;
	let scheduledRestDaysCount = 0;
	let selfDeclaredExamPauseDaysUsed = 0;
	let selfDeclaredHolidayPauseDaysUsed = 0;
	let approvedExtendedPauseDaysUsed = 0;
	let pendingExtendedPauseDaysCount = 0;

	const upcomingAndActivePauses: PauseQuotaSummary["upcomingAndActivePauses"] =
		[];

	for (const day of sprintDaysList) {
		const inCurrentWeek =
			day.calendarDate >= currentWeek.weekStartDate &&
			day.calendarDate <= currentWeek.weekEndDate;
		const inPassWindow = isDateWithinPassWindow(
			day.calendarDate,
			passStartDate,
			passExpiryDate,
		);

		if (inCurrentWeek && day.dayType === "rest") {
			if (day.pauseStatus === "self_declared") {
				selfDeclaredRestDaysUsed += 1;
			} else if (day.pauseStatus === "none") {
				scheduledRestDaysCount += 1;
			}
		}

		if (inPassWindow) {
			if (day.dayType === "exam_pause" && day.pauseStatus === "self_declared") {
				selfDeclaredExamPauseDaysUsed += 1;
			} else if (
				day.dayType === "holiday_pause" &&
				day.pauseStatus === "self_declared"
			) {
				selfDeclaredHolidayPauseDaysUsed += 1;
			} else if (day.dayType === "extended_pause") {
				if (day.pauseStatus === "approved") {
					approvedExtendedPauseDaysUsed += 1;
				} else if (day.pauseStatus === "pending_approval") {
					pendingExtendedPauseDaysCount += 1;
				}
			}
		}

		if (
			day.calendarDate >= todayDhaka &&
			day.dayType !== "planned" &&
			day.pauseStatus !== "none"
		) {
			upcomingAndActivePauses.push({
				calendarDate: day.calendarDate,
				dayType: day.dayType,
				pauseStatus: day.pauseStatus,
				pauseReviewRequestId: day.pauseReviewRequestId,
			});
		}
	}

	// Count pending extended pause days from range-level `sprint_pauses` (which do not mark sprint_days paused until approved)
	const pendingFromRanges = effectivePauses
		.filter((p) => p.lifecycleState === "approval_pending")
		.reduce((sum, p) => sum + p.calendarDays, 0);
	if (pendingFromRanges > pendingExtendedPauseDaysCount) {
		pendingExtendedPauseDaysCount = pendingFromRanges;
	}

	const pauseOverview = buildPauseOverviewDto({
		pauses: effectivePauses,
		todayDhaka,
		limits,
		passExpiryDate,
	});

	return {
		todayDate: todayDhaka,
		config: {
			id: pauseLimitsConfig.id,
			version: pauseLimitsConfig.version,
			limits,
		},
		passWindow: {
			passStartedAt: enrollment.passStartedAt,
			passExpiresAt: enrollment.passExpiresAt,
			passStartDate,
			passExpiryDate,
			hasActivePaidPass: hasActivePaidPass(enrollment, asOfDate),
			pausesExtendPassExpiry: false,
		},
		currentWeek: {
			weekStartDate: currentWeek.weekStartDate,
			weekEndDate: currentWeek.weekEndDate,
			selfDeclaredRestDaysUsed,
			selfDeclaredRestDaysRemaining: Math.max(
				0,
				limits.maxSelfDeclaredRestDaysPerWeek - selfDeclaredRestDaysUsed,
			),
			scheduledRestDaysCount,
		},
		currentPass: {
			selfDeclaredExamPauseDaysUsed,
			selfDeclaredExamPauseDaysRemaining: Math.max(
				0,
				limits.maxSelfDeclaredExamPauseDaysPerPass -
					selfDeclaredExamPauseDaysUsed,
			),
			selfDeclaredHolidayPauseDaysUsed,
			selfDeclaredHolidayPauseDaysRemaining: Math.max(
				0,
				limits.maxSelfDeclaredHolidayPauseDaysPerPass -
					selfDeclaredHolidayPauseDaysUsed,
			),
			approvedExtendedPauseDaysUsed,
			pendingExtendedPauseDaysCount,
		},
		upcomingAndActivePauses,
		pauseHistory: pauseOverview.pauseHistory,
		pauseOverview,
	};
}

/**
 * Read-only Pause Quotas & active/upcoming pauses endpoint helper.
 */
export async function getEnrollmentPauseSummary(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<PauseQuotaSummary> {
	const db = getDb();
	const [allDays, allPauses] = await Promise.all([
		db
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate)),
		db
			.select()
			.from(sprintPauses)
			.where(eq(sprintPauses.enrollmentId, enrollment.id))
			.orderBy(desc(sprintPauses.createdAt)),
	]);

	return buildPauseQuotaSummary(enrollment, allDays, asOfDate, allPauses);
}

/**
 * Self-declared rest days, examination pauses, and holiday pauses (Phase 11).
 * Persists a range-level `sprint_pauses` record, links overlapping `sprint_days`,
 * enforces versioned `pause_limits` configuration + overlap checks, and NEVER extends pass expiry.
 */
export async function declareSelfPause(
	enrollmentId: string,
	learnerUserId: string,
	input: DeclareSelfPauseBody,
	asOfDate: Date = new Date(),
): Promise<DeclareSelfPauseResult> {
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);
	const { dayType, reasonType } = resolveSelfPauseDayType(input);
	const startDate = input.startDate;
	const endDate = input.endDate ?? input.startDate;
	const requestedDates = enumerateCalendarDates(startDate, endDate);

	if (requestedDates.length === 0) {
		throw new AppError(
			422,
			"INVALID_DATE_RANGE",
			"endDate must be on or after startDate.",
		);
	}

	if (startDate < todayDhaka) {
		throw new AppError(
			422,
			"CANNOT_PAUSE_PAST_DATE",
			"Self-declared rest days and pauses cannot be applied to past calendar dates.",
		);
	}

	const txResult = await db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (enrollment.userId !== learnerUserId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have permission to declare pauses on this enrollment.",
			);
		}
		if (!hasActivePaidPass(enrollment, asOfDate)) {
			throw new AppError(
				403,
				enrollment.accessTier === "paid_pass"
					? "PASS_EXPIRED"
					: "PAID_PASS_REQUIRED",
				enrollment.accessTier === "paid_pass"
					? "Your 3-Month Pass has expired. Purchase a new pass to manage pauses."
					: "An active 3-Month Pass is required to declare Sprint pauses.",
			);
		}

		const passStartDate = enrollment.passStartedAt
			? toDhakaDateString(enrollment.passStartedAt)
			: null;
		const passExpiryDate = enrollment.passExpiresAt
			? toDhakaDateString(enrollment.passExpiresAt)
			: null;

		if (passExpiryDate && endDate > passExpiryDate) {
			throw new AppError(
				422,
				"PAUSE_EXCEEDS_PASS_EXPIRY",
				`Pause dates cannot extend beyond your 3-Month Pass expiry date (${passExpiryDate}). Pauses do not extend pass expiry.`,
			);
		}

		// Lock & reject overlapping active/scheduled/approved/pending pauses
		await assertNoOverlappingPausesInTx(tx, enrollment.id, startDate, endDate);

		const pauseLimitsConfig = await getActiveConfiguration(
			"pause_limits",
			enrollment.careerTrackId,
			tx,
		);
		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
			tx,
		);
		const limits = pauseLimitsConfig.payload;

		const allDays = await tx
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate));

		const existingByDate = new Map<string, SprintDay>(
			allDays.map((day) => [day.calendarDate, day]),
		);

		for (const dateStr of requestedDates) {
			const existing = existingByDate.get(dateStr);
			if (!existing) {
				continue;
			}
			if (existing.isActiveDay && dateStr !== todayDhaka) {
				throw new AppError(
					409,
					"DAY_ALREADY_ACTIVE",
					`Cannot declare a pause on ${dateStr} because it is already qualified as an active preparation day.`,
				);
			}
			if (
				existing.dayType === "extended_pause" &&
				(existing.pauseStatus === "pending_approval" ||
					existing.pauseStatus === "approved")
			) {
				throw new AppError(
					409,
					"PAUSE_OVERLAP",
					`${dateStr} is already part of an extended pause (${existing.pauseStatus}).`,
				);
			}
		}

		// Enforce versioned pause_limits configuration
		if (dayType === "rest") {
			const requestedByWeek = new Map<string, string[]>();
			for (const dateStr of requestedDates) {
				const monday = getMondayOfWeek(dateStr);
				const bucket = requestedByWeek.get(monday) ?? [];
				bucket.push(dateStr);
				requestedByWeek.set(monday, bucket);
			}

			for (const [weekMonday, weekRequestedDates] of requestedByWeek) {
				const weekSunday = addCalendarDays(weekMonday, 6);
				const selfRestSet = new Set<string>();
				for (const day of allDays) {
					if (
						day.calendarDate >= weekMonday &&
						day.calendarDate <= weekSunday &&
						day.dayType === "rest" &&
						day.pauseStatus === "self_declared"
					) {
						selfRestSet.add(day.calendarDate);
					}
				}
				for (const dateStr of weekRequestedDates) {
					selfRestSet.add(dateStr);
				}

				if (selfRestSet.size > limits.maxSelfDeclaredRestDaysPerWeek) {
					throw new AppError(
						422,
						"PAUSE_LIMIT_EXCEEDED",
						`Self-declared rest days for week starting ${weekMonday} would reach ${selfRestSet.size}, exceeding the configured limit of ${limits.maxSelfDeclaredRestDaysPerWeek} per week.`,
					);
				}
			}
		} else {
			// exam_pause or holiday_pause
			const sameTypePassDates = new Set<string>();
			const selfDeclaredBreakDates = new Set<string>();

			for (const day of allDays) {
				if (
					!isDateWithinPassWindow(
						day.calendarDate,
						passStartDate,
						passExpiryDate,
					)
				) {
					continue;
				}
				if (day.dayType === dayType && day.pauseStatus === "self_declared") {
					sameTypePassDates.add(day.calendarDate);
				}
				if (
					(day.dayType === "exam_pause" || day.dayType === "holiday_pause") &&
					day.pauseStatus === "self_declared"
				) {
					selfDeclaredBreakDates.add(day.calendarDate);
				}
			}

			for (const dateStr of requestedDates) {
				sameTypePassDates.add(dateStr);
				selfDeclaredBreakDates.add(dateStr);
			}

			const maxAllowedPerPass =
				dayType === "exam_pause"
					? limits.maxSelfDeclaredExamPauseDaysPerPass
					: limits.maxSelfDeclaredHolidayPauseDaysPerPass;

			if (sameTypePassDates.size > maxAllowedPerPass) {
				throw new AppError(
					422,
					"EXTENDED_PAUSE_APPROVAL_REQUIRED",
					`Self-declared ${dayType} total (${sameTypePassDates.size} day(s)) exceeds your 3-Month Pass self-declared quota of ${maxAllowedPerPass} day(s). Submit an extended pause request for Platform Admin approval.`,
				);
			}

			const contiguousRun = computeMaxContiguousRunTouchingDates(
				selfDeclaredBreakDates,
				requestedDates,
			);
			if (contiguousRun > limits.requireAdminApprovalAboveDays) {
				throw new AppError(
					422,
					"EXTENDED_PAUSE_APPROVAL_REQUIRED",
					`Consecutive self-declared pause duration (${contiguousRun} day(s)) exceeds the ${limits.requireAdminApprovalAboveDays}-day self-declaration limit. Please submit an extended pause request for Platform Admin approval.`,
				);
			}
		}

		const prefs = normalizeSprintPreferencesFromEnrollment(enrollment);
		const calendarDays = requestedDates.length;
		const preparationDays = countPreparationDaysInRange(
			requestedDates,
			prefs.preferredStudyDays,
		);
		const resumeDate = addCalendarDays(endDate, 1);
		const lifecycleState: SprintPause["lifecycleState"] =
			startDate <= todayDhaka ? "active" : "scheduled";

		// Insert range-level sprint_pauses record
		const insertedPauseRows = await tx
			.insert(sprintPauses)
			.values({
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				reasonType,
				pauseCategory:
					reasonType === "examination"
						? "exam"
						: reasonType === "holiday"
							? "holiday"
							: null,
				startDate,
				endDate,
				originalEndDate: endDate,
				resumeDate,
				calendarDays,
				preparationDays,
				requiresApproval: false,
				lifecycleState,
				note: input.note ?? null,
			})
			.returning();

		const createdPause = insertedPauseRows[0];
		if (!createdPause) {
			throw new AppError(
				500,
				"PAUSE_CREATE_FAILED",
				"Failed to create preparation pause record.",
			);
		}

		// Update/insert overlapping sprint_days in a single bulk upsert (preserving already-completed plannedTasks!)
		const existingNotesByDate = new Map<string, string | null>();
		for (const [dateStr, row] of existingByDate.entries()) {
			existingNotesByDate.set(dateStr, row.note);
		}
		const bulkRows = buildBulkPausedSprintDayRows({
			enrollment,
			dates: requestedDates,
			dayType,
			pauseStatus: "self_declared",
			pauseReviewRequestId: null,
			pauseRecordId: createdPause.id,
			scoreConfigId: scoringWeightsConfig.id,
			note: input.note ?? null,
			existingNotesByDate,
		});
		const affectedRows =
			bulkRows.length > 0
				? await tx
						.insert(sprintDays)
						.values(bulkRows)
						.onConflictDoUpdate({
							target: [sprintDays.enrollmentId, sprintDays.calendarDate],
							set: {
								dayType,
								pauseStatus: "self_declared",
								pauseReviewRequestId: null,
								pauseRecordId: createdPause.id,
								note: sql`excluded.note`,
							},
						})
						.returning()
				: [];

		const streak = await syncEnrollmentStreak(
			enrollment,
			scoringWeightsConfig.payload.activeDayMinMinutes,
			asOfDate,
			tx,
		);

		await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: learnerUserId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: "sprint.self_pause_declared",
				metadata: {
					pauseId: createdPause.id,
					careerTrackId: enrollment.careerTrackId,
					dayType,
					reasonType,
					lifecycleState,
					startDate,
					endDate,
					resumeDate,
					calendarDays,
					preparationDays,
					pauseLimitsConfigId: pauseLimitsConfig.id,
					pauseLimitsVersion: pauseLimitsConfig.version,
					passExpiresAtUnchanged: true,
					passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
				},
			},
			tx,
		);

		const refreshedDays = await tx
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate));
		const refreshedPauses = await tx
			.select()
			.from(sprintPauses)
			.where(eq(sprintPauses.enrollmentId, enrollment.id))
			.orderBy(desc(sprintPauses.createdAt));

		return {
			enrollment,
			createdPause,
			affectedRows,
			refreshedDays,
			refreshedPauses,
			streak,
		};
	});

	const pauseQuotas = await buildPauseQuotaSummary(
		txResult.enrollment,
		txResult.refreshedDays,
		asOfDate,
		txResult.refreshedPauses,
	);

	return {
		enrollmentId: txResult.enrollment.id,
		dayType,
		pauseStatus: "self_declared",
		startDate,
		endDate,
		resumeDate: txResult.createdPause.resumeDate,
		calendarDays: txResult.createdPause.calendarDays,
		preparationDays: txResult.createdPause.preparationDays,
		affectedDates: requestedDates,
		passExpiresAtUnchanged: true,
		passExpiresAt: txResult.enrollment.passExpiresAt,
		streak: txResult.streak,
		pauseQuotas,
		days: txResult.affectedRows.map((d) =>
			formatSprintDayViewForDate(d, todayDhaka),
		),
		pauseRecord: formatSprintPauseRecordDto(txResult.createdPause, todayDhaka),
	};
}

/**
 * Reverts a learner's self-declared rest day, exam pause, or holiday pause on `calendarDate`
 * (>= today Asia/Dhaka) back to a planned day.
 */
export interface PauseRangeSegment {
	startDate: string;
	endDate: string;
	resumeDate: string;
	calendarDays: number;
	preparationDays: number;
	lifecycleState: "active" | "scheduled" | "completed";
}

export type PauseSingleDateCancelPlan =
	| { action: "cancel" }
	| {
			action: "trim_start";
			nextStartDate: string;
			calendarDays: number;
			preparationDays: number;
			lifecycleState: "active" | "scheduled" | "completed";
	  }
	| {
			action: "trim_end";
			nextEndDate: string;
			nextResumeDate: string;
			calendarDays: number;
			preparationDays: number;
			lifecycleState: "active" | "scheduled" | "completed";
	  }
	| {
			action: "split";
			left: PauseRangeSegment;
			right: PauseRangeSegment;
	  };

function buildPauseSegment(
	startDate: string,
	endDate: string,
	studyDays: ReadonlySet<number>,
	todayDhaka: string,
): PauseRangeSegment {
	const dates = enumerateCalendarDates(startDate, endDate);
	const preparationDays = dates.filter((d) =>
		studyDays.has(getIsoDayOfWeek(d)),
	).length;
	const lifecycleState: PauseRangeSegment["lifecycleState"] =
		endDate < todayDhaka
			? "completed"
			: startDate <= todayDhaka
				? "active"
				: "scheduled";
	return {
		startDate,
		endDate,
		resumeDate: addCalendarDays(endDate, 1),
		calendarDays: dates.length,
		preparationDays,
		lifecycleState,
	};
}

/**
 * Computes the exact `sprint_pauses` update needed when a learner cancels a single
 * calendar date inside a self-declared pause (preventing stale overlap lockouts, F-19).
 */
export function computePauseRangeAfterSingleDateCancellation(
	pause: Pick<SprintPause, "startDate" | "endDate">,
	calendarDate: string,
	studyDays: ReadonlySet<number>,
	todayDhaka: string,
): PauseSingleDateCancelPlan {
	if (
		pause.startDate >= pause.endDate ||
		(pause.startDate === calendarDate && pause.endDate === calendarDate)
	) {
		return { action: "cancel" };
	}

	if (calendarDate === pause.startDate) {
		const nextStartDate = addCalendarDays(calendarDate, 1);
		const seg = buildPauseSegment(
			nextStartDate,
			pause.endDate,
			studyDays,
			todayDhaka,
		);
		return {
			action: "trim_start",
			nextStartDate: seg.startDate,
			calendarDays: seg.calendarDays,
			preparationDays: seg.preparationDays,
			lifecycleState: seg.lifecycleState,
		};
	}

	if (calendarDate === pause.endDate) {
		const nextEndDate = addCalendarDays(calendarDate, -1);
		const seg = buildPauseSegment(
			pause.startDate,
			nextEndDate,
			studyDays,
			todayDhaka,
		);
		return {
			action: "trim_end",
			nextEndDate: seg.endDate,
			nextResumeDate: seg.resumeDate,
			calendarDays: seg.calendarDays,
			preparationDays: seg.preparationDays,
			lifecycleState: seg.lifecycleState,
		};
	}

	const left = buildPauseSegment(
		pause.startDate,
		addCalendarDays(calendarDate, -1),
		studyDays,
		todayDhaka,
	);
	const right = buildPauseSegment(
		addCalendarDays(calendarDate, 1),
		pause.endDate,
		studyDays,
		todayDhaka,
	);
	return { action: "split", left, right };
}

export async function cancelSelfDeclaredPause(
	enrollmentId: string,
	learnerUserId: string,
	calendarDate: string,
	asOfDate: Date = new Date(),
): Promise<CancelSelfPauseResult> {
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);

	if (calendarDate < todayDhaka) {
		throw new AppError(
			422,
			"CANNOT_MODIFY_PAST_DATE",
			"Past pause days cannot be cancelled retroactively.",
		);
	}

	const txResult = await db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (enrollment.userId !== learnerUserId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have permission to modify pauses on this enrollment.",
			);
		}
		if (!hasActivePaidPass(enrollment, asOfDate)) {
			throw new AppError(
				403,
				"PAID_PASS_REQUIRED",
				"An active 3-Month Pass is required to modify Sprint pauses.",
			);
		}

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

		const existing = dayRows[0];
		if (!existing) {
			throw new AppError(
				404,
				"SPRINT_DAY_NOT_FOUND",
				`No Sprint day found for ${calendarDate}.`,
			);
		}

		if (existing.dayType === "extended_pause") {
			throw new AppError(
				409,
				"CANNOT_CANCEL_EXTENDED_PAUSE",
				"Extended pauses are managed through Platform Admin review and cannot be cancelled via the self-declared pause endpoint.",
			);
		}

		if (existing.pauseStatus !== "self_declared") {
			throw new AppError(
				409,
				"NOT_A_SELF_DECLARED_PAUSE",
				`${calendarDate} does not have an active self-declared rest day or pause to cancel.`,
			);
		}

		const previousDayType = existing.dayType;
		const updatedRows = await tx
			.update(sprintDays)
			.set({
				dayType: "planned",
				pauseStatus: "none",
				pauseReviewRequestId: null,
				pauseRecordId: null,
			})
			.where(eq(sprintDays.id, existing.id))
			.returning();

		if (existing.pauseRecordId) {
			const linkedPauses = await tx
				.select()
				.from(sprintPauses)
				.where(eq(sprintPauses.id, existing.pauseRecordId))
				.for("update")
				.limit(1);
			const linked = linkedPauses[0];
			if (linked) {
				const prefs = normalizeSprintPreferencesFromEnrollment(enrollment);
				const studySet = new Set<number>(prefs.preferredStudyDays);
				const plan = computePauseRangeAfterSingleDateCancellation(
					linked,
					calendarDate,
					studySet,
					todayDhaka,
				);

				if (plan.action === "cancel") {
					await tx
						.update(sprintPauses)
						.set({ lifecycleState: "cancelled", resumedAt: asOfDate })
						.where(eq(sprintPauses.id, linked.id));
				} else if (plan.action === "trim_start") {
					await tx
						.update(sprintPauses)
						.set({
							startDate: plan.nextStartDate,
							calendarDays: plan.calendarDays,
							preparationDays: plan.preparationDays,
							lifecycleState: plan.lifecycleState,
						})
						.where(eq(sprintPauses.id, linked.id));
				} else if (plan.action === "trim_end") {
					await tx
						.update(sprintPauses)
						.set({
							endDate: plan.nextEndDate,
							resumeDate: plan.nextResumeDate,
							calendarDays: plan.calendarDays,
							preparationDays: plan.preparationDays,
							lifecycleState: plan.lifecycleState,
						})
						.where(eq(sprintPauses.id, linked.id));
				} else {
					// Interior date cancelled: shrink original pause to left segment and split right segment into sibling row
					await tx
						.update(sprintPauses)
						.set({
							endDate: plan.left.endDate,
							resumeDate: plan.left.resumeDate,
							calendarDays: plan.left.calendarDays,
							preparationDays: plan.left.preparationDays,
							lifecycleState: plan.left.lifecycleState,
						})
						.where(eq(sprintPauses.id, linked.id));

					const rightInserted = await tx
						.insert(sprintPauses)
						.values({
							enrollmentId: linked.enrollmentId,
							userId: linked.userId,
							reasonType: linked.reasonType,
							startDate: plan.right.startDate,
							endDate: plan.right.endDate,
							originalEndDate: linked.originalEndDate,
							resumeDate: plan.right.resumeDate,
							calendarDays: plan.right.calendarDays,
							preparationDays: plan.right.preparationDays,
							requiresApproval: false,
							lifecycleState: plan.right.lifecycleState,
							note: linked.note,
						})
						.returning();

					const rightPause = rightInserted[0];
					if (rightPause) {
						await tx
							.update(sprintDays)
							.set({ pauseRecordId: rightPause.id })
							.where(
								and(
									eq(sprintDays.enrollmentId, enrollment.id),
									eq(sprintDays.pauseRecordId, linked.id),
									gte(sprintDays.calendarDate, plan.right.startDate),
								),
							);
					}
				}
			}
		}

		const updatedDay = updatedRows[0] ?? existing;

		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
			tx,
		);
		const streak = await syncEnrollmentStreak(
			enrollment,
			scoringWeightsConfig.payload.activeDayMinMinutes,
			asOfDate,
			tx,
		);

		await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		const refreshedDays = await tx
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate));

		return {
			enrollment,
			previousDayType,
			updatedDay,
			refreshedDays,
			streak,
		};
	});

	const pauseQuotas = await buildPauseQuotaSummary(
		txResult.enrollment,
		txResult.refreshedDays,
		asOfDate,
	);

	return {
		enrollmentId: txResult.enrollment.id,
		calendarDate,
		previousDayType: txResult.previousDayType,
		day: formatSprintDayView(txResult.updatedDay),
		streak: txResult.streak,
		pauseQuotas,
	};
}

/**
 * Submits an extended / exceptional pause request (`review_requests` with
 * `requestType = "extended_pause"`) for Platform Admin review (Doc Feature 3, §7.5–§7.6).
 * Days remain `pending_approval` (not yet excluded from Consistency or freshness decay)
 * until a Platform Admin approves the request. Never extends 3-Month Pass expiry.
 */
export async function submitExtendedPauseRequest(
	enrollmentId: string,
	learnerUserId: string,
	input: RequestExtendedPauseBody,
	asOfDate: Date = new Date(),
): Promise<SubmitExtendedPauseResult> {
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);
	const calendarDates = enumerateCalendarDates(input.startDate, input.endDate);
	const reasonText = (input.reason ?? input.explanation ?? "").trim();

	if (calendarDates.length === 0) {
		throw new AppError(
			422,
			"INVALID_DATE_RANGE",
			"endDate must be on or after startDate.",
		);
	}

	if (input.startDate < todayDhaka) {
		throw new AppError(
			422,
			"CANNOT_PAUSE_PAST_DATE",
			"Extended pause requests must start on or after today's Asia/Dhaka date.",
		);
	}

	return db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (enrollment.userId !== learnerUserId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have permission to request an extended pause on this enrollment.",
			);
		}
		if (!hasActivePaidPass(enrollment, asOfDate)) {
			throw new AppError(
				403,
				enrollment.accessTier === "paid_pass"
					? "PASS_EXPIRED"
					: "PAID_PASS_REQUIRED",
				enrollment.accessTier === "paid_pass"
					? "Your 3-Month Pass has expired. Purchase a new pass to manage pauses."
					: "An active 3-Month Pass is required to submit an extended pause request.",
			);
		}

		const passStartDate = enrollment.passStartedAt
			? toDhakaDateString(enrollment.passStartedAt)
			: null;
		const passExpiryDate = enrollment.passExpiresAt
			? toDhakaDateString(enrollment.passExpiresAt)
			: null;

		if (passStartDate && input.startDate < passStartDate) {
			throw new AppError(
				422,
				"PAUSE_BEFORE_PASS_START",
				`Extended pause startDate (${input.startDate}) cannot precede your 3-Month Pass start date (${passStartDate}).`,
			);
		}

		if (passExpiryDate && input.endDate > passExpiryDate) {
			throw new AppError(
				422,
				"PAUSE_EXCEEDS_PASS_EXPIRY",
				`Extended pause endDate (${input.endDate}) cannot exceed your 3-Month Pass expiry date (${passExpiryDate}). Approved pauses suspend freshness decay and Consistency without extending pass expiry.`,
			);
		}

		// Range-level overlap check across active/scheduled/approved/approval_pending pauses
		await assertNoOverlappingPausesInTx(
			tx,
			enrollment.id,
			input.startDate,
			input.endDate,
		);

		// Also check legacy open/in_review extended_pause review_requests without sprint_pauses
		const openRequests = await tx
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.requestType, "extended_pause"),
					eq(reviewRequests.targetType, "enrollment"),
					eq(reviewRequests.targetId, enrollment.id),
					inArray(reviewRequests.status, ["open", "in_review"]),
				),
			);

		const requestedSet = new Set(calendarDates);
		for (const reqRow of openRequests) {
			const existingPayload = parseExtendedPausePayload(reqRow);
			const hasOverlap = existingPayload.calendarDates.some((d) =>
				requestedSet.has(d),
			);
			if (hasOverlap) {
				throw new AppError(
					409,
					"PAUSE_OVERLAP",
					`An extended pause request (${reqRow.id}) covering overlapping dates is already pending review.`,
				);
			}
		}

		const existingDays = await tx
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, enrollment.id),
					inArray(sprintDays.calendarDate, calendarDates),
				),
			)
			.orderBy(asc(sprintDays.calendarDate));

		const priorDayStates = existingDays.map((day) => ({
			calendarDate: day.calendarDate,
			dayType: day.dayType,
			pauseStatus: day.pauseStatus,
		}));

		const requestPayload: ExtendedPauseRequestPayload = {
			enrollmentId: enrollment.id,
			careerTrackId: enrollment.careerTrackId,
			startDate: input.startDate,
			endDate: input.endDate,
			requestedDays: calendarDates.length,
			calendarDates,
			pauseCategory: input.pauseCategory,
			passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
			doesNotExtendPassExpiry: true,
			priorDayStates,
		};

		const insertedReviewRows = await tx
			.insert(reviewRequests)
			.values({
				requestType: "extended_pause",
				targetType: "enrollment",
				targetId: enrollment.id,
				submittedByUserId: learnerUserId,
				status: "open",
				reason: reasonText,
				payload: requestPayload as unknown as Record<string, unknown>,
			})
			.returning();

		const createdReview = insertedReviewRows[0];
		if (!createdReview) {
			throw new AppError(
				500,
				"EXTENDED_PAUSE_REQUEST_FAILED",
				"Failed to create extended pause review request.",
			);
		}

		const prefs = normalizeSprintPreferencesFromEnrollment(enrollment);
		const preparationDays = countPreparationDaysInRange(
			calendarDates,
			prefs.preferredStudyDays,
		);
		const resumeDate = addCalendarDays(input.endDate, 1);

		// Create linked sprint_pauses row (`approval_pending`); DO NOT mark sprint_days paused until approved!
		const insertedPauseRows = await tx
			.insert(sprintPauses)
			.values({
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				reasonType: "extended",
				pauseCategory: input.pauseCategory,
				startDate: input.startDate,
				endDate: input.endDate,
				originalEndDate: input.endDate,
				resumeDate,
				calendarDays: calendarDates.length,
				preparationDays,
				requiresApproval: true,
				lifecycleState: "approval_pending",
				reviewRequestId: createdReview.id,
				note: reasonText,
			})
			.returning();

		const createdPause = insertedPauseRows[0];
		if (!createdPause) {
			throw new AppError(
				500,
				"EXTENDED_PAUSE_REQUEST_FAILED",
				"Failed to create extended pause tracking record.",
			);
		}

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: learnerUserId,
				targetType: "review_request",
				targetId: createdReview.id,
				action: "sprint.extended_pause_requested",
				metadata: {
					pauseId: createdPause.id,
					enrollmentId: enrollment.id,
					careerTrackId: enrollment.careerTrackId,
					startDate: input.startDate,
					endDate: input.endDate,
					resumeDate,
					requestedDays: calendarDates.length,
					preparationDays,
					pauseCategory: input.pauseCategory,
					passExpiresAtUnchanged: true,
					passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
				},
			},
			tx,
		);

		return {
			reviewRequest: formatExtendedPauseRequestView(createdReview),
			affectedDays: existingDays.map((d) =>
				formatSprintDayViewForDate(d, todayDhaka),
			),
			pauseRecord: formatSprintPauseRecordDto(createdPause, todayDhaka),
			passExpiresAtUnchanged: true,
			passExpiresAt: enrollment.passExpiresAt,
			policyNotice: EXTENDED_PAUSE_POLICY_NOTICE,
		};
	});
}

/**
 * Lists extended pause review requests for a single enrollment (learner own or Admin).
 */
export async function listEnrollmentExtendedPauseRequests(
	enrollmentId: string,
	query: ListEnrollmentExtendedPausesQuery,
): Promise<{ items: ExtendedPauseRequestView[]; meta: PaginationMeta }> {
	const db = getDb();
	const conditions: SQL[] = [
		eq(reviewRequests.requestType, "extended_pause"),
		eq(reviewRequests.targetType, "enrollment"),
		eq(reviewRequests.targetId, enrollmentId),
	];

	if (query.status) {
		conditions.push(eq(reviewRequests.status, query.status));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(reviewRequests).where(whereClause),
		db
			.select()
			.from(reviewRequests)
			.where(whereClause)
			.orderBy(desc(reviewRequests.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	return {
		items: rows.map((row) => formatExtendedPauseRequestView(row)),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

/**
 * Platform Admin review queue listing all `extended_pause` review requests.
 */
export async function listAdminExtendedPauseRequests(
	query: ListAdminExtendedPausesQuery,
): Promise<{ items: ExtendedPauseRequestView[]; meta: PaginationMeta }> {
	const db = getDb();
	const conditions: SQL[] = [eq(reviewRequests.requestType, "extended_pause")];

	if (query.status) {
		conditions.push(eq(reviewRequests.status, query.status));
	}
	if (query.enrollmentId) {
		conditions.push(eq(reviewRequests.targetId, query.enrollmentId));
	}
	if (query.userId) {
		conditions.push(eq(reviewRequests.submittedByUserId, query.userId));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(reviewRequests).where(whereClause),
		db
			.select()
			.from(reviewRequests)
			.where(whereClause)
			.orderBy(desc(reviewRequests.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	if (rows.length === 0) {
		return {
			items: [],
			meta: { page: query.page, limit: query.limit, total },
		};
	}

	const userIds = Array.from(new Set(rows.map((r) => r.submittedByUserId)));
	const enrollmentIds = Array.from(new Set(rows.map((r) => r.targetId)));

	const [learnerRows, enrollmentTrackRows] = await Promise.all([
		db
			.select({
				id: users.id,
				fullName: users.fullName,
				email: users.email,
			})
			.from(users)
			.where(inArray(users.id, userIds)),
		db
			.select({
				id: enrollments.id,
				careerTrackId: enrollments.careerTrackId,
				careerTrackName: careerTracks.name,
				accessTier: enrollments.accessTier,
				status: enrollments.status,
				passExpiresAt: enrollments.passExpiresAt,
			})
			.from(enrollments)
			.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
			.where(inArray(enrollments.id, enrollmentIds)),
	]);

	const learnerById = new Map(learnerRows.map((u) => [u.id, u]));
	const enrollmentById = new Map(enrollmentTrackRows.map((e) => [e.id, e]));

	return {
		items: rows.map((row) =>
			formatExtendedPauseRequestView(row, {
				learner: learnerById.get(row.submittedByUserId) ?? null,
				enrollment: enrollmentById.get(row.targetId) ?? null,
			}),
		),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

/**
 * Platform Admin approval/rejection workflow for `extended_pause` review requests
 * (Doc Feature 3, §7.5–§7.6):
 * - Audit-logged in `audit_logs`.
 * - Approval marks linked `sprint_days` as `pauseStatus = "approved"` so Skill Freshness
 *   decay is suspended and those days are excluded from Consistency calculations.
 * - Rejection marks linked `sprint_days` as `pauseStatus = "rejected"`.
 * - NEVER extends `enrollments.passExpiresAt`.
 */
export async function reviewExtendedPauseRequest(
	reviewRequestId: string,
	adminUserId: string,
	input: ReviewExtendedPauseBody,
	asOfDate: Date = new Date(),
): Promise<ReviewExtendedPauseResult> {
	const db = getDb();

	return db.transaction(async (tx: DbOrTx) => {
		const reviewRows = await tx
			.select()
			.from(reviewRequests)
			.where(eq(reviewRequests.id, reviewRequestId))
			.for("update")
			.limit(1);

		const review = reviewRows[0];
		if (!review) {
			throw new AppError(
				404,
				"REVIEW_REQUEST_NOT_FOUND",
				"Extended pause review request not found.",
			);
		}

		if (review.requestType !== "extended_pause") {
			throw new AppError(
				422,
				"INVALID_REVIEW_REQUEST_TYPE",
				`Review request "${review.id}" is of type "${review.requestType}", not "extended_pause".`,
			);
		}

		if (review.status !== "open" && review.status !== "in_review") {
			throw new AppError(
				409,
				"REVIEW_REQUEST_ALREADY_CLOSED",
				`This extended pause request has already been resolved with status "${review.status}".`,
			);
		}

		const payload = parseExtendedPausePayload(review);

		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, payload.enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		const updatedReviewRows = await tx
			.update(reviewRequests)
			.set({
				status: input.decision,
				assignedAdminId: adminUserId,
				resolutionNote: input.resolutionNote,
				resolvedAt: asOfDate,
			})
			.where(eq(reviewRequests.id, review.id))
			.returning();

		const updatedReview = updatedReviewRows[0] ?? review;
		const todayDhaka = toDhakaDateString(asOfDate);

		// Update linked sprint_pauses row
		const linkedPauseRows = await tx
			.select()
			.from(sprintPauses)
			.where(eq(sprintPauses.reviewRequestId, review.id))
			.for("update")
			.limit(1);

		let updatedPause: SprintPause | null = linkedPauseRows[0] ?? null;
		if (updatedPause) {
			const nextLifecycle: SprintPause["lifecycleState"] =
				input.decision === "approved"
					? payload.startDate <= todayDhaka && payload.endDate >= todayDhaka
						? "active"
						: payload.endDate < todayDhaka
							? "completed"
							: "approved"
					: "declined";
			const pauseUpdateRows = await tx
				.update(sprintPauses)
				.set({
					lifecycleState: nextLifecycle,
					resolutionNote: input.resolutionNote,
				})
				.where(eq(sprintPauses.id, updatedPause.id))
				.returning();
			updatedPause = pauseUpdateRows[0] ?? updatedPause;
		}

		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
			tx,
		);

		const updatedDatesSet = new Set<string>();

		if (input.decision === "approved") {
			// Only on approval do we mark overlapping sprint_days paused in a single bulk upsert
			// (preserving existing plannedTasks, focusedMinutes, isActiveDay, and note on conflict!)
			if (payload.calendarDates.length > 0) {
				const bulkRows = buildBulkPausedSprintDayRows({
					enrollment,
					dates: payload.calendarDates,
					dayType: "extended_pause",
					pauseStatus: "approved",
					pauseReviewRequestId: review.id,
					pauseRecordId: updatedPause?.id ?? null,
					scoreConfigId: scoringWeightsConfig.id,
					note: null,
				});
				await tx
					.insert(sprintDays)
					.values(bulkRows)
					.onConflictDoUpdate({
						target: [sprintDays.enrollmentId, sprintDays.calendarDate],
						set: {
							dayType: "extended_pause",
							pauseStatus: "approved",
							pauseReviewRequestId: review.id,
							pauseRecordId: updatedPause?.id ?? null,
						},
					});
				for (const dateStr of payload.calendarDates) {
					updatedDatesSet.add(dateStr);
				}
			}
		} else {
			// On rejection: leave regular sprint_days untouched; restore any legacy pending_approval rows
			const legacyPendingRows = await tx
				.select()
				.from(sprintDays)
				.where(
					and(
						eq(sprintDays.enrollmentId, enrollment.id),
						eq(sprintDays.pauseReviewRequestId, review.id),
					),
				);
			const prefs = normalizeSprintPreferencesFromEnrollment(enrollment);
			const studySet = new Set<number>(prefs.preferredStudyDays);
			for (const row of legacyPendingRows) {
				await tx
					.update(sprintDays)
					.set({
						dayType: studySet.has(getIsoWeekdayOfDateKey(row.calendarDate))
							? "planned"
							: "rest",
						pauseStatus: "rejected",
						pauseRecordId: null,
					})
					.where(eq(sprintDays.id, row.id));
				updatedDatesSet.add(row.calendarDate);
			}
		}

		const affectedDates = Array.from(updatedDatesSet).sort();

		// Recompute Streak & full Scoring (Consistency + Mastery/Freshness) — passExpiresAt is NEVER extended!
		const streak = await syncEnrollmentStreak(
			enrollment,
			scoringWeightsConfig.payload.activeDayMinMinutes,
			asOfDate,
			tx,
		);

		const recalc = await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: adminUserId,
				targetType: "review_request",
				targetId: review.id,
				action:
					input.decision === "approved"
						? "sprint.extended_pause_approved"
						: "sprint.extended_pause_rejected",
				metadata: {
					pauseId: updatedPause?.id ?? null,
					enrollmentId: enrollment.id,
					learnerUserId: enrollment.userId,
					careerTrackId: enrollment.careerTrackId,
					decision: input.decision,
					resolutionNote: input.resolutionNote,
					startDate: payload.startDate,
					endDate: payload.endDate,
					affectedDaysCount: affectedDates.length,
					freshnessDecaySuspended: input.decision === "approved",
					excludedFromConsistency: input.decision === "approved",
					passExpiresAtUnchanged: true,
					passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
					recalculatedConsistencyScore: roundTo2(
						recalc.snapshot.consistency.consistencyScore,
					),
					recalculatedMasteryScore: roundTo2(
						recalc.snapshot.mastery.overallMastery,
					),
					recalculatedReadinessScore: recalc.snapshot.scores.readinessScore,
				},
			},
			tx,
		);

		return {
			decision: input.decision,
			reviewRequest: formatExtendedPauseRequestView(updatedReview),
			pauseRecord: updatedPause
				? formatSprintPauseRecordDto(updatedPause, todayDhaka)
				: null,
			affectedDaysCount: affectedDates.length,
			affectedDates,
			freshnessDecaySuspendedForApprovedDates: input.decision === "approved",
			excludedFromConsistencyForApprovedDates: input.decision === "approved",
			passExpiresAtUnchanged: true,
			passExpiresAt: enrollment.passExpiresAt,
			streak,
			recalculatedScores: {
				overallMastery: roundTo2(recalc.snapshot.mastery.overallMastery),
				consistencyScore: roundTo2(
					recalc.snapshot.consistency.consistencyScore,
				),
				preMentorScore: recalc.snapshot.scores.preMentorScore,
				readinessScore: recalc.snapshot.scores.readinessScore,
			},
		};
	});
}

/**
 * Early pause resumption & scheduled/pending pause cancellation (Phase 11):
 * - Scheduled/approved future pause (`startDate > todayDhaka`) -> transitions to `'cancelled'`,
 *   restores pre-marked future days, and refunds quota immediately.
 * - Active pause (`startDate <= todayDhaka <= endDate`) -> transitions to `'resumed_early'`,
 *   keeps `< todayDhaka` permanently paused (Consistency & Freshness preserved!), restores
 *   `[todayDhaka..originalEndDate]` with `resumedEarly: true`, and rebalances remaining week days
 *   within daily minute caps.
 * - `approval_pending` pause -> cancels pause and resolves linked `review_requests` as withdrawn.
 * - NEVER modifies `enrollments.passExpiresAt`.
 */
export async function resumePreparation(
	learnerUserId: string,
	enrollmentId: string,
	pauseId?: string,
	input?: ResumePauseBody,
	asOfDate: Date = new Date(),
): Promise<ResumePreparationResult> {
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);

	const txResult = await db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (enrollment.userId !== learnerUserId) {
			throw new AppError(
				403,
				"ENROLLMENT_ACCESS_DENIED",
				"You do not have permission to resume preparation on this enrollment.",
			);
		}
		if (!hasActivePaidPass(enrollment, asOfDate)) {
			throw new AppError(
				403,
				enrollment.accessTier === "paid_pass"
					? "PASS_EXPIRED"
					: "PAID_PASS_REQUIRED",
				enrollment.accessTier === "paid_pass"
					? "Your 3-Month Pass has expired. Purchase a new pass to resume preparation."
					: "An active 3-Month Pass is required to resume Sprint preparation.",
			);
		}

		let targetPause: SprintPause | undefined;
		if (pauseId) {
			const rows = await tx
				.select()
				.from(sprintPauses)
				.where(
					and(
						eq(sprintPauses.id, pauseId),
						eq(sprintPauses.enrollmentId, enrollment.id),
					),
				)
				.for("update")
				.limit(1);
			targetPause = rows[0];
			if (!targetPause) {
				throw new AppError(
					404,
					"PAUSE_NOT_FOUND",
					"Preparation pause record not found for this enrollment.",
				);
			}
		} else {
			const candidateRows = await tx
				.select()
				.from(sprintPauses)
				.where(
					and(
						eq(sprintPauses.enrollmentId, enrollment.id),
						inArray(sprintPauses.lifecycleState, [
							"active",
							"scheduled",
							"approved",
							"approval_pending",
						]),
					),
				)
				.orderBy(asc(sprintPauses.startDate))
				.for("update");

			targetPause =
				candidateRows.find(
					(p) =>
						(p.lifecycleState === "active" ||
							p.lifecycleState === "scheduled" ||
							p.lifecycleState === "approved") &&
						p.startDate <= todayDhaka &&
						p.endDate >= todayDhaka,
				) ??
				candidateRows.find(
					(p) =>
						(p.lifecycleState === "scheduled" ||
							p.lifecycleState === "approved") &&
						p.startDate > todayDhaka,
				) ??
				candidateRows.find((p) => p.lifecycleState === "approval_pending");
		}

		if (!targetPause) {
			throw new AppError(
				409,
				"NO_ACTIVE_OR_SCHEDULED_PAUSE",
				"There is no active, scheduled, or pending pause to resume or cancel.",
			);
		}

		if (
			targetPause.lifecycleState === "completed" ||
			targetPause.lifecycleState === "resumed_early" ||
			targetPause.lifecycleState === "cancelled" ||
			targetPause.lifecycleState === "declined"
		) {
			throw new AppError(
				409,
				"NO_ACTIVE_OR_SCHEDULED_PAUSE",
				`Pause ${targetPause.id} is already ${targetPause.lifecycleState} and cannot be resumed or cancelled.`,
			);
		}

		const prefs = normalizeSprintPreferencesFromEnrollment(enrollment);
		const studySet = new Set<number>(prefs.preferredStudyDays);
		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
			tx,
		);
		const pauseLimitsConfig = await getActiveConfiguration(
			"pause_limits",
			enrollment.careerTrackId,
			tx,
		);

		let updatedPause = targetPause;
		let restoredDates: string[] = [];
		let auditAction = "sprint.pause_resumed_early";

		if (targetPause.lifecycleState === "approval_pending") {
			auditAction = "sprint.pause_cancelled";
			const updatedRows = await tx
				.update(sprintPauses)
				.set({
					lifecycleState: "cancelled",
					resumedAt: asOfDate,
					note: input?.note ?? targetPause.note,
				})
				.where(eq(sprintPauses.id, targetPause.id))
				.returning();
			updatedPause = updatedRows[0] ?? targetPause;

			if (targetPause.reviewRequestId) {
				await tx
					.update(reviewRequests)
					.set({
						status: "resolved",
						resolutionNote:
							input?.note ??
							"Withdrawn by learner before Platform Admin review.",
						resolvedAt: asOfDate,
					})
					.where(eq(reviewRequests.id, targetPause.reviewRequestId));
			}
		} else if (targetPause.startDate > todayDhaka) {
			// Future scheduled/approved pause -> cancel cleanly and refund quota
			auditAction = "sprint.pause_cancelled";
			restoredDates = enumerateCalendarDates(
				targetPause.startDate,
				targetPause.endDate,
			);

			const updatedRows = await tx
				.update(sprintPauses)
				.set({
					lifecycleState: "cancelled",
					resumedAt: asOfDate,
					note: input?.note ?? targetPause.note,
				})
				.where(eq(sprintPauses.id, targetPause.id))
				.returning();
			updatedPause = updatedRows[0] ?? targetPause;

			if (restoredDates.length > 0) {
				const linkedDays = await tx
					.select()
					.from(sprintDays)
					.where(
						and(
							eq(sprintDays.enrollmentId, enrollment.id),
							inArray(sprintDays.calendarDate, restoredDates),
						),
					);
				for (const day of linkedDays) {
					const isStudy = studySet.has(
						getIsoWeekdayOfDateKey(day.calendarDate),
					);
					await tx
						.update(sprintDays)
						.set({
							dayType: isStudy ? "planned" : "rest",
							pauseStatus: "none",
							pauseRecordId: null,
							pauseReviewRequestId: null,
						})
						.where(eq(sprintDays.id, day.id));
				}
			}
		} else {
			// Active pause (startDate <= todayDhaka <= endDate) -> early resume from todayDhaka
			auditAction = "sprint.pause_resumed_early";
			restoredDates =
				todayDhaka <= targetPause.endDate
					? enumerateCalendarDates(todayDhaka, targetPause.endDate)
					: [];

			const yesterdayDhaka = addCalendarDays(todayDhaka, -1);
			const hasPastPausedDays = targetPause.startDate <= yesterdayDhaka;
			const nextEndDate = hasPastPausedDays
				? yesterdayDhaka
				: targetPause.startDate;
			const keptDates = hasPastPausedDays
				? enumerateCalendarDates(targetPause.startDate, yesterdayDhaka)
				: [targetPause.startDate];
			const nextCalendarDays = Math.max(1, keptDates.length);
			const nextPrepDays = hasPastPausedDays
				? countPreparationDaysInRange(keptDates, prefs.preferredStudyDays)
				: 0;

			const updatedRows = await tx
				.update(sprintPauses)
				.set({
					lifecycleState: "resumed_early",
					endDate: nextEndDate,
					resumeDate: todayDhaka,
					calendarDays: nextCalendarDays,
					preparationDays: nextPrepDays,
					resumedAt: asOfDate,
					note: input?.note ?? targetPause.note,
				})
				.where(eq(sprintPauses.id, targetPause.id))
				.returning();
			updatedPause = updatedRows[0] ?? targetPause;

			// Restore [todayDhaka..originalEndDate] on sprint_days while keeping < todayDhaka permanently paused!
			if (restoredDates.length > 0) {
				const toRestoreDays = await tx
					.select()
					.from(sprintDays)
					.where(
						and(
							eq(sprintDays.enrollmentId, enrollment.id),
							inArray(sprintDays.calendarDate, restoredDates),
						),
					);
				for (const day of toRestoreDays) {
					const isStudy = studySet.has(
						getIsoWeekdayOfDateKey(day.calendarDate),
					);
					await tx
						.update(sprintDays)
						.set({
							dayType: isStudy ? "planned" : "rest",
							pauseStatus: "none",
							pauseRecordId: null,
							pauseReviewRequestId: null,
							resumedEarly: true,
						})
						.where(eq(sprintDays.id, day.id));
				}
			}

			// Rebalance remaining unlocked days in current week strictly within daily minute budgets
			const currentWeekBounds = getDhakaWeekBoundsForDate(
				enrollment,
				todayDhaka,
			);
			const passExpiryDate = enrollment.passExpiresAt
				? toDhakaDateString(enrollment.passExpiresAt)
				: null;

			const weekDaysRows = await tx
				.select()
				.from(sprintDays)
				.where(
					and(
						eq(sprintDays.enrollmentId, enrollment.id),
						inArray(sprintDays.calendarDate, currentWeekBounds.calendarDates),
					),
				)
				.orderBy(asc(sprintDays.calendarDate));
			const otherActivePauses = await tx
				.select()
				.from(sprintPauses)
				.where(
					and(
						eq(sprintPauses.enrollmentId, enrollment.id),
						inArray(sprintPauses.lifecycleState, [
							"active",
							"scheduled",
							"approved",
						]),
						lte(sprintPauses.startDate, currentWeekBounds.weekEndDate),
						gte(sprintPauses.endDate, currentWeekBounds.weekStartDate),
					),
				);

			const otherPausedDates = new Set<string>();
			for (const p of otherActivePauses) {
				if (p.id === targetPause.id) {
					continue;
				}
				let cStart = p.startDate;
				if (cStart.localeCompare(currentWeekBounds.weekStartDate) < 0) {
					cStart = currentWeekBounds.weekStartDate;
				}
				let cEnd = p.endDate;
				if (cEnd.localeCompare(currentWeekBounds.weekEndDate) > 0) {
					cEnd = currentWeekBounds.weekEndDate;
				}
				for (const d of enumerateDhakaDateKeys(cStart, cEnd)) {
					otherPausedDates.add(d);
				}
			}

			const rebalanced = rebalanceRemainingWeekDays({
				currentDays: weekDaysRows,
				weekBounds: currentWeekBounds,
				todayDhaka,
				passExpiryDate,
				newPreferences: {
					preferredStudyDays: prefs.preferredStudyDays,
					dailyMinutes: prefs.dailyMinutes,
					dailyMinuteOverrides: prefs.dailyMinuteOverrides,
					preferredPace: prefs.preferredPace,
				},
				pausedDates: otherPausedDates,
			});

			const existingWeekByDate = new Map(
				weekDaysRows.map((d) => [d.calendarDate, d]),
			);
			const restoredSet = new Set(restoredDates);

			for (const draft of rebalanced.updatedDays) {
				const existing = existingWeekByDate.get(draft.calendarDate);
				const sprintWeekNumber = computeSprintWeekNumber(
					enrollment,
					draft.calendarDate,
				);
				if (existing) {
					await tx
						.update(sprintDays)
						.set({
							sprintWeekNumber,
							dayType: draft.dayType,
							plannedBudgetMinutes: draft.plannedBudgetMinutes,
							daySummary: draft.daySummary,
							plannedTasks: draft.plannedTasks,
							resumedEarly:
								existing.resumedEarly || restoredSet.has(draft.calendarDate),
						})
						.where(eq(sprintDays.id, existing.id));
				} else {
					await tx.insert(sprintDays).values({
						enrollmentId: enrollment.id,
						userId: enrollment.userId,
						calendarDate: draft.calendarDate,
						sprintWeekNumber,
						dayType: draft.dayType,
						pauseStatus: "none",
						pauseReviewRequestId: null,
						plannedBudgetMinutes: draft.plannedBudgetMinutes,
						daySummary: draft.daySummary,
						plannedTasks: draft.plannedTasks,
						resumedEarly: restoredSet.has(draft.calendarDate),
						focusedMinutes: 0,
						isActiveDay: false,
						scoreConfigId: scoringWeightsConfig.id,
					});
				}
			}
		}

		const streak = await syncEnrollmentStreak(
			enrollment,
			scoringWeightsConfig.payload.activeDayMinMinutes,
			asOfDate,
			tx,
		);

		await recalculateEnrollmentScoring(enrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: learnerUserId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: auditAction,
				metadata: {
					pauseId: updatedPause.id,
					previousLifecycleState: targetPause.lifecycleState,
					newLifecycleState: updatedPause.lifecycleState,
					resumedOnDate: todayDhaka,
					restoredDatesCount: restoredDates.length,
					passExpiresAtUnchanged: true,
					passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
				},
			},
			tx,
		);

		const refreshedDays = await tx
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate));
		const refreshedPauses = await tx
			.select()
			.from(sprintPauses)
			.where(eq(sprintPauses.enrollmentId, enrollment.id))
			.orderBy(desc(sprintPauses.createdAt));

		return {
			enrollment,
			updatedPause,
			restoredDates,
			refreshedDays,
			refreshedPauses,
			streak,
			pauseLimits: pauseLimitsConfig.payload,
		};
	});

	const pauseQuotas = await buildPauseQuotaSummary(
		txResult.enrollment,
		txResult.refreshedDays,
		asOfDate,
		txResult.refreshedPauses,
	);
	const passExpiryDate = txResult.enrollment.passExpiresAt
		? toDhakaDateString(txResult.enrollment.passExpiresAt)
		: null;
	const pauseOverview = buildPauseOverviewDto({
		pauses: txResult.refreshedPauses,
		todayDhaka,
		limits: txResult.pauseLimits,
		passExpiryDate,
	});

	return {
		enrollmentId: txResult.enrollment.id,
		resumedOnDate: todayDhaka,
		restoredDates: txResult.restoredDates,
		pauseRecord: formatSprintPauseRecordDto(txResult.updatedPause, todayDhaka),
		passExpiresAtUnchanged: true,
		passExpiresAt: txResult.enrollment.passExpiresAt,
		streak: txResult.streak,
		pauseQuotas,
		pauseOverview,
	};
}

export const sprintPauseService = {
	formatSprintDayView,
	formatSprintDayViewForDate,
	buildPauseQuotaSummary,
	getEnrollmentPauseSummary,
	declareSelfPause,
	cancelSelfDeclaredPause,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauseRequests,
	listAdminExtendedPauseRequests,
	reviewExtendedPauseRequest,
	resumePreparation,
};
