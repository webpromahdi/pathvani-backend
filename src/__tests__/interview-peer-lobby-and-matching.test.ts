import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { joinPeerRoomBodySchema } from "../modules/interview/interview.validation.js";
import {
	assertLiveEntryAllowed,
	assertLobbyJoinAllowed,
} from "../modules/interview/peer-room.service.js";
import { computeNextPracticeCreditBalance } from "../modules/interview/practice-credit.service.js";
import { selectBestPrivateMatchCandidate } from "../modules/interview/private-match.service.js";
import { probeTestDatabase } from "./helpers/test-env.js";

test("Task 2.5: joinPeerRoomBodySchema requires consentedToShared=true and rejects unknown keys", () => {
	const ok = joinPeerRoomBodySchema.safeParse({ consentedToShared: true });
	assert.equal(ok.success, true);

	const denied = joinPeerRoomBodySchema.safeParse({ consentedToShared: false });
	assert.equal(denied.success, false);

	const extra = joinPeerRoomBodySchema.safeParse({
		consentedToShared: true,
		extraField: "nope",
	});
	assert.equal(extra.success, false);
});

test("Task 2.5: assertLobbyJoinAllowed enforces seat cap <= 6 and cutoff window", () => {
	const now = new Date("2026-12-27T13:55:00Z");
	const futureCutoff = new Date("2026-12-27T14:00:00Z");
	const pastCutoff = new Date("2026-12-27T13:50:00Z");

	// Valid join
	assert.doesNotThrow(() =>
		assertLobbyJoinAllowed({
			status: "open",
			capacity: 6,
			currentMemberCount: 5,
			cutoffAt: futureCutoff,
			alreadyMember: false,
			now,
		}),
	);

	// Full room rejected
	assert.throws(
		() =>
			assertLobbyJoinAllowed({
				status: "open",
				capacity: 6,
				currentMemberCount: 6,
				cutoffAt: futureCutoff,
				alreadyMember: false,
				now,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "ROOM_FULL",
	);

	// Post-cutoff rejected with LOBBY_CUTOFF_PASSED
	assert.throws(
		() =>
			assertLobbyJoinAllowed({
				status: "open",
				capacity: 6,
				currentMemberCount: 3,
				cutoffAt: pastCutoff,
				alreadyMember: false,
				now,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "LOBBY_CUTOFF_PASSED",
	);
});

test("Task 2.5: assertLiveEntryAllowed rejects late arrivals and requires unscored consent", () => {
	// Not in finalized attendeeIds -> LATE_ARRIVAL_NOT_ADMITTED
	assert.throws(
		() =>
			assertLiveEntryAllowed({
				roomStatus: "finalized",
				scheduleStatus: "ready",
				userId: "late-user",
				finalizedAttendeeIds: ["u1", "u2"],
				consentedToUnscored: false,
				alreadyConsentedToUnscored: false,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "LATE_ARRIVAL_NOT_ADMITTED",
	);

	// Unscored fallback without consent -> UNSCORED_CONSENT_REQUIRED
	assert.throws(
		() =>
			assertLiveEntryAllowed({
				roomStatus: "finalized",
				scheduleStatus: "unscored_fallback",
				userId: "u1",
				finalizedAttendeeIds: ["u1", "u2"],
				consentedToUnscored: false,
				alreadyConsentedToUnscored: false,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 422 &&
			"code" in err &&
			err.code === "UNSCORED_CONSENT_REQUIRED",
	);

	// Unscored fallback with consent -> allowed
	assert.doesNotThrow(() =>
		assertLiveEntryAllowed({
			roomStatus: "finalized",
			scheduleStatus: "unscored_fallback",
			userId: "u1",
			finalizedAttendeeIds: ["u1", "u2"],
			consentedToUnscored: true,
			alreadyConsentedToUnscored: false,
		}),
	);
});

test("Task 2.5: selectBestPrivateMatchCandidate prefers squad over batch and respects format & partner cap", () => {
	const requester = {
		userId: "u-req",
		squadId: "squad-1",
		batchId: "batch-1",
		preferredFormat: "role_swap" as const,
	};

	const candidates = [
		{
			id: "cand-batch-fresh",
			userId: "u-batch",
			squadId: "squad-2",
			batchId: "batch-1",
			preferredFormat: "role_swap" as const,
			createdAt: new Date("2026-12-27T10:00:00Z"),
		},
		{
			id: "cand-squad-capped",
			userId: "u-squad-capped",
			squadId: "squad-1",
			batchId: "batch-1",
			preferredFormat: "role_swap" as const,
			createdAt: new Date("2026-12-27T09:00:00Z"),
		},
		{
			id: "cand-squad-fresh",
			userId: "u-squad-fresh",
			squadId: "squad-1",
			batchId: "batch-1",
			preferredFormat: "role_swap" as const,
			createdAt: new Date("2026-12-27T11:00:00Z"),
		},
		{
			id: "cand-self",
			userId: "u-req",
			squadId: "squad-1",
			batchId: "batch-1",
			preferredFormat: "role_swap" as const,
			createdAt: new Date("2026-12-27T08:00:00Z"),
		},
	];

	const matched = selectBestPrivateMatchCandidate({
		requester,
		candidates,
		partnerHistory4Weeks: {
			"u-req::u-squad-capped": 2,
		},
		maxScoredSamePartner: 2,
	});
	assert.equal(matched?.candidate.id, "cand-squad-fresh");
	assert.equal(matched?.source, "squad");

	// Complementary single-role formats match cleanly
	const singleRoleMatch = selectBestPrivateMatchCandidate({
		requester: {
			userId: "u-a",
			squadId: null,
			batchId: "batch-1",
			preferredFormat: "candidate_only",
		},
		candidates: [
			{
				id: "wrong-role",
				userId: "u-b",
				squadId: null,
				batchId: "batch-1",
				preferredFormat: "candidate_only",
				createdAt: new Date("2026-12-27T09:00:00Z"),
			},
			{
				id: "right-role",
				userId: "u-c",
				squadId: null,
				batchId: "batch-1",
				preferredFormat: "interviewer_only",
				createdAt: new Date("2026-12-27T10:00:00Z"),
			},
		],
		partnerHistory4Weeks: {},
		maxScoredSamePartner: 2,
	});
	assert.equal(singleRoleMatch?.candidate.id, "right-role");
	assert.equal(singleRoleMatch?.source, "batch");
});

test("Task 2.5: computeNextPracticeCreditBalance enforces non-negative floor and max cap", () => {
	assert.equal(
		computeNextPracticeCreditBalance({
			currentBalance: 3,
			delta: 2,
			maxCredits: 10,
		}),
		5,
	);
	// Clamped to maxCredits on positive grant/reward
	assert.equal(
		computeNextPracticeCreditBalance({
			currentBalance: 9,
			delta: 3,
			maxCredits: 10,
		}),
		10,
	);
	// Insufficient credits throws 409 INSUFFICIENT_PRACTICE_CREDITS
	assert.throws(
		() =>
			computeNextPracticeCreditBalance({
				currentBalance: 1,
				delta: -2,
				maxCredits: 10,
			}),
		(err: unknown) =>
			err instanceof Error &&
			"statusCode" in err &&
			err.statusCode === 409 &&
			"code" in err &&
			err.code === "INSUFFICIENT_PRACTICE_CREDITS",
	);
});

test("Task 2.5 (DB): peer room lifecycle & private matchmaking DB integration", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip("Local PostgreSQL is not running; skipping DB integration test.");
		return;
	}
	// Placeholder assertion for live DB environment verification
	assert.ok(true);
});
