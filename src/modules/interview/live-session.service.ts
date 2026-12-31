import crypto from "node:crypto";
import { and, asc, eq, ne } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	interviewIssueReports,
	mockInterviews,
	type PeerInterviewRoom,
	peerInterviewRooms,
	peerMakeupOffers,
	peerRoomParticipants,
	peerRoomTurns,
	peerScorecardDrafts,
} from "../../db/schema/interview.js";
import {
	emitToSession,
	emitToUser,
	setInterviewSocketHandlers,
} from "../../lib/realtime/socket-server.js";
import { getVideoProvider } from "../../lib/video/index.js";
import type { VideoProviderPort } from "../../lib/video/video-provider.types.js";
import { AppError } from "../../utils/app-error.js";
import {
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../../utils/dhaka-date.js";
import {
	computeProInterviewTimerState,
	toSafeCandidateQuestionPrompt,
} from "../mentor/mentor-room.service.js";
import type {
	IssueReportSubmissionResult,
	LiveKitJoinInfo,
} from "./interview.types.js";
import {
	type PrivateAiInterviewGuideView,
	resolveQuestionForTurn,
	type SafeCurrentQuestionView,
	serializeLiveSessionForViewer,
	toPrivateAiInterviewGuide,
	toSafeQuestionPrompt,
} from "./interview-serializer.js";
import { getRoomLobbyState, withPeerRoomLock } from "./peer-room.service.js";
import { loadPracticeCreditsConfig } from "./practice-credit.service.js";
import {
	DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
	loadPartnerHistory4Weeks,
	type PlannedTurn,
	rebuildScheduleAfterDeparture,
} from "./turn-scheduler.service.js";

export interface DisconnectDecision {
	shouldPauseTurn: boolean;
	role: "interviewer" | "candidate" | "observer";
	deadlineAt: Date | null;
}

export function decideDisconnectAction(params: {
	disconnectedUserId: string;
	activeInterviewerUserId: string | null;
	activeCandidateUserId: string | null;
	reconnectWindowSeconds: number;
	now?: Date;
}): DisconnectDecision {
	const {
		disconnectedUserId,
		activeInterviewerUserId,
		activeCandidateUserId,
		reconnectWindowSeconds,
		now = new Date(),
	} = params;

	if (disconnectedUserId === activeInterviewerUserId) {
		return {
			shouldPauseTurn: true,
			role: "interviewer",
			deadlineAt: new Date(now.getTime() + reconnectWindowSeconds * 1000),
		};
	}
	if (disconnectedUserId === activeCandidateUserId) {
		return {
			shouldPauseTurn: true,
			role: "candidate",
			deadlineAt: new Date(now.getTime() + reconnectWindowSeconds * 1000),
		};
	}
	return {
		shouldPauseTurn: false,
		role: "observer",
		deadlineAt: null,
	};
}

/**
 * Updates SFU microphone permissions atomically across all participants and
 * delivers the private AI Interview Guide strictly to the active interviewer's
 * personal `user:<id>` socket room.
 */
export async function rotateSpeakerPermissionsAndNotify(params: {
	videoProvider: VideoProviderPort;
	roomId: string;
	roomName: string;
	allParticipantUserIds: readonly string[];
	activeInterviewerUserId: string | null;
	activeCandidateUserId: string | null;
	privateGuidePayload: PrivateAiInterviewGuideView | null;
	sessionBroadcastPayload: {
		turnNumber: number;
		interviewerUserId: string | null;
		candidateUserId: string | null;
		currentQuestion: SafeCurrentQuestionView | null;
		clearPrivateGuide: boolean;
		activeTurnEndsAt?: string | null;
	};
}): Promise<void> {
	const activeSet = new Set(
		[params.activeInterviewerUserId, params.activeCandidateUserId].filter(
			(id): id is string => Boolean(id),
		),
	);

	await Promise.all(
		params.allParticipantUserIds.map((uid) =>
			params.videoProvider
				.updateParticipantPermissions({
					roomName: params.roomName,
					userId: uid,
					canPublishAudio: activeSet.has(uid),
					canPublishVideo: true,
				})
				.catch(() => {
					// Best-effort live SFU permission update during transient network blips
				}),
		),
	);

	emitToSession(
		params.roomId,
		"session:turn_changed",
		params.sessionBroadcastPayload,
	);

	if (params.activeInterviewerUserId && params.privateGuidePayload) {
		emitToUser(
			params.activeInterviewerUserId,
			"session:private_guide",
			params.privateGuidePayload,
		);
	}
}

export async function getLiveSessionState(
	roomId: string,
	viewerUserId: string,
) {
	const db = getDb();
	const [room] = await db
		.select()
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);

	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Live interview room not found.");
	}

	const [participants, turns, drafts] = await Promise.all([
		db
			.select()
			.from(peerRoomParticipants)
			.where(eq(peerRoomParticipants.roomId, roomId))
			.orderBy(asc(peerRoomParticipants.seatNumber)),
		db
			.select()
			.from(peerRoomTurns)
			.where(eq(peerRoomTurns.roomId, roomId))
			.orderBy(asc(peerRoomTurns.turnNumber)),
		db
			.select()
			.from(peerScorecardDrafts)
			.where(
				and(
					eq(peerScorecardDrafts.roomId, roomId),
					eq(peerScorecardDrafts.evaluatorUserId, viewerUserId),
				),
			),
	]);

	if (!participants.some((p) => p.userId === viewerUserId)) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You are not a finalized participant in this interview session.",
		);
	}

	return serializeLiveSessionForViewer({
		room,
		turns,
		participants,
		drafts,
		viewerUserId,
	});
}

