import {
	type Enrollment,
	type IntakeProfileJson,
	intakeProfileJsonSchema,
} from "../../db/schema/enrollment.js";
import type {
	IsoWeekdayNumber,
	PreparationGoal,
	SprintPace,
	SprintPreferencesDto,
	UpdateSprintPreferencesInput,
} from "./sprint.types.js";

export const ALL_ISO_WEEKDAYS: readonly IsoWeekdayNumber[] = [
	1, 2, 3, 4, 5, 6, 7,
] as const;

export const DEFAULT_PREFERRED_STUDY_DAYS: readonly IsoWeekdayNumber[] = [
	1, 2, 3, 4, 5,
] as const;

export const DEFAULT_DAILY_MINUTES = 45;
export const MIN_DAILY_MINUTES = 10;
export const MAX_DAILY_MINUTES = 240;

const VALID_PREPARATION_GOALS: ReadonlySet<PreparationGoal> = new Set([
	"balanced",
	"weak_areas",
	"fundamentals",
	"problem_solving",
	"interview_performance",
	"upcoming_interview",
]);

const VALID_PACES: ReadonlySet<SprintPace> = new Set([
	"relaxed",
	"standard",
	"intensive",
]);

function isIsoWeekday(value: number): value is IsoWeekdayNumber {
	return Number.isInteger(value) && value >= 1 && value <= 7;
}

export function normalizePreferredStudyDays(
	rawDays?: readonly number[] | null,
	fallbackWeeklyStudyDays?: number | null,
): IsoWeekdayNumber[] {
	if (Array.isArray(rawDays) && rawDays.length > 0) {
		const validUnique = Array.from(
			new Set(
				rawDays.filter((day): day is IsoWeekdayNumber => isIsoWeekday(day)),
			),
		).sort((a, b) => a - b);
		if (validUnique.length > 0) {
			return validUnique;
		}
	}

	const count =
		typeof fallbackWeeklyStudyDays === "number" &&
		Number.isInteger(fallbackWeeklyStudyDays)
			? Math.min(7, Math.max(1, fallbackWeeklyStudyDays))
			: DEFAULT_PREFERRED_STUDY_DAYS.length;

	return ALL_ISO_WEEKDAYS.slice(0, count);
}

export function deriveRestDays(
	preferredStudyDays: readonly IsoWeekdayNumber[],
): IsoWeekdayNumber[] {
	const studySet = new Set<number>(preferredStudyDays);
	return ALL_ISO_WEEKDAYS.filter((day) => !studySet.has(day));
}

export function normalizeDailyMinuteOverrides(
	rawOverrides: Record<string, number> | null | undefined,
	preferredStudyDays: readonly IsoWeekdayNumber[],
): Record<string, number> {
	if (!rawOverrides || typeof rawOverrides !== "object") {
		return {};
	}

	const studySet = new Set<number>(preferredStudyDays);
	const normalized: Record<string, number> = {};

	for (const day of preferredStudyDays) {
		const key = String(day);
		const value = rawOverrides[key];
		if (
			studySet.has(day) &&
			typeof value === "number" &&
			Number.isInteger(value) &&
			value >= MIN_DAILY_MINUTES &&
			value <= MAX_DAILY_MINUTES
		) {
			normalized[key] = value;
		}
	}

	return normalized;
}

export function computeTotalWeeklyMinutes(
	preferredStudyDays: readonly IsoWeekdayNumber[],
	dailyMinutes: number,
	dailyMinuteOverrides: Readonly<Record<string, number>>,
): number {
	return preferredStudyDays.reduce((total, day) => {
		const dayMinutes = dailyMinuteOverrides[String(day)] ?? dailyMinutes;
		return total + dayMinutes;
	}, 0);
}

export function normalizeSprintPreferencesFromEnrollment(
	enrollment: Pick<
		Enrollment,
		"id" | "intakeProfile" | "sprintSetupCompletedAt"
	>,
	options?: { hasSprintDays?: boolean },
): SprintPreferencesDto {
	const raw = enrollment.intakeProfile ?? ({} as IntakeProfileJson);
	const preferredStudyDays = normalizePreferredStudyDays(
		raw.preferredStudyDays,
		raw.weeklyStudyDays,
	);
	const restDays = deriveRestDays(preferredStudyDays);
	const dailyMinutes =
		typeof raw.dailyMinutes === "number" &&
		Number.isInteger(raw.dailyMinutes) &&
		raw.dailyMinutes >= MIN_DAILY_MINUTES &&
		raw.dailyMinutes <= MAX_DAILY_MINUTES
			? raw.dailyMinutes
			: DEFAULT_DAILY_MINUTES;
	const dailyMinuteOverrides = normalizeDailyMinuteOverrides(
		raw.dailyMinuteOverrides,
		preferredStudyDays,
	);
	const totalWeeklyMinutes = computeTotalWeeklyMinutes(
		preferredStudyDays,
		dailyMinutes,
		dailyMinuteOverrides,
	);
	const preferredPace: SprintPace =
		raw.preferredPace && VALID_PACES.has(raw.preferredPace)
			? raw.preferredPace
			: "standard";
	const preparationGoal: PreparationGoal =
		raw.preparationGoal && VALID_PREPARATION_GOALS.has(raw.preparationGoal)
			? raw.preparationGoal
			: "balanced";
	const upcomingInterviewDate =
		typeof raw.upcomingInterviewDate === "string" &&
		/^\d{4}-\d{2}-\d{2}$/.test(raw.upcomingInterviewDate)
			? raw.upcomingInterviewDate
			: null;

	return {
		enrollmentId: enrollment.id,
		preferredStudyDays,
		restDays,
		weeklyStudyDays: preferredStudyDays.length,
		dailyMinutes,
		dailyMinuteOverrides,
		totalWeeklyMinutes,
		preferredPace,
		preparationGoal,
		upcomingInterviewDate,
		setupCompleted:
			Boolean(enrollment.sprintSetupCompletedAt) ||
			Boolean(options?.hasSprintDays),
	};
}

/**
 * Safely merges validated Sprint setup preferences into `enrollments.intake_profile`
 * without wiping existing onboarding fields (`institution`, `experience`, `technicalSkills`, etc.).
 */
export function mergeSprintPreferencesIntoIntakeProfile(
	existingProfile: IntakeProfileJson | null | undefined,
	input: UpdateSprintPreferencesInput,
): IntakeProfileJson {
	const base: Record<string, unknown> =
		existingProfile && typeof existingProfile === "object"
			? { ...existingProfile }
			: {};

	const preferredStudyDays = normalizePreferredStudyDays(
		input.preferredStudyDays,
	);
	const dailyMinuteOverrides = normalizeDailyMinuteOverrides(
		input.dailyMinuteOverrides,
		preferredStudyDays,
	);

	base.preferredStudyDays = preferredStudyDays;
	base.weeklyStudyDays = preferredStudyDays.length;
	base.dailyMinutes = input.dailyMinutes;
	base.dailyMinuteOverrides = dailyMinuteOverrides;
	base.preferredPace = input.preferredPace;
	base.preparationGoal = input.preparationGoal;
	base.upcomingInterviewDate = input.upcomingInterviewDate ?? null;

	return intakeProfileJsonSchema.parse(base);
}
