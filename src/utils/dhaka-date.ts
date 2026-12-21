export const DHAKA_TIMEZONE = "Asia/Dhaka" as const;

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateKeyParts(dateKey: string): {
	year: number;
	month: number;
	day: number;
} {
	const match = DATE_KEY_PATTERN.exec(dateKey);
	if (!match) {
		throw new Error(
			`Invalid Asia/Dhaka date key "${dateKey}". Expected YYYY-MM-DD.`,
		);
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const utc = new Date(Date.UTC(year, month - 1, day));
	if (
		utc.getUTCFullYear() !== year ||
		utc.getUTCMonth() + 1 !== month ||
		utc.getUTCDate() !== day
	) {
		throw new Error(
			`Invalid calendar date "${dateKey}". Expected an existing YYYY-MM-DD calendar date.`,
		);
	}
	return { year, month, day };
}

export function isValidDateKey(dateKey: string): boolean {
	try {
		parseDateKeyParts(dateKey);
		return true;
	} catch {
		return false;
	}
}

export function assertValidDateKey(dateKey: string): string {
	parseDateKeyParts(dateKey);
	return dateKey;
}

function formatUtcDateKey(utcDate: Date): string {
	const year = String(utcDate.getUTCFullYear()).padStart(4, "0");
	const month = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
	const day = String(utcDate.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function parseDateKeyToUtcMs(dateKey: string): number {
	const { year, month, day } = parseDateKeyParts(dateKey);
	return Date.UTC(year, month - 1, day);
}

/**
 * Converts a Date or ISO timestamp into `YYYY-MM-DD` in `Asia/Dhaka` (UTC+06:00, no DST).
 */
export function getDhakaDateString(input: Date | string = new Date()): string {
	if (typeof input === "string" && DATE_KEY_PATTERN.test(input)) {
		return assertValidDateKey(input);
	}
	const date = typeof input === "string" ? new Date(input) : input;
	if (Number.isNaN(date.getTime())) {
		throw new Error(`Invalid date value passed to getDhakaDateString.`);
	}
	const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
	return formatUtcDateKey(shifted);
}

export function addDaysToDateKey(dateKey: string, days: number): string {
	if (!Number.isInteger(days)) {
		throw new Error(`Expected integer days offset, received ${days}.`);
	}
	const baseMs = parseDateKeyToUtcMs(dateKey);
	return formatUtcDateKey(new Date(baseMs + days * MS_PER_DAY));
}

/**
 * Adds whole calendar months to a `YYYY-MM-DD` key, clamping end-of-month overflow
 * (e.g., `2026-01-31 + 3m -> 2026-04-30`, `2027-11-30 + 3m -> 2028-02-29`).
 */
export function addCalendarMonthsToDateKey(
	dateKey: string,
	months: number,
): string {
	if (!Number.isInteger(months)) {
		throw new Error(`Expected integer months offset, received ${months}.`);
	}
	const { year, month, day } = parseDateKeyParts(dateKey);
	const totalMonths = year * 12 + (month - 1) + months;
	const targetYear = Math.floor(totalMonths / 12);
	const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
	const maxDayInTargetMonth = new Date(
		Date.UTC(targetYear, targetMonthIndex + 1, 0),
	).getUTCDate();
	const clampedDay = Math.min(day, maxDayInTargetMonth);

	return `${String(targetYear).padStart(4, "0")}-${String(targetMonthIndex + 1).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

/**
 * Adds whole calendar months to an instant in `Asia/Dhaka` (`UTC+06:00`, no DST)
 * wall-clock time, clamping month-end overflow and preserving the Dhaka time-of-day.
 */
export function addCalendarMonthsInDhaka(
	startedAt: Date,
	months: number,
): Date {
	if (Number.isNaN(startedAt.getTime())) {
		throw new Error("Invalid Date passed to addCalendarMonthsInDhaka.");
	}
	const shifted = new Date(startedAt.getTime() + DHAKA_OFFSET_MS);
	const startKey = formatUtcDateKey(shifted);
	const targetKey = addCalendarMonthsToDateKey(startKey, months);
	const { year, month, day } = parseDateKeyParts(targetKey);
	const targetDhakaMs = Date.UTC(
		year,
		month - 1,
		day,
		shifted.getUTCHours(),
		shifted.getUTCMinutes(),
		shifted.getUTCSeconds(),
		shifted.getUTCMilliseconds(),
	);
	return new Date(targetDhakaMs - DHAKA_OFFSET_MS);
}

/**
 * Returns ISO weekday number for a `YYYY-MM-DD` date key: `1 = Monday ... 7 = Sunday`.
 */
export function getIsoWeekdayOfDateKey(dateKey: string): number {
	const utcDay = new Date(parseDateKeyToUtcMs(dateKey)).getUTCDay();
	return utcDay === 0 ? 7 : utcDay;
}

/**
 * Returns the Monday (`YYYY-MM-DD`) of the Monday–Sunday `Asia/Dhaka` week
 * containing the given Date or `YYYY-MM-DD` date key.
 */
export function getMondayOfDhakaWeek(dateOrKey: Date | string): string {
	const dateKey =
		typeof dateOrKey === "string" && DATE_KEY_PATTERN.test(dateOrKey)
			? assertValidDateKey(dateOrKey)
			: getDhakaDateString(dateOrKey);
	const isoDow = getIsoWeekdayOfDateKey(dateKey);
	return addDaysToDateKey(dateKey, -(isoDow - 1));
}

/**
 * Signed whole calendar day difference (`endDateKey - startDateKey`).
 */
export function diffCalendarDaysInDhaka(
	startDateKey: string,
	endDateKey: string,
): number {
	return Math.round(
		(parseDateKeyToUtcMs(endDateKey) - parseDateKeyToUtcMs(startDateKey)) /
			MS_PER_DAY,
	);
}

/**
 * Computes remaining whole calendar days until `expiresAt` in `Asia/Dhaka`.
 * Returns `0` when expired (`expiresAt <= asOfDate`).
 */
export function computeRemainingDaysInDhaka(
	expiresAt: Date | null,
	asOfDate: Date = new Date(),
): number {
	if (!expiresAt || Number.isNaN(expiresAt.getTime())) {
		return 0;
	}
	if (expiresAt.getTime() <= asOfDate.getTime()) {
		return 0;
	}
	const todayDhaka = getDhakaDateString(asOfDate);
	const expiryDhaka = getDhakaDateString(expiresAt);
	const diff = diffCalendarDaysInDhaka(todayDhaka, expiryDhaka);
	return Math.max(1, diff);
}

/**
 * Returns the UTC `Date` representing `00:00:00.000+06:00` for `dateKey`.
 */
export function startOfDhakaDateUtc(dateKey: string): Date {
	const utcMidnightMs = parseDateKeyToUtcMs(dateKey);
	return new Date(utcMidnightMs - DHAKA_OFFSET_MS);
}

/**
 * Returns the UTC `Date` representing `23:59:59.999+06:00` for `dateKey`.
 */
export function endOfDhakaDateUtc(dateKey: string): Date {
	const utcMidnightMs = parseDateKeyToUtcMs(dateKey);
	return new Date(utcMidnightMs + MS_PER_DAY - 1 - DHAKA_OFFSET_MS);
}

/**
 * Enumerates inclusive `YYYY-MM-DD` date keys from `startDateKey` through `endDateKey`.
 */
export function enumerateDhakaDateKeys(
	startDateKey: string,
	endDateKey: string,
): string[] {
	const span = diffCalendarDaysInDhaka(startDateKey, endDateKey);
	if (span < 0) {
		return [];
	}
	const dates: string[] = [];
	for (let offset = 0; offset <= span; offset += 1) {
		dates.push(addDaysToDateKey(startDateKey, offset));
	}
	return dates;
}
