import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	enrollmentTrendsQuerySchema,
	listAdminMentorsQuerySchema,
	updateMentorScreeningSchema,
} from "../modules/admin/admin.validation.js";
import {
	buildEnrollmentTrendBuckets,
	classifyAttentionItems,
} from "../modules/admin/admin-overview.service.js";
import { deriveEffectiveMentorCalibrationStatus } from "../modules/admin/admin-users.service.js";
import { createAccessToken } from "../utils/jwt.js";
import { probeTestDatabase } from "./helpers/test-env.js";

let server: http.Server;
let baseUrl = "";

before(async () => {
	server = http.createServer(app);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address();
	if (!addr || typeof addr === "string") {
		throw new Error("Could not bind test HTTP server.");
	}
	baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
	if (server?.listening) {
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}
});

test("Phase 2 unit: buildEnrollmentTrendBuckets buckets into Asia/Dhaka days with zero-filled gaps", () => {
	const asOf = new Date("2026-12-30T10:00:00.000Z"); // 2026-12-30 16:00 Asia/Dhaka
	const buckets = buildEnrollmentTrendBuckets({
		days: 3,
		granularity: "day",
		asOfDate: asOf,
		enrollmentCreatedDates: [
			new Date("2026-12-28T19:00:00.000Z"), // 2026-12-29 01:00 Asia/Dhaka!
			new Date("2026-12-30T02:00:00.000Z"), // 2026-12-30 08:00 Asia/Dhaka
		],
		paidActivatedDates: [new Date("2026-12-30T03:00:00.000Z")],
		diagnosticCompletedDates: [new Date("2026-12-28T19:30:00.000Z")],
	});

	assert.equal(buckets.length, 3);
	assert.equal(buckets[0]?.bucketDate, "2026-12-28");
	assert.equal(buckets[0]?.newEnrollments, 0);
	assert.equal(buckets[1]?.bucketDate, "2026-12-29");
	assert.equal(buckets[1]?.newEnrollments, 1);
	assert.equal(buckets[1]?.diagnosticsCompleted, 1);
	assert.equal(buckets[2]?.bucketDate, "2026-12-30");
	assert.equal(buckets[2]?.newEnrollments, 1);
	assert.equal(buckets[2]?.paidPassActivations, 1);
});

test("Phase 2 unit: classifyAttentionItems prioritizes critical items over warnings and ignores healthy batches", () => {
	const items = classifyAttentionItems({
		nearFullBatches: [
			{
				id: "b1",
				code: "FE-01",
				name: "Frontend Batch 1",
				enrolledCount: 55,
				capacity: 60,
			},
			{
				id: "b2",
				code: "FE-02",
				name: "Frontend Batch 2",
				enrolledCount: 20,
				capacity: 60,
			},
		],
		expiringMentors: [
			{
				userId: "m1",
				fullName: "Mentor A",
				calibrationExpiresAt: new Date("2026-12-29T00:00:00.000Z"),
			},
		],
		riskHeldPaymentsCount: 2,
		openTechIssuesCount: 1,
		failedDiagnosticsCount: 0,
		batchWarningThresholdPercent: 85,
		now: new Date("2026-12-30T00:00:00.000Z"),
	});

	assert.equal(items.length, 4);
	// Critical items come first (risk-held payments & expired calibration)
	assert.equal(items[0]?.severity, "critical");
	// Healthy batch FE-02 (33%) is excluded
	assert.ok(!items.some((i) => i.targetId === "b2"));
	assert.ok(items.some((i) => i.targetId === "b1"));
});

test("Phase 2 unit: deriveEffectiveMentorCalibrationStatus distinguishes expired, calibrated, and uncalibrated", () => {
	const now = new Date("2026-12-30T00:00:00.000Z");
	assert.equal(
		deriveEffectiveMentorCalibrationStatus(
			{
				isCalibrated: true,
				calibrationExpiresAt: new Date("2027-02-01T00:00:00.000Z"),
			},
			"calibrated",
			now,
		),
		"calibrated",
	);
	assert.equal(
		deriveEffectiveMentorCalibrationStatus(
			{
				isCalibrated: true,
				calibrationExpiresAt: new Date("2026-12-01T00:00:00.000Z"),
			},
			"calibrated",
			now,
		),
		"expired",
	);
	assert.equal(
		deriveEffectiveMentorCalibrationStatus(
			{ isCalibrated: false, calibrationExpiresAt: null },
			"recalibration_required",
			now,
		),
		"recalibration_required",
	);
	assert.equal(
		deriveEffectiveMentorCalibrationStatus(null, undefined, now),
		"uncalibrated",
	);
});

test("Phase 2 validation: Overview and Users admin Zod schemas reject invalid params and unknown keys", () => {
	assert.equal(
		enrollmentTrendsQuerySchema.safeParse({
			days: 30,
			granularity: "day",
		}).success,
		true,
	);
	assert.equal(
		enrollmentTrendsQuerySchema.safeParse({
			days: 999,
			injected: true,
		}).success,
		false,
	);
	assert.equal(
		updateMentorScreeningSchema.safeParse({
			screeningStatus: "approved",
			note: "Verified industry credentials and passed trial mock interview.",
		}).success,
		true,
	);
	assert.equal(
		updateMentorScreeningSchema.safeParse({
			screeningStatus: "invalid_status",
			note: "ok",
		}).success,
		false,
	);
	assert.equal(
		listAdminMentorsQuerySchema.safeParse({
			page: 1,
			limit: 20,
			screeningStatus: "approved",
		}).success,
		true,
	);
});

test("Phase 2 HTTP: Overview and Users admin routes reject unauthenticated callers with 401", async () => {
	const endpoints = [
		"GET /api/v1/admin/overview/summary",
		"GET /api/v1/admin/overview/active-learners-by-track",
		"GET /api/v1/admin/overview/enrollment-trends",
		"GET /api/v1/admin/overview/todays-interviews",
		"GET /api/v1/admin/overview/pending-reviews",
		"GET /api/v1/admin/overview/attention-items",
		"GET /api/v1/admin/users/11111111-1111-4111-8111-111111111111",
		"GET /api/v1/admin/users/11111111-1111-4111-8111-111111111111/learner-progress",
		"GET /api/v1/admin/mentors",
		"GET /api/v1/admin/mentors/11111111-1111-4111-8111-111111111111",
		"PATCH /api/v1/admin/mentors/11111111-1111-4111-8111-111111111111/screening",
		"POST /api/v1/admin/users/11111111-1111-4111-8111-111111111111/resend-invite",
		"GET /api/v1/admin/admins",
		"POST /api/v1/admin/users/11111111-1111-4111-8111-111111111111/revoke-sessions",
	];

	for (const entry of endpoints) {
		const [method, urlPath] = entry.split(" ");
		const res = await fetch(`${baseUrl}${urlPath}`, { method });
		assert.equal(
			res.status,
			401,
			`Expected 401 for ${entry}, got ${res.status}`,
		);
	}
});

test("Phase 2 HTTP (DB): Non-admin roles receive 403 on Overview and Users admin routes", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip("Local PostgreSQL is not running; skipping DB-backed RBAC test.");
		return;
	}
	const learnerToken = createAccessToken({
		userId: "11111111-1111-4111-8111-111111111111",
		role: "learner",
	});
	const res = await fetch(`${baseUrl}/api/v1/admin/overview/summary`, {
		headers: { Authorization: `Bearer ${learnerToken}` },
	});
	assert.equal(res.status, 403);
});
