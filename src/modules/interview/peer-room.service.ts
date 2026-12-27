import crypto from "node:crypto";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { skillNodes } from "../../db/schema/career-track.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	type PeerInterviewRoom,
	peerInterviewRooms,
	peerMakeupOffers,
	peerRoomParticipants,
	peerRoomTurns,
} from "../../db/schema/interview.js";
import { emitToLobby } from "../../lib/realtime/socket-server.js";
import { getRedisClient } from "../../lib/redis.js";
import { getVideoProvider } from "../../lib/video/index.js";
import { AppError } from "../../utils/app-error.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import type {
	LiveKitJoinInfo,
	PeerRoomListResponse,
	RoomLobbyStateView,
} from "./interview.types.js";
import { generateTopicInterviewQuestionBank } from "./interview-ai.service.js";
import { serializeLiveSessionForViewer } from "./interview-serializer.js";
import {
	getPracticeCreditBalance,
	loadPracticeCreditsConfig,
} from "./practice-credit.service.js";
import {
	buildSharedTurnSchedule,
	DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
	loadPartnerHistory4Weeks,
} from "./turn-scheduler.service.js";

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export async function withPeerRoomLock<T>(
	roomId: string,
	fn: () => Promise<T>,
	ttlSeconds = 15,
): Promise<T> {
	const lockKey = `lock:peer-room:${roomId}`;
	const token = crypto.randomUUID();
	let redis: Awaited<ReturnType<typeof getRedisClient>> | null = null;
	let acquired = false;

	if (process.env.NODE_ENV !== "test") {
		try {
			redis = await getRedisClient();
			const ok = await redis.set(lockKey, token, {
				NX: true,
				EX: ttlSeconds,
			});
			acquired = ok === "OK";
		} catch {
			// Fall back to PostgreSQL FOR UPDATE row locking if Redis is momentarily unavailable.
			redis = null;
		}
	}

	try {
		return await fn();
	} finally {
		if (redis && acquired) {
			try {
				await redis.eval(RELEASE_LOCK_LUA, {
					keys: [lockKey],
					arguments: [token],
				});
			} catch {
				// Lock expires naturally via TTL
			}
		}
	}
}

export function assertLobbyJoinAllowed(params: {
	status: PeerInterviewRoom["status"];
	capacity: number;
	currentMemberCount: number;
	cutoffAt: Date;
	alreadyMember: boolean;
	now?: Date;
}): void {
	const {
		status,
		capacity,
		currentMemberCount,
		cutoffAt,
		alreadyMember,
		now = new Date(),
	} = params;

	if (alreadyMember) {
		return;
	}
	if (status !== "open" && status !== "lobby_open" && status !== "finalized") {
		throw new AppError(
			409,
			"ROOM_NOT_JOINABLE",
			"This interview room is no longer accepting new members.",
		);
	}
	if (now.getTime() >= cutoffAt.getTime() || status === "finalized") {
		throw new AppError(
			409,
			"LOBBY_CUTOFF_PASSED",
			"Lobby cutoff has passed. Join another open room or request a private 1-on-1 practice session.",
		);
	}
	if (currentMemberCount >= capacity) {
		throw new AppError(409, "ROOM_FULL", "This interview room is full.");
	}
}

export function assertLiveEntryAllowed(params: {
	roomStatus: PeerInterviewRoom["status"];
	scheduleStatus: PeerInterviewRoom["scheduleStatus"];
	userId: string;
	finalizedAttendeeIds: readonly string[];
	consentedToUnscored: boolean;
	alreadyConsentedToUnscored: boolean;
}): void {
	const {
		roomStatus,
		scheduleStatus,
		userId,
		finalizedAttendeeIds,
		consentedToUnscored,
		alreadyConsentedToUnscored,
	} = params;

	if (
		roomStatus !== "finalized" &&
		roomStatus !== "in_progress" &&
		roomStatus !== "open" &&
		roomStatus !== "lobby_open"
	) {
		throw new AppError(
			409,
			"ROOM_NOT_ACTIVE",
			"This interview room is no longer active.",
		);
	}
	if (!finalizedAttendeeIds.includes(userId)) {
		throw new AppError(
			409,
			"LATE_ARRIVAL_NOT_ADMITTED",
			"You were not finalized in the lobby before cutoff and cannot enter as an unexpected observer.",
		);
	}
	if (
		scheduleStatus === "unscored_fallback" &&
		!consentedToUnscored &&
		!alreadyConsentedToUnscored
	) {
		throw new AppError(
			422,
			"UNSCORED_CONSENT_REQUIRED",
			"Every pairing exceeds the 2-in-4-weeks scored cap. Confirm consent to continue as unscored practice.",
		);
	}
}

