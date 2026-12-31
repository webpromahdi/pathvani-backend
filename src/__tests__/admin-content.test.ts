import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	createQuestionBankItemSchema,
	importRkpMarkdownSchema,
	updateChapterCheckpointSchema,
	updatePackScoringGuideSchema,
} from "../modules/admin/admin.validation.js";
import {
	assertPackEditableForContentMutation,
	validateRkpMarkdownPayload,
} from "../modules/admin/admin-content.service.js";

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

test("Phase 4 unit: assertPackEditableForContentMutation blocks approved and archived packs with 409 PACK_IMMUTABLE", () => {
	assert.doesNotThrow(() =>
		assertPackEditableForContentMutation({
			id: "p-1",
			version: "1.0.0",
			status: "draft",
		}),
	);
	assert.doesNotThrow(() =>
		assertPackEditableForContentMutation({
			id: "p-1",
			version: "1.0.0",
			status: "reviewed",
		}),
	);
	assert.throws(
		() =>
			assertPackEditableForContentMutation({
				id: "p-1",
				version: "1.0.0",
				status: "approved",
			}),
		(err: unknown) =>
			typeof err === "object" &&
			err !== null &&
			"code" in err &&
			(err as { code: string }).code === "PACK_IMMUTABLE",
	);
	assert.throws(
		() =>
			assertPackEditableForContentMutation({
				id: "p-1",
				version: "1.0.0",
				status: "archived",
			}),
		(err: unknown) =>
			typeof err === "object" &&
			err !== null &&
			"code" in err &&
			(err as { code: string }).code === "PACK_IMMUTABLE",
	);
});

test("Phase 4 unit: validateRkpMarkdownPayload rejects empty or malformed RKP markdown cleanly", () => {
	const bad = validateRkpMarkdownPayload(
		"Just some random text without RKP sections",
	);
	assert.equal(bad.valid, false);
	assert.ok(bad.errors.length > 0);
});

test("Phase 4 validation: Content & Question Bank Zod schemas enforce strict rules", () => {
	assert.equal(
		createQuestionBankItemSchema.safeParse({
			externalCode: "Q-FE-001",
			title: "Explain Virtual DOM reconciliation in React",
			content:
				"Question (Conceptual): Explain how React reconciles state updates.\nReference Answer: React compares previous and next element trees...",
			difficulty: "intermediate",
			roleRelevance: "essential",
			questionCategory: "Conceptual",
		}).success,
		true,
	);
	assert.equal(
		createQuestionBankItemSchema.safeParse({
			externalCode: "bad code!",
			title: "x",
			content: "y",
		}).success,
		false,
	);
	assert.equal(
		updateChapterCheckpointSchema.safeParse({
			isCheckpointRequired: true,
			passThreshold: 75,
		}).success,
		true,
	);
	assert.equal(
		importRkpMarkdownSchema.safeParse({
			markdown: `# RKP\n${"a".repeat(120)}`,
			category: "Software Engineering",
			packStatus: "draft",
			activatePack: false,
		}).success,
		true,
	);
	assert.equal(
		updatePackScoringGuideSchema.safeParse({
			scoringGuide: {
				levels: [
					{
						level: 1,
						label: "Insufficient",
						normalizedScore: 0,
						description: "Low",
					},
					{
						level: 2,
						label: "Developing",
						normalizedScore: 33.33,
						description: "Mid",
					},
					{
						level: 3,
						label: "Proficient",
						normalizedScore: 66.67,
						description: "Good",
					},
					{
						level: 4,
						label: "Advanced",
						normalizedScore: 100,
						description: "Great",
					},
				],
				criteria: [
					{
						key: "accuracy",
						name: "Technical Accuracy",
						weight: 1,
						observableBehaviors: ["Explains core principles accurately"],
					},
				],
				feedbackRequirements: ["Provide one strength and one improvement"],
			},
		}).success,
		true,
	);
});

test("Phase 4 HTTP: Tracks & Content admin routes reject unauthenticated callers with 401", async () => {
	const id = "11111111-1111-4111-8111-111111111111";
	const endpoints = [
		`GET /api/v1/admin/content/tracks/${id}/chapters`,
		`PATCH /api/v1/admin/content/tracks/${id}/chapters/${id}/checkpoint`,
		`GET /api/v1/admin/content/packs/${id}`,
		`POST /api/v1/admin/content/packs/validate`,
		`POST /api/v1/admin/content/packs/import`,
		`GET /api/v1/admin/content/questions`,
		`POST /api/v1/admin/content/packs/${id}/questions`,
		`PATCH /api/v1/admin/content/packs/${id}/questions/${id}`,
		`GET /api/v1/admin/content/tracks/${id}/scoring-guide`,
		`PUT /api/v1/admin/content/packs/${id}/scoring-guide`,
		`GET /api/v1/admin/content/missions/${id}`,
		`GET /api/v1/admin/content/mission-generations`,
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
