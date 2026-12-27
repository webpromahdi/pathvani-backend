import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import { AppError } from "../../utils/app-error.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import { recordScorecardCorrection } from "../scoring/score-ledger.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";

export async function submitScorecardDispute(input: {
	scorecardId: string;
	candidateUserId: string;
	reason: string;
}) {
	const db = getDb();
	const [card] = await db
		.select()
		.from(scorecards)
		.where(eq(scorecards.id, input.scorecardId))
		.limit(1);

	if (!card) {
		throw new AppError(404, "SCORECARD_NOT_FOUND", "Scorecard not found.");
	}
	if (card.candidateUserId !== input.candidateUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"Only the evaluated candidate can dispute this scorecard.",
		);
	}

	const [existingOpen] = await db
		.select()
		.from(reviewRequests)
		.where(
			and(
				eq(reviewRequests.requestType, "score_dispute"),
				eq(reviewRequests.targetType, "scorecard"),
				eq(reviewRequests.targetId, input.scorecardId),
				inArray(reviewRequests.status, ["open", "in_review"]),
			),
		)
		.limit(1);

	if (existingOpen) {
		throw new AppError(
			409,
			"DISPUTE_ALREADY_OPEN",
			"A dispute is already open for this scorecard.",
		);
	}

	const [dispute] = await db
		.insert(reviewRequests)
		.values({
			requestType: "score_dispute",
			targetType: "scorecard",
			targetId: card.id,
			submittedByUserId: input.candidateUserId,
			status: "open",
			reason: input.reason,
		})
		.returning();

	if (!dispute) {
		throw new AppError(
			500,
			"DISPUTE_CREATE_FAILED",
			"Failed to submit scorecard dispute.",
		);
	}
	return dispute;
}

export async function resolveScorecardDisputeAdmin(input: {
	reviewRequestId: string;
	adminUserId: string;
	decision: "dismiss" | "correct";
	resolutionNote: string;
	correctedCriteriaScores?: Array<{
		criterionKey: string;
		criterionName: string;
		level: 1 | 2 | 3 | 4;
		weight: number;
		skillNodeId?: string;
	}>;
	correctedStrength?: string;
	correctedImprovementPoint?: string;
	correctedAssessmentNote?: string;
}) {
	const db = getDb();
	const now = new Date();

	const result = await db.transaction(async (tx) => {
		const [dispute] = await tx
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.id, input.reviewRequestId),
					eq(reviewRequests.requestType, "score_dispute"),
				),
			)
			.for("update");

		if (!dispute) {
			throw new AppError(404, "DISPUTE_NOT_FOUND", "Dispute not found.");
		}
		if (dispute.status === "resolved" || dispute.status === "rejected") {
			throw new AppError(
				409,
				"DISPUTE_ALREADY_CLOSED",
				"This dispute has already been closed.",
			);
		}

		if (input.decision === "dismiss") {
			const [updated] = await tx
				.update(reviewRequests)
				.set({
					status: "rejected",
					assignedAdminId: input.adminUserId,
					resolutionNote: input.resolutionNote,
					resolvedAt: now,
				})
				.where(eq(reviewRequests.id, dispute.id))
				.returning();
			return {
				dispute: updated ?? dispute,
				supersedingScorecard: null,
				enrollmentId: null as string | null,
			};
		}

		const [originalCard] = await tx
			.select()
			.from(scorecards)
			.where(eq(scorecards.id, dispute.targetId))
			.limit(1);

		if (!originalCard) {
			throw new AppError(
				404,
				"SCORECARD_NOT_FOUND",
				"Target scorecard not found.",
			);
		}

		if (
			!input.correctedCriteriaScores ||
			input.correctedCriteriaScores.length < 3
		) {
			throw new AppError(
				422,
				"CORRECTED_CRITERIA_REQUIRED",
				"Provide corrected criteria scores when issuing a scorecard correction.",
			);
		}

		const normalizedCriteria: ScorecardCriteriaJson =
			input.correctedCriteriaScores.map((c) => ({
				criterionKey: c.criterionKey,
				criterionName: c.criterionName,
				level: c.level,
				normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[c.level],
				weight: c.weight,
				...(c.skillNodeId ? { skillNodeId: c.skillNodeId } : {}),
			}));
		const overallNormalized =
			calculateScorecardOverallNormalized(normalizedCriteria);

		const [superseding] = await tx
			.insert(scorecards)
			.values({
				interviewId: originalCard.interviewId,
				scorecardType: originalCard.scorecardType,
				evaluatorUserId: input.adminUserId,
				candidateUserId: originalCard.candidateUserId,
				candidateEnrollmentId: originalCard.candidateEnrollmentId,
				careerTrackId: originalCard.careerTrackId,
				packId: originalCard.packId,
				criteriaScores: normalizedCriteria,
				overallNormalized: overallNormalized.toFixed(3),
				strength: input.correctedStrength ?? originalCard.strength,
				improvementPoint:
					input.correctedImprovementPoint ?? originalCard.improvementPoint,
				assessmentNote:
					input.correctedAssessmentNote ?? originalCard.assessmentNote,
				mustHaveFlags: originalCard.mustHaveFlags,
				recommendedTopicIds: originalCard.recommendedTopicIds,
				privateDeliveryFeedback: originalCard.privateDeliveryFeedback,
				supersedesId: originalCard.id,
				correctionReason: input.resolutionNote,
				submittedAt: now,
			})
			.returning();

		if (!superseding) {
			throw new AppError(
				500,
				"CORRECTION_INSERT_FAILED",
				"Failed to create superseding scorecard row.",
			);
		}

		if (originalCard.candidateEnrollmentId) {
			const [originalLedger] = await tx
				.select()
				.from(scoreLedger)
				.where(eq(scoreLedger.scorecardId, originalCard.id))
				.limit(1);

			if (originalLedger) {
				await recordScorecardCorrection(
					{
						correctsEntryId: originalLedger.id,
						enrollmentId: originalCard.candidateEnrollmentId,
						actorUserId: input.adminUserId,
						newNormalizedScore: overallNormalized,
						correctionReason: input.resolutionNote,
						supersedingScorecardId: superseding.id,
						supersededScorecardId: originalCard.id,
						packId: originalCard.packId,
					},
					tx,
				);
			}
		}

		const [updated] = await tx
			.update(reviewRequests)
			.set({
				status: "resolved",
				assignedAdminId: input.adminUserId,
				resolutionNote: input.resolutionNote,
				resolvedAt: now,
			})
			.where(eq(reviewRequests.id, dispute.id))
			.returning();

		await recordAuditLog(
			{
				category: "score_correction",
				actorUserId: input.adminUserId,
				targetType: "scorecard",
				targetId: superseding.id,
				action: "scorecard_dispute_corrected",
				metadata: {
					supersedesId: originalCard.id,
					reviewRequestId: dispute.id,
					overallNormalized,
				},
			},
			tx,
		);

		return {
			dispute: updated ?? dispute,
			supersedingScorecard: superseding,
			enrollmentId: originalCard.candidateEnrollmentId,
		};
	});

	if (result.enrollmentId) {
		await recalculateEnrollmentScoring(result.enrollmentId, {
			asOfDate: now,
		}).catch(() => {});
	}

	return {
		dispute: result.dispute,
		supersedingScorecard: result.supersedingScorecard,
	};
}