function getPeerConfigTiming() {
	try {
		const env = getEnvConfig();
		return {
			turnDurationSeconds: env.PEER_SHARED_TURN_DURATION_SECONDS,
			reconnectWindowSeconds: env.INTERVIEW_RECONNECT_WINDOW_SECONDS,
		};
	} catch {
		return { turnDurationSeconds: 300, reconnectWindowSeconds: 60 };
	}
}

async function loadRoomTopicNames(
	topicIds: readonly string[],
	dbOrTx: DbOrTx = getDb(),
): Promise<Map<string, string>> {
	const unique = Array.from(new Set(topicIds));
	if (unique.length === 0) return new Map();
	const rows = await dbOrTx
		.select({ id: skillNodes.id, name: skillNodes.name })
		.from(skillNodes)
		.where(inArray(skillNodes.id, unique));
	return new Map(rows.map((r) => [r.id, r.name]));
}

export async function listScheduledRoomsForEnrollment(
	enrollmentId: string,
	userId: string,
): Promise<PeerRoomListResponse> {
	const db = getDb();
	const [enrollment] = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, enrollmentId))
		.limit(1);

	if (!enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const rooms = await db
		.select()
		.from(peerInterviewRooms)
		.where(
			and(
				eq(peerInterviewRooms.careerTrackId, enrollment.careerTrackId),
				eq(peerInterviewRooms.mode, "peer_shared"),
				enrollment.batchId
					? or(
							eq(peerInterviewRooms.batchId, enrollment.batchId),
							eq(peerInterviewRooms.status, "open"),
						)
					: undefined,
				inArray(peerInterviewRooms.status, [
					"open",
					"lobby_open",
					"finalized",
					"in_progress",
				]),
			),
		)
		.orderBy(asc(peerInterviewRooms.scheduledStartAt));

	const roomIds = rooms.map((r) => r.id);
	const participants =
		roomIds.length > 0
			? await db
					.select()
					.from(peerRoomParticipants)
					.where(inArray(peerRoomParticipants.roomId, roomIds))
			: [];

	const topicNames = await loadRoomTopicNames(
		rooms.map((r) => r.topicSkillNodeId),
		db,
	);

	const byRoom = new Map<string, typeof participants>();
	for (const p of participants) {
		const bucket = byRoom.get(p.roomId) ?? [];
		bucket.push(p);
		byRoom.set(p.roomId, bucket);
	}

	let activeSessionRoomId: string | null = null;
	const summaryViews = rooms.map((room) => {
		const members = byRoom.get(room.id) ?? [];
		const myMember = members.find((m) => m.userId === userId) ?? null;
		if (
			myMember &&
			(room.status === "in_progress" || room.status === "finalized")
		) {
			activeSessionRoomId = room.id;
		}
		return {
			id: room.id,
			mode: room.mode,
			roomLabel: room.roomLabel,
			topicSkillNodeId: room.topicSkillNodeId,
			topicName: topicNames.get(room.topicSkillNodeId) ?? "Core Topic",
			difficulty: room.difficulty,
			capacity: room.capacity,
			memberCount: members.length,
			readyCount: members.filter((m) => m.lobbyStatus === "ready").length,
			status: room.status,
			scheduleStatus: room.scheduleStatus,
			scheduledStartAt: room.scheduledStartAt.toISOString(),
			cutoffAt: room.cutoffAt.toISOString(),
			isJoinedByMe: myMember !== null,
			myLobbyStatus: myMember?.lobbyStatus ?? null,
			isFull: members.length >= room.capacity,
		};
	});

	const [practiceCreditBalance, makeupOffers] = await Promise.all([
		getPracticeCreditBalance(enrollmentId, db),
		db
			.select()
			.from(peerMakeupOffers)
			.where(
				and(
					eq(peerMakeupOffers.enrollmentId, enrollmentId),
					eq(peerMakeupOffers.status, "available"),
				),
			),
	]);

	return {
		rooms: summaryViews,
		activeSessionRoomId,
		practiceCreditBalance,
		makeupOffers,
	};
}