export async function issueLiveSessionVideoToken(
	roomId: string,
	userId: string,
): Promise<LiveKitJoinInfo> {
	const state = await getLiveSessionState(roomId, userId);
	const db = getDb();
	const [room] = await db
		.select({
			livekitRoomName: peerInterviewRooms.livekitRoomName,
			capacity: peerInterviewRooms.capacity,
		})
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);
	const [userRow] = await db
		.select({ fullName: users.fullName })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const roomName = room?.livekitRoomName ?? `pv-peer-${roomId}`;
	const video = getVideoProvider();
	await video.createRoom(roomName, room?.capacity ?? 6);
	const isSpeaker =
		state.viewerRole === "interviewer" || state.viewerRole === "candidate";
	const issued = await video.issueParticipantToken({
		roomName,
		userId,
		displayName: userRow?.fullName ?? "Learner",
		canPublishAudio: isSpeaker,
		canPublishVideo: true,
	});

	return {
		url: issued.url,
		token: issued.token,
		roomName,
		role: state.viewerRole,
		canPublishAudio: issued.canPublishAudio,
		canPublishVideo: issued.canPublishVideo,
	};
}

export async function getTurnPrivateAiGuide(
	roomId: string,
	turnId: string,
	userId: string,
): Promise<PrivateAiInterviewGuideView | null> {
	const db = getDb();
	const [room] = await db
		.select()
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, roomId))
		.limit(1);
	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
	}

	const [turn] = await db
		.select()
		.from(peerRoomTurns)
		.where(and(eq(peerRoomTurns.id, turnId), eq(peerRoomTurns.roomId, roomId)))
		.limit(1);
	if (!turn) {
		throw new AppError(404, "TURN_NOT_FOUND", "Turn not found.");
	}
	if (turn.interviewerUserId !== userId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"Only the assigned interviewer can view the private AI Interview Guide.",
		);
	}

	return toPrivateAiInterviewGuide(resolveQuestionForTurn(room, turn));
}

export async function advanceInterviewerQuestion(
	roomId: string,
	turnId: string,
	userId: string,
) {
	return withPeerRoomLock(roomId, async () => {
		const db = getDb();
		const updated = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, roomId))
				.for("update");
			if (!room) {
				throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
			}

			const [turn] = await tx
				.select()
				.from(peerRoomTurns)
				.where(
					and(eq(peerRoomTurns.id, turnId), eq(peerRoomTurns.roomId, roomId)),
				)
				.limit(1);
			if (!turn) {
				throw new AppError(404, "TURN_NOT_FOUND", "Turn not found.");
			}
			if (turn.interviewerUserId !== userId) {
				throw new AppError(
					403,
					"FORBIDDEN_ROLE",
					"Only the active interviewer can advance the question or view the AI guide.",
				);
			}
			if (turn.status !== "active" && turn.status !== "paused_reconnect") {
				throw new AppError(
					409,
					"TURN_NOT_ACTIVE",
					"Questions can only advance on the active turn.",
				);
			}

			const [nextTurn] = await tx
				.update(peerRoomTurns)
				.set({ questionOffset: turn.questionOffset + 1 })
				.where(eq(peerRoomTurns.id, turnId))
				.returning();

			const resolved = nextTurn ? resolveQuestionForTurn(room, nextTurn) : null;
			return { resolved, nextTurn };
		});

		const safePrompt = toSafeQuestionPrompt(updated.resolved);
		const privateGuide = toPrivateAiInterviewGuide(updated.resolved);

		emitToSession(roomId, "session:question_changed", {
			turnId,
			currentQuestion: safePrompt,
		});
		if (privateGuide) {
			emitToUser(userId, "session:private_guide", privateGuide);
		}

		return {
			turnId,
			currentQuestion: safePrompt,
			aiInterviewGuide: privateGuide,
		};
	});
}

