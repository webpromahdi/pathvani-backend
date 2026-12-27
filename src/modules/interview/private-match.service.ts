import crypto from "node:crypto";
import { and, asc, eq, ne } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	type PrivatePracticeRequest,
	peerInterviewRooms,
	peerRoomParticipants,
	peerRoomTurns,
	privatePracticeRequests,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import type { PrivateMatchResult } from "./interview.types.js";
import { generateTopicInterviewQuestionBank } from "./interview-ai.service.js";
import { loadPracticeCreditsConfig } from "./practice-credit.service.js";
import {
	DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
	getPartnerRecentCount,
	loadPartnerHistory4Weeks,
} from "./turn-scheduler.service.js";

export interface MatchableCandidate {
	id: string;
	userId: string;
	squadId: string | null;
	batchId: string | null;
	preferredFormat: "candidate_only" | "interviewer_only" | "role_swap";
	createdAt: Date;
}

function areFormatsCompatible(
	a: MatchableCandidate["preferredFormat"],
	b: MatchableCandidate["preferredFormat"],
): boolean {
	if (a === "role_swap" && b === "role_swap") return true;
	if (a === "candidate_only" && b === "interviewer_only") return true;
	if (a === "interviewer_only" && b === "candidate_only") return true;
	return false;
}

/**
 * Pure matchmaking selector:
 * - Excludes self and incompatible single-role formats.
 * - Strictly prefers same `squadId` over same `batchId`.
 * - Respects the 2-scored-interviews-in-4-weeks partner cap when eligible.
 */
export function selectBestPrivateMatchCandidate<
	T extends MatchableCandidate,
>(params: {
	requester: {
		userId: string;
		squadId: string | null;
		batchId: string | null;
		preferredFormat: MatchableCandidate["preferredFormat"];
	};
	candidates: readonly T[];
	partnerHistory4Weeks?: Readonly<Record<string, number>>;
	maxScoredSamePartner?: number;
}): { candidate: T; source: "squad" | "batch" } | null {
	const {
		requester,
		candidates,
		partnerHistory4Weeks = {},
		maxScoredSamePartner = DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
	} = params;

	const eligible = candidates
		.filter((c) => c.userId !== requester.userId)
		.filter((c) =>
			areFormatsCompatible(requester.preferredFormat, c.preferredFormat),
		)
		.filter(
			(c) =>
				getPartnerRecentCount(
					requester.userId,
					c.userId,
					partnerHistory4Weeks,
				) < maxScoredSamePartner,
		)
		.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

	if (requester.squadId) {
		const squadMatch = eligible.find((c) => c.squadId === requester.squadId);
		if (squadMatch) {
			return { candidate: squadMatch, source: "squad" };
		}
	}

	if (requester.batchId) {
		const batchMatch = eligible.find((c) => c.batchId === requester.batchId);
		if (batchMatch) {
			return { candidate: batchMatch, source: "batch" };
		}
	}

	const fallback = eligible[0];
	return fallback ? { candidate: fallback, source: "batch" } : null;
}

