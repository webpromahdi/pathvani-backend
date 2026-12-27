import "./helpers/test-env.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { IntakeProfileJson } from "../db/schema/enrollment.js";
import { sprintPreferencesBodySchema } from "../modules/sprint/sprint.validation.js";
import {
	computeTotalWeeklyMinutes,
	mergeSprintPreferencesIntoIntakeProfile,
	normalizeSprintPreferencesFromEnrollment,
} from "../modules/sprint/sprint-preferences.helper.js";
import { addDaysToDateKey, getDhakaDateString } from "../utils/dhaka-date.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
	const { closeDb } = await import("../db/index.js");
	await closeDb();
});

test("normalizeSprintPreferencesFromEnrollment normalizes legacy intake_profile safely", () => {
	const prefs = normalizeSprintPreferencesFromEnrollment({
		id: "e1000000-0000-4000-8000-000000000001",
		intakeProfile: {
			weeklyStudyDays: 5,
			preferredPace: "standard",
			selfReportedSkills: ["TypeScript"],
			institution: "BUET",
		},
		sprintSetupCompletedAt: null,
	});

	assert.deepEqual(prefs.preferredStudyDays, [1, 2, 3, 4, 5]);
	assert.deepEqual(prefs.restDays, [6, 7]);
	assert.equal(prefs.weeklyStudyDays, 5);
	assert.equal(prefs.dailyMinutes, 45);
	assert.deepEqual(prefs.dailyMinuteOverrides, {});
	assert.equal(prefs.totalWeeklyMinutes, 225);
	assert.equal(prefs.preferredPace, "standard");
	assert.equal(prefs.preparationGoal, "balanced");
	assert.equal(prefs.upcomingInterviewDate, null);
	assert.equal(prefs.setupCompleted, false);

	const completedPrefs = normalizeSprintPreferencesFromEnrollment({
		id: "e1000000-0000-4000-8000-000000000001",
		intakeProfile: {
			weeklyStudyDays: 7,
			preferredStudyDays: [1, 2, 3, 4, 5, 6, 7],
			dailyMinutes: 30,
			dailyMinuteOverrides: { "6": 60, "7": 90 },
			preferredPace: "intensive",
			preparationGoal: "upcoming_interview",
			upcomingInterviewDate: "2027-02-01",
			selfReportedSkills: [],
		},
		sprintSetupCompletedAt: new Date("2026-12-20T12:00:00.000Z"),
	});
	assert.deepEqual(completedPrefs.restDays, []);
	assert.equal(completedPrefs.totalWeeklyMinutes, 5 * 30 + 60 + 90);
	assert.equal(completedPrefs.setupCompleted, true);
});

test("mergeSprintPreferencesIntoIntakeProfile preserves onboarding keys and updates Sprint preferences", () => {
	const existing: IntakeProfileJson = {
		targetRole: "Backend Developer",
		weeklyStudyDays: 5,
		preferredPace: "standard",
		selfReportedSkills: ["Node.js", "PostgreSQL"],
		educationalBackground: "B.Sc. in CSE",
		institution: "Dhaka University",
		technicalSkills: ["TypeScript", "SQL"],
		experience: "1 year internship",
		goals: "Land a junior backend role",
		upcomingInterviewDate: "2027-01-15",
	};

	const merged = mergeSprintPreferencesIntoIntakeProfile(existing, {
		preferredStudyDays: [6, 1, 3, 4],
		dailyMinutes: 50,
		dailyMinuteOverrides: { "6": 90 },
		preferredPace: "relaxed",
		preparationGoal: "fundamentals",
		upcomingInterviewDate: null,
	});

	assert.equal(merged.institution, "Dhaka University");
	assert.equal(merged.experience, "1 year internship");
	assert.equal(merged.educationalBackground, "B.Sc. in CSE");
	assert.deepEqual(merged.technicalSkills, ["TypeScript", "SQL"]);
	assert.deepEqual(merged.preferredStudyDays, [1, 3, 4, 6]);
	assert.equal(merged.weeklyStudyDays, 4);
	assert.equal(merged.dailyMinutes, 50);
	assert.deepEqual(merged.dailyMinuteOverrides, { "6": 90 });
	assert.equal(merged.preferredPace, "relaxed");
	assert.equal(merged.preparationGoal, "fundamentals");
	assert.equal(merged.upcomingInterviewDate, null);

	assert.equal(
		computeTotalWeeklyMinutes([1, 3, 4, 6], 50, { "6": 90 }),
		3 * 50 + 90,
	);
});