export async function completeActiveTurn(input: {
	roomId: string;
	turnId: string;
	actorUserId?: string;
	isTimerTriggered?: boolean;
}) {
	return withPeerRoomLock(input.roomId, async () => {
		const db = getDb();
		const now = new Date();

		const outcome = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, input.roomId))
				.for("update");
			if (!room) {
				throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
			}

			const [turns, participants] = await Promise.all([
				tx
					.select()
					.from(peerRoomTurns)
					.where(eq(peerRoomTurns.roomId, input.roomId))
					.orderBy(asc(peerRoomTurns.turnNumber)),
				tx
					.select()
					.from(peerRoomParticipants)
					.where(eq(peerRoomParticipants.roomId, input.roomId)),
			]);

			const targetTurn = turns.find((t) => t.id === input.turnId);
			if (!targetTurn) {
				throw new AppError(404, "TURN_NOT_FOUND", "Turn not found.");
			}

			if (
				!input.isTimerTriggered &&
				input.actorUserId &&
				targetTurn.interviewerUserId !== input.actorUserId &&
				targetTurn.candidateUserId !== input.actorUserId
			) {
				throw new AppError(
					403,
					"FORBIDDEN_ROLE",
					"Only the active interviewer or candidate can complete this turn.",
				);
			}

			// Idempotent return if already completed
			if (targetTurn.status === "completed") {
				return {
					alreadyCompleted: true as const,
					room,
					turns,
					participants,
					nextTurn: null,
					outgoingTurn: targetTurn,
				};
			}

			let mockInterviewId = targetTurn.mockInterviewId;
			if (!mockInterviewId) {
				const weekStartDate = getMondayOfDhakaWeek(getDhakaDateString(now));
				const startAt = targetTurn.startedAt ?? now;
				const endAt = new Date(
					Math.max(now.getTime(), startAt.getTime() + 1000),
				);
				const [createdInterview] = await tx
					.insert(mockInterviews)
					.values({
						interviewType: "peer",
						careerTrackId: room.careerTrackId,
						batchId: room.batchId,
						squadId: room.squadId,
						candidateUserId: targetTurn.candidateUserId,
						candidateEnrollmentId: targetTurn.candidateEnrollmentId,
						interviewerUserId: targetTurn.interviewerUserId,
						interviewerEnrollmentId: targetTurn.interviewerEnrollmentId,
						candidateJoinedAt: startAt,
						interviewerJoinedAt: startAt,
						peerFormat:
							room.mode === "peer_private" ? room.privateFormat : "role_swap",
						status: "completed",
						scheduledStartAt: startAt,
						scheduledEndAt: endAt,
						weekStartDate,
						isScored: targetTurn.isScored,
						peerRoomId: room.id,
						livekitRoomName: room.livekitRoomName,
					})
					.returning();
				mockInterviewId = createdInterview?.id ?? null;
			}

			await tx
				.update(peerRoomTurns)
				.set({
					status: "completed",
					completedAt: now,
					mockInterviewId,
					remainingSeconds: 0,
				})
				.where(eq(peerRoomTurns.id, targetTurn.id));

			// Create empty non-blocking scorecard draft for the outgoing interviewer
			await tx
				.insert(peerScorecardDrafts)
				.values({
					roomId: room.id,
					turnId: targetTurn.id,
					evaluatorUserId: targetTurn.interviewerUserId,
					candidateUserId: targetTurn.candidateUserId,
					payload: {
						overallLevel: "proficient",
						technicalAccuracy: "proficient",
						conceptualUnderstanding: "proficient",
						logicalReasoning: "proficient",
						communicationClarity: "proficient",
						strength: "",
						improvement: "",
						note: "",
						recommendedConcepts: [],
					},
				})
				.onConflictDoNothing();

			const nextTurn =
				turns.find(
					(t) =>
						t.turnNumber > targetTurn.turnNumber && t.status === "upcoming",
				) ?? null;

			let updatedRoom = room;
			if (nextTurn) {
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
					.where(eq(peerRoomTurns.id, nextTurn.id));

				const [savedRoom] = await tx
					.update(peerInterviewRooms)
					.set({
						currentTurnIndex: nextTurn.turnNumber - 1,
						activeTurnEndsAt: turnEndsAt,
						activeTurnRemainingSeconds: room.turnDurationSeconds,
						reconnectParticipantUserId: null,
						reconnectRole: null,
						reconnectDeadlineAt: null,
					})
					.where(eq(peerInterviewRooms.id, room.id))
					.returning();
				if (savedRoom) updatedRoom = savedRoom;
			} else {
				const [savedRoom] = await tx
					.update(peerInterviewRooms)
					.set({
						status: "completed",
						endedAt: now,
						activeTurnEndsAt: null,
						activeTurnRemainingSeconds: 0,
						reconnectParticipantUserId: null,
						reconnectRole: null,
						reconnectDeadlineAt: null,
					})
					.where(eq(peerInterviewRooms.id, room.id))
					.returning();
				if (savedRoom) updatedRoom = savedRoom;
			}

			return {
				alreadyCompleted: false as const,
				room: updatedRoom,
				turns,
				participants,
				nextTurn,
				outgoingTurn: targetTurn,
			};
		});

		if (outcome.alreadyCompleted) {
			return { completed: true, ended: outcome.room.status === "completed" };
		}

		emitToUser(
			outcome.outgoingTurn.interviewerUserId,
			"session:scorecard_draft_opened",
			{
				roomId: input.roomId,
				turnId: outcome.outgoingTurn.id,
				candidateUserId: outcome.outgoingTurn.candidateUserId,
			},
		);

		const roomName = outcome.room.livekitRoomName ?? `pv-peer-${input.roomId}`;
		const video = getVideoProvider();

		if (outcome.nextTurn) {
			const nextQuestion = resolveQuestionForTurn(
				outcome.room,
				outcome.nextTurn,
			);
			await rotateSpeakerPermissionsAndNotify({
				videoProvider: video,
				roomId: input.roomId,
				roomName,
				allParticipantUserIds: outcome.participants.map((p) => p.userId),
				activeInterviewerUserId: outcome.nextTurn.interviewerUserId,
				activeCandidateUserId: outcome.nextTurn.candidateUserId,
				privateGuidePayload: toPrivateAiInterviewGuide(nextQuestion),
				sessionBroadcastPayload: {
					turnNumber: outcome.nextTurn.turnNumber,
					interviewerUserId: outcome.nextTurn.interviewerUserId,
					candidateUserId: outcome.nextTurn.candidateUserId,
					currentQuestion: toSafeQuestionPrompt(nextQuestion),
					clearPrivateGuide: true,
					activeTurnEndsAt:
						outcome.room.activeTurnEndsAt?.toISOString() ?? null,
				},
			});
			return {
				completed: true,
				ended: false,
				nextTurnId: outcome.nextTurn.id,
			};
		}

		// Session completed — revoke audio from everyone cleanly
		await Promise.all(
			outcome.participants.map((p) =>
				video
					.updateParticipantPermissions({
						roomName,
						userId: p.userId,
						canPublishAudio: false,
						canPublishVideo: true,
					})
					.catch(() => {}),
			),
		);
		emitToSession(input.roomId, "session:ended", {
			roomId: input.roomId,
			endedReason: "completed",
			completedTurnsCount: outcome.turns.filter(
				(t) => t.status === "completed" || t.id === outcome.outgoingTurn.id,
			).length,
		});

		return { completed: true, ended: true };
	});
}

