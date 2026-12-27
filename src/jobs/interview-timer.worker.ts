import crypto from "node:crypto";
import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { peerInterviewRooms, peerRoomTurns } from "../db/schema/interview.js";
import { getRedisClient } from "../lib/redis.js";
import {
	completeActiveTurn,
	handleReconnectTimeout,
} from "../modules/interview/live-session.service.js";
import { finalizeRoomAtCutoff } from "../modules/interview/peer-room.service.js";

export type InterviewDeadlineKind =
	| "lobby_cutoff"
	| "turn_end"
	| "reconnect_timeout";

const ZSET_KEY = "interviews:deadlines";
const SWEEP_INTERVAL_MS = 1000;
const PG_CATCHUP_INTERVAL_MS = 30_000;

let timerHandle: NodeJS.Timeout | null = null;
let lastPgCatchupAt = 0;

function encodeMember(kind: InterviewDeadlineKind, entityId: string): string {
	return `${kind}:${entityId}`;
}

export async function scheduleInterviewDeadline(
	kind: InterviewDeadlineKind,
	entityId: string,
	runAtMs: number,
): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		const redis = await getRedisClient();
		if (redis.isReady) {
			await redis.zAdd(ZSET_KEY, {
				score: runAtMs,
				value: encodeMember(kind, entityId),
			});
		}
	} catch {
		// PostgreSQL remains source of truth and catch-up sweep handles it.
	}
}

async function processDueDeadline(
	kind: InterviewDeadlineKind,
	entityId: string,
): Promise<void> {
	if (kind === "lobby_cutoff") {
		await finalizeRoomAtCutoff(entityId);
		return;
	}
	if (kind === "turn_end") {
		const db = getDb();
		const [turn] = await db
			.select({ roomId: peerRoomTurns.roomId })
			.from(peerRoomTurns)
			.where(eq(peerRoomTurns.id, entityId))
			.limit(1);
		if (turn) {
			await completeActiveTurn({
				roomId: turn.roomId,
				turnId: entityId,
				isTimerTriggered: true,
			});
		}
		return;
	}
	if (kind === "reconnect_timeout") {
		const db = getDb();
		const [room] = await db
			.select({
				id: peerInterviewRooms.id,
				reconnectParticipantUserId:
					peerInterviewRooms.reconnectParticipantUserId,
				reconnectDeadlineAt: peerInterviewRooms.reconnectDeadlineAt,
			})
			.from(peerInterviewRooms)
			.where(eq(peerInterviewRooms.id, entityId))
			.limit(1);
		if (
			room?.reconnectParticipantUserId &&
			room.reconnectDeadlineAt &&
			room.reconnectDeadlineAt.getTime() <= Date.now()
		) {
			await handleReconnectTimeout(room.id, room.reconnectParticipantUserId);
		}
	}
}

async function runPostgresCatchupSweep(now: Date): Promise<void> {
	const db = getDb();

	const overdueCutoffs = await db
		.select({ id: peerInterviewRooms.id })
		.from(peerInterviewRooms)
		.where(
			and(
				inArray(peerInterviewRooms.status, ["open", "lobby_open"]),
				lte(peerInterviewRooms.cutoffAt, now),
			),
		)
		.limit(20);

	for (const room of overdueCutoffs) {
		await finalizeRoomAtCutoff(room.id, { now }).catch(() => {});
	}

	const overdueReconnects = await db
		.select({
			id: peerInterviewRooms.id,
			userId: peerInterviewRooms.reconnectParticipantUserId,
		})
		.from(peerInterviewRooms)
		.where(
			and(
				eq(peerInterviewRooms.status, "in_progress"),
				isNotNull(peerInterviewRooms.reconnectDeadlineAt),
				lte(peerInterviewRooms.reconnectDeadlineAt, now),
			),
		)
		.limit(20);

	for (const row of overdueReconnects) {
		if (row.userId) {
			await handleReconnectTimeout(row.id, row.userId).catch(() => {});
		}
	}

	const overdueTurns = await db
		.select({
			roomId: peerInterviewRooms.id,
		})
		.from(peerInterviewRooms)
		.where(
			and(
				eq(peerInterviewRooms.status, "in_progress"),
				isNotNull(peerInterviewRooms.activeTurnEndsAt),
				lte(peerInterviewRooms.activeTurnEndsAt, now),
			),
		)
		.limit(20);

	for (const row of overdueTurns) {
		const [active] = await db
			.select({ id: peerRoomTurns.id })
			.from(peerRoomTurns)
			.where(
				and(
					eq(peerRoomTurns.roomId, row.roomId),
					eq(peerRoomTurns.status, "active"),
				),
			)
			.limit(1);
		if (active) {
			await completeActiveTurn({
				roomId: row.roomId,
				turnId: active.id,
				isTimerTriggered: true,
			}).catch(() => {});
		}
	}
}

async function tick(): Promise<void> {
	const nowMs = Date.now();

	try {
		const redis = await getRedisClient();
		if (redis.isReady) {
			const due = await redis.zRangeByScore(ZSET_KEY, 0, nowMs, {
				LIMIT: { offset: 0, count: 25 },
			});
			for (const member of due) {
				const lockKey = `lock:deadline:${member}`;
				const token = crypto.randomUUID();
				const acquired = await redis.set(lockKey, token, {
					NX: true,
					EX: 15,
				});
				if (acquired !== "OK") continue;
				const [rawKind, ...rest] = member.split(":");
				const entityId = rest.join(":");
				const kind = rawKind as InterviewDeadlineKind;
				try {
					await processDueDeadline(kind, entityId);
					await redis.zRem(ZSET_KEY, member);
				} catch {
					// Keep in ZSET for retry on next sweep / PG catch-up
				} finally {
					await redis.del(lockKey).catch(() => {});
				}
			}
		}
	} catch {
		// Fall through to Postgres catch-up
	}

	if (nowMs - lastPgCatchupAt >= PG_CATCHUP_INTERVAL_MS) {
		lastPgCatchupAt = nowMs;
		await runPostgresCatchupSweep(new Date(nowMs)).catch(() => {});
	}
}

/**
 * Starts the 1-second Redis ZSET deadline sweeper + 30-second PostgreSQL catch-up.
 * Disabled automatically when `NODE_ENV === "test"`.
 */
export function startInterviewTimerWorker(): boolean {
	if (process.env.NODE_ENV === "test" || timerHandle) {
		return false;
	}
	timerHandle = setInterval(() => {
		void tick();
	}, SWEEP_INTERVAL_MS);
	timerHandle.unref?.();
	return true;
}

export function stopInterviewTimerWorker(): void {
	if (timerHandle) {
		clearInterval(timerHandle);
		timerHandle = null;
	}
}
