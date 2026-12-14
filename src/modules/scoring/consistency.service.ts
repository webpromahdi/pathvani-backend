import type { Enrollment } from "../../db/schema/enrollment.js";
import type { SprintDay } from "../../db/schema/sprint.js";
import { isPassExpired } from "../../middleware/require-enrollment.js";
import type { EffectiveScoreLedgerEntry } from "./score-ledger.service.js";
import {
	addCalendarDays,
	clamp,
	type ConsistencyCalculationResult,
	diffCalendarDays,
	normalizeFloat,
	type ScoringWeightsPayload,
	toDhakaDateString,
} from "./scoring.types.js";

export interface CalculateConsistencyInput {
	enrollment: Enrollment;
	sprintDaysList: readonly SprintDay[];
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[];
	scoringWeights: ScoringWeightsPayload;
	asOfDate: Date;
}

/**
 * Self-declared rest days, exam/holiday pauses (self-declared or approved),
 * and Platform Admin-approved extended pauses are excluded from planned days (Doc §7.6).
 */
export function isSprintDayExcludedFromPlanned(day: SprintDay): boolean {
	if (day.dayType === "rest") {
		return true;
	}
	if (day.dayType === "exam_pause" || day.dayType === "holiday_pause") {
		return (
			day.pauseStatus === "self_declared" || day.pauseStatus === "approved"
		);
	}
	if (day.dayType === "extended_pause") {
		return day.pauseStatus === "approved";
	}
	return false;
}

/**
 * An active day requires (Doc §7.6):
 * - At least `activeDayMinMinutes` (default 10) focused minutes of eligible preparation; OR
 * - Completion of a Daily Quest and an additional eligible practice task; OR
 * - Explicit `isActiveDay === true` flag persisted on the Sprint Day.
 */
export function isSprintDayActive(
	day: SprintDay,
	activeDayMinMinutes: number,
): boolean {
	if (day.isActiveDay) {
		return true;
	}
	if (day.focusedMinutes >= activeDayMinMinutes) {
		return true;
	}
	const completedTasks = (day.plannedTasks ?? []).filter(
		(task) => task.completed,
	);
	const hasCompletedDailyQuest = completedTasks.some(
		(task) => task.taskType === "daily_quest",
	);
	return hasCompletedDailyQuest && completedTasks.length >= 2;
}

/**
 * Exponential recency weight: 0.5^(ageInDays / halfLifeDays) (Doc §7.6).
 */
export function computeConsistencyWeight(
	ageInDays: number,
	halfLifeDays: number,
): number {
	return 0.5 ** (Math.max(0, ageInDays) / halfLifeDays);
}

/**
 * Computes the rolling 28-day exponentially weighted Consistency score (0–100)
 * relative to planned preparation days (Doc §7.6 & §7.17).
 *
 * Formula: Consistency = 100 * sum(Active Day * Weight) / sum(Planned Day * Weight)
 * where Weight = 0.5^(Age in Days / consistencyHalfLifeDays).
 *
 * When a 3-Month Pass expires, the observation window freezes at `passExpiresAt`
 * so preparation-related score decay is suspended (Doc §7.17).
 */