export async function getRoomLobbyState(
	roomId: string,
	userId: string,
	dbOrTx: DbOrTx = getDb(),
): Promise<RoomLobbyStateView> {
	const [room] = await dbOrTx
		.select()
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);

	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
	}

	const [participants, turns, topicMap] = await Promise.all([
		dbOrTx
			.select({
				participant: peerRoomParticipants,
				fullName: users.fullName,
			})
			.from(peerRoomParticipants)
			.innerJoin(users, eq(users.id, peerRoomParticipants.userId))
			.where(eq(peerRoomParticipants.roomId, roomId))
			.orderBy(asc(peerRoomParticipants.seatNumber)),
		dbOrTx
			.select()
			.from(peerRoomTurns)
			.where(eq(peerRoomTurns.roomId, roomId))
			.orderBy(asc(peerRoomTurns.turnNumber)),
		loadRoomTopicNames([room.topicSkillNodeId], dbOrTx),
	]);

	const now = new Date();
	const isFinalized =
		room.status === "finalized" ||
		room.status === "in_progress" ||
		room.status === "completed" ||
		room.status === "insufficient_participants" ||
		room.status === "closed_unused" ||
		room.status === "ended_below_two";

	const activeTurns = turns.filter((t) => t.status !== "cancelled_departure");
	let schedulePreview = activeTurns.map((t) => ({
		id: t.id,
		turnNumber: t.turnNumber,
		interviewerUserId: t.interviewerUserId,
		candidateUserId: t.candidateUserId,
		status: t.status,
		isScored: t.isScored,
		isFinalTurn: t.isFinalTurn,
	}));

	let speakingMinutes =
		activeTurns.length * Math.round(room.turnDurationSeconds / 60);
	let effectiveScheduleStatus = room.scheduleStatus;

	if (!isFinalized && activeTurns.length === 0) {
		const readyIds = participants
			.filter((p) => p.participant.lobbyStatus === "ready")
			.map((p) => p.participant.userId);
		const plan = buildSharedTurnSchedule({
			readyParticipantIds: readyIds,
			questionIds: room.questionBank?.questions.map((q) => q.id) ?? [],
			turnDurationMinutes: Math.round(room.turnDurationSeconds / 60),
		});
		schedulePreview = plan.turns.map((t) => ({
			id: t.id,
			turnNumber: t.turnNumber,
			interviewerUserId: t.interviewerUserId,
			candidateUserId: t.candidateUserId,
			status: t.status,
			isScored: t.isScored,
			isFinalTurn: t.isFinalTurn,
		}));
		speakingMinutes = plan.speakingMinutes;
		effectiveScheduleStatus = plan.status;
	}

	const myParticipant = participants.find(
		(p) => p.participant.userId === userId,
	)?.participant;

	return {
		roomId: room.id,
		mode: room.mode,
		roomLabel: room.roomLabel,
		topicSkillNodeId: room.topicSkillNodeId,
		topicName: topicMap.get(room.topicSkillNodeId) ?? "Core Topic",
		difficulty: room.difficulty,
		capacity: room.capacity,
		status: room.status,
		scheduleStatus: effectiveScheduleStatus,
		scheduleRevision: room.scheduleRevision,
		isScored: room.isScored,
		announcement: room.announcement,
		scheduledStartAt: room.scheduledStartAt.toISOString(),
		cutoffAt: room.cutoffAt.toISOString(),
		remainingSeconds: Math.max(
			0,
			Math.round((room.cutoffAt.getTime() - now.getTime()) / 1000),
		),
		isFinalized,
		speakingMinutes,
		turnDurationSeconds: room.turnDurationSeconds,
		readyCount: participants.filter(
			(p) => p.participant.lobbyStatus === "ready",
		).length,
		members: participants.map((p) => ({
			userId: p.participant.userId,
			fullName: p.fullName,
			seatNumber: p.participant.seatNumber,
			lobbyStatus: p.participant.lobbyStatus,
			consentedToShared: p.participant.consentedToShared,
			consentedToUnscored: p.participant.consentedToUnscored,
		})),
		schedule: schedulePreview,
		myTurns: schedulePreview.filter(
			(t) => t.interviewerUserId === userId || t.candidateUserId === userId,
		),
		myLobbyStatus: myParticipant?.lobbyStatus ?? null,
		myConsentedToUnscored: myParticipant?.consentedToUnscored ?? false,
	};
}

