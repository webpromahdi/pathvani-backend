import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	lte,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	interviewIssueReports,
	mentorAvailabilitySlots,
	mentorProfiles,
	mockInterviews,
	peerInterviewRooms,
	peerMakeupOffers,
	peerRoomParticipants,
	peerRoomTurns,
	scorecards,
	squads,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	subscriptionPlansPayloadSchema,
} from "../configuration/configuration.validation.js";
import { createScheduledRoomsAdmin } from "../interview/peer-room.service.js";
import { issueTechnicalFailureRedoAdmin } from "../interview/professional-interview.service.js";
import type {
	BulkSchedulePeerRoomsInput,
	CreateSquadAdminInput,
	IssueTechnicalRedoBody,
	ListAdminPeerRoomsQuery,
	ListAdminProInterviewsQuery,
	ListAdminSquadsQuery,
	MentorCapacityAnalyticsQuery,
	PeerParticipationAnalyticsQuery,
	RecordProInterviewNoShowInput,
	UpdatePeerRoomAdminInput,
	UpdateSquadAdminInput,
} from "./admin.validation.js";

function roundTwo(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * Strips candidate-private observer notes so admins inspect attendance & health
 * without violating learner note isolation (Doc §12.1).
 */
export function sanitizeParticipantForAdmin<
	T extends { privateObserverNotes?: unknown },
>(participant: T): Omit<T, "privateObserverNotes"> {
	const { privateObserverNotes: _stripped, ...safe } = participant;
	return safe;
}

/**
 * Strips learner-private speaking-delivery feedback from admin scorecard views (Doc §6.7, §12.4).
 */
export function sanitizeScorecardForAdmin<
	T extends { privateDeliveryFeedback?: unknown },
>(card: T): Omit<T, "privateDeliveryFeedback"> {
	const { privateDeliveryFeedback: _stripped, ...safe } = card;
	return safe;
}

export interface MentorCapacityMetrics {
	eligibleLearnersCount: number;
	expectedWeeklyInterviewsPerLearner: number;
	interviewDurationMinutes: number;
	weeklyDemandSlots: number;
	weeklyDemandMinutes: number;
	weeklyDemandHours: number;
	weeklySupplySlots: number;
	weeklySupplyMinutes: number;
	weeklySupplyHours: number;
	openSlotsThisWeek: number;
	bookedSlotsThisWeek: number;
	capacityGapMinutes: number;
	utilizationPercent: number;
	status: "surplus" | "balanced" | "shortage";
}

/**
 * Implements Doc §9.6 Mentor Capacity Planning:
 * Weekly Mentor Interview Time = Eligible Learners × Expected Weekly Interviews × 10 Minutes.
 */
export function computeMentorCapacityMetrics(input: {
	eligibleLearnersCount: number;
	expectedWeeklyInterviewsPerLearner: number;
	interviewDurationMinutes: number;
	calibratedMentorsWeeklyCapacitySlots: number;
	openSlotsThisWeek: number;
	bookedSlotsThisWeek: number;
}): MentorCapacityMetrics {
	const weeklyDemandSlots =
		input.eligibleLearnersCount * input.expectedWeeklyInterviewsPerLearner;
	const weeklyDemandMinutes =
		weeklyDemandSlots * input.interviewDurationMinutes;
	const weeklySupplySlots = input.calibratedMentorsWeeklyCapacitySlots;
	const weeklySupplyMinutes =
		weeklySupplySlots * input.interviewDurationMinutes;
	const capacityGapMinutes = Math.max(
		0,
		weeklyDemandMinutes - weeklySupplyMinutes,
	);
	const totalPublishedSlots =
		input.openSlotsThisWeek + input.bookedSlotsThisWeek;
	const utilizationPercent =
		totalPublishedSlots > 0
			? roundTwo((input.bookedSlotsThisWeek / totalPublishedSlots) * 100)
			: 0;

	let status: MentorCapacityMetrics["status"] = "balanced";
	if (weeklyDemandMinutes > weeklySupplyMinutes) {
		status = "shortage";
	} else if (
		weeklySupplyMinutes > 0 &&
		weeklyDemandMinutes < weeklySupplyMinutes * 0.75
	) {
		status = "surplus";
	}

	return {
		eligibleLearnersCount: input.eligibleLearnersCount,
		expectedWeeklyInterviewsPerLearner:
			input.expectedWeeklyInterviewsPerLearner,
		interviewDurationMinutes: input.interviewDurationMinutes,
		weeklyDemandSlots,
		weeklyDemandMinutes,
		weeklyDemandHours: roundTwo(weeklyDemandMinutes / 60),
		weeklySupplySlots,
		weeklySupplyMinutes,
		weeklySupplyHours: roundTwo(weeklySupplyMinutes / 60),
		openSlotsThisWeek: input.openSlotsThisWeek,
		bookedSlotsThisWeek: input.bookedSlotsThisWeek,
		capacityGapMinutes,
		utilizationPercent,
		status,
	};
}

// ============================================================================
// Squad Room Management (Admin-created <=6 member rooms per Batch, Doc §5.2)
// ============================================================================

export async function listSquadsAdmin(query: ListAdminSquadsQuery) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.batchId) {
		conditions.push(eq(squads.batchId, query.batchId));
	}
	if (query.status) {
		conditions.push(eq(squads.status, query.status));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, squadRows] = await Promise.all([
		db.select({ total: count() }).from(squads).where(whereClause),
		db
			.select({
				squad: squads,
				batchCode: batches.code,
				batchName: batches.name,
				careerTrackId: batches.careerTrackId,
			})
			.from(squads)
			.innerJoin(batches, eq(squads.batchId, batches.id))
			.where(whereClause)
			.orderBy(desc(squads.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const squadIds = squadRows.map((r) => r.squad.id);
	const memberCounts =
		squadIds.length > 0
			? await db
					.select({
						squadId: enrollments.squadId,
						memberCount: count(),
					})
					.from(enrollments)
					.where(inArray(enrollments.squadId, squadIds))
					.groupBy(enrollments.squadId)
			: [];
	const memberCountMap = new Map(
		memberCounts
			.filter(
				(m): m is { squadId: string; memberCount: number } =>
					m.squadId !== null,
			)
			.map((m) => [m.squadId, Number(m.memberCount)]),
	);

	return {
		items: squadRows.map((r) => {
			const members = memberCountMap.get(r.squad.id) ?? 0;
			return {
				...r.squad,
				batchCode: r.batchCode,
				batchName: r.batchName,
				careerTrackId: r.careerTrackId,
				memberCount: members,
				remainingSeats: Math.max(0, r.squad.maxMembers - members),
			};
		}),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function createSquadAdmin(
	actorAdminUserId: string,
	input: CreateSquadAdminInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [batch] = await tx
			.select({ id: batches.id, status: batches.status, code: batches.code })
			.from(batches)
			.where(eq(batches.id, input.batchId))
			.limit(1);

		if (!batch) {
			throw new AppError(404, "BATCH_NOT_FOUND", "Batch not found.");
		}
		if (batch.status === "archived" || batch.status === "completed") {
			throw new AppError(
				409,
				"BATCH_NOT_ACTIVE",
				`Cannot create a Squad Room inside a "${batch.status}" Batch.`,
			);
		}

		const [created] = await tx
			.insert(squads)
			.values({
				batchId: input.batchId,
				name: input.name,
				maxMembers: input.maxMembers,
				status: "open",
				createdBy: actorAdminUserId,
			})
			.returning();

		if (!created) {
			throw new AppError(
				500,
				"SQUAD_CREATE_FAILED",
				"Failed to create Squad Room.",
			);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "squad",
				targetId: created.id,
				action: "squad.created",
				metadata: {
					batchId: created.batchId,
					batchCode: batch.code,
					name: created.name,
					maxMembers: created.maxMembers,
				},
			},
			tx,
		);

		return created;
	});
}

export async function getSquadDetailAdmin(squadId: string) {
	const db = getDb();
	const [row] = await db
		.select({
			squad: squads,
			batchCode: batches.code,
			batchName: batches.name,
			careerTrackId: batches.careerTrackId,
		})
		.from(squads)
		.innerJoin(batches, eq(squads.batchId, batches.id))
		.where(eq(squads.id, squadId))
		.limit(1);

	if (!row) {
		throw new AppError(404, "SQUAD_NOT_FOUND", "Squad Room not found.");
	}

	const members = await db
		.select({
			enrollmentId: enrollments.id,
			userId: enrollments.userId,
			fullName: users.fullName,
			email: users.email,
			preMentorScore: enrollments.preMentorScore,
			practiceCredits: enrollments.practiceCredits,
		})
		.from(enrollments)
		.innerJoin(users, eq(enrollments.userId, users.id))
		.where(eq(enrollments.squadId, squadId))
		.orderBy(asc(users.fullName));

	return {
		squad: row.squad,
		batch: {
			id: row.squad.batchId,
			code: row.batchCode,
			name: row.batchName,
			careerTrackId: row.careerTrackId,
		},
		memberCount: members.length,
		remainingSeats: Math.max(0, row.squad.maxMembers - members.length),
		members: members.map((m) => ({
			...m,
			preMentorScore: Number(m.preMentorScore),
		})),
	};
}

export async function updateSquadAdmin(
	actorAdminUserId: string,
	squadId: string,
	input: UpdateSquadAdminInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(squads)
			.where(eq(squads.id, squadId))
			.for("update")
			.limit(1);

		if (!existing) {
			throw new AppError(404, "SQUAD_NOT_FOUND", "Squad Room not found.");
		}

		const [memberCountRow] = await tx
			.select({ total: count() })
			.from(enrollments)
			.where(eq(enrollments.squadId, squadId));
		const memberCount = Number(memberCountRow?.total ?? 0);

		if (input.maxMembers !== undefined && input.maxMembers < memberCount) {
			throw new AppError(
				409,
				"SQUAD_CAPACITY_BELOW_MEMBERS",
				`maxMembers (${input.maxMembers}) cannot be below current member count (${memberCount}).`,
			);
		}

		const updateValues: Partial<typeof squads.$inferInsert> = {};
		if (input.name !== undefined) updateValues.name = input.name;
		if (input.maxMembers !== undefined)
			updateValues.maxMembers = input.maxMembers;
		if (input.status !== undefined) updateValues.status = input.status;

		const [updated] = await tx
			.update(squads)
			.set(updateValues)
			.where(eq(squads.id, squadId))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "squad",
				targetId: squadId,
				action: "squad.updated",
				metadata: {
					updatedFields: Object.keys(updateValues),
					previousStatus: existing.status,
					newStatus: updated?.status ?? existing.status,
				},
			},
			tx,
		);

		return updated ?? existing;
	});
}

