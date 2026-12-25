import type {
	Enrollment,
	IntakeProfileJson,
	PendingScheduleChangeJson,
} from "../../db/schema/enrollment.js";
import type { ReviewRequest } from "../../db/schema/governance.js";
import type {
	DailyScoreSnapshotJson,
	PlannedTasksJson,
	SprintDay,
	SprintGeneration,
	SprintPause,
	SprintWhyThisSprintJson,
} from "../../db/schema/sprint.js";
import type { ConfigurationPayloadMap } from "../configuration/configuration.validation.js";
import type { RecalculateEnrollmentResult } from "../scoring/scoring.service.js";
import {
	addCalendarDays,
	diffCalendarDays,
	parseCalendarDateToUtcMs,
	toDhakaDateString,
} from "../scoring/scoring.types.js";

export type PauseLimitsPayload = ConfigurationPayloadMap["pause_limits"];

export type IsoWeekdayNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type SprintPace = "relaxed" | "standard" | "intensive";
export type PreparationGoal =
	| "balanced"
	| "weak_areas"
	| "fundamentals"
	| "problem_solving"
	| "interview_performance"
	| "upcoming_interview";

export interface SprintPreferencesDto {
	enrollmentId: string;
	preferredStudyDays: IsoWeekdayNumber[];
	restDays: IsoWeekdayNumber[];
	weeklyStudyDays: number;
	dailyMinutes: number;
	dailyMinuteOverrides: Record<string, number>;
	totalWeeklyMinutes: number;
	preferredPace: SprintPace;
	preparationGoal: PreparationGoal;
	upcomingInterviewDate: string | null;
	setupCompleted: boolean;
}

export interface UpdateSprintPreferencesInput {
	preferredStudyDays: number[];
	dailyMinutes: number;
	dailyMinuteOverrides?: Record<string, number>;
	preferredPace: SprintPace;
	preparationGoal: PreparationGoal;
	upcomingInterviewDate?: string | null;
}

export interface SprintGenerationDto {
	id: string;
	enrollmentId: string;
	weekStartDate: string;
	weekEndDate: string;
	sprintWeekNumber: number;
	triggerSource: SprintGeneration["triggerSource"];
	status: SprintGeneration["status"];
	stage: string;
	packId: string | null;
	packVersion: string | null;
	aiWorkflow: string | null;
	aiProvider: string | null;
	aiModel: string | null;
	promptVersion: string | null;
	generatorMode: string;
	whyThisSprint: SprintWhyThisSprintJson | null;
	errorCode: string | null;
	errorMessage: string | null;
	startedAt: Date;
	completedAt: Date | null;
}

export type SprintWhySummaryDto = SprintWhyThisSprintJson;

export type PlannedTaskItem = PlannedTasksJson[number];
export type PlannedTaskType = PlannedTaskItem["taskType"];

export type SelfDeclaredPauseDayType = "rest" | "exam_pause" | "holiday_pause";
export type ExtendedPauseCategory =
	| "medical"
	| "exam"
	| "holiday"
	| "family_emergency"
	| "travel"
	| "other";

export type PreparationActivitySource =
	| "self_study"
	| "sprint_task"
	| "quest_mission"
	| "chapter_checkpoint"
	| "daily_quest"
	| "targeted_review"
	| "peer_interview"
	| "mentor_interview";

export interface DhakaWeekBounds {
	weekStartDate: string;
	weekEndDate: string;
	calendarDates: string[];
	sprintWeekNumber: number;
}

export interface StreakComputationResult {
	currentStreak: number;
	longestStreak: number;
	activeToday: boolean;
	lastActiveDate: string | null;
	effectiveAsOfDate: string;
}

