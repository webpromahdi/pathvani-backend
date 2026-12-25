import type { Enrollment } from "../../db/schema/enrollment.js";
import type { MockInterview } from "../../db/schema/interview.js";
import type {
	SprintDay,
	SprintPause,
	SprintWhyThisSprintJson,
} from "../../db/schema/sprint.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
} from "../../utils/dhaka-date.js";
import type { ConfigurationPayloadMap } from "../configuration/configuration.validation.js";
import { isSprintDayExcludedFromPlanned } from "../scoring/consistency.service.js";
import { isFreshnessPauseDay } from "../scoring/mastery.service.js";
import { roundTo2 } from "../scoring/scoring.types.js";
import {
	type ConfirmedAppointmentDto,
	computeSprintWeekNumber,
	type DhakaWeekBounds,
	getDayNameFromIsoWeekday,
	getIsoDayOfWeek,
	type InterviewEligibilitySummaryDto,
	type PauseLimitsPayload,
	type PauseOverviewDto,
	type PauseQuotaSummary,
	type SprintActivityViewDto,
	type SprintDayView,
	type SprintDayVisualState,
	type SprintGenerationDto,
	type SprintPauseRecordDto,
	type SprintPersonalizationSummary,
	type SprintScoringSummaryDto,
	type SprintWeekResponse,
	type SprintWeekSummaryMetrics,
	type StreakComputationResult,
} from "./sprint.types.js";
import { normalizeSprintPreferencesFromEnrollment } from "./sprint-preferences.helper.js";

const PAUSE_REASON_LABELS: Readonly<Record<SprintPause["reasonType"], string>> =
	{
		rest: "Rest day",
		examination: "Examination pause",
		holiday: "Holiday pause",
		extended: "Extended pause",
	};

const DHAKA_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
	timeZone: "Asia/Dhaka",
	hour: "numeric",
	minute: "2-digit",
	hour12: true,
});

export function formatDhakaTimeRangeLabel(startAt: Date, endAt: Date): string {
	return `${DHAKA_TIME_FORMATTER.format(startAt)} – ${DHAKA_TIME_FORMATTER.format(endAt)} (Asia/Dhaka)`;
}

export function formatSprintPauseRecordDto(
	pause: SprintPause,
	todayDhaka: string,
): SprintPauseRecordDto {
	const isActive =
		pause.lifecycleState === "active" ||
		((pause.lifecycleState === "scheduled" ||
			pause.lifecycleState === "approved") &&
			pause.startDate <= todayDhaka &&
			pause.endDate >= todayDhaka);
	const isScheduledFuture =
		(pause.lifecycleState === "scheduled" ||
			pause.lifecycleState === "approved") &&
		pause.startDate > todayDhaka;
	const isPending = pause.lifecycleState === "approval_pending";

	return {
		id: pause.id,
		reasonType: pause.reasonType,
		reasonLabel: PAUSE_REASON_LABELS[pause.reasonType],
		pauseCategory: pause.pauseCategory ?? null,
		startDate: pause.startDate,
		endDate: pause.endDate,
		originalEndDate: pause.originalEndDate,
		resumeDate: pause.resumeDate,
		calendarDays: pause.calendarDays,
		preparationDays: pause.preparationDays,
		lifecycleState: pause.lifecycleState,
		requiresApproval: pause.requiresApproval,
		reviewRequestId: pause.reviewRequestId ?? null,
		note: pause.note ?? null,
		resolutionNote: pause.resolutionNote ?? null,
		canResumeEarly: isActive || isScheduledFuture,
		canCancel: isScheduledFuture || isPending,
		resumedAt: pause.resumedAt ? pause.resumedAt.toISOString() : null,
		createdAt: pause.createdAt.toISOString(),
	};
}