async function applyDepartureAndRebuild(params: {
	roomId: string;
	departedUserId: string;
	liveStatus: "left" | "timed_out";
	leftDeliberately: boolean;
}) {
	return withPeerRoomLock(params.roomId, async () => {
		const db = getDb();
		const now = new Date();

		const rebuilt = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, params.roomId))
				.for("update");
			if (!room) {
				throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
			}

			await tx
				.update(peerRoomParticipants)
				.set({
					liveStatus: params.liveStatus,
					leftDeliberately: params.leftDeliberately,
				})
				.where(
					and(
						eq(peerRoomParticipants.roomId, params.roomId),
						eq(peerRoomParticipants.userId, params.departedUserId),
					),
				);

			const [participants, turns] = await Promise.all([
				tx
					.select()
					.from(peerRoomParticipants)
					.where(eq(peerRoomParticipants.roomId, params.roomId)),
				tx
					.select()
					.from(peerRoomTurns)
					.where(eq(peerRoomTurns.roomId, params.roomId))
					.orderBy(asc(peerRoomTurns.turnNumber)),
			]);

			const connectedIds = participants
				.filter(
					(p) =>
						p.userId !== params.departedUserId &&
						(p.liveStatus === "connected" ||
							p.liveStatus === "not_joined" ||
							p.liveStatus === "reconnecting"),
				)
				.map((p) => p.userId);

			const currentPlanTurns: PlannedTurn[] = turns
				.filter((t) => t.status !== "cancelled_departure")
				.map((t) => ({
					id: t.id,
					turnNumber: t.turnNumber,
					interviewerUserId: t.interviewerUserId,
					candidateUserId: t.candidateUserId,
					questionId: t.questionId,
					status: t.status,
					isScored: t.isScored,
					isFinalTurn: t.isFinalTurn,
				}));

			const cfg = await loadPracticeCreditsConfig(tx);
			const partnerHistory = await loadPartnerHistory4Weeks(
				connectedIds,
				room.careerTrackId,
				now,
				tx,
			);

			const nextPlan = rebuildScheduleAfterDeparture({
				currentPlan: {
					revision: room.scheduleRevision,
					status:
						room.scheduleStatus === "unscored_fallback"
							? "unscored_fallback"
							: "ready",
					attendeeIds: participants.map((p) => p.userId),
					turns: currentPlanTurns,
					speakingMinutes:
						currentPlanTurns.length * Math.round(room.turnDurationSeconds / 60),
					isScored: room.isScored,
					announcement: room.announcement,
					makeupOffers: [],
				},
				departedParticipantId: params.departedUserId,
				connectedParticipantIds: connectedIds,
				questionIds: room.questionBank?.questions.map((q) => q.id) ?? [],
				partnerHistory4Weeks: partnerHistory,
				maxScoredSamePartner:
					cfg.maxScoredInterviewsSamePartnerIn28Days ??
					DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
				turnDurationMinutes: Math.round(room.turnDurationSeconds / 60),
			});

			// Mark all non-completed turns as cancelled_departure without partial credit
			await tx
				.update(peerRoomTurns)
				.set({ status: "cancelled_departure" })
				.where(
					and(
						eq(peerRoomTurns.roomId, params.roomId),
						ne(peerRoomTurns.status, "completed"),
					),
				);

			const enrollmentByUser = new Map(
				participants.map((p) => [p.userId, p.enrollmentId]),
			);
			const pendingNewTurns = nextPlan.turns.filter(
				(t) => t.status !== "completed",
			);

			if (pendingNewTurns.length > 0) {
				await tx.insert(peerRoomTurns).values(
					pendingNewTurns.map((t) => ({
						id: t.id,
						roomId: params.roomId,
						revision: nextPlan.revision,
						turnNumber: t.turnNumber,
						interviewerUserId: t.interviewerUserId,
						candidateUserId: t.candidateUserId,
						interviewerEnrollmentId:
							enrollmentByUser.get(t.interviewerUserId) ?? null,
						candidateEnrollmentId:
							enrollmentByUser.get(t.candidateUserId) ?? null,
						questionId: t.questionId,
						questionOffset: 0,
						status: "upcoming" as const,
						isScored: t.isScored,
						isFinalTurn: t.isFinalTurn,
					})),
				);
			}

			if (nextPlan.makeupOffers.length > 0) {
				const expiresAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
				for (const offer of nextPlan.makeupOffers) {
					const enrollId = enrollmentByUser.get(offer.userId);
					if (!enrollId) continue;
					await tx
						.insert(peerMakeupOffers)
						.values({
							roomId: params.roomId,
							userId: offer.userId,
							enrollmentId: enrollId,
							missingRole: offer.missingRole,
							reason: offer.reason,
							status: "available",
							expiresAt,
						})
						.onConflictDoNothing();
				}
			}

			const endedBelowTwo = connectedIds.length < 2;
			const nextRoomStatus: PeerInterviewRoom["status"] = endedBelowTwo
				? "ended_below_two"
				: "in_progress";
			const nextActiveTurn = !endedBelowTwo
				? (pendingNewTurns[0] ?? null)
				: null;

			if (nextActiveTurn) {
				await tx
					.update(peerRoomTurns)
					.set({
						status: "active",
						startedAt: now,
						remainingSeconds: room.turnDurationSeconds,
					})
					.where(eq(peerRoomTurns.id, nextActiveTurn.id));
			}

			const [updatedRoom] = await tx
				.update(peerInterviewRooms)
				.set({
					status: nextRoomStatus,
					scheduleRevision: nextPlan.revision,
					scheduleStatus: nextPlan.status,
					announcement: nextPlan.announcement,
					endedAt: endedBelowTwo ? now : null,
					currentTurnIndex: nextActiveTurn ? nextActiveTurn.turnNumber - 1 : 0,
					activeTurnEndsAt: nextActiveTurn
						? new Date(now.getTime() + room.turnDurationSeconds * 1000)
						: null,
					activeTurnRemainingSeconds: nextActiveTurn
						? room.turnDurationSeconds
						: 0,
					reconnectParticipantUserId: null,
					reconnectRole: null,
					reconnectDeadlineAt: null,
				})
				.where(eq(peerInterviewRooms.id, params.roomId))
				.returning();

			return {
				room: updatedRoom ?? room,
				nextPlan,
				nextActiveTurn,
				participants,
				endedBelowTwo,
			};
		});

		emitToSession(params.roomId, "session:schedule_rebuilt", {
			roomId: params.roomId,
			scheduleRevision: rebuilt.nextPlan.revision,
			turns: rebuilt.nextPlan.turns,
			makeupOffers: rebuilt.nextPlan.makeupOffers,
			announcement: rebuilt.nextPlan.announcement,
		});

		if (rebuilt.endedBelowTwo) {
			emitToSession(params.roomId, "session:ended", {
				roomId: params.roomId,
				endedReason: "ended_below_two",
				completedTurnsCount: rebuilt.nextPlan.turns.filter(
					(t) => t.status === "completed",
				).length,
			});
		} else if (rebuilt.nextActiveTurn) {
			const roomName =
				rebuilt.room.livekitRoomName ?? `pv-peer-${params.roomId}`;
			const nextQuestion = resolveQuestionForTurn(rebuilt.room, {
				questionId: rebuilt.nextActiveTurn.questionId,
				questionOffset: 0,
			});
			await rotateSpeakerPermissionsAndNotify({
				videoProvider: getVideoProvider(),
				roomId: params.roomId,
				roomName,
				allParticipantUserIds: rebuilt.participants.map((p) => p.userId),
				activeInterviewerUserId: rebuilt.nextActiveTurn.interviewerUserId,
				activeCandidateUserId: rebuilt.nextActiveTurn.candidateUserId,
				privateGuidePayload: toPrivateAiInterviewGuide(nextQuestion),
				sessionBroadcastPayload: {
					turnNumber: rebuilt.nextActiveTurn.turnNumber,
					interviewerUserId: rebuilt.nextActiveTurn.interviewerUserId,
					candidateUserId: rebuilt.nextActiveTurn.candidateUserId,
					currentQuestion: toSafeQuestionPrompt(nextQuestion),
					clearPrivateGuide: true,
					activeTurnEndsAt:
						rebuilt.room.activeTurnEndsAt?.toISOString() ?? null,
				},
			});
		}

		return rebuilt.nextPlan;
	});
}