// ============================================================================
// Scheduled Peer Rooms, Bulk Scheduling, Attendance, Turns & Monitoring
// ============================================================================

export async function listPeerRoomsAdmin(query: ListAdminPeerRoomsQuery) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.careerTrackId) {
		conditions.push(eq(peerInterviewRooms.careerTrackId, query.careerTrackId));
	}
	if (query.batchId) {
		conditions.push(eq(peerInterviewRooms.batchId, query.batchId));
	}
	if (query.squadId) {
		conditions.push(eq(peerInterviewRooms.squadId, query.squadId));
	}
	if (query.mode) {
		conditions.push(eq(peerInterviewRooms.mode, query.mode));
	}
	if (query.status) {
		conditions.push(eq(peerInterviewRooms.status, query.status));
	}
	if (query.from) {
		conditions.push(
			gte(peerInterviewRooms.scheduledStartAt, new Date(query.from)),
		);
	}
	if (query.to) {
		conditions.push(
			lte(peerInterviewRooms.scheduledStartAt, new Date(query.to)),
		);
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, roomRows] = await Promise.all([
		db.select({ total: count() }).from(peerInterviewRooms).where(whereClause),
		db
			.select({
				id: peerInterviewRooms.id,
				mode: peerInterviewRooms.mode,
				roomLabel: peerInterviewRooms.roomLabel,
				careerTrackId: peerInterviewRooms.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: peerInterviewRooms.batchId,
				squadId: peerInterviewRooms.squadId,
				topicSkillNodeId: peerInterviewRooms.topicSkillNodeId,
				topicName: skillNodes.name,
				packId: peerInterviewRooms.packId,
				packVersion: peerInterviewRooms.packVersion,
				capacity: peerInterviewRooms.capacity,
				difficulty: peerInterviewRooms.difficulty,
				status: peerInterviewRooms.status,
				scheduleStatus: peerInterviewRooms.scheduleStatus,
				scheduleRevision: peerInterviewRooms.scheduleRevision,
				isScored: peerInterviewRooms.isScored,
				scheduledStartAt: peerInterviewRooms.scheduledStartAt,
				cutoffAt: peerInterviewRooms.cutoffAt,
				startedAt: peerInterviewRooms.startedAt,
				endedAt: peerInterviewRooms.endedAt,
			})
			.from(peerInterviewRooms)
			.innerJoin(
				careerTracks,
				eq(peerInterviewRooms.careerTrackId, careerTracks.id),
			)
			.innerJoin(
				skillNodes,
				eq(peerInterviewRooms.topicSkillNodeId, skillNodes.id),
			)
			.where(whereClause)
			.orderBy(desc(peerInterviewRooms.scheduledStartAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const roomIds = roomRows.map((r) => r.id);
	const participantAgg =
		roomIds.length > 0
			? await db
					.select({
						roomId: peerRoomParticipants.roomId,
						joinedCount: count(),
						readyCount: sql<number>`COUNT(*) FILTER (WHERE ${peerRoomParticipants.lobbyStatus} = 'ready')`,
						connectedCount: sql<number>`COUNT(*) FILTER (WHERE ${peerRoomParticipants.liveStatus} = 'connected')`,
					})
					.from(peerRoomParticipants)
					.where(inArray(peerRoomParticipants.roomId, roomIds))
					.groupBy(peerRoomParticipants.roomId)
			: [];
	const aggMap = new Map(participantAgg.map((a) => [a.roomId, a]));

	return {
		items: roomRows.map((r) => {
			const agg = aggMap.get(r.id);
			return {
				...r,
				joinedCount: Number(agg?.joinedCount ?? 0),
				readyCount: Number(agg?.readyCount ?? 0),
				connectedCount: Number(agg?.connectedCount ?? 0),
			};
		}),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function bulkSchedulePeerRoomsAdmin(
	actorAdminUserId: string,
	input: BulkSchedulePeerRoomsInput,
) {
	const baseMs = new Date(input.startAt).getTime();
	const roomsPayload = Array.from({ length: input.roomCount }, (_, index) => {
		const slotStart = new Date(
			baseMs + index * input.intervalMinutes * 60 * 1000,
		);
		return {
			roomLabel: `${input.roomLabelPrefix} #${index + 1}`.slice(0, 80),
			scheduledStartAt: slotStart.toISOString(),
			cutoffLeadMinutes: input.cutoffLeadMinutes,
			capacity: input.capacity,
		};
	});

	const createdRooms = await createScheduledRoomsAdmin({
		actorUserId: actorAdminUserId,
		careerTrackId: input.careerTrackId,
		batchId: input.batchId,
		squadId: input.squadId,
		topicSkillNodeId: input.topicSkillNodeId,
		difficulty: input.difficulty,
		rooms: roomsPayload,
	});

	await recordAuditLog({
		category: "admin_action",
		actorUserId: actorAdminUserId,
		targetType: "peer_interview_room",
		targetId: createdRooms[0]?.id ?? null,
		action: "peer_rooms.bulk_scheduled",
		metadata: {
			careerTrackId: input.careerTrackId,
			batchId: input.batchId ?? null,
			squadId: input.squadId ?? null,
			topicSkillNodeId: input.topicSkillNodeId,
			roomCount: createdRooms.length,
			roomIds: createdRooms.map((r) => r.id),
		},
	});

	return createdRooms.map(({ questionBank: _hidden, ...safeRoom }) => safeRoom);
}

export async function updatePeerRoomAdmin(
	actorAdminUserId: string,
	roomId: string,
	input: UpdatePeerRoomAdminInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [room] = await tx
			.select()
			.from(peerInterviewRooms)
			.where(eq(peerInterviewRooms.id, roomId))
			.for("update")
			.limit(1);

		if (!room) {
			throw new AppError(
				404,
				"ROOM_NOT_FOUND",
				"Peer interview room not found.",
			);
		}
		if (
			input.status === "cancelled" &&
			(room.status === "in_progress" || room.status === "completed")
		) {
			throw new AppError(
				409,
				"ROOM_CANNOT_CANCEL",
				`Cannot cancel a room that is already "${room.status}".`,
			);
		}

		const updateValues: Partial<typeof peerInterviewRooms.$inferInsert> = {};
		if (input.status !== undefined) updateValues.status = input.status;
		if (input.announcement !== undefined) {
			updateValues.announcement = input.announcement;
		}
		if (input.roomLabel !== undefined) updateValues.roomLabel = input.roomLabel;
		if (input.scheduledStartAt !== undefined) {
			if (room.status !== "open" && room.status !== "lobby_open") {
				throw new AppError(
					409,
					"ROOM_CANNOT_RESCHEDULE",
					`Cannot reschedule a room with status "${room.status}".`,
				);
			}
			const nextStart = new Date(input.scheduledStartAt);
			const leadMs = Math.max(
				0,
				room.scheduledStartAt.getTime() - room.cutoffAt.getTime(),
			);
			updateValues.scheduledStartAt = nextStart;
			updateValues.cutoffAt = new Date(nextStart.getTime() - leadMs);
		}

		const [updated] = await tx
			.update(peerInterviewRooms)
			.set(updateValues)
			.where(eq(peerInterviewRooms.id, roomId))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "peer_interview_room",
				targetId: roomId,
				action: "peer_room.updated",
				metadata: {
					previousStatus: room.status,
					newStatus: updated?.status ?? room.status,
					reason: input.reason ?? null,
				},
			},
			tx,
		);

		const result = updated ?? room;
		const { questionBank: _hidden, ...safeRoom } = result;
		return safeRoom;
	});
}

export async function getPeerRoomParticipantsAdmin(roomId: string) {
	const db = getDb();
	const [room] = await db
		.select({
			id: peerInterviewRooms.id,
			roomLabel: peerInterviewRooms.roomLabel,
			capacity: peerInterviewRooms.capacity,
			status: peerInterviewRooms.status,
			scheduledStartAt: peerInterviewRooms.scheduledStartAt,
			cutoffAt: peerInterviewRooms.cutoffAt,
		})
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);

	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Peer interview room not found.");
	}

	const [participants, makeupOffers] = await Promise.all([
		db
			.select({
				id: peerRoomParticipants.id,
				userId: peerRoomParticipants.userId,
				enrollmentId: peerRoomParticipants.enrollmentId,
				fullName: users.fullName,
				email: users.email,
				seatNumber: peerRoomParticipants.seatNumber,
				consentedToShared: peerRoomParticipants.consentedToShared,
				consentedToUnscored: peerRoomParticipants.consentedToUnscored,
				lobbyStatus: peerRoomParticipants.lobbyStatus,
				liveStatus: peerRoomParticipants.liveStatus,
				lastHeartbeatAt: peerRoomParticipants.lastHeartbeatAt,
				leftDeliberately: peerRoomParticipants.leftDeliberately,
				privateObserverNotes: peerRoomParticipants.privateObserverNotes,
			})
			.from(peerRoomParticipants)
			.innerJoin(users, eq(peerRoomParticipants.userId, users.id))
			.where(eq(peerRoomParticipants.roomId, roomId))
			.orderBy(asc(peerRoomParticipants.seatNumber)),
		db
			.select()
			.from(peerMakeupOffers)
			.where(eq(peerMakeupOffers.roomId, roomId)),
	]);

	return {
		room,
		attendanceSummary: {
			totalJoined: participants.length,
			readyCount: participants.filter((p) => p.lobbyStatus === "ready").length,
			absentCount: participants.filter((p) => p.lobbyStatus === "absent")
				.length,
			connectedCount: participants.filter((p) => p.liveStatus === "connected")
				.length,
			departedCount: participants.filter(
				(p) => p.liveStatus === "left" || p.liveStatus === "timed_out",
			).length,
		},
		participants: participants.map((p) => sanitizeParticipantForAdmin(p)),
		makeupOffers,
	};
}

