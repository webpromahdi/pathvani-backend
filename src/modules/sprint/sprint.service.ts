import { and, asc, count, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import {
	type Enrollment,
	enrollments,
	type IntakeProfileJson,
	intakeProfileJsonSchema,
	type PendingScheduleChangeJson,
	pendingScheduleChangeJsonSchema,
} from "../../db/schema/enrollment.js";
import {
	type MockInterview,
	mockInterviews,
} from "../../db/schema/interview.js";
import {
	missionAttempts,
	questMissions,
} from "../../db/schema/quest-mission.js";
import {
	type SprintDay,
	type SprintGeneration,
	sprintDays,
	sprintGenerations,
	sprintPauses,
} from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	enumerateDhakaDateKeys,
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
} from "../../utils/dhaka-date.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import {
	diffCalendarDays,
	toDhakaDateString,
} from "../scoring/scoring.types.js";
import {
	computeSprintWeekNumber,
	type DhakaWeekBounds,
	getDhakaWeekBoundsForDate,
	getDhakaWeekBoundsForWeekNumber,
	type RecordPreparationActivityResult,
	type ResumePreparationResult,
	type ScheduleConflictDto,
	type SprintGenerationDto,
	type SprintPersonalizationSummary,
	type SprintPreferencesDto,
	type SprintRangeResponse,
	type SprintWeekResponse,
	type SprintWhySummaryDto,
	type UpdateSprintPreferencesInput,
	type UpdateSprintScheduleResult,
} from "./sprint.types.js";
import type {
	GenerateSprintBody,
	GetSprintDaysQuery,
	LogPreparationActivityBody,
	ResumePauseBody,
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
	formatSprintDayViewForDate,
	getEnrollmentPauseSummary,
	listAdminExtendedPauseRequests,
	listEnrollmentExtendedPauseRequests,
	resumePreparation as resumePreparationInternal,
	reviewExtendedPauseRequest,
	submitExtendedPauseRequest,
} from "./sprint-pause.service.js";
import {
	generateHybridWeeklySprintPlan,
	loadSprintPlanningContext,
} from "./sprint-planner.service.js";
import {
	mergeSprintPreferencesIntoIntakeProfile,
	normalizePreferredStudyDays,
	normalizeSprintPreferencesFromEnrollment,
} from "./sprint-preferences.helper.js";
import {
	executeSingleEnrollmentRollover,
	type SingleEnrollmentRolloverResult,
} from "./sprint-rollover.service.js";
import { rebalanceRemainingWeekDays } from "./sprint-scheduler.helper.js";
import {
	assembleFullSprintWeekResponse,
	computeWeeklyMetrics,
	formatDhakaTimeRangeLabel,
} from "./sprint-week-assembler.helper.js";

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

export function formatSprintGenerationDto(
	row: SprintGeneration,
): SprintGenerationDto {
	return {
		id: row.id,
		enrollmentId: row.enrollmentId,
		weekStartDate: row.weekStartDate,
		weekEndDate: row.weekEndDate,
		sprintWeekNumber: row.sprintWeekNumber,
		triggerSource: row.triggerSource,
		status: row.status,
		stage: row.stage,
		packId: row.packId,
		packVersion: row.packVersion,
		aiWorkflow: row.aiWorkflow,
		aiProvider: row.aiProvider,
		aiModel: row.aiModel,
		promptVersion: row.promptVersion,
		generatorMode: row.generatorMode,
		whyThisSprint: row.whyThisSprint ?? null,
		errorCode: row.errorCode,
		errorMessage: row.errorMessage,
		startedAt: row.startedAt,
		completedAt: row.completedAt,
	};
}

function extractPgErrorDetails(error: unknown): {
	code?: string;
	constraint?: string;
} {
	if (!error || typeof error !== "object") {
		return {};
	}
	const direct = error as {
		code?: unknown;
		constraint?: unknown;
		cause?: unknown;
	};
	if (typeof direct.code === "string") {
		return {
			code: direct.code,
			constraint:
				typeof direct.constraint === "string" ? direct.constraint : undefined,
		};
	}
	if (direct.cause && typeof direct.cause === "object") {
		const cause = direct.cause as { code?: unknown; constraint?: unknown };
		if (typeof cause.code === "string") {
			return {
				code: cause.code,
				constraint:
					typeof cause.constraint === "string" ? cause.constraint : undefined,
			};
		}
	}
	return {};
}

async function hasCompletedDiagnosticForEnrollment(
	enrollment: Enrollment,
): Promise<boolean> {
	const db = getDb();
	const [reportRows, attemptRows] = await Promise.all([
		db
			.select({ id: diagnosticReports.id })
			.from(diagnosticReports)
			.where(
				and(
					eq(diagnosticReports.enrollmentId, enrollment.id),
					eq(diagnosticReports.analysisStatus, "completed"),
				),
			)
			.limit(1),
		db
			.select({ id: missionAttempts.id })
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(questMissions.missionType, "diagnostic"),
					eq(missionAttempts.status, "evaluated"),
				),
			)
			.limit(1),
	]);
	return reportRows.length > 0 || attemptRows.length > 0;
}

function hasInlinePreferenceFields(input: GenerateSprintBody): boolean {
	return (
		input.preferredStudyDays !== undefined ||
		input.dailyMinutes !== undefined ||
		input.dailyMinuteOverrides !== undefined ||
		input.preferredPace !== undefined ||
		input.preparationGoal !== undefined ||
		input.upcomingInterviewDate !== undefined
	);
}