export function buildPauseOverviewDto(params: {
	pauses: readonly SprintPause[];
	todayDhaka: string;
	limits: PauseLimitsPayload;
	passExpiryDate: string | null;
}): PauseOverviewDto {
	const { pauses, todayDhaka, limits, passExpiryDate } = params;

	const formatted = [...pauses]
		.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
		.map((pause) => formatSprintPauseRecordDto(pause, todayDhaka));

	const activePause =
		formatted.find(
			(p) =>
				p.lifecycleState === "active" ||
				((p.lifecycleState === "scheduled" ||
					p.lifecycleState === "approved") &&
					p.startDate <= todayDhaka &&
					p.endDate >= todayDhaka),
		) ?? null;

	const scheduledPauses = formatted.filter(
		(p) =>
			p.id !== activePause?.id &&
			(p.lifecycleState === "scheduled" || p.lifecycleState === "approved") &&
			p.startDate > todayDhaka,
	);

	const pendingApprovalPauses = formatted.filter(
		(p) => p.lifecycleState === "approval_pending",
	);

	const recentDeclinedPause =
		formatted.find((p) => p.lifecycleState === "declined") ?? null;

	const recentPauses = formatted.filter(
		(p) =>
			p.lifecycleState === "completed" ||
			p.lifecycleState === "resumed_early" ||
			p.lifecycleState === "declined" ||
			p.lifecycleState === "cancelled",
	);

	const passExpiryNote = passExpiryDate
		? `Pauses protect your Consistency and Skill Freshness, but never extend your 3-Month Pass expiry (${passExpiryDate}).`
		: "Pauses protect your Consistency and Skill Freshness, and never extend your 3-Month Pass expiry date.";

	return {
		activePause,
		scheduledPauses,
		pendingApprovalPauses,
		recentDeclinedPause,
		recentPauses: recentPauses.slice(0, 5),
		pauseHistory: formatted,
		policyLimits: limits,
		passExpiryNote,
	};
}

export function deriveSprintDayVisualState(
	day: Pick<
		SprintDayView,
		| "calendarDate"
		| "dayType"
		| "pauseStatus"
		| "persisted"
		| "totalTasksCount"
		| "completedTasksCount"
		| "isActiveDay"
	>,
	todayDhaka: string,
): SprintDayVisualState {
	if (
		day.dayType === "extended_pause" &&
		day.pauseStatus === "pending_approval"
	) {
		return "pending_pause";
	}

	if (
		day.dayType === "exam_pause" ||
		day.dayType === "holiday_pause" ||
		(day.dayType === "extended_pause" && day.pauseStatus === "approved")
	) {
		return "paused";
	}

	if (!day.persisted && day.calendarDate < todayDhaka) {
		return "past_unenrolled";
	}

	if (day.dayType === "rest") {
		return "rest";
	}

	if (
		day.totalTasksCount > 0 &&
		day.completedTasksCount >= day.totalTasksCount
	) {
		return "completed";
	}

	if (day.calendarDate === todayDhaka) {
		return "today";
	}

	if (day.calendarDate < todayDhaka) {
		if (day.completedTasksCount > 0 || day.isActiveDay) {
			return "partial";
		}
		if (day.totalTasksCount > 0) {
			return "missed";
		}
		return "past_unenrolled";
	}

	return "upcoming";
}

export function deriveSprintDaySummary(
	day: Pick<
		SprintDayView,
		"dayType" | "daySummary" | "plannedTasks" | "pauseStatus"
	>,
	visualState: SprintDayVisualState,
): string {
	if (visualState === "paused") {
		if (day.dayType === "exam_pause") {
			return "Examination pause";
		}
		if (day.dayType === "holiday_pause") {
			return "Holiday pause";
		}
		return "Approved extended pause";
	}

	if (visualState === "pending_pause") {
		return "Pause approval pending";
	}

	if (visualState === "rest") {
		return "Rest day";
	}

	if (visualState === "past_unenrolled") {
		return "Before setup";
	}

	if (day.daySummary && day.daySummary.trim().length > 0) {
		return day.daySummary.trim();
	}

	const primaryTask = day.plannedTasks.find(
		(t) => t.taskType !== "daily_quest",
	);
	if (primaryTask) {
		return (primaryTask.skillName ?? primaryTask.title).slice(0, 160);
	}

	return day.plannedTasks.length > 0
		? (day.plannedTasks[0]?.title ?? "Focused practice").slice(0, 160)
		: "No activities scheduled";
}

export function buildEnrichedSprintDayView(
	day: SprintDay,
	todayDhaka: string,
	appointmentDates?: ReadonlySet<string>,
): SprintDayView {
	const isoDow = getIsoDayOfWeek(day.calendarDate);
	const tasks = day.plannedTasks ?? [];
	const completedTasksCount = tasks.filter((t) => t.completed).length;
	const plannedMinutes = tasks.reduce(
		(sum, t) => sum + (t.estimatedMinutes ?? 15),
		0,
	);
	const hasConfirmedAppointment =
		Boolean(appointmentDates?.has(day.calendarDate)) ||
		tasks.some((t) => Boolean(t.appointment));

	const baseView: SprintDayView = {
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
		daySummary: day.daySummary ?? undefined,
		hasConfirmedAppointment,
		resumedEarly: day.resumedEarly,
		note: day.note ?? null,
	};

	const visualState = deriveSprintDayVisualState(baseView, todayDhaka);
	const daySummary = deriveSprintDaySummary(baseView, visualState);

	return {
		...baseView,
		dayVisualState: visualState,
		daySummary,
	};
}