export async function joinScheduledRoom(input: {
	enrollmentId: string;
	roomId: string;
	userId: string;
	consentedToShared: boolean;
}): Promise<RoomLobbyStateView> {
	if (!input.consentedToShared) {
		throw new AppError(
			422,
			"SHARED_CONSENT_REQUIRED",
			"Explicit consent to shared observation is required before taking a seat.",
		);
	}

	const db = getDb();
	await db.transaction(async (tx) => {
		const [room] = await tx
			.select()
			.from(peerInterviewRooms)
			.where(eq(peerInterviewRooms.id, input.roomId))
			.for("update");

		if (!room) {
			throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
		}

		const members = await tx
			.select()
			.from(peerRoomParticipants)
			.where(eq(peerRoomParticipants.roomId, input.roomId));

		const existing = members.find((m) => m.userId === input.userId);
		assertLobbyJoinAllowed({
			status: room.status,
			capacity: room.capacity,
			currentMemberCount: members.length,
			cutoffAt: room.cutoffAt,
			alreadyMember: Boolean(existing),
		});

		if (!existing) {
			const takenSeats = new Set(members.map((m) => m.seatNumber));
			let seatNumber = 1;
			while (takenSeats.has(seatNumber) && seatNumber <= room.capacity) {
				seatNumber += 1;
			}
			await tx.insert(peerRoomParticipants).values({
				roomId: input.roomId,
				userId: input.userId,
				enrollmentId: input.enrollmentId,
				seatNumber,
				consentedToShared: true,
				consentedAt: new Date(),
				lobbyStatus: "waiting",
				liveStatus: "not_joined",
			});

			if (room.status === "open") {
				await tx
					.update(peerInterviewRooms)
					.set({ status: "lobby_open" })
					.where(eq(peerInterviewRooms.id, input.roomId));
			}
		}
	});

	const lobby = await getRoomLobbyState(input.roomId, input.userId, db);
	emitToLobby(input.roomId, "lobby:updated", lobby);
	return lobby;
}

export async function leaveScheduledRoom(input: {
	roomId: string;
	userId: string;
}): Promise<{ removed: boolean }> {
	const db = getDb();
	await db.transaction(async (tx) => {
		const [room] = await tx
			.select()
			.from(peerInterviewRooms)
			.where(eq(peerInterviewRooms.id, input.roomId))
			.for("update");

		if (!room) {
			throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
		}
		if (Date.now() >= room.cutoffAt.getTime()) {
			throw new AppError(
				409,
				"LOBBY_CUTOFF_PASSED",
				"Cannot leave lobby after cutoff; use live session leave instead.",
			);
		}
		await tx
			.delete(peerRoomParticipants)
			.where(
				and(
					eq(peerRoomParticipants.roomId, input.roomId),
					eq(peerRoomParticipants.userId, input.userId),
				),
			);
	});

	emitToLobby(input.roomId, "lobby:updated", { roomId: input.roomId });
	return { removed: true };
}