async function assembleSprintWeekResponse(params: {
	enrollment: Enrollment;
	weekBounds: DhakaWeekBounds;
	asOfDate: Date;
	personalization?: SprintPersonalizationSummary;
	generation?: SprintGenerationDto | null;
	whyThisSprint?: SprintWhySummaryDto | null;
	nextAvailablePreparationDate?: string | null;
	generationMeta?: SprintWeekResponse["generationMeta"];
}): Promise<SprintWeekResponse> {
	const {
		enrollment,
		weekBounds,
		asOfDate,
		personalization,
		generation,
		whyThisSprint,
		nextAvailablePreparationDate,
		generationMeta,
	} = params;
	const db = getDb();
	const weekStartUtc = new Date(`${weekBounds.weekStartDate}T00:00:00+06:00`);
	const weekEndUtc = new Date(`${weekBounds.weekEndDate}T23:59:59.999+06:00`);

	const [
		trackRows,
		allSprintDays,
		allPauses,
		weekInterviews,
		diagnosticCompleted,
		requiredCheckpointNodes,
		passedCheckpointAttempts,
		scoringWeightsConfig,
		unlockThresholdsConfig,
		pauseLimitsConfig,
		latestGenRows,
	] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				slug: careerTracks.slug,
				name: careerTracks.name,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, enrollment.careerTrackId))
			.limit(1),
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
		db
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.careerTrackId, enrollment.careerTrackId),
					inArray(mockInterviews.status, ["scheduled", "in_progress"]),
					gte(mockInterviews.scheduledStartAt, weekStartUtc),
					lte(mockInterviews.scheduledStartAt, weekEndUtc),
					or(
						eq(mockInterviews.candidateUserId, enrollment.userId),
						eq(mockInterviews.interviewerUserId, enrollment.userId),
					),
				),
			)
			.orderBy(asc(mockInterviews.scheduledStartAt)),
		hasCompletedDiagnosticForEnrollment(enrollment),
		db
			.select({ id: skillNodes.id })
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.careerTrackId, enrollment.careerTrackId),
					eq(skillNodes.isCheckpointRequired, true),
				),
			),
		db
			.select({ skillNodeId: questMissions.skillNodeId })
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(questMissions.missionType, "chapter_checkpoint"),
					eq(missionAttempts.isIndependent, true),
					eq(missionAttempts.passed, true),
				),
			),
		getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
		getActiveConfiguration("unlock_thresholds", enrollment.careerTrackId),
		getActiveConfiguration("pause_limits", enrollment.careerTrackId),
		generation !== undefined
			? Promise.resolve([])
			: db
					.select()
					.from(sprintGenerations)
					.where(
						and(
							eq(sprintGenerations.enrollmentId, enrollment.id),
							eq(sprintGenerations.weekStartDate, weekBounds.weekStartDate),
						),
					)
					.orderBy(desc(sprintGenerations.createdAt))
					.limit(1),
	]);

	const activeDayMinMinutes = scoringWeightsConfig.payload.activeDayMinMinutes;

	const [streak, pauseQuotas] = await Promise.all([
		getEnrollmentStreakSummary(
			enrollment,
			allSprintDays,
			activeDayMinMinutes,
			asOfDate,
		),
		buildPauseQuotaSummary(
			enrollment,
			allSprintDays,
			asOfDate,
			allPauses,
			pauseLimitsConfig,
		),
	]);

	const resolvedLatestGeneration =
		generation !== undefined
			? generation
			: latestGenRows[0]
				? formatSprintGenerationDto(latestGenRows[0])
				: null;

	const requiredCheckpointIds = new Set(
		requiredCheckpointNodes.map((n) => n.id),
	);
	const passedCheckpointIds = new Set<string>();
	for (const row of passedCheckpointAttempts) {
		if (row.skillNodeId && requiredCheckpointIds.has(row.skillNodeId)) {
			passedCheckpointIds.add(row.skillNodeId);
		}
	}

	const careerTrack = trackRows[0] ?? {
		id: enrollment.careerTrackId,
		slug: "career-track",
		name: "Career Track",
	};

	return assembleFullSprintWeekResponse({
		enrollment,
		careerTrack,
		weekBounds,
		asOfDate,
		allSprintDays,
		allPauses,
		weekInterviews,
		diagnosticCompleted,
		scoringWeightsPayload: scoringWeightsConfig.payload,
		unlockThresholdsPayload: unlockThresholdsConfig.payload,
		pauseLimitsPayload: pauseLimitsConfig.payload,
		streak,
		pauseQuotas,
		checkpointCounts: {
			passed: passedCheckpointIds.size,
			total: requiredCheckpointIds.size,
		},
		latestGeneration: resolvedLatestGeneration,
		generation,
		whyThisSprint,
		nextAvailablePreparationDate,
		personalization,
		generationMeta,
	});
}

export interface GenerateWeeklySprintOptions {
	triggerSource?: SprintGeneration["triggerSource"];
	actorUserId?: string;
	carryoverFocusSkillIds?: ReadonlySet<string>;
	skipAiQuotaCheck?: boolean;
}

/**
 * Generates (or regenerates unlocked upcoming days for) a personalized weekly Sprint
 * in Asia/Dhaka calendar dates (Phase 08). Tracks `sprint_generations` lifecycle, enforces
 * `409 DIAGNOSTIC_REQUIRED`, idempotency replay, single in-flight generation per week,
 * hybrid AI + deterministic scheduling, and persists `enrollments.sprint_setup_completed_at`.
 */
export function resolveSprintGenerationStaleThresholdMs(): number {
	const timeoutMs = getEnvConfig().AI_TIMEOUT_MS;
	return Math.max(90_000, timeoutMs * 2 + 15_000);
}

/**
 * Identifies orphaned `sprint_generations` rows stuck in `queued` or `processing`
 * after a process crash or serverless timeout (F-20).
 */
export function isSprintGenerationStale(
	row: Pick<SprintGeneration, "status" | "updatedAt" | "startedAt">,
	now: Date = new Date(),
	staleThresholdMs: number = resolveSprintGenerationStaleThresholdMs(),
): boolean {
	if (row.status !== "queued" && row.status !== "processing") {
		return false;
	}
	const lastTouched = row.updatedAt ?? row.startedAt;
	if (!lastTouched) {
		return true;
	}
	return now.getTime() - lastTouched.getTime() > staleThresholdMs;
}

async function clearStaleSprintGenerationsForWeek(
	enrollmentId: string,
	weekStartDate: string,
	wallClockNow: Date = new Date(),
): Promise<number> {
	const db = getDb();
	const activeRows = await db
		.select()
		.from(sprintGenerations)
		.where(
			and(
				eq(sprintGenerations.enrollmentId, enrollmentId),
				eq(sprintGenerations.weekStartDate, weekStartDate),
				inArray(sprintGenerations.status, ["queued", "processing"]),
			),
		);

	const staleIds = activeRows
		.filter((row) => isSprintGenerationStale(row, wallClockNow))
		.map((row) => row.id);

	if (staleIds.length === 0) {
		return 0;
	}

	const updated = await db
		.update(sprintGenerations)
		.set({
			status: "failed",
			stage: "failed",
			errorCode: "GENERATION_STALE_TIMEOUT",
			errorMessage:
				"Previous Sprint generation timed out and was automatically cleared.",
			completedAt: wallClockNow,
		})
		.where(
			and(
				inArray(sprintGenerations.id, staleIds),
				inArray(sprintGenerations.status, ["queued", "processing"]),
			),
		)
		.returning({ id: sprintGenerations.id });

	return updated.length;
}