export async function getPeerRoomTurnsAdmin(roomId: string) {
	const db = getDb();
	const [room] = await db
		.select({
			id: peerInterviewRooms.id,
			roomLabel: peerInterviewRooms.roomLabel,
			status: peerInterviewRooms.status,
			scheduleStatus: peerInterviewRooms.scheduleStatus,
			scheduleRevision: peerInterviewRooms.scheduleRevision,
			isScored: peerInterviewRooms.isScored,
			turnDurationSeconds: peerInterviewRooms.turnDurationSeconds,
			currentTurnIndex: peerInterviewRooms.currentTurnIndex,
		})
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);

	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Peer interview room not found.");
	}

	const turns = await db
		.select()
		.from(peerRoomTurns)
		.where(eq(peerRoomTurns.roomId, roomId))
		.orderBy(asc(peerRoomTurns.revision), asc(peerRoomTurns.turnNumber));

	const userIds = Array.from(
		new Set(turns.flatMap((t) => [t.interviewerUserId, t.candidateUserId])),
	);
	const mockInterviewIds = turns
		.map((t) => t.mockInterviewId)
		.filter((id): id is string => id !== null);

	const [userRows, submittedCards] = await Promise.all([
		userIds.length > 0
			? db
					.select({ id: users.id, fullName: users.fullName })
					.from(users)
					.where(inArray(users.id, userIds))
			: Promise.resolve([]),
		mockInterviewIds.length > 0
			? db
					.select({
						id: scorecards.id,
						interviewId: scorecards.interviewId,
						overallNormalized: scorecards.overallNormalized,
						submittedAt: scorecards.submittedAt,
					})
					.from(scorecards)
					.where(inArray(scorecards.interviewId, mockInterviewIds))
			: Promise.resolve([]),
	]);

	const userNameMap = new Map(userRows.map((u) => [u.id, u.fullName]));
	const scorecardByInterview = new Map(
		submittedCards
			.filter((c) => c.interviewId !== null)
			.map((c) => [c.interviewId as string, c]),
	);

	return {
		room,
		turns: turns.map((t) => {
			const card = t.mockInterviewId
				? (scorecardByInterview.get(t.mockInterviewId) ?? null)
				: null;
			return {
				id: t.id,
				revision: t.revision,
				turnNumber: t.turnNumber,
				status: t.status,
				isScored: t.isScored,
				isFinalTurn: t.isFinalTurn,
				interviewerUserId: t.interviewerUserId,
				interviewerName: userNameMap.get(t.interviewerUserId) ?? null,
				candidateUserId: t.candidateUserId,
				candidateName: userNameMap.get(t.candidateUserId) ?? null,
				mockInterviewId: t.mockInterviewId,
				startedAt: t.startedAt,
				completedAt: t.completedAt,
				scorecardSubmitted: card !== null,
				scorecardId: card?.id ?? null,
				overallNormalized: card ? Number(card.overallNormalized) : null,
			};
		}),
	};
}