export async function updateLobbyReadiness(input: {
	roomId: string;
	userId: string;
	status: "ready" | "waiting";
}): Promise<RoomLobbyStateView> {
	const db = getDb();
	await db.transaction(async (tx) => {
		const [room] = await tx
			.select()
			.from(peerInterviewRooms)
			.where(eq(peerInterviewRooms.id, input.roomId))
			.for("update");

		if (!room) {
			throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
		}
		if (
			Date.now() >= room.cutoffAt.getTime() ||
			(room.status !== "open" && room.status !== "lobby_open")
		) {
			throw new AppError(
				409,
				"LOBBY_CUTOFF_PASSED",
				"Readiness can no longer be changed after lobby cutoff.",
			);
		}

		const [updated] = await tx
			.update(peerRoomParticipants)
			.set({ lobbyStatus: input.status })
			.where(
				and(
					eq(peerRoomParticipants.roomId, input.roomId),
					eq(peerRoomParticipants.userId, input.userId),
				),
			)
			.returning();

		if (!updated) {
			throw new AppError(
				404,
				"PARTICIPANT_NOT_FOUND",
				"Join the room lobby before toggling readiness.",
			);
		}
	});

	const lobby = await getRoomLobbyState(input.roomId, input.userId, db);
	emitToLobby(input.roomId, "lobby:updated", lobby);
	return lobby;
}

export async function finalizeRoomAtCutoff(
	roomId: string,
	options?: { now?: Date },
): Promise<PeerInterviewRoom> {
	return withPeerRoomLock(roomId, async () => {
		const db = getDb();
		const now = options?.now ?? new Date();

		const finalizedRoom = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, roomId))
				.for("update");

			if (!room) {
				throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
			}
			if (room.status !== "open" && room.status !== "lobby_open") {
				return room;
			}

			const members = await tx
				.select()
				.from(peerRoomParticipants)
				.where(eq(peerRoomParticipants.roomId, roomId))
				.orderBy(asc(peerRoomParticipants.seatNumber));

			const readyMembers = members.filter((m) => m.lobbyStatus === "ready");
			const waitingMemberIds = members
				.filter((m) => m.lobbyStatus === "waiting")
				.map((m) => m.userId);

			if (waitingMemberIds.length > 0) {
				await tx
					.update(peerRoomParticipants)
					.set({ lobbyStatus: "absent" })
					.where(
						and(
							eq(peerRoomParticipants.roomId, roomId),
							inArray(peerRoomParticipants.userId, waitingMemberIds),
						),
					);
			}

			const cfg = await loadPracticeCreditsConfig(tx);
			const partnerHistory = await loadPartnerHistory4Weeks(
				readyMembers.map((m) => m.userId),
				room.careerTrackId,
				now,
				tx,
			);

			let questionBank = room.questionBank;
			if (!questionBank && readyMembers.length >= 2) {
				const actor = readyMembers[0]?.userId ?? room.createdBy;
				if (actor) {
					questionBank = await generateTopicInterviewQuestionBank({
						actorUserId: actor,
						careerTrackId: room.careerTrackId,
						topicSkillNodeId: room.topicSkillNodeId,
						difficulty: room.difficulty,
					});
				}
			}

			const plan = buildSharedTurnSchedule({
				readyParticipantIds: readyMembers.map((m) => m.userId),
				questionIds: questionBank?.questions.map((q) => q.id) ?? [],
				partnerHistory4Weeks: partnerHistory,
				maxScoredSamePartner:
					cfg.maxScoredInterviewsSamePartnerIn28Days ??
					DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
				revision: room.scheduleRevision + 1,
				turnDurationMinutes: Math.round(room.turnDurationSeconds / 60),
			});

			let nextStatus: PeerInterviewRoom["status"] = "finalized";
			if (plan.status === "closed_unused") {
				nextStatus = "closed_unused";
			} else if (plan.status === "insufficient_participants") {
				nextStatus = "insufficient_participants";
			}

			const livekitRoomName =
				nextStatus === "finalized"
					? (room.livekitRoomName ?? `pv-peer-${room.id}`)
					: room.livekitRoomName;

			if (plan.turns.length > 0) {
				const enrollmentByUser = new Map(
					readyMembers.map((m) => [m.userId, m.enrollmentId]),
				);
				await tx.insert(peerRoomTurns).values(
					plan.turns.map((turn) => ({
						id: turn.id,
						roomId,
						revision: plan.revision,
						turnNumber: turn.turnNumber,
						interviewerUserId: turn.interviewerUserId,
						candidateUserId: turn.candidateUserId,
						interviewerEnrollmentId:
							enrollmentByUser.get(turn.interviewerUserId) ?? null,
						candidateEnrollmentId:
							enrollmentByUser.get(turn.candidateUserId) ?? null,
						questionId: turn.questionId,
						questionOffset: 0,
						status: "upcoming" as const,
						isScored: turn.isScored,
						isFinalTurn: turn.isFinalTurn,
					})),
				);
			}

			const [updated] = await tx
				.update(peerInterviewRooms)
				.set({
					status: nextStatus,
					scheduleRevision: plan.revision,
					scheduleStatus: plan.status,
					isScored: plan.isScored,
					announcement: plan.announcement,
					livekitRoomName,
					questionBank,
				})
				.where(eq(peerInterviewRooms.id, roomId))
				.returning();

			if (!updated) {
				throw new AppError(
					500,
					"FINALIZE_FAILED",
					"Failed to finalize interview room.",
				);
			}
			return updated;
		});

		emitToLobby(roomId, "lobby:finalized", {
			roomId,
			status: finalizedRoom.status,
			scheduleStatus: finalizedRoom.scheduleStatus,
			scheduleRevision: finalizedRoom.scheduleRevision,
			isScored: finalizedRoom.isScored,
			announcement: finalizedRoom.announcement,
		});

		return finalizedRoom;
	});
}