export async function generateWeeklySprint(
	enrollment: Enrollment,
	input: GenerateSprintBody,
	asOfDate: Date = new Date(),
	options?: GenerateWeeklySprintOptions,
): Promise<SprintWeekResponse> {
	if (!hasActivePaidPass(enrollment, asOfDate)) {
		throw new AppError(
			403,
			enrollment.accessTier === "paid_pass"
				? "PASS_EXPIRED"
				: "PAID_PASS_REQUIRED",
			enrollment.accessTier === "paid_pass"
				? "Your 3-Month Pass has expired. Purchase a new pass to generate a personalized Sprint."
				: "An active 3-Month Pass is required to generate a personalized weekly Sprint.",
		);
	}

	const diagnosticReady = await hasCompletedDiagnosticForEnrollment(enrollment);
	if (!diagnosticReady) {
		throw new AppError(
			409,
			"DIAGNOSTIC_REQUIRED",
			"Complete your Career Track Skill Test before generating a personalized weekly Sprint.",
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
	const actorUserId = options?.actorUserId ?? enrollment.userId;

	// 1. Idempotency replay check before mutating state or creating a new generation run
	if (input.idempotencyKey) {
		const existingIdemRows = await db
			.select()
			.from(sprintGenerations)
			.where(
				and(
					eq(sprintGenerations.enrollmentId, enrollment.id),
					eq(sprintGenerations.idempotencyKey, input.idempotencyKey),
				),
			)
			.limit(1);

		const existingIdem = existingIdemRows[0];
		if (existingIdem) {
			if (existingIdem.status === "completed") {
				const idemBounds = getDhakaWeekBoundsForDate(
					enrollment,
					existingIdem.weekStartDate,
				);
				return assembleSprintWeekResponse({
					enrollment,
					weekBounds: idemBounds,
					asOfDate,
					generation: formatSprintGenerationDto(existingIdem),
					whyThisSprint: existingIdem.whyThisSprint ?? null,
					generationMeta: {
						createdDaysCount: 0,
						updatedDaysCount: 0,
						preservedDaysCount: 7,
						skippedPastDaysCount: 0,
						skippedPostExpiryDaysCount: 0,
						regenerated: false,
						replayedIdempotent: true,
					},
				});
			}
			if (
				existingIdem.status === "queued" ||
				existingIdem.status === "processing"
			) {
				throw new AppError(
					409,
					"SPRINT_GENERATION_IN_PROGRESS",
					"A Sprint generation request is already in progress for this week.",
					[{ path: "generationId", message: existingIdem.id }],
				);
			}
		}
	}

	// 2. Persist inline preferences BEFORE starting generation so preferences survive errors
	let workingEnrollment = enrollment;
	if (hasInlinePreferenceFields(input)) {
		const existingPrefs = normalizeSprintPreferencesFromEnrollment(enrollment);
		const nextStudyDays =
			input.preferredStudyDays ?? existingPrefs.preferredStudyDays;
		const nextStudySet = new Set<number>(nextStudyDays);
		const candidateOverrides =
			input.dailyMinuteOverrides !== undefined
				? input.dailyMinuteOverrides
				: existingPrefs.dailyMinuteOverrides;

		if (input.dailyMinuteOverrides !== undefined) {
			for (const rawKey of Object.keys(input.dailyMinuteOverrides)) {
				if (!nextStudySet.has(Number(rawKey))) {
					throw new AppError(
						422,
						"VALIDATION_ERROR",
						"Daily minute overrides can only be set for selected preferredStudyDays.",
						[
							{
								path: `dailyMinuteOverrides.${rawKey}`,
								message: "Override weekday is not in preferredStudyDays",
							},
						],
					);
				}
			}
		}

		await upsertSprintPreferences(
			enrollment,
			actorUserId,
			{
				preferredStudyDays: nextStudyDays,
				dailyMinutes: input.dailyMinutes ?? existingPrefs.dailyMinutes,
				dailyMinuteOverrides: candidateOverrides,
				preferredPace: input.preferredPace ?? existingPrefs.preferredPace,
				preparationGoal: input.preparationGoal ?? existingPrefs.preparationGoal,
				upcomingInterviewDate:
					input.upcomingInterviewDate !== undefined
						? input.upcomingInterviewDate
						: existingPrefs.upcomingInterviewDate,
			},
			asOfDate,
		);

		const refreshedRows = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.limit(1);
		if (refreshedRows[0]) {
			workingEnrollment = refreshedRows[0];
		}
	}

	const triggerSource: SprintGeneration["triggerSource"] =
		options?.triggerSource ??
		(input.regenerate
			? "manual_regenerate"
			: workingEnrollment.sprintSetupCompletedAt
				? "manual_regenerate"
				: "manual_setup");

	// 3. Insert active sprint_generations row (DB partial unique index prevents concurrent duplicates)
	let generationRow: SprintGeneration;
	// Automatically expire any crashed/orphaned queued/processing row before claiming the weekly lock (F-20)
	await clearStaleSprintGenerationsForWeek(
		workingEnrollment.id,
		weekBounds.weekStartDate,
	);

	const insertSprintGenerationRow = async (): Promise<SprintGeneration> => {
		const insertedRows = await db
			.insert(sprintGenerations)
			.values({
				enrollmentId: workingEnrollment.id,
				userId: workingEnrollment.userId,
				careerTrackId: workingEnrollment.careerTrackId,
				weekStartDate: weekBounds.weekStartDate,
				weekEndDate: weekBounds.weekEndDate,
				sprintWeekNumber: weekBounds.sprintWeekNumber,
				triggerSource,
				status: "processing",
				stage: "reviewing_skill_gaps",
				idempotencyKey: input.idempotencyKey ?? null,
				inputSnapshot: {
					weekStartDate: weekBounds.weekStartDate,
					regenerate: input.regenerate,
					triggerSource,
				},
				startedAt: asOfDate,
			})
			.returning();

		const created = insertedRows[0];
		if (!created) {
			throw new AppError(
				500,
				"SPRINT_GENERATION_FAILED",
				"Failed to initialize Sprint generation record.",
			);
		}
		return created;
	};

	try {
		generationRow = await insertSprintGenerationRow();
	} catch (error) {
		const pgErr = extractPgErrorDetails(error);
		if (pgErr.code === "23505") {
			if (
				input.idempotencyKey &&
				pgErr.constraint === "sprint_generations_enrollment_idem_unique"
			) {
				const idemRows = await db
					.select()
					.from(sprintGenerations)
					.where(
						and(
							eq(sprintGenerations.enrollmentId, workingEnrollment.id),
							eq(sprintGenerations.idempotencyKey, input.idempotencyKey),
						),
					)
					.limit(1);
				const idemRow = idemRows[0];
				if (idemRow?.status === "completed") {
					return assembleSprintWeekResponse({
						enrollment: workingEnrollment,
						weekBounds: getDhakaWeekBoundsForDate(
							workingEnrollment,
							idemRow.weekStartDate,
						),
						asOfDate,
						generation: formatSprintGenerationDto(idemRow),
						whyThisSprint: idemRow.whyThisSprint ?? null,
						generationMeta: {
							createdDaysCount: 0,
							updatedDaysCount: 0,
							preservedDaysCount: 7,
							skippedPastDaysCount: 0,
							skippedPostExpiryDaysCount: 0,
							regenerated: false,
							replayedIdempotent: true,
						},
					});
				}
			}

			// Re-check for a newly stale active row and retry once if cleared
			const clearedCount = await clearStaleSprintGenerationsForWeek(
				workingEnrollment.id,
				weekBounds.weekStartDate,
			);
			if (clearedCount > 0) {
				generationRow = await insertSprintGenerationRow();
			} else {
				const activeRows = await db
					.select({ id: sprintGenerations.id })
					.from(sprintGenerations)
					.where(
						and(
							eq(sprintGenerations.enrollmentId, workingEnrollment.id),
							eq(sprintGenerations.weekStartDate, weekBounds.weekStartDate),
							inArray(sprintGenerations.status, ["queued", "processing"]),
						),
					)
					.orderBy(desc(sprintGenerations.createdAt))
					.limit(1);

				throw new AppError(
					409,
					"SPRINT_GENERATION_IN_PROGRESS",
					"A Sprint generation is already in progress for this week.",
					activeRows[0]
						? [{ path: "generationId", message: activeRows[0].id }]
						: undefined,
				);
			}
		} else {
			throw error;
		}
	}

	try {
		const [existingWeekDays, planningContext] = await Promise.all([
			db
				.select()
				.from(sprintDays)
				.where(
					and(
						eq(sprintDays.enrollmentId, workingEnrollment.id),
						inArray(sprintDays.calendarDate, weekBounds.calendarDates),
					),
				)
				.orderBy(asc(sprintDays.calendarDate)),
			loadSprintPlanningContext(workingEnrollment, weekBounds, asOfDate),
		]);

		await db
			.update(sprintGenerations)
			.set({ stage: "matching_tasks" })
			.where(eq(sprintGenerations.id, generationRow.id));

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
			if (planningContext.activePausedDates.has(dateStr)) {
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

		const planDraft = await generateHybridWeeklySprintPlan({
			enrollment: workingEnrollment,
			weekBounds,
			context: planningContext,
			todayDhaka,
			passExpiryDate,
			preferredStudyDays: input.preferredStudyDays,
			lockedDates,
			carryoverFocusSkillIds: options?.carryoverFocusSkillIds,
			skipAiQuotaCheck: options?.skipAiQuotaCheck,
		});

		await db
			.update(sprintGenerations)
			.set({ stage: "preparing_schedule" })
			.where(eq(sprintGenerations.id, generationRow.id));

		let createdDaysCount = 0;
		let updatedDaysCount = 0;
		let preservedDaysCount = 0;
		let skippedPastDaysCount = 0;
		let skippedPostExpiryDaysCount = 0;
		let finalEnrollment = workingEnrollment;
		let completedGeneration = generationRow;

		await db.transaction(async (tx) => {
			const lockedEnrollmentRows = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, workingEnrollment.id))
				.for("update")
				.limit(1);

			const lockedEnrollment = lockedEnrollmentRows[0];
			if (!lockedEnrollment) {
				throw new AppError(
					404,
					"ENROLLMENT_NOT_FOUND",
					"Enrollment not found.",
				);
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

				if (planningContext.activePausedDates.has(calendarDate)) {
					preservedDaysCount += 1;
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
							plannedBudgetMinutes: draftDay.plannedBudgetMinutes,
							daySummary: draftDay.daySummary,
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
						plannedBudgetMinutes: draftDay.plannedBudgetMinutes,
						daySummary: draftDay.daySummary,
						plannedTasks: draftDay.plannedTasks,
						focusedMinutes: 0,
						isActiveDay: false,
						scoreConfigId: planDraft.scoringWeightsConfigId,
					});
					createdDaysCount += 1;
				}
			}

			if (!lockedEnrollment.sprintSetupCompletedAt) {
				const updatedEnrollRows = await tx
					.update(enrollments)
					.set({ sprintSetupCompletedAt: asOfDate })
					.where(eq(enrollments.id, lockedEnrollment.id))
					.returning();
				if (updatedEnrollRows[0]) {
					finalEnrollment = updatedEnrollRows[0];
				}
			} else {
				finalEnrollment = lockedEnrollment;
			}

			const completedGenRows = await tx
				.update(sprintGenerations)
				.set({
					status: "completed",
					stage: "completed",
					packId: planDraft.aiMeta.packId,
					packVersion: planDraft.aiMeta.packVersion,
					aiWorkflow: planDraft.aiMeta.aiWorkflow,
					aiProvider: planDraft.aiMeta.aiProvider,
					aiModel: planDraft.aiMeta.aiModel,
					promptVersion: planDraft.aiMeta.promptVersion,
					generatorMode: planDraft.aiMeta.generatorMode,
					whyThisSprint: planDraft.whyThisSprint,
					completedAt: new Date(),
				})
				.where(eq(sprintGenerations.id, generationRow.id))
				.returning();

			if (completedGenRows[0]) {
				completedGeneration = completedGenRows[0];
			}

			if (createdDaysCount > 0 || updatedDaysCount > 0) {
				await recalculateEnrollmentScoring(lockedEnrollment.id, {
					asOfDate,
					dbOrTx: tx,
				});
			}

			await recordAuditLog(
				{
					category: "learner_activity",
					actorUserId,
					targetType: "enrollment",
					targetId: lockedEnrollment.id,
					action: "sprint.generated",
					metadata: {
						generationId: completedGeneration.id,
						weekStartDate: weekBounds.weekStartDate,
						sprintWeekNumber: weekBounds.sprintWeekNumber,
						triggerSource,
						packId: planDraft.aiMeta.packId,
						packVersion: planDraft.aiMeta.packVersion,
						generatorMode: planDraft.aiMeta.generatorMode,
						createdDaysCount,
						updatedDaysCount,
						preservedDaysCount,
					},
				},
				tx,
			);
		});

		return assembleSprintWeekResponse({
			enrollment: finalEnrollment,
			weekBounds,
			asOfDate,
			personalization: planDraft.personalization,
			generation: formatSprintGenerationDto(completedGeneration),
			whyThisSprint: planDraft.whyThisSprint,
			nextAvailablePreparationDate: planDraft.nextAvailablePreparationDate,
			generationMeta: {
				createdDaysCount,
				updatedDaysCount,
				preservedDaysCount,
				skippedPastDaysCount,
				skippedPostExpiryDaysCount,
				regenerated: input.regenerate,
				replayedIdempotent: false,
			},
		});
	} catch (error) {
		const errorCode =
			error instanceof AppError ? error.code : "SPRINT_GENERATION_FAILED";
		const errorMessage =
			error instanceof Error
				? error.message.slice(0, 500)
				: "Sprint generation failed unexpectedly.";

		await db
			.update(sprintGenerations)
			.set({
				status: "failed",
				errorCode,
				errorMessage,
				completedAt: new Date(),
			})
			.where(eq(sprintGenerations.id, generationRow.id))
			.catch(() => {
				// Best-effort status persistence; preserve original error
			});

		if (error instanceof AppError) {
			throw error;
		}
		throw new AppError(
			500,
			"SPRINT_GENERATION_FAILED",
			"Failed to generate your weekly Sprint. Your saved preferences were preserved; please retry.",
		);
	}
}