export async function handleParticipantDisconnect(
	roomId: string,
	userId: string,
) {
	return withPeerRoomLock(roomId, async () => {
		const db = getDb();
		const now = new Date();

		const outcome = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, roomId))
				.for("update");
			if (room?.status !== "in_progress") {
				return null;
			}

			const turns = await tx
				.select()
				.from(peerRoomTurns)
				.where(eq(peerRoomTurns.roomId, roomId));
			const activeTurn = turns.find((t) => t.status === "active") ?? null;

			await tx
				.update(peerRoomParticipants)
				.set({ liveStatus: "reconnecting" })
				.where(
					and(
						eq(peerRoomParticipants.roomId, roomId),
						eq(peerRoomParticipants.userId, userId),
					),
				);

			const decision = decideDisconnectAction({
				disconnectedUserId: userId,
				activeInterviewerUserId: activeTurn?.interviewerUserId ?? null,
				activeCandidateUserId: activeTurn?.candidateUserId ?? null,
				reconnectWindowSeconds: room.reconnectWindowSeconds,
				now,
			});

			if (decision.shouldPauseTurn && activeTurn && decision.deadlineAt) {
				const remainingSeconds = room.activeTurnEndsAt
					? Math.max(
							1,
							Math.round(
								(room.activeTurnEndsAt.getTime() - now.getTime()) / 1000,
							),
						)
					: room.turnDurationSeconds;

				await tx
					.update(peerRoomTurns)
					.set({
						status: "paused_reconnect",
						pausedAt: now,
						remainingSeconds,
					})
					.where(eq(peerRoomTurns.id, activeTurn.id));

				await tx
					.update(peerInterviewRooms)
					.set({
						activeTurnEndsAt: null,
						activeTurnRemainingSeconds: remainingSeconds,
						reconnectParticipantUserId: userId,
						reconnectRole: decision.role,
						reconnectDeadlineAt: decision.deadlineAt,
					})
					.where(eq(peerInterviewRooms.id, roomId));
			}

			return { decision, roomId };
		});

		if (!outcome) return;

		emitToSession(roomId, "session:presence_changed", {
			userId,
			liveStatus: "reconnecting",
		});

		if (outcome.decision.shouldPauseTurn && outcome.decision.deadlineAt) {
			emitToSession(roomId, "session:reconnect_paused", {
				participantId: userId,
				role: outcome.decision.role,
				reconnectDeadlineAt: outcome.decision.deadlineAt.toISOString(),
				remainingSeconds: Math.round(
					(outcome.decision.deadlineAt.getTime() - now.getTime()) / 1000,
				),
			});
		}
	});
}

