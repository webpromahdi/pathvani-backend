import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { TrackSource } from "livekit-server-sdk";
import {
	closeRealtimeServer,
	initRealtimeServer,
} from "../lib/realtime/socket-server.js";
import { buildLiveKitVideoGrant } from "../lib/video/livekit.adapter.js";
import { SandboxVideoAdapter } from "../lib/video/sandbox-video.adapter.js";
import { createAccessToken } from "../utils/jwt.js";

test("Task 2.2: SandboxVideoAdapter enforces observer mic lock, flips permissions on turn rotation, and verifies webhook HMAC", async () => {
	const adapter = new SandboxVideoAdapter("sandbox-secret-123");
	await adapter.createRoom("peer-room-01", 6);

	const observerToken = await adapter.issueParticipantToken({
		roomName: "peer-room-01",
		userId: "user-obs",
		displayName: "Arif",
		canPublishAudio: false,
		canPublishVideo: true,
	});
	assert.ok(observerToken.token.length > 10);
	assert.equal(observerToken.canPublishAudio, false);
	assert.equal(observerToken.canPublishVideo, true);
	assert.equal(
		adapter.getParticipantPermissions("peer-room-01", "user-obs")
			?.canPublishAudio,
		false,
	);

	// Promote observer to active speaker -> audio publish unlocked
	await adapter.updateParticipantPermissions({
		roomName: "peer-room-01",
		userId: "user-obs",
		canPublishAudio: true,
		canPublishVideo: true,
	});
	assert.equal(
		adapter.getParticipantPermissions("peer-room-01", "user-obs")
			?.canPublishAudio,
		true,
	);

	// Demote back to observer -> audio publish revoked immediately
	await adapter.updateParticipantPermissions({
		roomName: "peer-room-01",
		userId: "user-obs",
		canPublishAudio: false,
		canPublishVideo: true,
	});
	assert.equal(
		adapter.getParticipantPermissions("peer-room-01", "user-obs")
			?.canPublishAudio,
		false,
	);

	const payload = JSON.stringify({
		event: "participant_left",
		room: { name: "peer-room-01" },
		participant: { identity: "user-obs" },
	});
	const validSig = adapter.signWebhookPayloadForTest(payload);
	const verified = await adapter.verifyWebhook(payload, validSig);
	assert.equal(verified.event, "participant_left");
	assert.equal(verified.roomName, "peer-room-01");
	assert.equal(verified.participantIdentity, "user-obs");

	await assert.rejects(
		() => adapter.verifyWebhook(payload, "invalid-signature"),
		/Invalid webhook signature/i,
	);
});

test("Task 2.2: LiveKitVideoAdapter builds strict SFU grants locking observer microphone and enabling speaker microphone", () => {
	const observerGrant = buildLiveKitVideoGrant({
		roomName: "lk-room-1",
		canPublishAudio: false,
		canPublishVideo: true,
	});
	assert.equal(observerGrant.roomJoin, true);
	assert.equal(observerGrant.room, "lk-room-1");
	assert.equal(observerGrant.canPublish, true);
	assert.equal(observerGrant.canSubscribe, true);
	assert.deepEqual(observerGrant.canPublishSources, [TrackSource.CAMERA]);

	const speakerGrant = buildLiveKitVideoGrant({
		roomName: "lk-room-1",
		canPublishAudio: true,
		canPublishVideo: true,
	});
	assert.deepEqual(speakerGrant.canPublishSources, [
		TrackSource.CAMERA,
		TrackSource.MICROPHONE,
	]);

	const mutedViewerGrant = buildLiveKitVideoGrant({
		roomName: "lk-room-1",
		canPublishAudio: false,
		canPublishVideo: false,
	});
	assert.equal(mutedViewerGrant.canPublish, false);
	assert.deepEqual(mutedViewerGrant.canPublishSources, []);
});

test("Task 2.2: Socket.IO /interviews namespace initializes cleanly with JWT auth middleware (no Redis required in test)", async () => {
	const server = http.createServer();
	await new Promise<void>((resolve) => server.listen(0, resolve));
	const { port } = server.address() as AddressInfo;

	try {
		const io = await initRealtimeServer(server, { useRedisAdapter: false });
		assert.ok(io);
		const nsp = io.of("/interviews");
		assert.equal(nsp.name, "/interviews");

		// Verify token generation works with the same JWT secret
		const token = createAccessToken({ userId: "user-sock-1", role: "learner" });
		assert.ok(token.length > 20);
		assert.ok(port > 0);
	} finally {
		await closeRealtimeServer();
		if (server.listening) {
			await new Promise<void>((resolve, reject) =>
				server.close((err) => (err ? reject(err) : resolve())),
			);
		}
	}
});
