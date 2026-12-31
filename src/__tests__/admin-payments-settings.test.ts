import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	createMentorPayoutSchema,
	updateScoringSettingsSchema,
	updateSubscriptionPricingSchema,
} from "../modules/admin/admin.validation.js";
import {
	buildRevenueTimeSeries,
	calculateMentorPayoutBreakdown,
} from "../modules/admin/admin-payments.service.js";
import { buildRolePermissionMatrix } from "../modules/admin/admin-settings.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";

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

test("Phase 6 unit: calculateMentorPayoutBreakdown excludes already-settled interviews and computes quality incentives accurately", () => {
	const config = DEFAULT_CONFIGURATION_PAYLOADS.mentor_compensation;
	const breakdown = calculateMentorPayoutBreakdown({
		config,
		settledInterviewIds: new Set(["int-paid-1"]),
		completedInterviews: [
			{
				interviewId: "int-paid-1",
				assessmentNoteLength: 200,
				wasDisputedAndCorrected: false,
			},
			{
				interviewId: "int-unpaid-high-quality",
				assessmentNoteLength: 180,
				wasDisputedAndCorrected: false,
			},
			{
				interviewId: "int-unpaid-short-note",
				assessmentNoteLength: 50,
				wasDisputedAndCorrected: false,
			},
			{
				interviewId: "int-unpaid-disputed",
				assessmentNoteLength: 200,
				wasDisputedAndCorrected: true,
			},
		],
	});

	// Already paid interview excluded!
	assert.equal(breakdown.eligibleInterviewIds.length, 3);
	assert.ok(!breakdown.eligibleInterviewIds.includes("int-paid-1"));
	// High quality: 25000 + 5000 = 30000
	// Short note: 25000
	// Disputed & corrected: 25000 - 10000 = 15000
	// Total = 70000 poisha = 700.00 BDT
	assert.equal(breakdown.baseTotalPoisha, 75000);
	assert.equal(breakdown.qualityBonusTotalPoisha, 5000);
	assert.equal(breakdown.penaltyDeductionTotalPoisha, 10000);
	assert.equal(breakdown.netPayablePoisha, 70000);
	assert.equal(breakdown.netPayableBdt, "700.00");
});

test("Phase 6 unit: buildRevenueTimeSeries computes integer poisha totals in Asia/Dhaka buckets", () => {
	const series = buildRevenueTimeSeries({
		days: 3,
		granularity: "day",
		asOfDate: new Date("2026-12-30T10:00:00.000Z"),
		transactions: [
			{
				paymentType: "pass_purchase",
				amountPoisha: 299900,
				settledAt: new Date("2026-12-29T06:00:00.000Z"),
			},
			{
				paymentType: "pass_refund",
				amountPoisha: 299900,
				settledAt: new Date("2026-12-30T04:00:00.000Z"),
			},
			{
				paymentType: "mentor_payout",
				amountPoisha: 30000,
				settledAt: new Date("2026-12-30T05:00:00.000Z"),
			},
		],
	});

	assert.equal(series.length, 3);
	assert.equal(series[1]?.bucketDate, "2026-12-29");
	assert.equal(series[1]?.grossPassPoisha, 299900);
	assert.equal(series[2]?.bucketDate, "2026-12-30");
	assert.equal(series[2]?.refundedPoisha, 299900);
	assert.equal(series[2]?.mentorPayoutPoisha, 30000);
	assert.equal(series[2]?.netRevenuePoisha, -329900);
});

test("Phase 6 unit: buildRolePermissionMatrix exposes all Pathvani roles without separate Batch Admin", () => {
	const matrix = buildRolePermissionMatrix();
	const roles = matrix.map((r) => r.role);
	assert.ok(roles.includes("platform_admin"));
	assert.ok(roles.includes("mentor"));
	assert.ok(roles.includes("learner"));
	assert.ok(!roles.includes("batch_admin" as never));
});

test("Phase 6 validation: Payments & Settings admin Zod schemas validate strictly", () => {
	assert.equal(
		createMentorPayoutSchema.safeParse({
			mentorUserId: "11111111-1111-4111-8111-111111111111",
			provider: "bkash",
			note: "Monthly staged payout release for calibrated interviews.",
		}).success,
		true,
	);
	assert.equal(
		updateSubscriptionPricingSchema.safeParse({
			payload: DEFAULT_CONFIGURATION_PAYLOADS.subscription_plans,
		}).success,
		true,
	);
	assert.equal(
		updateScoringSettingsSchema.safeParse({
			scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		}).success,
		true,
	);
	assert.equal(updateScoringSettingsSchema.safeParse({}).success, false);
});

test("Phase 6 HTTP: Payments & Settings admin routes reject unauthenticated callers with 401", async () => {
	const id = "11111111-1111-4111-8111-111111111111";
	const endpoints = [
		"GET /api/v1/admin/payments/financial-summary",
		"GET /api/v1/admin/payments/revenue-analytics",
		"GET /api/v1/admin/payments/subscriptions",
		"GET /api/v1/admin/payments/refunds",
		"GET /api/v1/admin/payments/subscription-pricing",
		"PUT /api/v1/admin/payments/subscription-pricing",
		"GET /api/v1/admin/payments/mentor-payouts/summary",
		"GET /api/v1/admin/payments/mentor-payouts",
		"POST /api/v1/admin/payments/mentor-payouts",
		"GET /api/v1/admin/settings/scoring",
		"PUT /api/v1/admin/settings/scoring",
		"GET /api/v1/admin/settings/thresholds",
		"PUT /api/v1/admin/settings/thresholds",
		"GET /api/v1/admin/settings/rules",
		"PUT /api/v1/admin/settings/rules",
		"GET /api/v1/admin/settings/version-history",
		"GET /api/v1/admin/settings/roles-permissions",
		"GET /api/v1/admin/settings/audit-logs/summary",
		"GET /api/v1/admin/settings/notifications",
		"POST /api/v1/admin/settings/notifications/sync",
		`PATCH /api/v1/admin/settings/notifications/${id}/read`,
		"POST /api/v1/admin/settings/notifications/read-all",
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