export async function getLatestSprintGeneration(
	enrollmentId: string,
): Promise<SprintGenerationDto | null> {
	const db = getDb();
	const rows = await db
		.select()
		.from(sprintGenerations)
		.where(eq(sprintGenerations.enrollmentId, enrollmentId))
		.orderBy(desc(sprintGenerations.createdAt))
		.limit(1);

	const row = rows[0];
	return row ? formatSprintGenerationDto(row) : null;
}

export async function getSprintGenerationById(
	enrollmentId: string,
	generationId: string,
): Promise<SprintGenerationDto> {
	const db = getDb();
	const rows = await db
		.select()
		.from(sprintGenerations)
		.where(
			and(
				eq(sprintGenerations.enrollmentId, enrollmentId),
				eq(sprintGenerations.id, generationId),
			),
		)
		.limit(1);

	const row = rows[0];
	if (!row) {
		throw new AppError(
			404,
			"SPRINT_GENERATION_NOT_FOUND",
			"Sprint generation record not found for this enrollment.",
		);
	}
	return formatSprintGenerationDto(row);
}

/**
 * Retrieves the learner's current Asia/Dhaka week Sprint.
 * Includes a safe, idempotent lazy single-enrollment Monday rollover fallback when
 * an active paid learner with completed setup reads after Monday 00:00 Asia/Dhaka
 * before the 00:05 scheduled job finishes (Phase 12).
 */