test("sprintPreferencesBodySchema enforces weekday, duration, override subset, and non-past interview date rules", () => {
	const todayDhaka = getDhakaDateString(new Date());
	const yesterdayDhaka = addDaysToDateKey(todayDhaka, -1);

	// Valid with todayDhaka as interview date & custom dailyMinutes
	const valid = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3, 4, 6],
		dailyMinutes: 50,
		dailyMinuteOverrides: { "6": 120 },
		preferredPace: "standard",
		preparationGoal: "upcoming_interview",
		upcomingInterviewDate: todayDhaka,
	});
	assert.equal(valid.success, true);

	// Valid with weak_areas goal (2x2 Sprint Setup option)
	const weakAreas = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3, 4, 5],
		dailyMinutes: 45,
		dailyMinuteOverrides: { "2": 60 },
		preferredPace: "relaxed",
		preparationGoal: "weak_areas",
		upcomingInterviewDate: null,
	});
	assert.equal(weakAreas.success, true);

	// Valid all 7 days with null interview date
	const allSeven = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3, 4, 5, 6, 7],
		dailyMinutes: 10,
		dailyMinuteOverrides: { "7": 240 },
		preferredPace: "intensive",
		preparationGoal: "balanced",
		upcomingInterviewDate: null,
	});
	assert.equal(allSeven.success, true);

	// Reject override for unselected weekday ("5" not in [1,2,3,4,6])
	const invalidOverrideDay = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3, 4, 6],
		dailyMinutes: 45,
		dailyMinuteOverrides: { "5": 60 },
		preferredPace: "standard",
		preparationGoal: "balanced",
	});
	assert.equal(invalidOverrideDay.success, false);

	// Reject out-of-range dailyMinutes
	const tooShort = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3],
		dailyMinutes: 9,
		preferredPace: "standard",
		preparationGoal: "balanced",
	});
	assert.equal(tooShort.success, false);

	const tooLong = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3],
		dailyMinutes: 241,
		preferredPace: "standard",
		preparationGoal: "balanced",
	});
	assert.equal(tooLong.success, false);

	// Reject past upcomingInterviewDate
	const pastInterview = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2, 3],
		dailyMinutes: 45,
		preferredPace: "standard",
		preparationGoal: "upcoming_interview",
		upcomingInterviewDate: yesterdayDhaka,
	});
	assert.equal(pastInterview.success, false);

	// Reject empty preferredStudyDays & unknown fields
	const emptyDays = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [],
		dailyMinutes: 45,
		preferredPace: "standard",
		preparationGoal: "balanced",
	});
	assert.equal(emptyDays.success, false);

	const unknownField = sprintPreferencesBodySchema.safeParse({
		preferredStudyDays: [1, 2],
		dailyMinutes: 45,
		preferredPace: "standard",
		preparationGoal: "balanced",
		userId: "u1000000-0000-4000-8000-000000000001",
	});
	assert.equal(unknownField.success, false);
});

test("new Batch and Sprint preferences routes reject unauthenticated callers with 401", async () => {
	const fakeEnrollmentId = "e1000000-0000-4000-8000-000000000001";
	const checks: Array<{ method: string; path: string; body?: unknown }> = [
		{ method: "GET", path: "/api/v1/batches/me" },
		{ method: "GET", path: `/api/v1/batches/enrollments/${fakeEnrollmentId}` },
		{
			method: "GET",
			path: `/api/v1/sprints/enrollments/${fakeEnrollmentId}/preferences`,
		},
		{
			method: "PUT",
			path: `/api/v1/sprints/enrollments/${fakeEnrollmentId}/preferences`,
			body: {
				preferredStudyDays: [1, 2, 3, 4, 5],
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
			},
		},
	];

	for (const check of checks) {
		const res = await fetch(`${baseUrl}${check.path}`, {
			method: check.method,
			headers: check.body ? { "Content-Type": "application/json" } : undefined,
			body: check.body ? JSON.stringify(check.body) : undefined,
		});
		assert.equal(
			res.status,
			401,
			`Expected 401 for ${check.method} ${check.path}, got ${res.status}`,
		);
	}
});
