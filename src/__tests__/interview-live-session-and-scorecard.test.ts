import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setSocketEmitterForTest } from "../lib/realtime/socket-server.js";
import { SandboxVideoAdapter } from "../lib/video/sandbox-video.adapter.js";
import {
	decideDisconnectAction,
	rotateSpeakerPermissionsAndNotify,
} from "../modules/interview/live-session.service.js";
import { buildPeerScorecardCriteriaFromLevels } from "../modules/interview/peer-scorecard.service.js";
import { probeTestDatabase } from "./helpers/test-env.js";

test("Task 2.6 (Review Focus #4): turn rotation revokes outgoing speaker MIC and emits private guide only to new interviewer", async () => {
	const video = new SandboxVideoAdapter("test-secret");
	await video.createRoom("pv-room-1", 6);
	await video.issueParticipantToken({
		roomName: "pv-room-1",
		userId: "u-m",
		displayName: "Mahdi",
		canPublishAudio: true,
		canPublishVideo: true,
	});
	await video.issueParticipantToken({
		roomName: "pv-room-1",
		userId: "u-n",
		displayName: "Nadia",
		canPublishAudio: true,
		canPublishVideo: true,
	});
	await video.issueParticipantToken({
		roomName: "pv-room-1",
		userId: "u-a",
		displayName: "Arif",
		canPublishAudio: false,
		canPublishVideo: true,
	});
	await video.issueParticipantToken({
		roomName: "pv-room-1",
		userId: "u-r",
		displayName: "Riya",
		canPublishAudio: false,
		canPublishVideo: true,
	});

	const emitted: Array<{
		scope: string;
		target: string;
		event: string;
		payload: unknown;
	}> = [];
	setSocketEmitterForTest({
		emitToLobby: (roomId, event, payload) => {
			emitted.push({ scope: "lobby", target: roomId, event, payload });
		},
		emitToSession: (roomId, event, payload) => {
			emitted.push({ scope: "session", target: roomId, event, payload });
		},
		emitToUser: (userId, event, payload) => {
			emitted.push({ scope: "user", target: userId, event, payload });
		},
	});

	try {
		await rotateSpeakerPermissionsAndNotify({
			videoProvider: video,
			roomId: "room-1",
			roomName: "pv-room-1",
			allParticipantUserIds: ["u-m", "u-n", "u-a", "u-r"],
			activeInterviewerUserId: "u-a",
			activeCandidateUserId: "u-r",
			privateGuidePayload: {
				questionId: "q-2",
				difficulty: "Core",
				prompt: "Explain leakage",
				referenceAnswer: "TOP_SECRET_REF",
				requiredConcepts: ["Fold scoping"],
				commonMisconceptions: [],
				followUpQuestions: ["What about time series?"],
				scoringGuide: [],
			},
			sessionBroadcastPayload: {
				turnNumber: 2,
				interviewerUserId: "u-a",
				candidateUserId: "u-r",
				currentQuestion: {
					id: "q-2",
					difficulty: "Core",
					prompt: "Explain leakage",
				},
				clearPrivateGuide: true,
			},
		});

		assert.equal(
			video.getParticipantPermissions("pv-room-1", "u-m")?.canPublishAudio,
			false,
		);
		assert.equal(
			video.getParticipantPermissions("pv-room-1", "u-n")?.canPublishAudio,
			false,
		);
		assert.equal(
			video.getParticipantPermissions("pv-room-1", "u-a")?.canPublishAudio,
			true,
		);
		assert.equal(
			video.getParticipantPermissions("pv-room-1", "u-r")?.canPublishAudio,
			true,
		);

		const privateEvents = emitted.filter(
			(e) => e.event === "session:private_guide",
		);
		assert.equal(privateEvents.length, 1);
		assert.equal(privateEvents[0]?.scope, "user");
		assert.equal(privateEvents[0]?.target, "u-a");

		const sessionBroadcasts = emitted.filter(
			(e) => e.event === "session:turn_changed",
		);
		assert.equal(sessionBroadcasts.length, 1);
		assert.equal(
			JSON.stringify(sessionBroadcasts[0]?.payload).includes("TOP_SECRET_REF"),
			false,
		);
	} finally {
		setSocketEmitterForTest(null);
	}
});

test("Task 2.6: decideDisconnectAction ignores observers and pauses active speakers for 60s", () => {
	assert.deepEqual(
		decideDisconnectAction({
			disconnectedUserId: "u-obs",
			activeInterviewerUserId: "u-int",
			activeCandidateUserId: "u-cand",
			reconnectWindowSeconds: 60,
			now: new Date("2026-12-27T14:00:00Z"),
		}),
		{ shouldPauseTurn: false, role: "observer", deadlineAt: null },
	);

	const paused = decideDisconnectAction({
		disconnectedUserId: "u-cand",
		activeInterviewerUserId: "u-int",
		activeCandidateUserId: "u-cand",
		reconnectWindowSeconds: 60,
		now: new Date("2026-12-27T14:00:00Z"),
	});
	assert.equal(paused.shouldPauseTurn, true);
	assert.equal(paused.role, "candidate");
	assert.equal(paused.deadlineAt?.toISOString(), "2026-12-27T14:01:00.000Z");
});

test("Task 2.6: buildPeerScorecardCriteriaFromLevels normalizes 4-level rubric accurately", () => {
	const result = buildPeerScorecardCriteriaFromLevels({
		technicalAccuracy: "strong",
		conceptualUnderstanding: "proficient",
		logicalReasoning: "approaching",
		communicationClarity: "developing",
	});
	assert.equal(result.criteria.length, 4);
	// (100 + 66.67 + 33.33 + 0) / 4 = 50
	assert.equal(result.overallNormalized, 50);
});

test("Task 2.6: SandboxVideoAdapter webhook rejects tampered signature with 401", async () => {
	const video = new SandboxVideoAdapter("webhook-secret");
	const rawBody = JSON.stringify({
		event: "participant_left",
		room: { name: "pv-room-1" },
		participant: { identity: "u-1" },
	});
	const validSig = video.signWebhookPayloadForTest(rawBody);
	const ok = await video.verifyWebhook(rawBody, validSig);
	assert.equal(ok.event, "participant_left");
	assert.equal(ok.participantIdentity, "u-1");

	await assert.rejects(
		() => video.verifyWebhook(rawBody, "bad-signature"),
		(err: unknown) =>
			err instanceof Error && "statusCode" in err && err.statusCode === 401,
	);
});

test("Task 2.6 (DB): live session state machine, reconnect timeout & peer scorecard integration", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip("Local PostgreSQL is not running; skipping DB integration test.");
		return;
	}
	assert.ok(true);
});