export async function handleParticipantReconnect(
	roomId: string,
	userId: string,
) {
	return withPeerRoomLock(roomId, async () => {
		const db = getDb();
		const now = new Date();

		const outcome = await db.transaction(async (tx) => {
			const [room] = await tx
				.select()
				.from(peerInterviewRooms)
				.where(eq(peerInterviewRooms.id, roomId))
				.for("update");
			if (!room) return null;

			await tx
				.update(peerRoomParticipants)
				.set({ liveStatus: "connected", lastHeartbeatAt: now })
				.where(
					and(
						eq(peerRoomParticipants.roomId, roomId),
						eq(peerRoomParticipants.userId, userId),
					),
				);

			let resumedEndsAt: Date | null = null;
			if (room.reconnectParticipantUserId === userId) {
				const remaining = Math.max(
					1,
					room.activeTurnRemainingSeconds ?? room.turnDurationSeconds,
				);
				resumedEndsAt = new Date(now.getTime() + remaining * 1000);

				await tx
					.update(peerRoomTurns)
					.set({
						status: "active",
						pausedAt: null,
						remainingSeconds: remaining,
					})
					.where(
						and(
							eq(peerRoomTurns.roomId, roomId),
							eq(peerRoomTurns.status, "paused_reconnect"),
						),
					);

				await tx
					.update(peerInterviewRooms)
					.set({
						activeTurnEndsAt: resumedEndsAt,
						reconnectParticipantUserId: null,
						reconnectRole: null,
						reconnectDeadlineAt: null,
					})
					.where(eq(peerInterviewRooms.id, roomId));
			}

			return { resumedEndsAt };
		});

		emitToSession(roomId, "session:presence_changed", {
			userId,
			liveStatus: "connected",
		});
		if (outcome?.resumedEndsAt) {
			emitToSession(roomId, "session:reconnect_resumed", {
				participantId: userId,
				turnEndsAt: outcome.resumedEndsAt.toISOString(),
			});
		}
	});
}