export async function getPeerInterviewMonitoringAdmin(
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const activeStatuses = [
		"open",
		"lobby_open",
		"finalized",
		"in_progress",
	] as const;

	const [activeRooms, recentIssues] = await Promise.all([
		db
			.select({
				id: peerInterviewRooms.id,
				roomLabel: peerInterviewRooms.roomLabel,
				mode: peerInterviewRooms.mode,
				careerTrackId: peerInterviewRooms.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: peerInterviewRooms.batchId,
				status: peerInterviewRooms.status,
				scheduleStatus: peerInterviewRooms.scheduleStatus,
				isScored: peerInterviewRooms.isScored,
				capacity: peerInterviewRooms.capacity,
				scheduledStartAt: peerInterviewRooms.scheduledStartAt,
				cutoffAt: peerInterviewRooms.cutoffAt,
				reconnectParticipantUserId:
					peerInterviewRooms.reconnectParticipantUserId,
				reconnectDeadlineAt: peerInterviewRooms.reconnectDeadlineAt,
			})
			.from(peerInterviewRooms)
			.innerJoin(
				careerTracks,
				eq(peerInterviewRooms.careerTrackId, careerTracks.id),
			)
			.where(inArray(peerInterviewRooms.status, [...activeStatuses]))
			.orderBy(asc(peerInterviewRooms.scheduledStartAt))
			.limit(100),
		db
			.select({
				id: interviewIssueReports.id,
				peerRoomId: interviewIssueReports.peerRoomId,
				category: interviewIssueReports.category,
				description: interviewIssueReports.description,
				status: interviewIssueReports.status,
				createdAt: interviewIssueReports.createdAt,
			})
			.from(interviewIssueReports)
			.where(eq(interviewIssueReports.status, "open"))
			.orderBy(desc(interviewIssueReports.createdAt))
			.limit(20),
	]);

	return {
		asOfDate: asOfDate.toISOString(),
		summary: {
			totalActiveOrUpcoming: activeRooms.length,
			inProgressCount: activeRooms.filter((r) => r.status === "in_progress")
				.length,
			inLobbyCount: activeRooms.filter(
				(r) => r.status === "open" || r.status === "lobby_open",
			).length,
			reconnectingCount: activeRooms.filter(
				(r) => r.reconnectParticipantUserId !== null,
			).length,
			unscoredFallbackCount: activeRooms.filter(
				(r) => r.scheduleStatus === "unscored_fallback",
			).length,
			openIssuesCount: recentIssues.length,
		},
		rooms: activeRooms,
		openIssues: recentIssues,
	};
}