export interface PauseQuotaSummary {
	todayDate?: string;
	config: {
		id: string;
		version: number;
		limits: PauseLimitsPayload;
	};
	passWindow: {
		passStartedAt: Date | null;
		passExpiresAt: Date | null;
		passStartDate: string | null;
		passExpiryDate: string | null;
		hasActivePaidPass: boolean;
		pausesExtendPassExpiry: false;
	};
	currentWeek: {
		weekStartDate: string;
		weekEndDate: string;
		selfDeclaredRestDaysUsed: number;
		selfDeclaredRestDaysRemaining: number;
		scheduledRestDaysCount: number;
	};
	currentPass: {
		selfDeclaredExamPauseDaysUsed: number;
		selfDeclaredExamPauseDaysRemaining: number;
		selfDeclaredHolidayPauseDaysUsed: number;
		selfDeclaredHolidayPauseDaysRemaining: number;
		approvedExtendedPauseDaysUsed: number;
		pendingExtendedPauseDaysCount: number;
	};
	upcomingAndActivePauses: Array<{
		calendarDate: string;
		dayType: SprintDay["dayType"];
		pauseStatus: SprintDay["pauseStatus"];
		pauseReviewRequestId: string | null;
	}>;
	pauseHistory?: SprintPauseRecordDto[];
	pauseOverview?: PauseOverviewDto;
}

export type SprintDayVisualState =
	| "completed"
	| "partial"
	| "today"
	| "upcoming"
	| "rest"
	| "paused"
	| "pending_pause"
	| "missed"
	| "past_unenrolled";

export type SprintActivityViewDto = PlannedTaskItem;

export interface SprintPauseRecordDto {
	id: string;
	reasonType: SprintPause["reasonType"];
	reasonLabel: string;
	pauseCategory: string | null;
	startDate: string;
	endDate: string;
	originalEndDate: string;
	resumeDate: string;
	calendarDays: number;
	preparationDays: number;
	lifecycleState: SprintPause["lifecycleState"];
	requiresApproval: boolean;
	reviewRequestId: string | null;
	note: string | null;
	resolutionNote: string | null;
	canResumeEarly: boolean;
	canCancel: boolean;
	resumedAt: string | null;
	createdAt: string;
}

export interface PauseOverviewDto {
	activePause: SprintPauseRecordDto | null;
	scheduledPauses: SprintPauseRecordDto[];
	pendingApprovalPauses: SprintPauseRecordDto[];
	recentDeclinedPause: SprintPauseRecordDto | null;
	recentPauses: SprintPauseRecordDto[];
	pauseHistory: SprintPauseRecordDto[];
	policyLimits: PauseLimitsPayload;
	passExpiryNote: string;
}

export interface ConfirmedAppointmentDto {
	id: string;
	interviewId: string;
	calendarDate: string;
	taskType: "peer_interview" | "peer_interviewer" | "mentor_interview";
	interviewType: "peer" | "professional";
	title: string;
	scheduledStartAt: string;
	scheduledEndAt: string;
	scheduledTimeLabel: string;
}

export interface InterviewEligibilitySummaryDto {
	canIncludePeerInterview: boolean;
	canIncludeProInterview: boolean;
	preMentorScoreUnrounded: number;
	requiredPreMentorScore: number;
	requiredCheckpointsPassed: number;
	requiredCheckpointsTotal: number;
	proInterviewBookedThisWeek: boolean;
	verifiedJobsInitialReadinessScore: number;
	verifiedJobsContinuedReadinessScore: number;
}

export interface SprintScoringSummaryDto {
	sprintTaskCompletionPercent: number;
	activePreparationDaysCount: number;
	currentStreak: number;
	longestStreak: number;
	consistencyPercent: number | null;
	masteryPercent: number | null;
	xpTotal: number;
	preMentorScore: {
		value: number;
		max: 60;
	} | null;
	readinessScore: number | null;
	decaySuspendedByPassExpiry: boolean;
}