export async function getCurrentWeekSprint(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<SprintWeekResponse> {
	const todayDhaka = toDhakaDateString(asOfDate);
	let workingEnrollment = enrollment;
	const weekBounds = getDhakaWeekBoundsForDate(workingEnrollment, todayDhaka);

	if (
		hasActivePaidPass(workingEnrollment, asOfDate) &&
		workingEnrollment.sprintSetupCompletedAt !== null
	) {
		const db = getDb();
		const existingWeekRows = await db
			.select({ id: sprintDays.id })
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, workingEnrollment.id),
					inArray(sprintDays.calendarDate, weekBounds.calendarDates),
				),
			)
			.limit(1);

		if (existingWeekRows.length === 0) {
			try {
				await rolloverSingleEnrollmentForWeek(
					workingEnrollment.id,
					weekBounds.weekStartDate,
					asOfDate,
				);
				const refreshed = await db
					.select()
					.from(enrollments)
					.where(eq(enrollments.id, workingEnrollment.id))
					.limit(1);
				if (refreshed[0]) {
					workingEnrollment = refreshed[0];
				}
			} catch {
				// Non-fatal fallback: concurrent rollover or temporary issue never breaks read endpoint
			}
		}
	}

	return assembleSprintWeekResponse({
		enrollment: workingEnrollment,
		weekBounds,
		asOfDate,
	});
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

		const dayViews = rangeDays.map((day) =>
			formatSprintDayViewForDate(day, toDhakaDateString(asOfDate)),
		);
		const metrics = computeWeeklyMetrics(dayViews);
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

function detectScheduleConflictsWithInterviews(params: {
	interviews: readonly MockInterview[];
	preferredStudyDays: readonly number[];
	dailyMinutes: number;
	dailyMinuteOverrides: Readonly<Record<string, number>>;
	learnerUserId: string;
}): ScheduleConflictDto[] {
	const studySet = new Set<number>(params.preferredStudyDays);
	const conflicts: ScheduleConflictDto[] = [];

	for (const interview of params.interviews) {
		const dateKey = getDhakaDateString(interview.scheduledStartAt);
		const isoDow = getIsoWeekdayOfDateKey(dateKey);
		const timeLabel = formatDhakaTimeRangeLabel(
			interview.scheduledStartAt,
			interview.scheduledEndAt,
		);
		const durationMinutes = Math.max(
			10,
			Math.round(
				(interview.scheduledEndAt.getTime() -
					interview.scheduledStartAt.getTime()) /
					60000,
			),
		);
		const title =
			interview.interviewType === "professional"
				? "Professional Mock Interview (10 min)"
				: interview.interviewerUserId === params.learnerUserId &&
						interview.candidateUserId !== params.learnerUserId
					? "Peer Mock Interview (Interviewer)"
					: "Peer Mock Interview (Candidate)";

		if (!studySet.has(isoDow)) {
			conflicts.push({
				interviewId: interview.id,
				interviewType: interview.interviewType,
				calendarDate: dateKey,
				scheduledDate: dateKey,
				title,
				scheduledTimeRange: timeLabel,
				scheduledTimeLabel: timeLabel,
				reason: "DAY_MARKED_REST",
				message: `${title} on ${dateKey} (${timeLabel}) stays booked even though this weekday is now a rest day.`,
			});
			continue;
		}

		const newDayBudget =
			params.dailyMinuteOverrides[String(isoDow)] ?? params.dailyMinutes;
		if (newDayBudget < durationMinutes) {
			conflicts.push({
				interviewId: interview.id,
				interviewType: interview.interviewType,
				calendarDate: dateKey,
				scheduledDate: dateKey,
				title,
				scheduledTimeRange: timeLabel,
				scheduledTimeLabel: timeLabel,
				reason: "DAY_BUDGET_REDUCED",
				message: `${title} on ${dateKey} (${durationMinutes} min) exceeds your new ${newDayBudget}-minute cap and remains booked.`,
			});
		}
	}

	return conflicts;
}