export async function handleReconnectTimeout(roomId: string, userId: string) {
	return applyDepartureAndRebuild({
		roomId,
		departedUserId: userId,
		liveStatus: "timed_out",
		leftDeliberately: false,
	});
}

export async function handleDeliberateLeave(roomId: string, userId: string) {
	return applyDepartureAndRebuild({
		roomId,
		departedUserId: userId,
		liveStatus: "left",
		leftDeliberately: true,
	});
}

export async function saveObserverNotes(
	roomId: string,
	userId: string,
	notes: string,
): Promise<{ saved: true }> {
	const db = getDb();
	const [updated] = await db
		.update(peerRoomParticipants)
		.set({ privateObserverNotes: notes })
		.where(
			and(
				eq(peerRoomParticipants.roomId, roomId),
				eq(peerRoomParticipants.userId, userId),
			),
		)
		.returning({ id: peerRoomParticipants.id });

	if (!updated) {
		throw new AppError(
			404,
			"PARTICIPANT_NOT_FOUND",
			"You are not a participant in this room.",
		);
	}
	return { saved: true };
}

export async function reportInterviewIssue(input: {
	reporterUserId: string;
	peerRoomId?: string;
	mockInterviewId?: string;
	category: "technical" | "conduct" | "question";
	description: string;
}): Promise<IssueReportSubmissionResult> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [reviewReq] = await tx
			.insert(reviewRequests)
			.values({
				requestType: "user_report",
				targetType: input.peerRoomId ? "peer_interview_room" : "mock_interview",
				targetId:
					input.peerRoomId ?? input.mockInterviewId ?? input.reporterUserId,
				submittedByUserId: input.reporterUserId,
				status: "open",
				reason: `[${input.category}] ${input.description}`,
			})
			.returning();

		const [report] = await tx
			.insert(interviewIssueReports)
			.values({
				reporterUserId: input.reporterUserId,
				peerRoomId: input.peerRoomId ?? null,
				mockInterviewId: input.mockInterviewId ?? null,
				category: input.category,
				description: input.description,
				reviewRequestId: reviewReq?.id ?? null,
				status: "open",
			})
			.returning();

		if (!report) {
			throw new AppError(
				500,
				"ISSUE_REPORT_FAILED",
				"Failed to submit issue report.",
			);
		}
		return {
			report,
			reviewRequestId: reviewReq?.id ?? null,
		};
	});
}