export interface SprintDayView {
	id: string | null;
	calendarDate: string;
	dayOfWeek: number;
	dayName: string;
	sprintWeekNumber: number;
	dayType: SprintDay["dayType"];
	pauseStatus: SprintDay["pauseStatus"];
	pauseReviewRequestId: string | null;
	pauseRecordId?: string | null;
	excludedFromConsistency: boolean;
	suspendsFreshnessDecay: boolean;
	plannedTasks: PlannedTasksJson;
	completedTasksCount: number;
	totalTasksCount: number;
	plannedMinutes?: number;
	plannedBudgetMinutes?: number;
	focusedMinutes: number;
	isActiveDay: boolean;
	scoreConfigId: string | null;
	dailyScoreSnapshot: DailyScoreSnapshotJson | null;
	persisted: boolean;
	daySummary?: string;
	dayVisualState?: SprintDayVisualState;
	hasConfirmedAppointment?: boolean;
	resumedEarly?: boolean;
	note?: string | null;
}

export type SprintDayViewDto = SprintDayView;

export interface SprintPersonalizationSummary {
	careerTrack: {
		id: string;
		name: string;
		slug: string;
		activePackId: string | null;
		activePackVersion: string | null;
	};
	diagnosticCompleted: boolean;
	diagnosticWeakConcepts: string[];
	diagnosticPriorities: string[];
	priorityWeakSkills: Array<{
		skillNodeId: string;
		name: string;
		status: string;
		isMustHave: boolean;
		masteryScore: number;
		freshnessFactor: number;
	}>;
	missingCheckpointTopics: Array<{
		topicNodeId: string;
		name: string;
		parentSkillNodeId: string | null;
	}>;
	dueReviewQueueCount: number;
	recentInterviewFocusPoints: string[];
	approvedMissionsMatchedCount: number;
	scheduledInterviewsIncorporatedCount: number;
	peerPracticeEnabled: boolean;
	professionalMockInterviewUnlocked: boolean;
	mandatoryAssessmentsPreserved: true;
}

export interface SprintWeekSummaryMetrics {
	totalDays: number;
	plannedDaysCount: number;
	restDaysCount: number;
	pausedDaysCount: number;
	pendingPauseDaysCount: number;
	activeDaysCount: number;
	totalPlannedMinutes?: number;
	totalFocusedMinutes: number;
	remainingMinutes?: number;
	totalTasksCount: number;
	completedTasksCount: number;
	taskCompletionRatePercent: number;
}

export type WeeklyMetricsDto = SprintWeekSummaryMetrics;

export interface SprintWeekResponse {
	enrollmentId: string;
	userId: string;
	careerTrackId: string;
	careerTrackSlug?: string;
	careerTrackName?: string;
	timezone: "Asia/Dhaka";
	todayDate?: string;
	hasGeneratedPlan?: boolean;
	setupCompleted?: boolean;
	hasPersistedDaysInWeek?: boolean;
	isReadOnly?: boolean;
	availableWeekNumbers?: number[];
	maxNavigableWeek?: number;
	week: {
		sprintWeekNumber: number;
		weekStartDate: string;
		weekEndDate: string;
		isCurrentWeek: boolean;
	};
	schedulePreferences: {
		weeklyStudyDays: number;
		preferredStudyDays?: IsoWeekdayNumber[];
		restDays?: IsoWeekdayNumber[];
		dailyMinutes?: number;
		dailyMinuteOverrides?: Record<string, number>;
		totalWeeklyMinutes?: number;
		preferredPace: IntakeProfileJson["preferredPace"];
		preparationGoal?: PreparationGoal;
		upcomingInterviewDate?: string | null;
		targetRole: string | null;
		goals: string | null;
	};
	pendingNextWeekSchedule?: PendingScheduleChangeJson | null;
	accessState: {
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		hasActivePaidPass: boolean;
		isPassExpired?: boolean;
		passStartedAt: Date | null;
		passExpiresAt: Date | null;
		mockInterviewUnlocked: boolean;
		diagnosticCompleted?: boolean;
	};
	streak: StreakComputationResult;
	activeDayMinMinutes: number;
	metrics: SprintWeekSummaryMetrics;
	scoringSummary?: SprintScoringSummaryDto;
	recommendedNextActivity?: SprintActivityViewDto | null;
	days: SprintDayView[];
	pauseQuotas: PauseQuotaSummary;
	pauseOverview?: PauseOverviewDto;
	whyThisSprint?: SprintWhySummaryDto | null;
	interviewEligibility?: InterviewEligibilitySummaryDto;
	confirmedAppointments?: ConfirmedAppointmentDto[];
	latestGeneration?: SprintGenerationDto | null;
	generation?: SprintGenerationDto | null;
	nextAvailablePreparationDate?: string | null;
	personalization?: SprintPersonalizationSummary;
	generationMeta?: {
		createdDaysCount: number;
		updatedDaysCount: number;
		preservedDaysCount: number;
		skippedPastDaysCount: number;
		skippedPostExpiryDaysCount: number;
		regenerated: boolean;
		replayedIdempotent?: boolean;
	};
}