// ============================================================================
// Professional Interviews Management & Technical Redos
// ============================================================================

export async function listProfessionalInterviewsAdmin(
	query: ListAdminProInterviewsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [eq(mockInterviews.interviewType, "professional")];

	if (query.careerTrackId) {
		conditions.push(eq(mockInterviews.careerTrackId, query.careerTrackId));
	}
	if (query.batchId) {
		conditions.push(eq(mockInterviews.batchId, query.batchId));
	}
	if (query.mentorUserId) {
		conditions.push(eq(mockInterviews.interviewerUserId, query.mentorUserId));
	}
	if (query.candidateUserId) {
		conditions.push(eq(mockInterviews.candidateUserId, query.candidateUserId));
	}
	if (query.status) {
		conditions.push(eq(mockInterviews.status, query.status));
	}
	if (query.from) {
		conditions.push(gte(mockInterviews.scheduledStartAt, new Date(query.from)));
	}
	if (query.to) {
		conditions.push(lte(mockInterviews.scheduledStartAt, new Date(query.to)));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(mockInterviews).where(whereClause),
		db
			.select({
				id: mockInterviews.id,
				careerTrackId: mockInterviews.careerTrackId,
				careerTrackName: careerTracks.name,
				batchId: mockInterviews.batchId,
				candidateUserId: mockInterviews.candidateUserId,
				candidateEnrollmentId: mockInterviews.candidateEnrollmentId,
				interviewerUserId: mockInterviews.interviewerUserId,
				status: mockInterviews.status,
				scheduledStartAt: mockInterviews.scheduledStartAt,
				scheduledEndAt: mockInterviews.scheduledEndAt,
				weekStartDate: mockInterviews.weekStartDate,
				candidateJoinedAt: mockInterviews.candidateJoinedAt,
				interviewerJoinedAt: mockInterviews.interviewerJoinedAt,
				focusCriteria: mockInterviews.focusCriteria,
				redoOfInterviewId: mockInterviews.redoOfInterviewId,
			})
			.from(mockInterviews)
			.innerJoin(
				careerTracks,
				eq(mockInterviews.careerTrackId, careerTracks.id),
			)
			.where(whereClause)
			.orderBy(desc(mockInterviews.scheduledStartAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const userIds = Array.from(
		new Set(
			rows
				.flatMap((r) => [r.candidateUserId, r.interviewerUserId])
				.filter((id): id is string => id !== null),
		),
	);
	const interviewIds = rows.map((r) => r.id);

	const [userRows, cardRows] = await Promise.all([
		userIds.length > 0
			? db
					.select({
						id: users.id,
						fullName: users.fullName,
						email: users.email,
					})
					.from(users)
					.where(inArray(users.id, userIds))
			: Promise.resolve([]),
		interviewIds.length > 0
			? db
					.select({
						id: scorecards.id,
						interviewId: scorecards.interviewId,
						overallNormalized: scorecards.overallNormalized,
						submittedAt: scorecards.submittedAt,
					})
					.from(scorecards)
					.where(inArray(scorecards.interviewId, interviewIds))
			: Promise.resolve([]),
	]);

	const userMap = new Map(userRows.map((u) => [u.id, u]));
	const cardMap = new Map(
		cardRows
			.filter((c) => c.interviewId !== null)
			.map((c) => [c.interviewId as string, c]),
	);

	return {
		items: rows.map((r) => {
			const card = cardMap.get(r.id) ?? null;
			return {
				...r,
				candidate: r.candidateUserId
					? (userMap.get(r.candidateUserId) ?? null)
					: null,
				mentor: userMap.get(r.interviewerUserId) ?? null,
				scorecard: card
					? {
							id: card.id,
							overallNormalized: Number(card.overallNormalized),
							submittedAt: card.submittedAt,
						}
					: null,
			};
		}),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function getProfessionalInterviewDetailAdmin(interviewId: string) {
	const db = getDb();
	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!interview) {
		throw new AppError(
			404,
			"INTERVIEW_NOT_FOUND",
			"Professional interview not found.",
		);
	}

	const userIds = [
		interview.interviewerUserId,
		...(interview.candidateUserId ? [interview.candidateUserId] : []),
	];
	const [userRows, cardRows, issueRows] = await Promise.all([
		db
			.select({ id: users.id, fullName: users.fullName, email: users.email })
			.from(users)
			.where(inArray(users.id, userIds)),
		db
			.select()
			.from(scorecards)
			.where(eq(scorecards.interviewId, interview.id))
			.orderBy(asc(scorecards.submittedAt)),
		db
			.select()
			.from(interviewIssueReports)
			.where(eq(interviewIssueReports.mockInterviewId, interview.id))
			.orderBy(desc(interviewIssueReports.createdAt)),
	]);

	const userMap = new Map(userRows.map((u) => [u.id, u]));

	return {
		interview,
		candidate: interview.candidateUserId
			? (userMap.get(interview.candidateUserId) ?? null)
			: null,
		mentor: userMap.get(interview.interviewerUserId) ?? null,
		scorecards: cardRows.map((c) => sanitizeScorecardForAdmin(c)),
		issueReports: issueRows,
	};
}

export async function issueTechnicalFailureRedoFromIssueAdmin(
	actorAdminUserId: string,
	issueReportId: string,
	input: IssueTechnicalRedoBody,
) {
	const db = getDb();
	const [issue] = await db
		.select()
		.from(interviewIssueReports)
		.where(eq(interviewIssueReports.id, issueReportId))
		.limit(1);

	if (!issue) {
		throw new AppError(
			404,
			"ISSUE_REPORT_NOT_FOUND",
			"Interview issue report not found.",
		);
	}

	if (issue.mockInterviewId) {
		const updatedInterview = await issueTechnicalFailureRedoAdmin({
			interviewId: issue.mockInterviewId,
			adminUserId: actorAdminUserId,
			reason: input.reason,
		});

		await db
			.update(interviewIssueReports)
			.set({ status: "redo_issued" })
			.where(eq(interviewIssueReports.id, issue.id));

		if (issue.reviewRequestId) {
			await db
				.update(reviewRequests)
				.set({
					status: "resolved",
					assignedAdminId: actorAdminUserId,
					resolutionNote: input.reason,
					resolvedAt: new Date(),
				})
				.where(eq(reviewRequests.id, issue.reviewRequestId));
		}

		return {
			mode: "professional_redo" as const,
			issueReportId: issue.id,
			interview: updatedInterview,
			makeupOffer: null,
		};
	}

	if (issue.peerRoomId) {
		const now = new Date();
		const expiresAt = new Date(
			now.getTime() + input.makeupExpiryDays * 24 * 60 * 60 * 1000,
		);

		return db.transaction(async (tx) => {
			const [participant] = await tx
				.select()
				.from(peerRoomParticipants)
				.where(
					and(
						eq(peerRoomParticipants.roomId, issue.peerRoomId as string),
						eq(peerRoomParticipants.userId, issue.reporterUserId),
					),
				)
				.limit(1);

			if (!participant) {
				throw new AppError(
					404,
					"PARTICIPANT_NOT_FOUND",
					"Reporter is not a participant in the linked peer interview room.",
				);
			}

			const [offer] = await tx
				.insert(peerMakeupOffers)
				.values({
					roomId: issue.peerRoomId as string,
					userId: participant.userId,
					enrollmentId: participant.enrollmentId,
					missingRole: input.peerMissingRole,
					reason: input.reason,
					status: "available",
					expiresAt,
				})
				.onConflictDoNothing()
				.returning();

			await tx
				.update(interviewIssueReports)
				.set({ status: "redo_issued" })
				.where(eq(interviewIssueReports.id, issue.id));

			if (issue.reviewRequestId) {
				await tx
					.update(reviewRequests)
					.set({
						status: "resolved",
						assignedAdminId: actorAdminUserId,
						resolutionNote: input.reason,
						resolvedAt: now,
					})
					.where(eq(reviewRequests.id, issue.reviewRequestId));
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: actorAdminUserId,
					targetType: "interview_issue_report",
					targetId: issue.id,
					action: "peer_tech_failure_makeup_issued",
					metadata: {
						peerRoomId: issue.peerRoomId,
						missingRole: input.peerMissingRole,
						reason: input.reason,
					},
				},
				tx,
			);

			return {
				mode: "peer_makeup_offer" as const,
				issueReportId: issue.id,
				interview: null,
				makeupOffer: offer ?? null,
			};
		});
	}

	throw new AppError(
		422,
		"ISSUE_MISSING_INTERVIEW_LINK",
		"This issue report is not linked to a Peer Room or Professional Interview.",
	);
}

// ============================================================================
// Peer Participation & Mentor Capacity Analytics
// ============================================================================

export async function getPeerParticipationAnalyticsAdmin(
	query: PeerParticipationAnalyticsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);
	const startDateKey = addDaysToDateKey(todayDhaka, -(query.days - 1));
	const windowStartUtc = startOfDhakaDateUtc(startDateKey);

	const roomConditions: SQL[] = [
		gte(peerInterviewRooms.scheduledStartAt, windowStartUtc),
	];
	const interviewConditions: SQL[] = [
		eq(mockInterviews.interviewType, "peer"),
		gte(mockInterviews.scheduledStartAt, windowStartUtc),
	];
	if (query.careerTrackId) {
		roomConditions.push(
			eq(peerInterviewRooms.careerTrackId, query.careerTrackId),
		);
		interviewConditions.push(
			eq(mockInterviews.careerTrackId, query.careerTrackId),
		);
	}
	if (query.batchId) {
		roomConditions.push(eq(peerInterviewRooms.batchId, query.batchId));
		interviewConditions.push(eq(mockInterviews.batchId, query.batchId));
	}

	const [roomStats, interviewStats, qualityStats] = await Promise.all([
		db
			.select({
				totalRooms: count(),
				completedRooms: sql<number>`COUNT(*) FILTER (WHERE ${peerInterviewRooms.status} = 'completed')`,
				unscoredFallbackRooms: sql<number>`COUNT(*) FILTER (WHERE ${peerInterviewRooms.scheduleStatus} = 'unscored_fallback')`,
				insufficientRooms: sql<number>`COUNT(*) FILTER (WHERE ${peerInterviewRooms.status} = 'insufficient_participants')`,
				closedUnusedRooms: sql<number>`COUNT(*) FILTER (WHERE ${peerInterviewRooms.status} = 'closed_unused')`,
			})
			.from(peerInterviewRooms)
			.where(and(...roomConditions)),
		db
			.select({
				totalInterviews: count(),
				completedInterviews: sql<number>`COUNT(*) FILTER (WHERE ${mockInterviews.status} = 'completed')`,
				noShowCount: sql<number>`COUNT(*) FILTER (WHERE ${mockInterviews.status} IN ('no_show_candidate', 'no_show_interviewer'))`,
				roleSwapCount: sql<number>`COUNT(*) FILTER (WHERE ${mockInterviews.peerFormat} = 'role_swap')`,
				distinctParticipants: sql<number>`COUNT(DISTINCT ${mockInterviews.candidateUserId})`,
			})
			.from(mockInterviews)
			.where(and(...interviewConditions)),
		db
			.select({
				totalPeerScorecards: count(),
				avgContributionScore: sql<string>`COALESCE(AVG((${scorecards.aiQualityCheck}->>'contributionScore')::numeric), 0)`,
			})
			.from(scorecards)
			.where(
				and(
					eq(scorecards.scorecardType, "peer"),
					gte(scorecards.submittedAt, windowStartUtc),
					...(query.careerTrackId
						? [eq(scorecards.careerTrackId, query.careerTrackId)]
						: []),
				),
			),
	]);

	const totalRooms = Number(roomStats[0]?.totalRooms ?? 0);
	const completedRooms = Number(roomStats[0]?.completedRooms ?? 0);
	const totalInterviews = Number(interviewStats[0]?.totalInterviews ?? 0);
	const completedInterviews = Number(
		interviewStats[0]?.completedInterviews ?? 0,
	);
	const noShowCount = Number(interviewStats[0]?.noShowCount ?? 0);

	return {
		windowDays: query.days,
		startDate: startDateKey,
		endDate: todayDhaka,
		rooms: {
			total: totalRooms,
			completed: completedRooms,
			completionRatePercent:
				totalRooms > 0 ? roundTwo((completedRooms / totalRooms) * 100) : 0,
			unscoredFallback: Number(roomStats[0]?.unscoredFallbackRooms ?? 0),
			insufficientParticipants: Number(roomStats[0]?.insufficientRooms ?? 0),
			closedUnused: Number(roomStats[0]?.closedUnusedRooms ?? 0),
		},
		interviews: {
			total: totalInterviews,
			completed: completedInterviews,
			noShows: noShowCount,
			noShowRatePercent:
				totalInterviews > 0
					? roundTwo((noShowCount / totalInterviews) * 100)
					: 0,
			roleSwapCount: Number(interviewStats[0]?.roleSwapCount ?? 0),
			distinctCandidates: Number(interviewStats[0]?.distinctParticipants ?? 0),
		},
		feedbackQuality: {
			totalPeerScorecards: Number(qualityStats[0]?.totalPeerScorecards ?? 0),
			averageAiContributionScore: roundTwo(
				Number(qualityStats[0]?.avgContributionScore ?? 0),
			),
		},
	};
}

export async function getMentorCapacityAndUtilizationAdmin(
	query: MentorCapacityAnalyticsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const currentWeekStart =
		query.weekStartDate ?? getMondayOfDhakaWeek(getDhakaDateString(asOfDate));

	let passPlan =
		DEFAULT_CONFIGURATION_PAYLOADS.subscription_plans.threeMonthPass;
	try {
		const subCfg = await getActiveConfiguration("subscription_plans", null);
		const parsed = subscriptionPlansPayloadSchema.safeParse(subCfg.payload);
		if (parsed.success) passPlan = parsed.data.threeMonthPass;
	} catch {
		// Use defaults
	}

	const trackConditions: SQL[] = [eq(careerTracks.isActive, true)];
	if (query.careerTrackId) {
		trackConditions.push(eq(careerTracks.id, query.careerTrackId));
	}

	const [tracks, eligibleRows, mentorRows, slotRows] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
			})
			.from(careerTracks)
			.where(and(...trackConditions))
			.orderBy(asc(careerTracks.name)),
		db
			.select({
				careerTrackId: enrollments.careerTrackId,
				eligibleCount: count(),
			})
			.from(enrollments)
			.where(
				and(
					eq(enrollments.accessTier, "paid_pass"),
					eq(enrollments.status, "active"),
					eq(enrollments.mockInterviewUnlocked, true),
					sql`${enrollments.passExpiresAt} > ${asOfDate}`,
				),
			)
			.groupBy(enrollments.careerTrackId),
		db
			.select()
			.from(mentorProfiles)
			.where(
				and(
					eq(mentorProfiles.isActive, true),
					eq(mentorProfiles.isCalibrated, true),
					sql`(${mentorProfiles.calibrationExpiresAt} IS NULL OR ${mentorProfiles.calibrationExpiresAt} > ${asOfDate})`,
				),
			),
		db
			.select({
				careerTrackId: mentorAvailabilitySlots.careerTrackId,
				openCount: sql<number>`COUNT(*) FILTER (WHERE ${mentorAvailabilitySlots.status} = 'open')`,
				bookedCount: sql<number>`COUNT(*) FILTER (WHERE ${mentorAvailabilitySlots.status} = 'booked')`,
			})
			.from(mentorAvailabilitySlots)
			.where(eq(mentorAvailabilitySlots.weekStartDate, currentWeekStart))
			.groupBy(mentorAvailabilitySlots.careerTrackId),
	]);

	const eligibleMap = new Map(
		eligibleRows.map((r) => [r.careerTrackId, Number(r.eligibleCount)]),
	);
	const slotMap = new Map(slotRows.map((r) => [r.careerTrackId, r]));

	const byTrack = tracks.map((track) => {
		const trackMentors = mentorRows.filter((m) =>
			m.approvedTrackIds.includes(track.id),
		);
		const weeklyCapacitySlots = trackMentors.reduce(
			(sum, m) => sum + m.weeklyCapacity,
			0,
		);
		const slots = slotMap.get(track.id);
		const metrics = computeMentorCapacityMetrics({
			eligibleLearnersCount: eligibleMap.get(track.id) ?? 0,
			expectedWeeklyInterviewsPerLearner: passPlan.maxProInterviewsPerWeek,
			interviewDurationMinutes: passPlan.interviewDurationMinutes,
			calibratedMentorsWeeklyCapacitySlots: weeklyCapacitySlots,
			openSlotsThisWeek: Number(slots?.openCount ?? 0),
			bookedSlotsThisWeek: Number(slots?.bookedCount ?? 0),
		});

		return {
			careerTrackId: track.id,
			careerTrackName: track.name,
			careerTrackSlug: track.slug,
			calibratedMentorsCount: trackMentors.length,
			...metrics,
		};
	});

	const overall = computeMentorCapacityMetrics({
		eligibleLearnersCount: byTrack.reduce(
			(s, t) => s + t.eligibleLearnersCount,
			0,
		),
		expectedWeeklyInterviewsPerLearner: passPlan.maxProInterviewsPerWeek,
		interviewDurationMinutes: passPlan.interviewDurationMinutes,
		calibratedMentorsWeeklyCapacitySlots: mentorRows.reduce(
			(s, m) => s + m.weeklyCapacity,
			0,
		),
		openSlotsThisWeek: byTrack.reduce((s, t) => s + t.openSlotsThisWeek, 0),
		bookedSlotsThisWeek: byTrack.reduce((s, t) => s + t.bookedSlotsThisWeek, 0),
	});

	return {
		weekStartDate: currentWeekStart,
		activeCalibratedMentorsTotal: mentorRows.length,
		overall,
		byTrack,
	};
}