/**
 * Updates learner's weekly schedule applied either to:
 * - **Next week** (`applyToCurrentWeek: false, applyToNextWeek: true`): persists
 *   `enrollments.pending_schedule_change` leaving the current week untouched until Monday rollover.
 * - **Rest of this week** (`applyToCurrentWeek: true`): locks past days (`< today`), paused days,
 *   completed tasks, in-progress tasks, and confirmed `mock_interviews` (returning `conflicts[]`),
 *   rebalances unlocked days `>= today` within new minute caps, updates `intake_profile`, clears any
 *   superseded `pending_schedule_change`, and recalculates Consistency (Phase 10).
 */
export async function updateSprintSchedule(
	enrollment: Enrollment,
	input: UpdateSprintScheduleBody,
	asOfDate: Date = new Date(),
	actorUserId: string = enrollment.userId,
): Promise<UpdateSprintScheduleResult> {
	if (!hasActivePaidPass(enrollment, asOfDate)) {
		throw new AppError(
			403,
			enrollment.accessTier === "paid_pass"
				? "PASS_EXPIRED"
				: "PAID_PASS_REQUIRED",
			enrollment.accessTier === "paid_pass"
				? "Your 3-Month Pass has expired. Purchase a new pass to modify your Sprint schedule."
				: "An active 3-Month Pass is required to adjust your Sprint schedule.",
		);
	}

	const db = getDb();
	const todayDhaka = toDhakaDateString(asOfDate);

	const txResult = await db.transaction(async (tx) => {
		const lockedRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.for("update")
			.limit(1);

		const locked = lockedRows[0];
		if (!locked) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}
		if (!hasActivePaidPass(locked, asOfDate)) {
			throw new AppError(
				403,
				"PASS_EXPIRED",
				"Your 3-Month Pass has expired. Purchase a new pass to modify your Sprint schedule.",
			);
		}

		// Ensure Sprint setup exists before schedule modification
		if (!locked.sprintSetupCompletedAt) {
			const existingCountRows = await tx
				.select({ total: count() })
				.from(sprintDays)
				.where(eq(sprintDays.enrollmentId, locked.id));
			if ((existingCountRows[0]?.total ?? 0) === 0) {
				throw new AppError(
					409,
					"SPRINT_NOT_SETUP",
					"Complete Sprint Setup and generate your first weekly Sprint before editing the schedule.",
				);
			}
		}

		const currentPrefs = normalizeSprintPreferencesFromEnrollment(locked, {
			hasSprintDays: true,
		});
		const resolvedStudyDays = normalizePreferredStudyDays(
			input.preferredStudyDays ?? currentPrefs.preferredStudyDays,
			input.weeklyStudyDays ?? currentPrefs.weeklyStudyDays,
		);
		const resolvedStudySet = new Set<number>(resolvedStudyDays);
		const resolvedDailyMinutes =
			input.dailyMinutes ?? currentPrefs.dailyMinutes;

		const rawOverrides =
			input.dailyMinuteOverrides !== undefined
				? input.dailyMinuteOverrides
				: currentPrefs.dailyMinuteOverrides;

		if (input.dailyMinuteOverrides !== undefined) {
			for (const rawKey of Object.keys(input.dailyMinuteOverrides)) {
				if (!resolvedStudySet.has(Number(rawKey))) {
					throw new AppError(
						422,
						"VALIDATION_ERROR",
						"Daily minute overrides can only be set for selected preferredStudyDays.",
						[
							{
								path: `dailyMinuteOverrides.${rawKey}`,
								message: "Override weekday is not in preferredStudyDays",
							},
						],
					);
				}
			}
		}

		const sanitizedOverrides: Record<string, number> = {};
		for (const day of resolvedStudyDays) {
			const key = String(day);
			const val = rawOverrides[key];
			if (typeof val === "number") {
				sanitizedOverrides[key] = val;
			}
		}

		const resolvedPace = input.preferredPace ?? currentPrefs.preferredPace;
		const resolvedGoal = input.preparationGoal ?? currentPrefs.preparationGoal;
		const resolvedInterviewDate =
			input.upcomingInterviewDate !== undefined
				? input.upcomingInterviewDate
				: currentPrefs.upcomingInterviewDate;

		const totalWeeklyMinutes = resolvedStudyDays.reduce(
			(sum, day) =>
				sum + (sanitizedOverrides[String(day)] ?? resolvedDailyMinutes),
			0,
		);

		const currentWeekBounds = getDhakaWeekBoundsForDate(locked, todayDhaka);
		const nextWeekStartDate = addDaysToDateKey(
			currentWeekBounds.weekStartDate,
			7,
		);
		const nextWeekEndDate = addDaysToDateKey(nextWeekStartDate, 6);

		// CASE A: Next week only -> persist pending_schedule_change, leave current week untouched
		if (!input.applyToCurrentWeek && input.applyToNextWeek) {
			const pendingChange: PendingScheduleChangeJson =
				pendingScheduleChangeJsonSchema.parse({
					effectiveWeekStartDate: nextWeekStartDate,
					preferredStudyDays: resolvedStudyDays,
					dailyMinutes: resolvedDailyMinutes,
					dailyMinuteOverrides: sanitizedOverrides,
					preferredPace: resolvedPace,
					preparationGoal: resolvedGoal,
					upcomingInterviewDate: resolvedInterviewDate,
					totalWeeklyMinutes,
					updatedAt: asOfDate.toISOString(),
				});

			const nextWeekStartUtc = new Date(`${nextWeekStartDate}T00:00:00+06:00`);
			const nextWeekEndUtc = new Date(`${nextWeekEndDate}T23:59:59.999+06:00`);
			const nextWeekInterviews = await tx
				.select()
				.from(mockInterviews)
				.where(
					and(
						eq(mockInterviews.careerTrackId, locked.careerTrackId),
						inArray(mockInterviews.status, ["scheduled", "in_progress"]),
						gte(mockInterviews.scheduledStartAt, nextWeekStartUtc),
						lte(mockInterviews.scheduledStartAt, nextWeekEndUtc),
						or(
							eq(mockInterviews.candidateUserId, locked.userId),
							eq(mockInterviews.interviewerUserId, locked.userId),
						),
					),
				)
				.orderBy(asc(mockInterviews.scheduledStartAt));

			const conflicts = detectScheduleConflictsWithInterviews({
				interviews: nextWeekInterviews,
				preferredStudyDays: resolvedStudyDays,
				dailyMinutes: resolvedDailyMinutes,
				dailyMinuteOverrides: sanitizedOverrides,
				learnerUserId: locked.userId,
			});

			const updatedRows = await tx
				.update(enrollments)
				.set({ pendingScheduleChange: pendingChange })
				.where(eq(enrollments.id, locked.id))
				.returning();
			const updatedEnrollment = updatedRows[0] ?? locked;

			await recordAuditLog(
				{
					category: "learner_activity",
					actorUserId,
					targetType: "enrollment",
					targetId: locked.id,
					action: "sprint.schedule_pending_next_week",
					metadata: {
						effectiveWeekStartDate: nextWeekStartDate,
						preferredStudyDays: resolvedStudyDays,
						dailyMinutes: resolvedDailyMinutes,
						totalWeeklyMinutes,
						preferredPace: resolvedPace,
						preparationGoal: resolvedGoal,
						conflictsCount: conflicts.length,
					},
				},
				tx,
			);

			return {
				updatedEnrollment,
				scopeApplied: "next_week" as const,
				intakeProfile: updatedEnrollment.intakeProfile,
				currentWeekUpdated: false,
				nextWeekUpdated: true,
				pendingNextWeekSchedule: pendingChange,
				conflicts,
			};
		}

		// CASE B: Rest of this week (and optionally future weeks via updated intake_profile)
		let nextProfile: IntakeProfileJson =
			mergeSprintPreferencesIntoIntakeProfile(locked.intakeProfile, {
				preferredStudyDays: resolvedStudyDays,
				dailyMinutes: resolvedDailyMinutes,
				dailyMinuteOverrides: sanitizedOverrides,
				preferredPace: resolvedPace,
				preparationGoal: resolvedGoal,
				upcomingInterviewDate: resolvedInterviewDate,
			});

		if (input.goals !== undefined) {
			const mergedRaw: Record<string, unknown> = { ...nextProfile };
			if (input.goals === null) {
				delete mergedRaw.goals;
			} else {
				mergedRaw.goals = input.goals;
			}
			nextProfile = intakeProfileJsonSchema.parse(mergedRaw);
		}

		const passExpiryDate = locked.passExpiresAt
			? toDhakaDateString(locked.passExpiresAt)
			: null;
		const todayStartUtc = new Date(`${todayDhaka}T00:00:00+06:00`);
		const currentWeekEndUtc = new Date(
			`${currentWeekBounds.weekEndDate}T23:59:59.999+06:00`,
		);

		const currentWeekDays = await tx
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, locked.id),
					inArray(sprintDays.calendarDate, currentWeekBounds.calendarDates),
				),
			)
			.orderBy(asc(sprintDays.calendarDate));
		const overlappingPauses = await tx
			.select()
			.from(sprintPauses)
			.where(
				and(
					eq(sprintPauses.enrollmentId, locked.id),
					inArray(sprintPauses.lifecycleState, [
						"active",
						"scheduled",
						"approved",
					]),
					lte(sprintPauses.startDate, currentWeekBounds.weekEndDate),
					gte(sprintPauses.endDate, currentWeekBounds.weekStartDate),
				),
			);
		const remainingWeekInterviews = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.careerTrackId, locked.careerTrackId),
					inArray(mockInterviews.status, ["scheduled", "in_progress"]),
					gte(mockInterviews.scheduledStartAt, todayStartUtc),
					lte(mockInterviews.scheduledStartAt, currentWeekEndUtc),
					or(
						eq(mockInterviews.candidateUserId, locked.userId),
						eq(mockInterviews.interviewerUserId, locked.userId),
					),
				),
			)
			.orderBy(asc(mockInterviews.scheduledStartAt));

		const pausedDates = new Set<string>();
		for (const pause of overlappingPauses) {
			let clippedStart = pause.startDate;
			if (clippedStart.localeCompare(currentWeekBounds.weekStartDate) < 0) {
				clippedStart = currentWeekBounds.weekStartDate;
			}
			let clippedEnd = pause.endDate;
			if (clippedEnd.localeCompare(currentWeekBounds.weekEndDate) > 0) {
				clippedEnd = currentWeekBounds.weekEndDate;
			}
			for (const dateKey of enumerateDhakaDateKeys(clippedStart, clippedEnd)) {
				pausedDates.add(dateKey);
			}
		}

		const conflicts = detectScheduleConflictsWithInterviews({
			interviews: remainingWeekInterviews,
			preferredStudyDays: resolvedStudyDays,
			dailyMinutes: resolvedDailyMinutes,
			dailyMinuteOverrides: sanitizedOverrides,
			learnerUserId: locked.userId,
		});

		const rebalanced = rebalanceRemainingWeekDays({
			currentDays: currentWeekDays,
			weekBounds: currentWeekBounds,
			todayDhaka,
			passExpiryDate,
			newPreferences: {
				preferredStudyDays: resolvedStudyDays,
				dailyMinutes: resolvedDailyMinutes,
				dailyMinuteOverrides: sanitizedOverrides,
				preferredPace: resolvedPace,
			},
			pausedDates,
		});

		const existingByDate = new Map(
			currentWeekDays.map((day) => [day.calendarDate, day]),
		);
		let mutatedDaysCount = 0;

		for (const draft of rebalanced.updatedDays) {
			const existing = existingByDate.get(draft.calendarDate);
			const sprintWeekNumber = computeSprintWeekNumber(
				locked,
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
					})
					.where(eq(sprintDays.id, existing.id));
				mutatedDaysCount += 1;
			} else {
				await tx.insert(sprintDays).values({
					enrollmentId: locked.id,
					userId: locked.userId,
					calendarDate: draft.calendarDate,
					sprintWeekNumber,
					dayType: draft.dayType,
					pauseStatus: "none",
					pauseReviewRequestId: null,
					plannedBudgetMinutes: draft.plannedBudgetMinutes,
					daySummary: draft.daySummary,
					plannedTasks: draft.plannedTasks,
					focusedMinutes: 0,
					isActiveDay: false,
				});
				mutatedDaysCount += 1;
			}
		}

		const updatedRows = await tx
			.update(enrollments)
			.set({
				intakeProfile: nextProfile,
				pendingScheduleChange: null,
			})
			.where(eq(enrollments.id, locked.id))
			.returning();
		const updatedEnrollment = updatedRows[0] ?? locked;

		await recalculateEnrollmentScoring(updatedEnrollment.id, {
			asOfDate,
			dbOrTx: tx,
		});

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId,
				targetType: "enrollment",
				targetId: locked.id,
				action: "sprint.schedule_updated_current_week",
				metadata: {
					preferredStudyDays: resolvedStudyDays,
					dailyMinutes: resolvedDailyMinutes,
					totalWeeklyMinutes,
					preferredPace: resolvedPace,
					preparationGoal: resolvedGoal,
					mutatedDaysCount,
					deferredTasksCount: rebalanced.deferredTasksCount,
					conflictsCount: conflicts.length,
				},
			},
			tx,
		);

		return {
			updatedEnrollment,
			scopeApplied: (input.applyToNextWeek ? "both" : "rest_of_week") as
				| "rest_of_week"
				| "both",
			intakeProfile: nextProfile,
			currentWeekUpdated: mutatedDaysCount > 0,
			nextWeekUpdated: Boolean(input.applyToNextWeek),
			pendingNextWeekSchedule: null,
			conflicts,
		};
	});

	const currentWeekSprint = await getCurrentWeekSprint(
		txResult.updatedEnrollment,
		asOfDate,
	);

	return {
		enrollmentId: txResult.updatedEnrollment.id,
		scopeApplied: txResult.scopeApplied,
		intakeProfile: txResult.intakeProfile,
		mandatoryAssessmentsPreserved: true,
		passExpiresAtUnchanged: true,
		currentWeekUpdated: txResult.currentWeekUpdated,
		nextWeekUpdated: txResult.nextWeekUpdated,
		pendingNextWeekSchedule: txResult.pendingNextWeekSchedule,
		conflicts: txResult.conflicts,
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
		blockDeferredTasks: true,
	});
}