export interface SprintRangeResponse {
	enrollmentId: string;
	userId: string;
	careerTrackId: string;
	timezone: "Asia/Dhaka";
	range: {
		startDate: string;
		endDate: string;
		totalCalendarDays: number;
	};
	streak: StreakComputationResult;
	activeDayMinMinutes: number;
	metrics: SprintWeekSummaryMetrics;
	days: SprintDayView[];
}

export interface RecordPreparationActivityInput {
	enrollmentId: string;
	userId?: string;
	occurredAt?: Date;
	calendarDate?: string;
	focusedMinutesDelta?: number;
	completedTaskId?: string;
	completedTaskType?: PlannedTaskType;
	completedTaskReferenceId?: string;
	completedTaskTitle?: string;
	source: PreparationActivitySource;
	summary?: string;
	skipScoreRecalculation?: boolean;
	/** Enforced on learner HTTP endpoint to prevent forging completion of deferred modules. */
	blockDeferredTasks?: boolean;
}

export interface InternalCompletedActivityPayload {
	enrollmentId: string;
	calendarDateDhaka: string;
	taskId?: string;
	taskType: PlannedTaskType;
	sourceEntityId?: string;
	taskTitle?: string;
	minutesSpent?: number;
	completedAt?: Date;
	summary?: string;
	skipScoreRecalculation?: boolean;
}

export interface RecordPreparationActivityResult {
	enrollmentId: string;
	calendarDate: string;
	sprintDay: SprintDay;
	activeDayMinMinutes: number;
	addedFocusedMinutes: number;
	completedTask: PlannedTaskItem | null;
	isActiveDay: boolean;
	newlyQualifiedActiveDay: boolean;
	qualificationReason:
		| "already_active"
		| "focused_minutes"
		| "daily_quest_plus_task"
		| "focused_minutes_and_tasks"
		| "not_yet_qualified";
	activeDayLedgerEntryId: string | null;
	streak: StreakComputationResult;
	scoringRecalculation: RecalculateEnrollmentResult | null;
}

export interface ScheduleConflictDto {
	interviewId: string;
	interviewType: "peer" | "professional";
	calendarDate: string;
	scheduledDate: string;
	title: string;
	scheduledTimeRange: string;
	scheduledTimeLabel: string;
	reason: "DAY_MARKED_REST" | "DAY_BUDGET_REDUCED";
	message: string;
}

export interface UpdateSprintScheduleResult {
	enrollmentId: string;
	scopeApplied: "next_week" | "rest_of_week" | "both";
	intakeProfile: IntakeProfileJson;
	mandatoryAssessmentsPreserved: true;
	passExpiresAtUnchanged: true;
	currentWeekUpdated: boolean;
	nextWeekUpdated: boolean;
	pendingNextWeekSchedule: PendingScheduleChangeJson | null;
	conflicts: ScheduleConflictDto[];
	currentWeekSprint: SprintWeekResponse;
}