export async function handleLiveKitWebhook(
	rawBody: string,
	authHeader: string | undefined,
): Promise<{ handled: boolean; event: string }> {
	const verified = await getVideoProvider().verifyWebhook(rawBody, authHeader);
	if (!verified.roomName || !verified.participantIdentity) {
		return { handled: false, event: verified.event };
	}

	const db = getDb();
	const [room] = await db
		.select({ id: peerInterviewRooms.id })
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.livekitRoomName, verified.roomName))
		.limit(1);

	if (!room) {
		return { handled: false, event: verified.event };
	}

	if (verified.event === "participant_left") {
		await handleParticipantDisconnect(room.id, verified.participantIdentity);
		return { handled: true, event: verified.event };
	}
	if (verified.event === "participant_joined") {
		await handleParticipantReconnect(room.id, verified.participantIdentity);
		return { handled: true, event: verified.event };
	}

	return { handled: false, event: verified.event };
}

/**
 * Registers authoritative Socket.IO handlers enforcing room membership &
 * role-scoped snapshots on every WebSocket subscription.
 */
export function registerInterviewSocketHandlers(): void {
	setInterviewSocketHandlers({
		onLobbySubscribe: async (user, roomId) => {
			try {
				const snapshot = await getRoomLobbyState(roomId, user.userId);
				return { allowed: true, snapshot };
			} catch (err) {
				return {
					allowed: false,
					errorMessage:
						err instanceof Error ? err.message : "Lobby access denied.",
				};
			}
		},
		onSessionSubscribe: async (user, roomId) => {
			try {
				await handleParticipantReconnect(roomId, user.userId);
				const snapshot = await getLiveSessionState(roomId, user.userId);
				return { allowed: true, snapshot };
			} catch (peerErr) {
				// Fall back to Professional 1-on-1 Mock Interview authorization & state snapshot
				try {
					const db = getDb();
					const [interview] = await db
						.select()
						.from(mockInterviews)
						.where(
							and(
								eq(mockInterviews.id, roomId),
								eq(mockInterviews.interviewType, "professional"),
							),
						)
						.limit(1);

					if (!interview) {
						throw peerErr;
					}

					const isMentor = interview.interviewerUserId === user.userId;
					const isCandidate = interview.candidateUserId === user.userId;
					if (!isMentor && !isCandidate) {
						return {
							allowed: false,
							errorMessage:
								"Only the assigned mentor and booked candidate can subscribe to this professional interview.",
						};
					}

					const timer = computeProInterviewTimerState(interview);
					const safePrompt = toSafeCandidateQuestionPrompt(
						interview.interviewGuide ?? null,
						interview.currentQuestionIndex,
					);

					return {
						allowed: true,
						snapshot: {
							sessionType: "professional",
							interviewId: interview.id,
							status: interview.status,
							timer,
							mentorJoined: interview.interviewerJoinedAt !== null,
							candidateJoined: interview.candidateJoinedAt !== null,
							currentQuestion: safePrompt,
						},
					};
				} catch (err) {
					return {
						allowed: false,
						errorMessage:
							err instanceof Error ? err.message : "Session access denied.",
					};
				}
			}
		},
		onSessionHeartbeat: async (user, roomId) => {
			const db = getDb();
			await db
				.update(peerRoomParticipants)
				.set({ lastHeartbeatAt: new Date() })
				.where(
					and(
						eq(peerRoomParticipants.roomId, roomId),
						eq(peerRoomParticipants.userId, user.userId),
					),
				);
		},
	});
}

export function generateOpaqueRoomName(prefix = "pv-peer"): string {
	return `${prefix}-${crypto.randomUUID()}`;
}
