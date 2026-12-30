import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	createContentModerationSchema,
	resolveContentModerationSchema,
	resolveFraudInvestigationSchema,
	resolveTechnicalIssueSchema,
	revokePassportAdminSchema,
} from "../modules/admin/admin.validation.js";
import {
	assertPassportRevocable,
	detectReciprocalHighPeerRatings,
} from "../modules/admin/admin-reviews.service.js";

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

test("Phase 5 unit: detectReciprocalHighPeerRatings flags mutual high-score collusion pairs while ignoring normal ratings", () => {
	const alerts = detectReciprocalHighPeerRatings({
		minScoreThreshold: 90,
		minMutualPairings: 2,
		scorecards: [
			// Collusive pair u-1 <-> u-2: 2 mutual ratings >= 95
			{ evaluatorUserId: "u-1", candidateUserId: "u-2", overallNormalized: 98 },
			{ evaluatorUserId: "u-2", candidateUserId: "u-1", overallNormalized: 96 },
			{ evaluatorUserId: "u-1", candidateUserId: "u-2", overallNormalized: 95 },
			{ evaluatorUserId: "u-2", candidateUserId: "u-1", overallNormalized: 97 },
			// Normal pair u-3 <-> u-4: 1 mutual rating, moderate scores
			{ evaluatorUserId: "u-3", candidateUserId: "u-4", overallNormalized: 72 },
			{ evaluatorUserId: "u-4", candidateUserId: "u-3", overallNormalized: 80 },
			// One-sided high ratings u-5 -> u-6 (not reciprocal)
			{ evaluatorUserId: "u-5", candidateUserId: "u-6", overallNormalized: 95 },
			{ evaluatorUserId: "u-5", candidateUserId: "u-6", overallNormalized: 96 },
		],
	});

	assert.equal(alerts.length, 1);
	assert.deepEqual(alerts[0]?.userIds, ["u-1", "u-2"]);
	assert.equal(alerts[0]?.mutualHighScoreCount, 2);
	assert.ok((alerts[0]?.averageMutualScore ?? 0) >= 95);
});

test("Phase 5 unit: assertPassportRevocable allows active/expired revocation and rejects already revoked passports", () => {
	assert.doesNotThrow(() =>
		assertPassportRevocable({ id: "pp-1", status: "active" }),
	);
	assert.doesNotThrow(() =>
		assertPassportRevocable({ id: "pp-2", status: "expired" }),
	);
	assert.throws(
		() => assertPassportRevocable({ id: "pp-3", status: "revoked" }),
		(err: unknown) =>
			typeof err === "object" &&
			err !== null &&
			"code" in err &&
			(err as { code: string }).code === "PASSPORT_ALREADY_REVOKED",
	);
});

test("Phase 5 validation: Review, Moderation, Fraud & Passport Revocation schemas validate strictly", () => {
	assert.equal(
		resolveTechnicalIssueSchema.safeParse({
			decision: "dismiss",
			resolutionNote: "Verified stable LiveKit metrics; no platform fault.",
		}).success,
		true,
	);
	assert.equal(
		createContentModerationSchema.safeParse({
			targetType: "quest_mission",
			targetId: "11111111-1111-4111-8111-111111111111",
			reason: "Contains outdated React lifecycle API example.",
		}).success,
		true,
	);
	assert.equal(
		resolveContentModerationSchema.safeParse({
			decision: "archive_content",
			resolutionNote: "Archived outdated mission pending RKP refresh.",
		}).success,
		true,
	);
	assert.equal(
		resolveFraudInvestigationSchema.safeParse({
			decision: "confirm_fraud",
			resolutionNote: "Confirmed repeated mutual 100% peer collusion.",
			action: "suspend_user",
		}).success,
		true,
	);
	assert.equal(
		revokePassportAdminSchema.safeParse({
			revocationReason:
				"Fraudulent identity verification discovered during audit.",
		}).success,
		true,
	);
	assert.equal(
		revokePassportAdminSchema.safeParse({
			revocationReason: "no",
		}).success,
		false,
	);
});

test("Phase 5 HTTP: Reviews, Fraud & Passport Revocation routes reject unauthenticated callers with 401", async () => {
	const id = "11111111-1111-4111-8111-111111111111";
	const endpoints = [
		"GET /api/v1/admin/reviews",
		"GET /api/v1/admin/reviews/technical-issues",
		`POST /api/v1/admin/reviews/technical-issues/${id}/resolve`,
		"POST /api/v1/admin/reviews/content-moderation",
		`POST /api/v1/admin/reviews/content-moderation/${id}/resolve`,
		"GET /api/v1/admin/reviews/fraud-alerts",
		"POST /api/v1/admin/reviews/fraud-investigations",
		`POST /api/v1/admin/reviews/fraud-investigations/${id}/resolve`,
		`GET /api/v1/admin/reviews/${id}`,
		`PATCH /api/v1/admin/reviews/${id}/assign`,
		"GET /api/v1/admin/passports",
		`POST /api/v1/admin/passports/${id}/revoke`,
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