export type UpdateScheduleResponseDto = UpdateSprintScheduleResult;

export interface DeclareSelfPauseResult {
	enrollmentId: string;
	dayType: SelfDeclaredPauseDayType;
	pauseStatus: "self_declared";
	startDate: string;
	endDate: string;
	resumeDate: string;
	calendarDays: number;
	preparationDays: number;
	affectedDates: string[];
	passExpiresAtUnchanged: true;
	passExpiresAt: Date | null;
	streak: StreakComputationResult;
	pauseQuotas: PauseQuotaSummary;
	days: SprintDayView[];
	pauseRecord: SprintPauseRecordDto;
}

export interface ResumePreparationResult {
	enrollmentId: string;
	resumedOnDate: string;
	restoredDates: string[];
	pauseRecord: SprintPauseRecordDto;
	passExpiresAtUnchanged: true;
	passExpiresAt: Date | null;
	streak: StreakComputationResult;
	pauseQuotas: PauseQuotaSummary;
	pauseOverview: PauseOverviewDto;
	currentWeekSprint?: SprintWeekResponse;
}

export interface CancelSelfPauseResult {
	enrollmentId: string;
	calendarDate: string;
	previousDayType: SprintDay["dayType"];
	day: SprintDayView;
	streak: StreakComputationResult;
	pauseQuotas: PauseQuotaSummary;
}

export interface ExtendedPauseRequestPayload {
	enrollmentId: string;
	careerTrackId: string;
	startDate: string;
	endDate: string;
	requestedDays: number;
	calendarDates: string[];
	pauseCategory: ExtendedPauseCategory;
	passExpiresAt: string | null;
	doesNotExtendPassExpiry: true;
	priorDayStates?: Array<{
		calendarDate: string;
		dayType: SprintDay["dayType"];
		pauseStatus: SprintDay["pauseStatus"];
	}>;
}

export interface ExtendedPauseRequestView {
	id: string;
	requestType: ReviewRequest["requestType"];
	status: ReviewRequest["status"];
	enrollmentId: string;
	submittedByUserId: string;
	reason: string;
	pauseCategory: ExtendedPauseCategory;
	startDate: string;
	endDate: string;
	requestedDays: number;
	calendarDates: string[];
	doesNotExtendPassExpiry: true;
	assignedAdminId: string | null;
	resolutionNote: string | null;
	resolvedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	learner?: {
		id: string;
		fullName: string;
		email: string | null;
	} | null;
	enrollment?: {
		id: string;
		careerTrackId: string;
		careerTrackName: string | null;
		accessTier: Enrollment["accessTier"];
		status: Enrollment["status"];
		passExpiresAt: Date | null;
	} | null;
}

export interface SubmitExtendedPauseResult {
	reviewRequest: ExtendedPauseRequestView;
	affectedDays: SprintDayView[];
	pauseRecord: SprintPauseRecordDto;
	passExpiresAtUnchanged: true;
	passExpiresAt: Date | null;
	policyNotice: string;
}

export interface ReviewExtendedPauseResult {
	decision: "approved" | "rejected";
	reviewRequest: ExtendedPauseRequestView;
	pauseRecord: SprintPauseRecordDto | null;
	affectedDaysCount: number;
	affectedDates: string[];
	freshnessDecaySuspendedForApprovedDates: boolean;
	excludedFromConsistencyForApprovedDates: boolean;
	passExpiresAtUnchanged: true;
	passExpiresAt: Date | null;
	streak: StreakComputationResult;
	recalculatedScores: {
		overallMastery: number;
		consistencyScore: number;
		preMentorScore: number;
		readinessScore: number;
	};
}

const ISO_DAY_NAMES: readonly string[] = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
];

/**
 * Validates that a string is a real YYYY-MM-DD calendar date (e.g. rejects 2026-02-31).
 */
