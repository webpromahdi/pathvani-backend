import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import app from "../app.js";
import {
	createPrivateMatchBodySchema,
	joinPeerRoomBodySchema,
	submitMentorScorecardBodySchema,
} from "../modules/interview/interview.validation.js";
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

test("Task 2.8 HTTP: unauthenticated requests return 401", async () => {
	const res = await fetch(
		`${baseUrl}/api/v1/interviews/peer/enrollments/11111111-1111-4111-8111-111111111111/rooms`,
	);
	assert.equal(res.status, 401);
});

test("Task 2.8 HTTP: strict Zod interview schemas reject unknown keys and invalid payloads", () => {
	assert.equal(
		joinPeerRoomBodySchema.safeParse({
			consentedToShared: false,
			injected: true,
		}).success,
		false,
	);
	assert.equal(
		createPrivateMatchBodySchema.safeParse({
			topicSkillNodeId: "11111111-1111-4111-8111-111111111111",
			difficulty: "intermediate",
			format: "role_swap",
			preferredStartAt: "2026-12-28T14:00:00Z",
			extra: 1,
		}).success,
		false,
	);
	assert.equal(
		submitMentorScorecardBodySchema.safeParse({
			criteriaScores: [],
			strength: "ok",
			improvementPoint: "ok",
			assessmentNote: "ok",
		}).success,
		false,
	);
});

test("Task 2.8 HTTP (DB): role isolation blocks learner from mentor/admin routes and mentor from peer/admin routes", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip(
			"Local PostgreSQL is not running; skipping DB-backed JWT auth test.",
		);
		return;
	}
	const learnerToken = createAccessToken({
		userId: "11111111-1111-4111-8111-111111111111",
		role: "learner",
	});
	const mentorToken = createAccessToken({
		userId: "22222222-2222-4222-8222-222222222222",
		role: "mentor",
	});

	const learnerToMentor = await fetch(
		`${baseUrl}/api/v1/interviews/mentor/slots`,
		{
			headers: { Authorization: `Bearer ${learnerToken}` },
		},
	);
	assert.equal(learnerToMentor.status, 403);

	const learnerToAdmin = await fetch(
		`${baseUrl}/api/v1/interviews/admin/rooms`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		},
	);
	assert.equal(learnerToAdmin.status, 403);

	const mentorToPeer = await fetch(
		`${baseUrl}/api/v1/interviews/peer/enrollments/11111111-1111-4111-8111-111111111111/rooms`,
		{
			headers: { Authorization: `Bearer ${mentorToken}` },
		},
	);
	assert.equal(mentorToPeer.status, 403);
});

test("Task 2.8 HTTP (DB): strict Zod rejects unknown fields and consentedToShared=false with 422", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip(
			"Local PostgreSQL is not running; skipping DB-backed JWT auth test.",
		);
		return;
	}
	const learnerToken = createAccessToken({
		userId: "11111111-1111-4111-8111-111111111111",
		role: "learner",
	});

	const res = await fetch(
		`${baseUrl}/api/v1/interviews/peer/enrollments/11111111-1111-4111-8111-111111111111/rooms/33333333-3333-4333-8333-333333333333/join`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ consentedToShared: false, injected: true }),
		},
	);
	assert.equal(res.status, 422);
});

test("Task 2.8 HTTP: LiveKit webhook rejects missing or tampered signatures with 401", async () => {
	const body = JSON.stringify({
		event: "participant_left",
		room: { name: "pv-room-1" },
		participant: { identity: "u-1" },
	});

	const missing = await fetch(`${baseUrl}/api/v1/interviews/webhooks/livekit`, {
		method: "POST",
		headers: { "Content-Type": "application/webhook+json" },
		body,
	});
	assert.equal(missing.status, 401);

	const tampered = await fetch(
		`${baseUrl}/api/v1/interviews/webhooks/livekit`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/webhook+json",
				Authorization: "deadbeef",
			},
			body,
		},
	);
	assert.equal(tampered.status, 401);
});