export async function requestPrivatePracticeMatch(input: {
	enrollmentId: string;
	userId: string;
	topicSkillNodeId: string;
	difficulty: "beginner" | "intermediate" | "advanced";
	format: "candidate_only" | "interviewer_only" | "role_swap";
	preferredStartAt: string;
}): Promise<PrivateMatchResult> {
	const db = getDb();
	const [enrollment] = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, input.enrollmentId))
		.limit(1);

	if (!enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const startAt = new Date(input.preferredStartAt);

	return db.transaction(async (tx) => {
		const openCandidates = await tx
			.select()
			.from(privatePracticeRequests)
			.where(
				and(
					eq(privatePracticeRequests.careerTrackId, enrollment.careerTrackId),
					eq(privatePracticeRequests.status, "searching"),
					ne(privatePracticeRequests.userId, input.userId),
				),
			)
			.orderBy(asc(privatePracticeRequests.createdAt))
			.for("update");

		const cfg = await loadPracticeCreditsConfig(tx);
		const partnerHistory = await loadPartnerHistory4Weeks(
			[input.userId, ...openCandidates.map((c) => c.userId)],
			enrollment.careerTrackId,
			new Date(),
			tx,
		);

		const match = selectBestPrivateMatchCandidate({
			requester: {
				userId: input.userId,
				squadId: enrollment.squadId,
				batchId: enrollment.batchId,
				preferredFormat: input.format,
			},
			candidates: openCandidates,
			partnerHistory4Weeks: partnerHistory,
			maxScoredSamePartner:
				cfg.maxScoredInterviewsSamePartnerIn28Days ??
				DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
		});

		const [createdRequest] = await tx
			.insert(privatePracticeRequests)
			.values({
				enrollmentId: enrollment.id,
				userId: input.userId,
				careerTrackId: enrollment.careerTrackId,
				batchId: enrollment.batchId,
				squadId: enrollment.squadId,
				topicSkillNodeId: input.topicSkillNodeId,
				difficulty: input.difficulty,
				preferredFormat: input.format,
				preferredStartAt: startAt,
				status: match ? "matched" : "searching",
				matchedSource: match?.source ?? null,
			})
			.returning();

		if (!createdRequest) {
			throw new AppError(
				500,
				"PRIVATE_MATCH_CREATE_FAILED",
				"Failed to create private practice request.",
			);
		}

		if (!match) {
			return {
				request: createdRequest,
				matchedRoom: null,
				matchedSource: null,
			};
		}

		const questionBank = await generateTopicInterviewQuestionBank({
			actorUserId: input.userId,
			careerTrackId: enrollment.careerTrackId,
			topicSkillNodeId: input.topicSkillNodeId,
			difficulty: input.difficulty,
			durationMinutes: input.format === "role_swap" ? 20 : 10,
		});

		const roomStart = match.candidate.preferredStartAt;
		const [room] = await tx
			.insert(peerInterviewRooms)
			.values({
				mode: "peer_private",
				careerTrackId: enrollment.careerTrackId,
				batchId: enrollment.batchId,
				squadId: match.source === "squad" ? enrollment.squadId : null,
				topicSkillNodeId: input.topicSkillNodeId,
				packId: questionBank.packId,
				packVersion: questionBank.packVersion,
				roomLabel: "Private 1-on-1 Practice",
				capacity: 2,
				difficulty: input.difficulty,
				privateFormat: input.format,
				turnDurationSeconds: 600,
				reconnectWindowSeconds: 60,
				scheduledStartAt: roomStart,
				cutoffAt: roomStart,
				status: "finalized",
				scheduleRevision: 1,
				scheduleStatus: "ready",
				isScored: true,
				livekitRoomName: `pv-private-${crypto.randomUUID()}`,
				questionBank,
				createdBy: input.userId,
			})
			.returning();

		if (!room) {
			throw new AppError(
				500,
				"PRIVATE_ROOM_CREATE_FAILED",
				"Failed to create private 1-on-1 room.",
			);
		}

		await tx.insert(peerRoomParticipants).values([
			{
				roomId: room.id,
				userId: input.userId,
				enrollmentId: enrollment.id,
				seatNumber: 1,
				consentedToShared: true,
				consentedAt: new Date(),
				lobbyStatus: "ready",
				liveStatus: "not_joined",
			},
			{
				roomId: room.id,
				userId: match.candidate.userId,
				enrollmentId: match.candidate.enrollmentId,
				seatNumber: 2,
				consentedToShared: true,
				consentedAt: new Date(),
				lobbyStatus: "ready",
				liveStatus: "not_joined",
			},
		]);

		const firstQuestionId = questionBank.questions[0]?.id ?? "q-1";
		const secondQuestionId = questionBank.questions[1]?.id ?? firstQuestionId;

		if (input.format === "role_swap") {
			await tx.insert(peerRoomTurns).values([
				{
					id: crypto.randomUUID(),
					roomId: room.id,
					revision: 1,
					turnNumber: 1,
					interviewerUserId: input.userId,
					candidateUserId: match.candidate.userId,
					interviewerEnrollmentId: enrollment.id,
					candidateEnrollmentId: match.candidate.enrollmentId,
					questionId: firstQuestionId,
					status: "upcoming",
					isScored: true,
					isFinalTurn: false,
				},
				{
					id: crypto.randomUUID(),
					roomId: room.id,
					revision: 1,
					turnNumber: 2,
					interviewerUserId: match.candidate.userId,
					candidateUserId: input.userId,
					interviewerEnrollmentId: match.candidate.enrollmentId,
					candidateEnrollmentId: enrollment.id,
					questionId: secondQuestionId,
					status: "upcoming",
					isScored: true,
					isFinalTurn: true,
				},
			]);
		} else {
			const interviewerIsRequester = input.format === "interviewer_only";
			await tx.insert(peerRoomTurns).values({
				id: crypto.randomUUID(),
				roomId: room.id,
				revision: 1,
				turnNumber: 1,
				interviewerUserId: interviewerIsRequester
					? input.userId
					: match.candidate.userId,
				candidateUserId: interviewerIsRequester
					? match.candidate.userId
					: input.userId,
				interviewerEnrollmentId: interviewerIsRequester
					? enrollment.id
					: match.candidate.enrollmentId,
				candidateEnrollmentId: interviewerIsRequester
					? match.candidate.enrollmentId
					: enrollment.id,
				questionId: firstQuestionId,
				status: "upcoming",
				isScored: true,
				isFinalTurn: true,
			});
		}

		const [updatedRequest] = await tx
			.update(privatePracticeRequests)
			.set({ matchedRoomId: room.id })
			.where(eq(privatePracticeRequests.id, createdRequest.id))
			.returning();

		await tx
			.update(privatePracticeRequests)
			.set({
				status: "matched",
				matchedRoomId: room.id,
				matchedSource: match.source,
			})
			.where(eq(privatePracticeRequests.id, match.candidate.id));

		return {
			request: updatedRequest ?? createdRequest,
			matchedRoom: room,
			matchedSource: match.source,
		};
	});
}

export async function cancelPrivatePracticeMatch(input: {
	enrollmentId: string;
	requestId: string;
	userId: string;
}): Promise<PrivatePracticeRequest> {
	const db = getDb();
	const [updated] = await db
		.update(privatePracticeRequests)
		.set({ status: "cancelled" })
		.where(
			and(
				eq(privatePracticeRequests.id, input.requestId),
				eq(privatePracticeRequests.enrollmentId, input.enrollmentId),
				eq(privatePracticeRequests.userId, input.userId),
				eq(privatePracticeRequests.status, "searching"),
			),
		)
		.returning();

	if (!updated) {
		throw new AppError(
			404,
			"PRIVATE_MATCH_NOT_FOUND",
			"No active searching private practice request found.",
		);
	}
	return updated;
}