export async function admitLearnerToLiveRoom(input: {
	roomId: string;
	userId: string;
	consentedToUnscored?: boolean;
}): Promise<{
	session: ReturnType<typeof serializeLiveSessionForViewer>;
	livekit: LiveKitJoinInfo;
}> {
	const db = getDb();
	const now = new Date();

	// Ensure cutoff finalization has run if cutoff already passed
	const [initialRoom] = await db
		.select()
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, input.roomId))
		.limit(1);

	if (!initialRoom) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
	}
	if (
		(initialRoom.status === "open" || initialRoom.status === "lobby_open") &&
		now.getTime() >= initialRoom.cutoffAt.getTime()
	) {
		await finalizeRoomAtCutoff(input.roomId, { now });
	}

	const result = await withPeerRoomLock(input.roomId, async () =>
		db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, input.roomId))
				.for("update");

			if (!room) {
				throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
			}

			const [participants, turns, userRow] = await Promise.all([
				tx
					.select()
					.from(peerRoomParticipants)
					.where(eq(peerRoomParticipants.roomId, input.roomId))
					.orderBy(asc(peerRoomParticipants.seatNumber)),
				tx
					.select()
					.from(peerRoomTurns)
					.where(eq(peerRoomTurns.roomId, input.roomId))
					.orderBy(asc(peerRoomTurns.turnNumber)),
				tx
					.select({ fullName: users.fullName })
					.from(users)
					.where(eq(users.id, input.userId))
					.limit(1),
			]);

			const readyAttendeeIds = participants
				.filter((p) => p.lobbyStatus === "ready")
				.map((p) => p.userId);
			const myParticipant = participants.find((p) => p.userId === input.userId);

			assertLiveEntryAllowed({
				roomStatus: room.status,
				scheduleStatus: room.scheduleStatus,
				userId: input.userId,
				finalizedAttendeeIds: readyAttendeeIds,
				consentedToUnscored: Boolean(input.consentedToUnscored),
				alreadyConsentedToUnscored: Boolean(myParticipant?.consentedToUnscored),
			});

			if (myParticipant && input.consentedToUnscored) {
				await tx
					.update(peerRoomParticipants)
					.set({ consentedToUnscored: true })
					.where(eq(peerRoomParticipants.id, myParticipant.id));
			}

			let updatedRoom = room;
			let updatedTurns = turns;
			const roomName = room.livekitRoomName ?? `pv-peer-${room.id}`;

			// Start Turn 1 and live room on first admitted participant
			if (room.status === "finalized" && turns.length > 0) {
				const firstTurn = turns.find((t) => t.status === "upcoming");
				if (firstTurn) {
					const turnEndsAt = new Date(
						now.getTime() + room.turnDurationSeconds * 1000,
					);
					await tx
						.update(peerRoomTurns)
						.set({
							status: "active",
							startedAt: now,
							remainingSeconds: room.turnDurationSeconds,
						})
						.where(eq(peerRoomTurns.id, firstTurn.id));

					const [started] = await tx
						.update(peerInterviewRooms)
						.set({
							status: "in_progress",
							startedAt: now,
							livekitRoomName: roomName,
							currentTurnIndex: firstTurn.turnNumber - 1,
							activeTurnEndsAt: turnEndsAt,
							activeTurnRemainingSeconds: room.turnDurationSeconds,
						})
						.where(eq(peerInterviewRooms.id, input.roomId))
						.returning();

					if (started) {
						updatedRoom = started;
					}
					updatedTurns = turns.map((t) =>
						t.id === firstTurn.id ? { ...t, status: "active" as const } : t,
					);
				}
			}

			await tx
				.update(peerRoomParticipants)
				.set({
					liveStatus: "connected",
					lastHeartbeatAt: now,
				})
				.where(
					and(
						eq(peerRoomParticipants.roomId, input.roomId),
						eq(peerRoomParticipants.userId, input.userId),
					),
				);

			const updatedParticipants = participants.map((p) =>
				p.userId === input.userId
					? { ...p, liveStatus: "connected" as const, lastHeartbeatAt: now }
					: p,
			);

			const session = serializeLiveSessionForViewer({
				room: updatedRoom,
				turns: updatedTurns,
				participants: updatedParticipants,
				drafts: [],
				viewerUserId: input.userId,
				now,
			});

			const video = getVideoProvider();
			await video.createRoom(roomName, updatedRoom.capacity);
			const isSpeaker =
				session.viewerRole === "interviewer" ||
				session.viewerRole === "candidate";
			const tokenData = await video.issueParticipantToken({
				roomName,
				userId: input.userId,
				displayName: userRow[0]?.fullName ?? "Learner",
				canPublishAudio: isSpeaker,
				canPublishVideo: true,
			});

			return {
				session,
				livekit: {
					url: tokenData.url,
					token: tokenData.token,
					roomName,
					role: session.viewerRole,
					canPublishAudio: tokenData.canPublishAudio,
					canPublishVideo: tokenData.canPublishVideo,
				},
			};
		}),
	);

	return result;
}