export function isValidCalendarDate(dateStr: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
		return false;
	}
	return addCalendarDays(dateStr, 0) === dateStr;
}

/**
 * Returns ISO weekday (1 = Monday .. 7 = Sunday) for a YYYY-MM-DD calendar date.
 */
export function getIsoDayOfWeek(dateStr: string): number {
	const utcDay = new Date(parseCalendarDateToUtcMs(dateStr)).getUTCDay();
	return utcDay === 0 ? 7 : utcDay;
}

export function getDayNameFromIsoWeekday(isoDayOfWeek: number): string {
	return ISO_DAY_NAMES[isoDayOfWeek - 1] ?? "Monday";
}

/**
 * Returns the Monday (start) of the Monday–Sunday week containing `dateStr`.
 */
export function getMondayOfWeek(dateStr: string): string {
	const isoDow = getIsoDayOfWeek(dateStr);
	return addCalendarDays(dateStr, -(isoDow - 1));
}

/**
 * Enumerates every calendar date YYYY-MM-DD from startDate through endDate (inclusive).
 */
export function enumerateCalendarDates(
	startDate: string,
	endDate: string,
): string[] {
	const span = diffCalendarDays(startDate, endDate);
	if (span < 0) {
		return [];
	}
	const dates: string[] = [];
	for (let offset = 0; offset <= span; offset += 1) {
		dates.push(addCalendarDays(startDate, offset));
	}
	return dates;
}

/**
 * Anchor Monday in Asia/Dhaka used to number an enrollment's Sprint weeks (Week 1, Week 2, ...).
 */
export function getEnrollmentSprintAnchorMonday(
	enrollment: Pick<Enrollment, "passStartedAt" | "createdAt">,
): string {
	const anchorDate = enrollment.passStartedAt ?? enrollment.createdAt;
	return getMondayOfWeek(toDhakaDateString(anchorDate));
}

/**
 * Computes 1-based Sprint week number for a calendar date relative to the enrollment's pass/enrollment start.
 */
export function computeSprintWeekNumber(
	enrollment: Pick<Enrollment, "passStartedAt" | "createdAt">,
	calendarDate: string,
): number {
	const anchorMonday = getEnrollmentSprintAnchorMonday(enrollment);
	const targetMonday = getMondayOfWeek(calendarDate);
	const dayDiff = diffCalendarDays(anchorMonday, targetMonday);
	return Math.max(1, Math.floor(dayDiff / 7) + 1);
}

/**
 * Computes the Monday–Sunday Asia/Dhaka bounds for a date or 1-based weekNumber.
 */
export function getDhakaWeekBoundsForDate(
	enrollment: Pick<Enrollment, "passStartedAt" | "createdAt">,
	dateStr: string,
): DhakaWeekBounds {
	const weekStartDate = getMondayOfWeek(dateStr);
	const weekEndDate = addCalendarDays(weekStartDate, 6);
	return {
		weekStartDate,
		weekEndDate,
		calendarDates: enumerateCalendarDates(weekStartDate, weekEndDate),
		sprintWeekNumber: computeSprintWeekNumber(enrollment, weekStartDate),
	};
}

export function getDhakaWeekBoundsForWeekNumber(
	enrollment: Pick<Enrollment, "passStartedAt" | "createdAt">,
	weekNumber: number,
): DhakaWeekBounds {
	const safeWeek = Math.max(1, Math.floor(weekNumber));
	const anchorMonday = getEnrollmentSprintAnchorMonday(enrollment);
	const weekStartDate = addCalendarDays(anchorMonday, (safeWeek - 1) * 7);
	const weekEndDate = addCalendarDays(weekStartDate, 6);
	return {
		weekStartDate,
		weekEndDate,
		calendarDates: enumerateCalendarDates(weekStartDate, weekEndDate),
		sprintWeekNumber: safeWeek,
	};
}
