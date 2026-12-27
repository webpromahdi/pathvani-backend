import { and, desc, eq, inArray, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	mockInterviews,
	type PeerScorecardDraft,
	type PeerScorecardDraftPayloadJson,
	peerInterviewRooms,
	peerRoomTurns,
	peerScorecardDrafts,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import {
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../../utils/dhaka-date.js";
import { syncTargetedReviewItems } from "../career-quest/career-quest-review.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import { appendLedgerEntry } from "../scoring/score-ledger.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import { recordCompletedActivityInternal } from "../sprint/sprint-activity.service.js";
import type {
	ScorecardWithDisputeView,
	ScoringLevelKey,
} from "./interview.types.js";
import { evaluatePeerScorecardFeedbackQuality } from "./interview-ai.service.js";
import {
	loadPracticeCreditsConfig,
	recordPracticeCreditEvent,
} from "./practice-credit.service.js";

const LEVEL_KEY_TO_NUM: Record<ScoringLevelKey, 1 | 2 | 3 | 4> = {
	developing: 1,
	approaching: 2,
	proficient: 3,
	strong: 4,
};

export function buildPeerScorecardCriteriaFromLevels(input: {
	technicalAccuracy: ScoringLevelKey;
	conceptualUnderstanding: ScoringLevelKey;
	logicalReasoning: ScoringLevelKey;
	communicationClarity: ScoringLevelKey;
}): { criteria: ScorecardCriteriaJson; overallNormalized: number } {
	const defs: Array<{ key: string; name: string; value: ScoringLevelKey }> = [
		{
			key: "technical_accuracy",
			name: "Technical Accuracy",
			value: input.technicalAccuracy,
		},
		{
			key: "conceptual_understanding",
			name: "Conceptual Understanding",
			value: input.conceptualUnderstanding,
		},
		{
			key: "logical_reasoning",
			name: "Logical Reasoning",
			value: input.logicalReasoning,
		},
		{
			key: "communication_clarity",
			name: "Communication Clarity",
			value: input.communicationClarity,
		},
	];

	const criteria: ScorecardCriteriaJson = defs.map((def) => {
		const level = LEVEL_KEY_TO_NUM[def.value];
		return {
			criterionKey: def.key,
			criterionName: def.name,
			level,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[level],
			weight: 1,
		};
	});

	return {
		criteria,
		overallNormalized: calculateScorecardOverallNormalized(criteria),
	};
}

export async function savePeerScorecardDraft(input: {
	roomId: string;
	turnId: string;
	evaluatorUserId: string;
	payload: PeerScorecardDraftPayloadJson;
}): Promise<PeerScorecardDraft> {
	const db = getDb();
	const [turn] = await db
		.select()
		.from(peerRoomTurns)
		.where(
			and(
				eq(peerRoomTurns.id, input.turnId),
				eq(peerRoomTurns.roomId, input.roomId),
			),
		)
		.limit(1);

	if (!turn) {
		throw new AppError(404, "TURN_NOT_FOUND", "Turn not found.");
	}
	if (turn.interviewerUserId !== input.evaluatorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"Only this turn's interviewer may save a scorecard draft.",
		);
	}

	const [existing] = await db
		.select()
		.from(peerScorecardDrafts)
		.where(
			and(
				eq(peerScorecardDrafts.turnId, input.turnId),
				eq(peerScorecardDrafts.evaluatorUserId, input.evaluatorUserId),
			),
		)
		.limit(1);

	if (existing?.submittedScorecardId) {
		throw new AppError(
			409,
			"SCORECARD_ALREADY_SUBMITTED",
			"This scorecard has already been submitted and is immutable.",
		);
	}

	if (existing) {
		const [updated] = await db
			.update(peerScorecardDrafts)
			.set({ payload: input.payload })
			.where(eq(peerScorecardDrafts.id, existing.id))
			.returning();
		if (updated) return updated;
	}

	const [inserted] = await db
		.insert(peerScorecardDrafts)
		.values({
			roomId: input.roomId,
			turnId: input.turnId,
			evaluatorUserId: input.evaluatorUserId,
			candidateUserId: turn.candidateUserId,
			payload: input.payload,
		})
		.returning();

	if (!inserted) {
		throw new AppError(
			500,
			"DRAFT_SAVE_FAILED",
			"Failed to save scorecard draft.",
		);
	}
	return inserted;
}

export async function submitPeerScorecard(input: {
	roomId: string;
	turnId: string;
	evaluatorUserId: string;
	overallLevel: ScoringLevelKey;
	technicalAccuracy: ScoringLevelKey;
	conceptualUnderstanding: ScoringLevelKey;
	logicalReasoning: ScoringLevelKey;
	communicationClarity: ScoringLevelKey;
	strength: string;
	improvement: string;
	note: string;
	recommendedConcepts: string[];
	recommendedTopicIds: string[];
	idempotencyKey?: string;
}) {
	const db = getDb();
	const now = new Date();
	const todayDhaka = getDhakaDateString(now);

	const [room] = await db
		.select()
		.from(peerInterviewRooms)
		.where(eq(peerInterviewRooms.id, input.roomId))
		.limit(1);
	if (!room) {
		throw new AppError(404, "ROOM_NOT_FOUND", "Interview room not found.");
	}

	const [turn] = await db
		.select()
		.from(peerRoomTurns)
		.where(
			and(
				eq(peerRoomTurns.id, input.turnId),
				eq(peerRoomTurns.roomId, input.roomId),
			),
		)
		.limit(1);
	if (!turn) {
		throw new AppError(404, "TURN_NOT_FOUND", "Turn not found.");
	}
	if (turn.interviewerUserId !== input.evaluatorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"Only the assigned interviewer can submit this scorecard.",
		);
	}

	const { criteria, overallNormalized } = buildPeerScorecardCriteriaFromLevels({
		technicalAccuracy: input.technicalAccuracy,
		conceptualUnderstanding: input.conceptualUnderstanding,
		logicalReasoning: input.logicalReasoning,
		communicationClarity: input.communicationClarity,
	});

	const aiQualityCheck = await evaluatePeerScorecardFeedbackQuality({
		actorUserId: input.evaluatorUserId,
		careerTrackId: room.careerTrackId,
		criteriaScores: Object.fromEntries(
			criteria.map((c) => [c.criterionKey, c.level]),
		),
		strength: input.strength,
		improvementPoint: input.improvement,
		assessmentNote: input.note,
	});

	const saved = await db.transaction(async (tx) => {
		let mockInterviewId = turn.mockInterviewId;
		if (!mockInterviewId) {
			const [createdInterview] = await tx
				.insert(mockInterviews)
				.values({
					interviewType: "peer",
					careerTrackId: room.careerTrackId,
					batchId: room.batchId,
					squadId: room.squadId,
					candidateUserId: turn.candidateUserId,
					candidateEnrollmentId: turn.candidateEnrollmentId,
					interviewerUserId: turn.interviewerUserId,
					interviewerEnrollmentId: turn.interviewerEnrollmentId,
					candidateJoinedAt: turn.startedAt ?? now,
					interviewerJoinedAt: turn.startedAt ?? now,
					peerFormat:
						room.mode === "peer_private" ? room.privateFormat : "role_swap",
					status: "completed",
					scheduledStartAt: turn.startedAt ?? now,
					scheduledEndAt: now,
					weekStartDate: getMondayOfDhakaWeek(todayDhaka),
					isScored: turn.isScored,
					peerRoomId: room.id,
					livekitRoomName: room.livekitRoomName,
				})
				.returning();
			mockInterviewId = createdInterview?.id ?? null;
			if (mockInterviewId) {
				await tx
					.update(peerRoomTurns)
					.set({ mockInterviewId })
					.where(eq(peerRoomTurns.id, turn.id));
			}
		}

		if (!mockInterviewId) {
			throw new AppError(
				500,
				"INTERVIEW_RECORD_MISSING",
				"Could not link scorecard to an interview record.",
			);
		}

		const [dup] = await tx
			.select()
			.from(scorecards)
			.where(
				and(
					eq(scorecards.interviewId, mockInterviewId),
					eq(scorecards.evaluatorUserId, input.evaluatorUserId),
				),
			)
			.limit(1);

		if (dup) {
			throw new AppError(
				409,
				"SCORECARD_ALREADY_SUBMITTED",
				"An immutable scorecard has already been submitted for this turn.",
			);
		}

		const [scorecard] = await tx
			.insert(scorecards)
			.values({
				interviewId: mockInterviewId,
				scorecardType: "peer",
				evaluatorUserId: input.evaluatorUserId,
				candidateUserId: turn.candidateUserId,
				candidateEnrollmentId: turn.candidateEnrollmentId,
				careerTrackId: room.careerTrackId,
				packId: room.packId,
				criteriaScores: criteria,
				overallNormalized: overallNormalized.toFixed(3),
				strength: input.strength,
				improvementPoint: input.improvement,
				assessmentNote: input.note || `${input.strength} ${input.improvement}`,
				recommendedTopicIds: input.recommendedTopicIds,
				aiQualityCheck,
				submittedAt: now,
			})
			.returning();

		if (!scorecard) {
			throw new AppError(
				500,
				"SCORECARD_INSERT_FAILED",
				"Failed to persist peer scorecard.",
			);
		}

		await tx
			.update(peerScorecardDrafts)
			.set({ submittedScorecardId: scorecard.id })
			.where(
				and(
					eq(peerScorecardDrafts.turnId, turn.id),
					eq(peerScorecardDrafts.evaluatorUserId, input.evaluatorUserId),
				),
			);

		if (turn.isScored && turn.candidateEnrollmentId) {
			await appendLedgerEntry(
				{
					enrollmentId: turn.candidateEnrollmentId,
					userId: turn.candidateUserId,
					careerTrackId: room.careerTrackId,
					packId: room.packId,
					eventType: "peer_scorecard",
					scorecardId: scorecard.id,
					normalizedScore: overallNormalized,
					evidence: {
						summary: "Peer scorecard evaluated.",
						packVersion: room.packVersion ?? undefined,
						calculationInputs: {
							rawScore: overallNormalized,
							aiQualityCheck,
						},
					},
				},
				tx,
			);
		}

		if (turn.interviewerEnrollmentId) {
			const cfg = await loadPracticeCreditsConfig(tx);
			if (cfg.completedInterviewReward > 0) {
				await recordPracticeCreditEvent(
					{
						enrollmentId: turn.interviewerEnrollmentId,
						userId: turn.interviewerUserId,
						interviewId: mockInterviewId,
						eventType: "interviewer_reward",
						delta: cfg.completedInterviewReward,
						idempotencyKey: `peer-reward:${scorecard.id}`,
						note: "Completed peer interviewer turn and submitted scorecard.",
					},
					tx,
				);
			}
			await recordCompletedActivityInternal(tx, {
				enrollmentId: turn.interviewerEnrollmentId,
				calendarDateDhaka: todayDhaka,
				taskType: "peer_interviewer",
				sourceEntityId: scorecard.id,
				minutesSpent: Math.max(5, Math.round(room.turnDurationSeconds / 60)),
				completedAt: now,
				skipScoreRecalculation: true,
			});
		}

		if (turn.candidateEnrollmentId) {
			await recordCompletedActivityInternal(tx, {
				enrollmentId: turn.candidateEnrollmentId,
				calendarDateDhaka: todayDhaka,
				taskType: "peer_interview",
				sourceEntityId: mockInterviewId,
				minutesSpent: Math.max(5, Math.round(room.turnDurationSeconds / 60)),
				completedAt: now,
				skipScoreRecalculation: true,
			});

			const [candEnrollment] = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, turn.candidateEnrollmentId))
				.limit(1);
			if (candEnrollment) {
				await syncTargetedReviewItems(candEnrollment, now, tx);
			}
		}

		return scorecard;
	});

	if (turn.candidateEnrollmentId) {
		await recalculateEnrollmentScoring(turn.candidateEnrollmentId, {
			asOfDate: now,
		}).catch(() => {});
	}
	if (turn.interviewerEnrollmentId) {
		await recalculateEnrollmentScoring(turn.interviewerEnrollmentId, {
			asOfDate: now,
		}).catch(() => {});
	}

	return saved;
}