export function buildUnpersistedSprintDayPlaceholder(
	calendarDate: string,
	sprintWeekNumber: number,
	todayDhaka: string,
	appointmentDates?: ReadonlySet<string>,
): SprintDayView {
	const isoDow = getIsoDayOfWeek(calendarDate);
	const base: SprintDayView = {
		id: null,
		calendarDate,
		dayOfWeek: isoDow,
		dayName: getDayNameFromIsoWeekday(isoDow),
		sprintWeekNumber,
		dayType: "rest",
		pauseStatus: "none",
		pauseReviewRequestId: null,
		pauseRecordId: null,
		excludedFromConsistency: true,
		suspendsFreshnessDecay: false,
		plannedTasks: [],
		completedTasksCount: 0,
		totalTasksCount: 0,
		plannedMinutes: 0,
		plannedBudgetMinutes: 0,
		focusedMinutes: 0,
		isActiveDay: false,
		scoreConfigId: null,
		dailyScoreSnapshot: null,
		persisted: false,
		hasConfirmedAppointment: Boolean(appointmentDates?.has(calendarDate)),
		resumedEarly: false,
		note: null,
	};
	const visualState = deriveSprintDayVisualState(base, todayDhaka);
	return {
		...base,
		dayVisualState: visualState,
		daySummary: deriveSprintDaySummary(base, visualState),
	};
}

export function computeWeeklyMetrics(
	days: readonly SprintDayView[],
): SprintWeekSummaryMetrics {
	let plannedDaysCount = 0;
	let restDaysCount = 0;
	let pausedDaysCount = 0;
	let pendingPauseDaysCount = 0;
	let activeDaysCount = 0;
	let totalPlannedMinutes = 0;
	let totalFocusedMinutes = 0;
	let remainingMinutes = 0;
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
		const dayPlannedMinutes =
			day.plannedMinutes ??
			day.plannedTasks.reduce((s, t) => s + (t.estimatedMinutes ?? 15), 0);
		totalPlannedMinutes += dayPlannedMinutes;
		totalFocusedMinutes += day.focusedMinutes;
		remainingMinutes += day.plannedTasks
			.filter((t) => !t.completed)
			.reduce((s, t) => s + (t.estimatedMinutes ?? 15), 0);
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
		totalPlannedMinutes,
		totalFocusedMinutes,
		remainingMinutes,
		totalTasksCount,
		completedTasksCount,
		taskCompletionRatePercent,
	};
}

export function selectRecommendedNextActivity(
	days: readonly SprintDayView[],
	todayDhaka: string,
): SprintActivityViewDto | null {
	const isActionableDay = (day: SprintDayView): boolean =>
		day.dayVisualState !== "rest" &&
		day.dayVisualState !== "paused" &&
		day.dayVisualState !== "past_unenrolled";

	const todayDay = days.find((d) => d.calendarDate === todayDhaka);
	if (todayDay && isActionableDay(todayDay)) {
		const nextToday = todayDay.plannedTasks.find((task) => !task.completed);
		if (nextToday) {
			return nextToday;
		}
	}

	const upcomingDays = days
		.filter((d) => d.calendarDate > todayDhaka && isActionableDay(d))
		.sort((a, b) => a.calendarDate.localeCompare(b.calendarDate));

	for (const day of upcomingDays) {
		const nextTask = day.plannedTasks.find((task) => !task.completed);
		if (nextTask) {
			return nextTask;
		}
	}

	return null;
}

export function buildConfirmedAppointmentsDto(
	interviews: readonly MockInterview[],
	learnerUserId: string,
): ConfirmedAppointmentDto[] {
	return interviews.map((interview) => {
		const isPro = interview.interviewType === "professional";
		const taskType: ConfirmedAppointmentDto["taskType"] = isPro
			? "mentor_interview"
			: interview.interviewerUserId === learnerUserId &&
					interview.candidateUserId !== learnerUserId
				? "peer_interviewer"
				: "peer_interview";

		return {
			id: interview.id,
			interviewId: interview.id,
			calendarDate: getDhakaDateString(interview.scheduledStartAt),
			taskType,
			interviewType: interview.interviewType,
			title: isPro
				? "Professional Mock Interview (10 min)"
				: taskType === "peer_interviewer"
					? "Peer Mock Interview (Interviewer)"
					: "Peer Mock Interview (Candidate)",
			scheduledStartAt: interview.scheduledStartAt.toISOString(),
			scheduledEndAt: interview.scheduledEndAt.toISOString(),
			scheduledTimeLabel: formatDhakaTimeRangeLabel(
				interview.scheduledStartAt,
				interview.scheduledEndAt,
			),
		};
	});
}