export async function getSprintPreferences(
	enrollment: Enrollment,
): Promise<SprintPreferencesDto> {
	let hasSprintDays = false;
	if (!enrollment.sprintSetupCompletedAt) {
		const db = getDb();
		const rows = await db
			.select({ total: count() })
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id));
		hasSprintDays = (rows[0]?.total ?? 0) > 0;
	}

	return normalizeSprintPreferencesFromEnrollment(enrollment, {
		hasSprintDays,
	});
}

export async function upsertSprintPreferences(
	enrollment: Enrollment,
	actorUserId: string,
	input: UpdateSprintPreferencesInput,
	asOfDate: Date = new Date(),
): Promise<SprintPreferencesDto> {
	const db = getDb();

	const updatedEnrollment = await db.transaction(async (tx) => {
		const lockedRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.for("update")
			.limit(1);

		const locked = lockedRows[0];
		if (!locked) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		if (!hasActivePaidPass(locked, asOfDate)) {
			throw new AppError(
				403,
				locked.accessTier === "paid_pass"
					? "PASS_EXPIRED"
					: "PAID_PASS_REQUIRED",
				locked.accessTier === "paid_pass"
					? "Your 3-Month Pass has expired. Purchase a new pass to update Sprint preferences."
					: "An active 3-Month Pass is required to save Sprint preferences.",
			);
		}

		const nextIntakeProfile = mergeSprintPreferencesIntoIntakeProfile(
			locked.intakeProfile,
			input,
		);

		const updatedRows = await tx
			.update(enrollments)
			.set({ intakeProfile: nextIntakeProfile })
			.where(eq(enrollments.id, locked.id))
			.returning();

		const saved = updatedRows[0];
		if (!saved) {
			throw new AppError(
				500,
				"ENROLLMENT_UPDATE_FAILED",
				"Failed to persist Sprint preferences.",
			);
		}

		const normalized = normalizeSprintPreferencesFromEnrollment(saved);

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId,
				targetType: "enrollment",
				targetId: saved.id,
				action: "sprint.preferences_updated",
				metadata: {
					preferredStudyDays: normalized.preferredStudyDays,
					dailyMinutes: normalized.dailyMinutes,
					totalWeeklyMinutes: normalized.totalWeeklyMinutes,
					preferredPace: normalized.preferredPace,
					preparationGoal: normalized.preparationGoal,
					hasUpcomingInterviewDate: normalized.upcomingInterviewDate !== null,
				},
			},
			tx,
		);

		return saved;
	});

	let hasSprintDays = false;
	if (!updatedEnrollment.sprintSetupCompletedAt) {
		const rows = await db
			.select({ total: count() })
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, updatedEnrollment.id));
		hasSprintDays = (rows[0]?.total ?? 0) > 0;
	}

	return normalizeSprintPreferencesFromEnrollment(updatedEnrollment, {
		hasSprintDays,
	});
}