export async function listPeerInterviewHistory(input: {
	enrollmentId: string;
	userId: string;
	page: number;
	limit: number;
}): Promise<{
	items: ScorecardWithDisputeView[];
	meta: { page: number; limit: number; total: number; totalPages: number };
}> {
	const db = getDb();
	const offset = (input.page - 1) * input.limit;

	const rows = await db
		.select()
		.from(scorecards)
		.where(
			and(
				eq(scorecards.scorecardType, "peer"),
				or(
					eq(scorecards.candidateUserId, input.userId),
					eq(scorecards.evaluatorUserId, input.userId),
				),
			),
		)
		.orderBy(desc(scorecards.submittedAt));

	const paged = rows.slice(offset, offset + input.limit);
	const scorecardIds = paged.map((r) => r.id);
	const disputes =
		scorecardIds.length > 0
			? await db
					.select()
					.from(reviewRequests)
					.where(
						and(
							eq(reviewRequests.requestType, "score_dispute"),
							eq(reviewRequests.targetType, "scorecard"),
							inArray(reviewRequests.targetId, scorecardIds),
						),
					)
			: [];

	const disputeByCard = new Map(disputes.map((d) => [d.targetId, d]));

	return {
		items: paged.map((scorecard) => {
			const disp = disputeByCard.get(scorecard.id);
			let disputeStatus: ScorecardWithDisputeView["disputeStatus"] = "none";
			if (disp?.status === "open" || disp?.status === "in_review") {
				disputeStatus = "open";
			} else if (disp?.status === "resolved") {
				disputeStatus = "resolved";
			} else if (disp?.status === "rejected") {
				disputeStatus = "dismissed";
			}
			return { scorecard, disputeStatus };
		}),
		meta: {
			page: input.page,
			limit: input.limit,
			total: rows.length,
			totalPages: Math.max(1, Math.ceil(rows.length / input.limit)),
		},
	};
}
