import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addCalendarMonthsInDhaka,
	addCalendarMonthsToDateKey,
	addDaysToDateKey,
	assertValidDateKey,
	computeRemainingDaysInDhaka,
	diffCalendarDaysInDhaka,
	endOfDhakaDateUtc,
	enumerateDhakaDateKeys,
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
	getMondayOfDhakaWeek,
	isValidDateKey,
	startOfDhakaDateUtc,
} from "../utils/dhaka-date.js";

test("addCalendarMonthsInDhaka clamps month-end and leap-year boundaries in Asia/Dhaka", () => {
	// Jan 31 + 3 months -> Apr 30 (clamped), preserving Dhaka wall-clock time
	const jan31Dhaka = new Date("2026-01-31T14:25:10.000+06:00");
	const apr30Dhaka = addCalendarMonthsInDhaka(jan31Dhaka, 3);
	assert.equal(getDhakaDateString(apr30Dhaka), "2026-04-30");
	assert.equal(
		apr30Dhaka.toISOString(),
		new Date("2026-04-30T14:25:10.000+06:00").toISOString(),
	);

	// Non-leap year: Nov 30, 2025 + 3 months -> Feb 28, 2026
	const nov30NonLeap = new Date("2025-11-30T09:00:00.000+06:00");
	const feb28 = addCalendarMonthsInDhaka(nov30NonLeap, 3);
	assert.equal(getDhakaDateString(feb28), "2026-02-28");
	assert.equal(
		feb28.toISOString(),
		new Date("2026-02-28T09:00:00.000+06:00").toISOString(),
	);

	// Leap year: Nov 30, 2027 + 3 months -> Feb 29, 2028
	const nov30Leap = new Date("2027-11-30T23:45:00.000+06:00");
	const feb29 = addCalendarMonthsInDhaka(nov30Leap, 3);
	assert.equal(getDhakaDateString(feb29), "2028-02-29");
	assert.equal(
		feb29.toISOString(),
		new Date("2028-02-29T23:45:00.000+06:00").toISOString(),
	);

	// Aug 31 + 3 months -> Nov 30
	assert.equal(addCalendarMonthsToDateKey("2026-08-31", 3), "2026-11-30");
});

test("UTC vs Asia/Dhaka midnight boundary evaluates Monday in Dhaka, never Sunday in UTC", () => {
	// 2026-05-03T18:30:00Z UTC = 2026-05-04 00:30:00 Asia/Dhaka (Monday)
	const utcSundayNight = new Date("2026-05-03T18:30:00.000Z");
	assert.equal(getDhakaDateString(utcSundayNight), "2026-05-04");
	assert.equal(getIsoWeekdayOfDateKey("2026-05-04"), 1);
	assert.equal(getMondayOfDhakaWeek(utcSundayNight), "2026-05-04");

	// 2026-05-03T17:59:59Z UTC = 2026-05-03 23:59:59 Asia/Dhaka (Sunday -> previous Monday 2026-04-27)
	const dhakaSundayLate = new Date("2026-05-03T17:59:59.000Z");
	assert.equal(getDhakaDateString(dhakaSundayLate), "2026-05-03");
	assert.equal(getIsoWeekdayOfDateKey("2026-05-03"), 7);
	assert.equal(getMondayOfDhakaWeek(dhakaSundayLate), "2026-04-27");
});

test("computeRemainingDaysInDhaka returns 0 when expired and positive calendar days when active", () => {
	const now = new Date("2026-12-20T10:00:00.000+06:00");
	assert.equal(computeRemainingDaysInDhaka(null, now), 0);
	assert.equal(
		computeRemainingDaysInDhaka(new Date("2026-12-20T09:59:59.000+06:00"), now),
		0,
	);
	assert.equal(computeRemainingDaysInDhaka(now, now), 0);
	// Same Dhaka calendar day but still in the future -> at least 1 remaining day
	assert.equal(
		computeRemainingDaysInDhaka(new Date("2026-12-20T23:59:59.000+06:00"), now),
		1,
	);
	// Exact 3 calendar months from Dec 20, 2026 -> Mar 20, 2027 (90 calendar days)
	const threeMonthsLater = addCalendarMonthsInDhaka(now, 3);
	assert.equal(getDhakaDateString(threeMonthsLater), "2027-03-20");
	assert.equal(computeRemainingDaysInDhaka(threeMonthsLater, now), 90);
});

test("date key validation, bounds, diff, and enumeration reject invalid calendar dates", () => {
	assert.equal(isValidDateKey("2026-02-28"), true);
	assert.equal(isValidDateKey("2028-02-29"), true);
	assert.equal(isValidDateKey("2026-02-29"), false);
	assert.equal(isValidDateKey("2026-02-30"), false);
	assert.equal(isValidDateKey("2026-13-01"), false);
	assert.equal(isValidDateKey("not-a-date"), false);

	assert.throws(
		() => assertValidDateKey("2026-02-30"),
		/Invalid calendar date/,
	);
	assert.throws(
		() => addDaysToDateKey("2026-02-30", 1),
		/Invalid calendar date/,
	);

	assert.equal(addDaysToDateKey("2026-12-21", 6), "2026-12-27");
	assert.equal(diffCalendarDaysInDhaka("2026-12-21", "2026-12-27"), 6);
	assert.deepEqual(enumerateDhakaDateKeys("2026-12-21", "2026-12-23"), [
		"2026-12-21",
		"2026-12-22",
		"2026-12-23",
	]);
	assert.equal(
		startOfDhakaDateUtc("2026-12-21").toISOString(),
		"2026-12-20T18:00:00.000Z",
	);
	assert.equal(
		endOfDhakaDateUtc("2026-12-21").toISOString(),
		"2026-12-21T17:59:59.999Z",
	);
});