async function resumeEnrollmentPreparation(
	learnerUserId: string,
	enrollment: Enrollment,
	pauseId?: string,
	input?: ResumePauseBody,
	asOfDate: Date = new Date(),
): Promise<ResumePreparationResult> {
	const result = await resumePreparationInternal(
		learnerUserId,
		enrollment.id,
		pauseId,
		input,
		asOfDate,
	);
	const currentWeekSprint = await getCurrentWeekSprint(enrollment, asOfDate);
	return {
		...result,
		currentWeekSprint,
	};
}

export type { SingleEnrollmentRolloverResult };

export async function rolloverSingleEnrollmentForWeek(
	enrollmentId: string,
	targetMondayDate: string,
	asOfDate: Date = new Date(),
): Promise<SingleEnrollmentRolloverResult> {
	return executeSingleEnrollmentRollover(
		enrollmentId,
		targetMondayDate,
		asOfDate,
		generateWeeklySprint,
	);
}

export const sprintService = {
	getSprintPreferences,
	upsertSprintPreferences,
	generateWeeklySprint,
	rolloverSingleEnrollmentForWeek,
	getLatestSprintGeneration,
	getSprintGenerationById,
	getCurrentWeekSprint,
	getSprintWeekByNumber,
	getSprintDaysByQuery,
	updateSprintSchedule,
	logLearnerPreparationActivity,
	recordPreparationActivity,
	getEnrollmentPauseSummary,
	declareSelfPause,
	cancelSelfDeclaredPause,
	resumePreparation: resumeEnrollmentPreparation,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauseRequests,
	listAdminExtendedPauseRequests,
	reviewExtendedPauseRequest,
};