export async function createScheduledRoomsAdmin(input: {
	actorUserId: string;
	careerTrackId: string;
	batchId?: string;
	squadId?: string;
	topicSkillNodeId: string;
	difficulty: "beginner" | "intermediate" | "advanced";
	rooms: Array<{
		roomLabel: string;
		scheduledStartAt: string;
		cutoffLeadMinutes: number;
		capacity: number;
	}>;
}): Promise<PeerInterviewRoom[]> {
	const db = getDb();
	const timing = getPeerConfigTiming();
	const questionBank = await generateTopicInterviewQuestionBank({
		actorUserId: input.actorUserId,
		careerTrackId: input.careerTrackId,
		topicSkillNodeId: input.topicSkillNodeId,
		difficulty: input.difficulty,
	});

	const created = await db
		.insert(peerInterviewRooms)
		.values(
			input.rooms.map((r) => {
				const start = new Date(r.scheduledStartAt);
				const cutoff = new Date(
					start.getTime() - r.cutoffLeadMinutes * 60 * 1000,
				);
				return {
					mode: "peer_shared" as const,
					careerTrackId: input.careerTrackId,
					batchId: input.batchId ?? null,
					squadId: input.squadId ?? null,
					topicSkillNodeId: input.topicSkillNodeId,
					packId: questionBank.packId,
					packVersion: questionBank.packVersion,
					roomLabel: r.roomLabel,
					capacity: r.capacity,
					difficulty: input.difficulty,
					turnDurationSeconds: timing.turnDurationSeconds,
					reconnectWindowSeconds: timing.reconnectWindowSeconds,
					scheduledStartAt: start,
					cutoffAt: cutoff,
					status: "open" as const,
					questionBank,
					createdBy: input.actorUserId,
				};
			}),
		)
		.returning();

	return created;
}