function resolveNextAvailablePreparationDateForView(params: {
	days: readonly SprintDayView[];
	weekEndDate: string;
	todayDhaka: string;
	passExpiryDate: string | null;
	preferredStudyDays: readonly number[];
	activePausedDates: ReadonlySet<string>;
	explicitDate?: string | null;
}): string | null {
	if (params.explicitDate !== undefined) {
		return params.explicitDate;
	}

	const upcomingPlannedInWeek = params.days.find(
		(d) =>
			d.calendarDate >= params.todayDhaka &&
			d.dayType === "planned" &&
			d.dayVisualState !== "paused" &&
			d.plannedTasks.length > 0,
	);
	if (upcomingPlannedInWeek) {
		return upcomingPlannedInWeek.calendarDate;
	}

	if (params.preferredStudyDays.length === 0) {
		return null;
	}
	const studySet = new Set<number>(params.preferredStudyDays);
	const startSearch = addDaysToDateKey(params.weekEndDate, 1);
	for (let offset = 0; offset < 28; offset += 1) {
		const dateKey = addDaysToDateKey(startSearch, offset);
		if (dateKey < params.todayDhaka) {
			continue;
		}
		if (params.passExpiryDate && dateKey > params.passExpiryDate) {
			return null;
		}
		if (
			studySet.has(getIsoWeekdayOfDateKey(dateKey)) &&
			!params.activePausedDates.has(dateKey)
		) {
			return dateKey;
		}
	}
	return null;
}

export interface AssembleFullSprintWeekInput {
	enrollment: Enrollment;
	careerTrack: {
		id: string;
		slug: string;
		name: string;
	};
	weekBounds: DhakaWeekBounds;
	asOfDate: Date;
	allSprintDays: readonly SprintDay[];
	allPauses: readonly SprintPause[];
	weekInterviews: readonly MockInterview[];
	diagnosticCompleted: boolean;
	scoringWeightsPayload: ConfigurationPayloadMap["scoring_weights"];
	unlockThresholdsPayload: ConfigurationPayloadMap["unlock_thresholds"];
	pauseLimitsPayload: PauseLimitsPayload;
	streak: StreakComputationResult;
	pauseQuotas: PauseQuotaSummary;
	checkpointCounts: {
		passed: number;
		total: number;
	};
	scoringSnapshot?: {
		preMentorScoreUnrounded: number;
		consistencyPercent: number | null;
		masteryPercent: number | null;
		readinessScore: number | null;
	};
	latestGeneration: SprintGenerationDto | null;
	generation?: SprintGenerationDto | null;
	whyThisSprint?: SprintWhyThisSprintJson | null;
	nextAvailablePreparationDate?: string | null;
	personalization?: SprintPersonalizationSummary;
	generationMeta?: SprintWeekResponse["generationMeta"];
}

/**
 * Pure assembler for `GET /api/v1/sprints/enrollments/:enrollmentId/current`
 * and `GET /api/v1/sprints/enrollments/:enrollmentId/weeks/:weekNumber` (Phase 09).
 */