export function calculateConsistency(
	input: CalculateConsistencyInput,
): ConsistencyCalculationResult {
	const {
		enrollment,
		sprintDaysList,
		effectiveLedgerEntries,
		scoringWeights,
		asOfDate,
	} = input;

	const windowDays = scoringWeights.consistencyWindowDays;
	const halfLifeDays = scoringWeights.consistencyHalfLifeDays;
	const activeDayMinMinutes = scoringWeights.activeDayMinMinutes;

	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";
	const rawAsOfDateStr = toDhakaDateString(asOfDate);

	let effectiveAsOfDate = rawAsOfDateStr;
	let frozenByPassExpiry = false;

	if (passExpired && enrollment.passExpiresAt !== null) {
		const expiryDateStr = toDhakaDateString(enrollment.passExpiresAt);
		if (expiryDateStr < rawAsOfDateStr) {
			effectiveAsOfDate = expiryDateStr;
			frozenByPassExpiry = true;
		}
	} else if (passExpired) {
		frozenByPassExpiry = true;
	}

	const windowStartDate = addCalendarDays(effectiveAsOfDate, -(windowDays - 1));

	// Deduplicated lifetime active dates across sprint_days and active_day ledger entries
	const lifetimeActiveDates = new Set<string>();
	for (const day of sprintDaysList) {
		if (isSprintDayActive(day, activeDayMinMinutes)) {
			lifetimeActiveDates.add(day.calendarDate);
		}
	}
	for (const entry of effectiveLedgerEntries) {
		if (entry.originalEntry.eventType === "active_day") {
			lifetimeActiveDates.add(toDhakaDateString(entry.originalEntry.createdAt));
		}
	}

	const sprintDayByDate = new Map<string, SprintDay>();
	for (const day of sprintDaysList) {
		sprintDayByDate.set(day.calendarDate, day);
	}

	let plannedDaysCount = 0;
	let activeDaysInWindowCount = 0;
	let excludedDaysCount = 0;
	let weightedActiveSum = 0;
	let weightedPlannedSum = 0;
	let activeExcludedCount = 0;

	for (const day of sprintDaysList) {
		if (
			day.calendarDate < windowStartDate ||
			day.calendarDate > effectiveAsOfDate
		) {
			continue;
		}

		const ageDays = diffCalendarDays(day.calendarDate, effectiveAsOfDate);
		const weight = computeConsistencyWeight(ageDays, halfLifeDays);
		const excluded = isSprintDayExcludedFromPlanned(day);
		const active = isSprintDayActive(day, activeDayMinMinutes);

		if (excluded) {
			excludedDaysCount += 1;
			if (active) {
				activeExcludedCount += 1;
				activeDaysInWindowCount += 1;
				weightedActiveSum += weight;
			}
			continue;
		}

		plannedDaysCount += 1;
		weightedPlannedSum += weight;
		if (active) {
			activeDaysInWindowCount += 1;
			weightedActiveSum += weight;
		}
	}

	// Count any active_day ledger entries inside the window that had no sprint_day row yet
	const standaloneActiveDatesInWindow = new Set<string>();
	for (const entry of effectiveLedgerEntries) {
		if (entry.originalEntry.eventType !== "active_day") {
			continue;
		}
		const dateStr = toDhakaDateString(entry.originalEntry.createdAt);
		if (
			dateStr >= windowStartDate &&
			dateStr <= effectiveAsOfDate &&
			!sprintDayByDate.has(dateStr)
		) {
			standaloneActiveDatesInWindow.add(dateStr);
		}
	}

	if (weightedPlannedSum > 0) {
		for (const dateStr of standaloneActiveDatesInWindow) {
			const ageDays = diffCalendarDays(dateStr, effectiveAsOfDate);
			weightedActiveSum += computeConsistencyWeight(ageDays, halfLifeDays);
			activeDaysInWindowCount += 1;
		}

		const consistencyScore = normalizeFloat(
			clamp((100 * weightedActiveSum) / weightedPlannedSum, 0, 100),
		);

		return {
			consistencyScore,
			windowDays,
			halfLifeDays,
			activeDayMinMinutes,
			windowStartDate,
			windowEndDate: effectiveAsOfDate,
			effectiveAsOfDate,
			plannedDaysCount,
			activeDaysInWindowCount,
			excludedDaysCount,
			totalLifetimeActiveDays: lifetimeActiveDates.size,
			weightedActiveSum: normalizeFloat(weightedActiveSum),
			weightedPlannedSum: normalizeFloat(weightedPlannedSum),
			ruleApplied: "weighted",
			frozenByPassExpiry,
		};
	}

	// Zero planned days in the observation window -> pause-preservation or initialization rule (Doc §7.6).
	const priorSnapshots = sprintDaysList
		.filter(
			(day) =>
				day.calendarDate <= effectiveAsOfDate &&
				day.dailyScoreSnapshot !== null,
		)
		.sort((a, b) => b.calendarDate.localeCompare(a.calendarDate));

	const latestPriorSnapshot = priorSnapshots[0]?.dailyScoreSnapshot ?? null;
	if (latestPriorSnapshot) {
		return {
			consistencyScore: normalizeFloat(
				clamp(latestPriorSnapshot.consistency, 0, 100),
			),
			windowDays,
			halfLifeDays,
			activeDayMinMinutes,
			windowStartDate,
			windowEndDate: effectiveAsOfDate,
			effectiveAsOfDate,
			plannedDaysCount: 0,
			activeDaysInWindowCount:
				activeDaysInWindowCount + standaloneActiveDatesInWindow.size,
			excludedDaysCount,
			totalLifetimeActiveDays: lifetimeActiveDates.size,
			weightedActiveSum: normalizeFloat(weightedActiveSum),
			weightedPlannedSum: 0,
			ruleApplied: "pause_preserved",
			frozenByPassExpiry,
		};
	}

	const anyActiveInWindow =
		activeExcludedCount > 0 || standaloneActiveDatesInWindow.size > 0;

	return {
		consistencyScore: anyActiveInWindow ? 100 : 0,
		windowDays,
		halfLifeDays,
		activeDayMinMinutes,
		windowStartDate,
		windowEndDate: effectiveAsOfDate,
		effectiveAsOfDate,
		plannedDaysCount: 0,
		activeDaysInWindowCount:
			activeDaysInWindowCount + standaloneActiveDatesInWindow.size,
		excludedDaysCount,
		totalLifetimeActiveDays: lifetimeActiveDates.size,
		weightedActiveSum: normalizeFloat(weightedActiveSum),
		weightedPlannedSum: 0,
		ruleApplied: "initialized",
		frozenByPassExpiry,
	};
}

/**
 * Checks whether the learner had a Preparation Comeback:
 * returned to an active preparation day after an inactivity gap of >= 7 calendar days
 * (or had a freshness restoration event).
 */
export function hasPreparationComeback(
	sprintDaysList: readonly SprintDay[],
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[],
	activeDayMinMinutes: number,
): boolean {
	const hasFreshnessRestore = effectiveLedgerEntries.some(
		(entry) => entry.originalEntry.eventType === "freshness_restore",
	);
	if (hasFreshnessRestore) {
		return true;
	}

	const activeDatesSet = new Set<string>();
	for (const day of sprintDaysList) {
		if (isSprintDayActive(day, activeDayMinMinutes)) {
			activeDatesSet.add(day.calendarDate);
		}
	}
	for (const entry of effectiveLedgerEntries) {
		if (entry.originalEntry.eventType === "active_day") {
			activeDatesSet.add(toDhakaDateString(entry.originalEntry.createdAt));
		}
	}

	const sortedDates = Array.from(activeDatesSet).sort();
	for (let i = 1; i < sortedDates.length; i += 1) {
		const prev = sortedDates[i - 1];
		const curr = sortedDates[i];
		if (prev && curr && diffCalendarDays(prev, curr) >= 7) {
			return true;
		}
	}

	return false;
}

export const consistencyService = {
	isSprintDayExcludedFromPlanned,
	isSprintDayActive,
	computeConsistencyWeight,
	calculateConsistency,
	hasPreparationComeback,
};
