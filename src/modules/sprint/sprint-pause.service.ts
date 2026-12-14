import { and, asc, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import {
	type ReviewRequest,
	reviewRequests,
} from "../../db/schema/governance.js";
import { type SprintDay, sprintDays } from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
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
	type ReviewExtendedPauseResult,
	type SprintDayView,
	type SubmitExtendedPauseResult,
} from "./sprint.types.js";
import type {
	DeclareSelfPauseBody,
	ListAdminExtendedPausesQuery,
	ListEnrollmentExtendedPausesQuery,
	RequestExtendedPauseBody,
	ReviewExtendedPauseBody,
} from "./sprint.validation.js";
import { syncEnrollmentStreak } from "./sprint-activity.service.js";

const EXTENDED_PAUSE_POLICY_NOTICE =
	"Your extended pause request is pending Platform Admin review. Once approved, approved pause days suspend Skill Freshness decay and are excluded from Consistency calculations. Approved pauses never extend the 3-Month Pass expiry date; subscription extensions are handled separately.";

export function formatSprintDayView(day: SprintDay): SprintDayView {
	const isoDow = getIsoDayOfWeek(day.calendarDate);
	const tasks = day.plannedTasks ?? [];
	const completedTasksCount = tasks.filter((t) => t.completed).length;

	return {
		id: day.id,
		calendarDate: day.calendarDate,
		dayOfWeek: isoDow,
		dayName: getDayNameFromIsoWeekday(isoDow),
		sprintWeekNumber: day.sprintWeekNumber,
		dayType: day.dayType,
		pauseStatus: day.pauseStatus,
		pauseReviewRequestId: day.pauseReviewRequestId,
		excludedFromConsistency: isSprintDayExcludedFromPlanned(day),
		suspendsFreshnessDecay: isFreshnessPauseDay(day),
		plannedTasks: tasks,
		completedTasksCount,
		totalTasksCount: tasks.length,
		focusedMinutes: day.focusedMinutes,
		isActiveDay: day.isActiveDay,
		scoreConfigId: day.scoreConfigId,
		dailyScoreSnapshot: day.dailyScoreSnapshot ?? null,
		persisted: true,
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

/**
 * Computes versioned `pause_limits` usage & remaining quotas for an enrollment.
 */
export async function buildPauseQuotaSummary(
	enrollment: Enrollment,
	sprintDaysList: readonly SprintDay[],
	asOfDate: Date = new Date(),
): Promise<PauseQuotaSummary> {
	const pauseLimitsConfig = await getActiveConfiguration(
		"pause_limits",
		enrollment.careerTrackId,
	);
	const limits = pauseLimitsConfig.payload;
	const todayDhaka = toDhakaDateString(asOfDate);
	const currentWeek = getDhakaWeekBoundsForDate(enrollment, todayDhaka);
	const passStartDate = enrollment.passStartedAt
		? toDhakaDateString(enrollment.passStartedAt)
		: null;
	const passExpiryDate = enrollment.passExpiresAt
		? toDhakaDateString(enrollment.passExpiresAt)
		: null;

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

	return {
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
	const allDays = await db
		.select()
		.from(sprintDays)
		.where(eq(sprintDays.enrollmentId, enrollment.id))
		.orderBy(asc(sprintDays.calendarDate));

	return buildPauseQuotaSummary(enrollment, allDays, asOfDate);
}

/**
 * Self-declared rest days, examination pauses, and holiday pauses (Doc Feature 3, §4.13, §7.5–§7.6).
 * Strictly enforces versioned `pause_limits` configuration and NEVER extends 3-Month Pass expiry.
 */
export async function declareSelfPause(
	enrollmentId: string,
	learnerUserId: string,
	input: DeclareSelfPauseBody,
	asOfDate: Date = new Date(),
): Promise<DeclareSelfPauseResult> {
	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);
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
			"Self-declared rest days and pauses cannot be applied to past calendar dates. Submit an extended pause request for exceptional circumstances.",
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
				"PAID_PASS_REQUIRED",
				"An active 3-Month Pass is required to declare Sprint pauses.",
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

		const pauseLimitsConfig = await getActiveConfiguration(
			"pause_limits",
			enrollment.careerTrackId,
		);
		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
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
			if (existing.isActiveDay) {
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
					"PAUSE_CONFLICT",
					`${dateStr} is already part of an extended pause (${existing.pauseStatus}).`,
				);
			}
		}

		// Enforce versioned pause_limits configuration
		if (input.dayType === "rest") {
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
				if (
					day.dayType === input.dayType &&
					day.pauseStatus === "self_declared"
				) {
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
				input.dayType === "exam_pause"
					? limits.maxSelfDeclaredExamPauseDaysPerPass
					: limits.maxSelfDeclaredHolidayPauseDaysPerPass;

			if (sameTypePassDates.size > maxAllowedPerPass) {
				throw new AppError(
					422,
					"PAUSE_LIMIT_EXCEEDED",
					`Self-declared ${input.dayType} total (${sameTypePassDates.size} day(s)) exceeds your 3-Month Pass limit of ${maxAllowedPerPass} day(s). Submit an extended pause request for Platform Admin review.`,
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

		// Upsert sprint_days sequentially on tx (pg@9 safety)
		const affectedRows: SprintDay[] = [];
		for (const dateStr of requestedDates) {
			const existing = existingByDate.get(dateStr);
			if (existing) {
				const updatedRows = await tx
					.update(sprintDays)
					.set({
						dayType: input.dayType,
						pauseStatus: "self_declared",
						pauseReviewRequestId: null,
					})
					.where(eq(sprintDays.id, existing.id))
					.returning();
				if (updatedRows[0]) {
					affectedRows.push(updatedRows[0]);
				}
			} else {
				const insertedRows = await tx
					.insert(sprintDays)
					.values({
						enrollmentId: enrollment.id,
						userId: enrollment.userId,
						calendarDate: dateStr,
						sprintWeekNumber: computeSprintWeekNumber(enrollment, dateStr),
						dayType: input.dayType,
						pauseStatus: "self_declared",
						pauseReviewRequestId: null,
						plannedTasks: [],
						focusedMinutes: 0,
						isActiveDay: false,
						scoreConfigId: scoringWeightsConfig.id,
					})
					.returning();
				if (insertedRows[0]) {
					affectedRows.push(insertedRows[0]);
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
				category: "admin_action",
				actorUserId: learnerUserId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: "sprint.self_pause_declared",
				metadata: {
					careerTrackId: enrollment.careerTrackId,
					dayType: input.dayType,
					startDate,
					endDate,
					affectedDaysCount: requestedDates.length,
					pauseLimitsConfigId: pauseLimitsConfig.id,
					pauseLimitsVersion: pauseLimitsConfig.version,
					note: input.note ?? null,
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

		return {
			enrollment,
			affectedRows,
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
		dayType: input.dayType,
		pauseStatus: "self_declared",
		startDate,
		endDate,
		affectedDates: requestedDates,
		passExpiresAtUnchanged: true,
		passExpiresAt: txResult.enrollment.passExpiresAt,
		streak: txResult.streak,
		pauseQuotas,
		days: txResult.affectedRows.map(formatSprintDayView),
	};
}

/**
 * Reverts a learner's self-declared rest day, exam pause, or holiday pause on `calendarDate`
 * (>= today Asia/Dhaka) back to a planned day.
 */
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
			})
			.where(eq(sprintDays.id, existing.id))
			.returning();

		const updatedDay = updatedRows[0] ?? existing;

		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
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
	const calendarDates = enumerateCalendarDates(input.startDate, input.endDate);

	if (calendarDates.length === 0) {
		throw new AppError(
			422,
			"INVALID_DATE_RANGE",
			"endDate must be on or after startDate.",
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
				"PAID_PASS_REQUIRED",
				"An active 3-Month Pass is required to submit an extended pause request.",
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

		// Check overlapping open/in_review extended_pause requests for this enrollment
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
					"OVERLAPPING_EXTENDED_PAUSE",
					`An extended pause request (${reqRow.id}) covering overlapping dates is already pending review.`,
				);
			}
		}

		// Load existing sprint_days within requested dates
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

		const existingByDate = new Map<string, SprintDay>(
			existingDays.map((day) => [day.calendarDate, day]),
		);

		for (const day of existingDays) {
			if (
				day.dayType === "extended_pause" &&
				(day.pauseStatus === "pending_approval" ||
					day.pauseStatus === "approved")
			) {
				throw new AppError(
					409,
					"OVERLAPPING_EXTENDED_PAUSE",
					`${day.calendarDate} already has an extended pause (${day.pauseStatus}).`,
				);
			}
		}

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
				reason: input.reason,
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

		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
		);

		const affectedRows: SprintDay[] = [];
		for (const dateStr of calendarDates) {
			const existing = existingByDate.get(dateStr);
			if (existing) {
				const updatedRows = await tx
					.update(sprintDays)
					.set({
						dayType: "extended_pause",
						pauseStatus: "pending_approval",
						pauseReviewRequestId: createdReview.id,
					})
					.where(eq(sprintDays.id, existing.id))
					.returning();
				if (updatedRows[0]) {
					affectedRows.push(updatedRows[0]);
				}
			} else {
				const insertedRows = await tx
					.insert(sprintDays)
					.values({
						enrollmentId: enrollment.id,
						userId: enrollment.userId,
						calendarDate: dateStr,
						sprintWeekNumber: computeSprintWeekNumber(enrollment, dateStr),
						dayType: "extended_pause",
						pauseStatus: "pending_approval",
						pauseReviewRequestId: createdReview.id,
						plannedTasks: [],
						focusedMinutes: 0,
						isActiveDay: false,
						scoreConfigId: scoringWeightsConfig.id,
					})
					.returning();
				if (insertedRows[0]) {
					affectedRows.push(insertedRows[0]);
				}
			}
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: learnerUserId,
				targetType: "review_request",
				targetId: createdReview.id,
				action: "sprint.extended_pause_requested",
				metadata: {
					enrollmentId: enrollment.id,
					careerTrackId: enrollment.careerTrackId,
					startDate: input.startDate,
					endDate: input.endDate,
					requestedDays: calendarDates.length,
					pauseCategory: input.pauseCategory,
					passExpiresAtUnchanged: true,
					passExpiresAt: enrollment.passExpiresAt?.toISOString() ?? null,
				},
			},
			tx,
		);

		return {
			reviewRequest: formatExtendedPauseRequestView(createdReview),
			affectedDays: affectedRows.map(formatSprintDayView),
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
		const nextPauseStatus =
			input.decision === "approved" ? "approved" : "rejected";

		// Update all sprint_days linked to this review request
		const updatedSprintRows = await tx
			.update(sprintDays)
			.set({
				dayType: "extended_pause",
				pauseStatus: nextPauseStatus,
			})
			.where(
				and(
					eq(sprintDays.enrollmentId, enrollment.id),
					eq(sprintDays.pauseReviewRequestId, review.id),
				),
			)
			.returning({
				id: sprintDays.id,
				calendarDate: sprintDays.calendarDate,
			});

		const updatedDatesSet = new Set(
			updatedSprintRows.map((row) => row.calendarDate),
		);

		// Defensive reconciliation in case any payload date lacked the link
		const scoringWeightsConfig = await getActiveConfiguration(
			"scoring_weights",
			enrollment.careerTrackId,
		);

		for (const dateStr of payload.calendarDates) {
			if (updatedDatesSet.has(dateStr)) {
				continue;
			}
			const existingRows = await tx
				.select()
				.from(sprintDays)
				.where(
					and(
						eq(sprintDays.enrollmentId, enrollment.id),
						eq(sprintDays.calendarDate, dateStr),
					),
				)
				.limit(1);
			if (existingRows[0]) {
				await tx
					.update(sprintDays)
					.set({
						dayType: "extended_pause",
						pauseStatus: nextPauseStatus,
						pauseReviewRequestId: review.id,
					})
					.where(eq(sprintDays.id, existingRows[0].id));
			} else {
				await tx.insert(sprintDays).values({
					enrollmentId: enrollment.id,
					userId: enrollment.userId,
					calendarDate: dateStr,
					sprintWeekNumber: computeSprintWeekNumber(enrollment, dateStr),
					dayType: "extended_pause",
					pauseStatus: nextPauseStatus,
					pauseReviewRequestId: review.id,
					plannedTasks: [],
					focusedMinutes: 0,
					isActiveDay: false,
					scoreConfigId: scoringWeightsConfig.id,
				});
			}
			updatedDatesSet.add(dateStr);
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

export const sprintPauseService = {
	formatSprintDayView,
	buildPauseQuotaSummary,
	getEnrollmentPauseSummary,
	declareSelfPause,
	cancelSelfDeclaredPause,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauseRequests,
	listAdminExtendedPauseRequests,
	reviewExtendedPauseRequest,
};