export function assembleFullSprintWeekResponse(
	input: AssembleFullSprintWeekInput,
): SprintWeekResponse {
	const {
		enrollment,
		careerTrack,
		weekBounds,
		asOfDate,
		allSprintDays,
		allPauses,
		weekInterviews,
		diagnosticCompleted,
		scoringWeightsPayload,
		unlockThresholdsPayload,
		pauseLimitsPayload,
		streak,
		pauseQuotas,
		checkpointCounts,
		scoringSnapshot,
		latestGeneration,
		generation,
		whyThisSprint,
		nextAvailablePreparationDate,
		personalization,
		generationMeta,
	} = input;

	const todayDhaka = getDhakaDateString(asOfDate);
	const passExpiryDate = enrollment.passExpiresAt
		? getDhakaDateString(enrollment.passExpiresAt)
		: null;
	const activePaid = hasActivePaidPass(enrollment, asOfDate);
	const expiredPass =
		enrollment.status === "expired" || isPassExpired(enrollment, asOfDate);

	const prefs = normalizeSprintPreferencesFromEnrollment(enrollment, {
		hasSprintDays: allSprintDays.length > 0,
	});

	const dayByDate = new Map<string, SprintDay>(
		allSprintDays.map((day) => [day.calendarDate, day]),
	);

	const hasPersistedDaysInWeek = weekBounds.calendarDates.some((dateKey) =>
		dayByDate.has(dateKey),
	);
	const setupCompleted = prefs.setupCompleted;
	const hasGeneratedPlan = hasPersistedDaysInWeek;

	const confirmedAppointments = buildConfirmedAppointmentsDto(
		weekInterviews,
		enrollment.userId,
	);
	const appointmentDates = new Set(
		confirmedAppointments.map((appt) => appt.calendarDate),
	);

	const isPreSetupOrFreeEmpty =
		!hasPersistedDaysInWeek && (!setupCompleted || !activePaid);

	const weekDays: SprintDayView[] = isPreSetupOrFreeEmpty
		? []
		: weekBounds.calendarDates.map((dateStr) => {
				const persisted = dayByDate.get(dateStr);
				if (persisted) {
					return buildEnrichedSprintDayView(
						persisted,
						todayDhaka,
						appointmentDates,
					);
				}
				return buildUnpersistedSprintDayPlaceholder(
					dateStr,
					computeSprintWeekNumber(enrollment, dateStr),
					todayDhaka,
					appointmentDates,
				);
			});

	const metrics = computeWeeklyMetrics(weekDays);
	const isCurrentWeek =
		todayDhaka >= weekBounds.weekStartDate &&
		todayDhaka <= weekBounds.weekEndDate;

	const pauseOverview = buildPauseOverviewDto({
		pauses: allPauses,
		todayDhaka,
		limits: pauseLimitsPayload,
		passExpiryDate,
	});

	const activePausedDates = new Set<string>(
		weekDays
			.filter((d) => d.dayVisualState === "paused")
			.map((d) => d.calendarDate),
	);

	const currentWeekNumber = computeSprintWeekNumber(enrollment, todayDhaka);
	const availableWeekSet = new Set<number>();
	for (const day of allSprintDays) {
		availableWeekSet.add(day.sprintWeekNumber);
	}
	if (setupCompleted || activePaid) {
		availableWeekSet.add(currentWeekNumber);
	}
	const availableWeekNumbers = Array.from(availableWeekSet).sort(
		(a, b) => a - b,
	);
	const maxNavigableWeek = Math.max(
		currentWeekNumber,
		...(availableWeekNumbers.length > 0 ? availableWeekNumbers : [1]),
	);

	const preMentorScoreUnrounded =
		scoringSnapshot?.preMentorScoreUnrounded ??
		Number(enrollment.preMentorScore ?? 0);
	const requiredPreMentorScore =
		unlockThresholdsPayload.mockInterviewMinPreMentorScore;
	const proInterviewBookedThisWeek = confirmedAppointments.some(
		(appt) => appt.interviewType === "professional",
	);

	const interviewEligibility: InterviewEligibilitySummaryDto = {
		canIncludePeerInterview: activePaid && scoringWeightsPayload.peerWeight > 0,
		canIncludeProInterview:
			activePaid &&
			enrollment.mockInterviewUnlocked &&
			preMentorScoreUnrounded >= requiredPreMentorScore,
		preMentorScoreUnrounded,
		requiredPreMentorScore,
		requiredCheckpointsPassed: checkpointCounts.passed,
		requiredCheckpointsTotal: checkpointCounts.total,
		proInterviewBookedThisWeek,
		verifiedJobsInitialReadinessScore:
			unlockThresholdsPayload.verifiedJobsInitialReadinessScore,
		verifiedJobsContinuedReadinessScore:
			unlockThresholdsPayload.verifiedJobsContinuedReadinessScore,
	};

	const latestDaySnapshot =
		[...allSprintDays].reverse().find((d) => d.dailyScoreSnapshot !== null)
			?.dailyScoreSnapshot ?? null;

	const scoringSummary: SprintScoringSummaryDto = {
		sprintTaskCompletionPercent: metrics.taskCompletionRatePercent,
		activePreparationDaysCount: metrics.activeDaysCount,
		currentStreak: streak.currentStreak,
		longestStreak: streak.longestStreak,
		consistencyPercent:
			scoringSnapshot?.consistencyPercent ??
			latestDaySnapshot?.consistency ??
			null,
		masteryPercent:
			scoringSnapshot?.masteryPercent ?? latestDaySnapshot?.mastery ?? null,
		xpTotal: enrollment.xpTotal,
		preMentorScore:
			enrollment.preMentorScore !== null
				? { value: Number(enrollment.preMentorScore), max: 60 }
				: null,
		readinessScore:
			scoringSnapshot?.readinessScore ??
			(enrollment.readinessScore !== null
				? Number(enrollment.readinessScore)
				: null),
		decaySuspendedByPassExpiry: expiredPass,
	};

	const paceLabel =
		prefs.preferredPace === "relaxed" ? "light" : prefs.preferredPace;
	const resolvedWhy: SprintWhyThisSprintJson = whyThisSprint ??
		latestGeneration?.whyThisSprint ?? {
			summary: hasGeneratedPlan
				? `Your weekly ${careerTrack.name} Sprint aligns with your persisted preparation goals and time budget.`
				: `Complete Sprint Setup to generate a personalized ${careerTrack.name} weekly plan.`,
			reasons: hasGeneratedPlan
				? [
						`Scheduled for ${prefs.preferredStudyDays.length} days (${prefs.totalWeeklyMinutes} min/week) at a ${paceLabel} pace.`,
					]
				: [],
			evidenceSources: hasGeneratedPlan
				? ["Persisted Enrollment Preferences"]
				: [],
		};

	const recommendedNextActivity =
		activePaid && hasGeneratedPlan
			? selectRecommendedNextActivity(weekDays, todayDhaka)
			: null;

	const resolvedNextAvailableDate = resolveNextAvailablePreparationDateForView({
		days: weekDays,
		weekEndDate: weekBounds.weekEndDate,
		todayDhaka,
		passExpiryDate,
		preferredStudyDays: prefs.preferredStudyDays,
		activePausedDates,
		explicitDate: nextAvailablePreparationDate,
	});

	return {
		enrollmentId: enrollment.id,
		userId: enrollment.userId,
		careerTrackId: enrollment.careerTrackId,
		careerTrackSlug: careerTrack.slug,
		careerTrackName: careerTrack.name,
		timezone: "Asia/Dhaka",
		todayDate: todayDhaka,
		hasGeneratedPlan,
		setupCompleted,
		hasPersistedDaysInWeek,
		isReadOnly: !activePaid,
		availableWeekNumbers,
		maxNavigableWeek,
		week: {
			sprintWeekNumber: weekBounds.sprintWeekNumber,
			weekStartDate: weekBounds.weekStartDate,
			weekEndDate: weekBounds.weekEndDate,
			isCurrentWeek,
		},
		schedulePreferences: {
			weeklyStudyDays: prefs.weeklyStudyDays,
			preferredStudyDays: prefs.preferredStudyDays,
			restDays: prefs.restDays,
			dailyMinutes: prefs.dailyMinutes,
			dailyMinuteOverrides: prefs.dailyMinuteOverrides,
			totalWeeklyMinutes: prefs.totalWeeklyMinutes,
			preferredPace: prefs.preferredPace,
			preparationGoal: prefs.preparationGoal,
			upcomingInterviewDate: prefs.upcomingInterviewDate,
			targetRole: enrollment.intakeProfile?.targetRole ?? null,
			goals: enrollment.intakeProfile?.goals ?? null,
		},
		pendingNextWeekSchedule: enrollment.pendingScheduleChange ?? null,
		accessState: {
			accessTier: enrollment.accessTier,
			status: enrollment.status,
			hasActivePaidPass: activePaid,
			isPassExpired: expiredPass,
			passStartedAt: enrollment.passStartedAt,
			passExpiresAt: enrollment.passExpiresAt,
			mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
			diagnosticCompleted,
		},
		streak,
		activeDayMinMinutes: scoringWeightsPayload.activeDayMinMinutes,
		metrics,
		scoringSummary,
		recommendedNextActivity,
		days: weekDays,
		pauseQuotas,
		pauseOverview,
		whyThisSprint: resolvedWhy,
		interviewEligibility,
		confirmedAppointments,
		latestGeneration,
		...(generation !== undefined ? { generation } : {}),
		nextAvailablePreparationDate: resolvedNextAvailableDate,
		...(personalization ? { personalization } : {}),
		...(generationMeta ? { generationMeta } : {}),
	};
}