export async function recordProfessionalInterviewNoShowAdmin(
	actorAdminUserId: string,
	interviewId: string,
	input: RecordProInterviewNoShowInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [interview] = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.id, interviewId),
					eq(mockInterviews.interviewType, "professional"),
				),
			)
			.for("update")
			.limit(1);

		if (!interview) {
			throw new AppError(
				404,
				"INTERVIEW_NOT_FOUND",
				"Professional interview not found.",
			);
		}
		if (
			interview.status !== "scheduled" &&
			interview.status !== "in_progress"
		) {
			throw new AppError(
				409,
				"INTERVIEW_STATUS_CONFLICT",
				`Cannot mark no-show for an interview with status "${interview.status}".`,
			);
		}

		const nextStatus =
			input.party === "candidate" ? "no_show_candidate" : "no_show_interviewer";

		const [updated] = await tx
			.update(mockInterviews)
			.set({ status: nextStatus })
			.where(eq(mockInterviews.id, interview.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "mock_interview",
				targetId: interview.id,
				action: `professional_interview.${nextStatus}`,
				metadata: {
					previousStatus: interview.status,
					newStatus: nextStatus,
					party: input.party,
					reason: input.reason,
				},
			},
			tx,
		);

		return updated ?? interview;
	});
}

export const adminInterviewsService = {
	listSquadsAdmin,
	createSquadAdmin,
	getSquadDetailAdmin,
	updateSquadAdmin,
	listPeerRoomsAdmin,
	bulkSchedulePeerRoomsAdmin,
	updatePeerRoomAdmin,
	getPeerRoomParticipantsAdmin,
	getPeerRoomTurnsAdmin,
	getPeerInterviewMonitoringAdmin,
	listProfessionalInterviewsAdmin,
	getProfessionalInterviewDetailAdmin,
	recordProfessionalInterviewNoShowAdmin,
	issueTechnicalFailureRedoFromIssueAdmin,
	getPeerParticipationAnalyticsAdmin,
	getMentorCapacityAndUtilizationAdmin,
};
