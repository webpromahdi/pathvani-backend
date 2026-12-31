import { and, desc, eq, inArray, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	mentorProfiles,
	mentorScorecardDrafts,
	mockInterviews,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	unlockThresholdsPayloadSchema,
} from "../configuration/configuration.validation.js";
import { isMentorCalibrationActive } from "../interview/mentor-management.service.js";
import {
	sanitizeScorecardForViewer,
	submitMentorScorecard,
} from "../interview/professional-interview.service.js";
import {
	calculateScorecardOverallNormalized,
	determineMentorAssessmentLevel,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import type {
	AiDraftAssessmentNoteBody,
	RespondToDisputeBody,
	SaveMentorScorecardDraftBody,
	SubmitCorrectionRequestBody,
	ValidateMentorScorecardBody,
} from "./mentor.validation.js";

const LEVEL_LABELS: Record<1 | 2 | 3 | 4, string> = {
	1: "Insufficient",
	2: "Developing",
	3: "Proficient",
	4: "Advanced",
};

async function loadAssignedProInterview(
	mentorUserId: string,
	interviewId: string,
) {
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
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (interview.interviewerUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only access scorecards for interviews assigned to you.",
		);
	}
	return interview;
}

export async function initOrRecoverMentorScorecard(
	mentorUserId: string,
	interviewId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);
	const { careerTrack: track, activePack } = await getActiveTrackWithPack(
		interview.careerTrackId,
	);

	const [profileRows, trackNodes, draftRows, submittedRows] = await Promise.all(
		[
			db
				.select()
				.from(mentorProfiles)
				.where(eq(mentorProfiles.userId, mentorUserId))
				.limit(1),
			db
				.select({
					id: skillNodes.id,
					name: skillNodes.name,
					nodeType: skillNodes.nodeType,
					isMustHave: skillNodes.isMustHave,
					sortOrder: skillNodes.sortOrder,
				})
				.from(skillNodes)
				.where(eq(skillNodes.careerTrackId, interview.careerTrackId)),
			db
				.select()
				.from(mentorScorecardDrafts)
				.where(
					and(
						eq(mentorScorecardDrafts.interviewId, interview.id),
						eq(mentorScorecardDrafts.mentorUserId, mentorUserId),
					),
				)
				.limit(1),
			db
				.select()
				.from(scorecards)
				.where(
					and(
						eq(scorecards.interviewId, interview.id),
						eq(scorecards.evaluatorUserId, mentorUserId),
						eq(scorecards.scorecardType, "professional"),
					),
				)
				.orderBy(desc(scorecards.submittedAt))
				.limit(1),
		],
	);

	const profile = profileRows[0] ?? null;
	const isCalibrationActive = profile
		? isMentorCalibrationActive(profile, now)
		: false;
	const existingSubmitted = submittedRows[0] ?? null;

	return {
		interviewId: interview.id,
		interviewStatus: interview.status,
		careerTrack: { id: track.id, name: track.name, slug: track.slug },
		pack: { id: activePack.id, version: activePack.version },
		scoringGuide: activePack.scoringGuide,
		mustHaveSkills: trackNodes
			.filter((n) => n.isMustHave)
			.map((n) => ({ skillNodeId: n.id, skillName: n.name })),
		recommendedTopics: trackNodes
			.filter((n) => n.nodeType === "topic" || n.nodeType === "skill")
			.map((n) => ({
				id: n.id,
				name: n.name,
				nodeType: n.nodeType,
			})),
		mentorEligibility: {
			isCalibrationActive,
			canSubmitQualifyingScorecard: isCalibrationActive && !existingSubmitted,
			blockReason: existingSubmitted
				? "SCORECARD_ALREADY_SUBMITTED"
				: !isCalibrationActive
					? "MENTOR_NOT_CALIBRATED"
					: null,
		},
		draft: draftRows[0]
			? {
					id: draftRows[0].id,
					payload: draftRows[0].payload,
					updatedAt: draftRows[0].updatedAt.toISOString(),
					submittedScorecardId: draftRows[0].submittedScorecardId,
				}
			: null,
		submittedScorecard: existingSubmitted
			? sanitizeScorecardForViewer(existingSubmitted, mentorUserId)
			: null,
	};
}

export async function saveMentorScorecardDraft(
	mentorUserId: string,
	interviewId: string,
	input: SaveMentorScorecardDraftBody,
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);

	const [existingSubmitted] = await db
		.select({ id: scorecards.id })
		.from(scorecards)
		.where(
			and(
				eq(scorecards.interviewId, interview.id),
				eq(scorecards.evaluatorUserId, mentorUserId),
				eq(scorecards.scorecardType, "professional"),
			),
		)
		.limit(1);

	if (existingSubmitted) {
		throw new AppError(
			409,
			"SCORECARD_ALREADY_SUBMITTED",
			"Submitted scorecards are immutable; drafts cannot be saved after final submission.",
		);
	}

	const [existingDraft] = await db
		.select()
		.from(mentorScorecardDrafts)
		.where(
			and(
				eq(mentorScorecardDrafts.interviewId, interview.id),
				eq(mentorScorecardDrafts.mentorUserId, mentorUserId),
			),
		)
		.limit(1);

	const mergedPayload = {
		criteriaScores: input.criteriaScores,
		strength: input.strength,
		improvementPoint: input.improvementPoint,
		assessmentNote: input.assessmentNote,
		mustHaveFlags: input.mustHaveFlags,
		recommendedTopicIds: input.recommendedTopicIds,
		...(input.privateDeliveryFeedback !== undefined
			? { privateDeliveryFeedback: input.privateDeliveryFeedback }
			: {}),
		...(existingDraft?.payload.aiDraftNote
			? { aiDraftNote: existingDraft.payload.aiDraftNote }
			: {}),
		...(existingDraft?.payload.aiDraftGeneratedAt
			? { aiDraftGeneratedAt: existingDraft.payload.aiDraftGeneratedAt }
			: {}),
	};

	const [saved] = await db
		.insert(mentorScorecardDrafts)
		.values({
			interviewId: interview.id,
			mentorUserId,
			payload: mergedPayload,
		})
		.onConflictDoUpdate({
			target: [
				mentorScorecardDrafts.interviewId,
				mentorScorecardDrafts.mentorUserId,
			],
			set: {
				payload: mergedPayload,
				updatedAt: new Date(),
			},
		})
		.returning();

	return saved;
}

export async function generateAiAssessmentNoteDraft(
	mentorUserId: string,
	interviewId: string,
	input: AiDraftAssessmentNoteBody,
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);
	const [track] = await db
		.select({ name: careerTracks.name })
		.from(careerTracks)
		.where(eq(careerTracks.id, interview.careerTrackId))
		.limit(1);

	const aiResult = await aiGatewayService.executeWorkflow({
		workflow: "mentor_scorecard_note_draft",
		actorUserId: mentorUserId,
		careerTrackId: interview.careerTrackId,
		input: {
			careerTrackTitle: track?.name ?? "Career Track",
			criteriaScores: input.criteriaScores.map((c) => ({
				criterionName: c.criterionName,
				level: c.level,
				levelLabel: LEVEL_LABELS[c.level],
			})),
			strength: input.strength,
			improvementPoint: input.improvementPoint,
			mustHaveFlags: input.mustHaveFlags.map((f) => f.skillName),
			mentorKeyObservations: input.mentorKeyObservations,
		},
	});

	const nowIso = new Date().toISOString();
	// Persist AI draft suggestion onto draft record if not yet submitted
	const [existingDraft] = await db
		.select()
		.from(mentorScorecardDrafts)
		.where(
			and(
				eq(mentorScorecardDrafts.interviewId, interview.id),
				eq(mentorScorecardDrafts.mentorUserId, mentorUserId),
			),
		)
		.limit(1);

	if (!existingDraft?.submittedScorecardId) {
		const nextPayload = {
			criteriaScores:
				existingDraft?.payload.criteriaScores ?? input.criteriaScores,
			strength: existingDraft?.payload.strength ?? input.strength ?? "",
			improvementPoint:
				existingDraft?.payload.improvementPoint ?? input.improvementPoint ?? "",
			assessmentNote: existingDraft?.payload.assessmentNote ?? "",
			mustHaveFlags:
				existingDraft?.payload.mustHaveFlags ?? input.mustHaveFlags,
			recommendedTopicIds: existingDraft?.payload.recommendedTopicIds ?? [],
			aiDraftNote: aiResult.data.draftAssessmentNote,
			aiDraftGeneratedAt: nowIso,
		};

		await db
			.insert(mentorScorecardDrafts)
			.values({
				interviewId: interview.id,
				mentorUserId,
				payload: nextPayload,
			})
			.onConflictDoUpdate({
				target: [
					mentorScorecardDrafts.interviewId,
					mentorScorecardDrafts.mentorUserId,
				],
				set: {
					payload: nextPayload,
					updatedAt: new Date(),
				},
			});
	}

	return {
		...aiResult.data,
		packId: aiResult.metadata.packId,
		packVersion: aiResult.metadata.packVersion,
		requiresMentorApproval: true as const,
		generatedAt: nowIso,
	};
}

export async function validateMentorScorecardDryRun(
	mentorUserId: string,
	interviewId: string,
	input: ValidateMentorScorecardBody,
	now: Date = new Date(),
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);

	const [profileRows, existingSubmitted] = await Promise.all([
		db
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentorUserId))
			.limit(1),
		db
			.select({ id: scorecards.id })
			.from(scorecards)
			.where(
				and(
					eq(scorecards.interviewId, interview.id),
					eq(scorecards.evaluatorUserId, mentorUserId),
					eq(scorecards.scorecardType, "professional"),
				),
			)
			.limit(1),
	]);

	const profile = profileRows[0] ?? null;
	const isCalibrationActive = profile
		? isMentorCalibrationActive(profile, now)
		: false;

	const normalizedCriteria: ScorecardCriteriaJson = input.criteriaScores.map(
		(c) => ({
			criterionKey: c.criterionKey,
			criterionName: c.criterionName,
			level: c.level,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[c.level],
			weight: c.weight,
			...(c.skillNodeId ? { skillNodeId: c.skillNodeId } : {}),
		}),
	);
	const overallNormalized =
		calculateScorecardOverallNormalized(normalizedCriteria);

	let thresholds = DEFAULT_CONFIGURATION_PAYLOADS.unlock_thresholds;
	try {
		const cfg = await getActiveConfiguration("unlock_thresholds", null);
		const parsed = unlockThresholdsPayloadSchema.safeParse(cfg.payload);
		if (parsed.success) thresholds = parsed.data;
	} catch {
		// Default fallback
	}

	const previewAssessmentLevel = determineMentorAssessmentLevel(
		overallNormalized,
		thresholds.mentorAssessmentLevels,
	);

	const blockingIssues: string[] = [];
	if (!isCalibrationActive) {
		blockingIssues.push(
			"Active mentor calibration is required to submit a qualifying scorecard.",
		);
	}
	if (existingSubmitted.length > 0) {
		blockingIssues.push(
			"A scorecard has already been submitted for this interview.",
		);
	}
	if (
		interview.status === "cancelled" ||
		interview.status === "no_show_candidate" ||
		interview.status === "no_show_interviewer" ||
		interview.status === "tech_failure_redo"
	) {
		blockingIssues.push(
			`Interview status "${interview.status}" is not eligible for scorecard submission.`,
		);
	}

	return {
		valid: blockingIssues.length === 0,
		blockingIssues,
		preview: {
			criteriaCount: normalizedCriteria.length,
			overallNormalized,
			assessmentLevel: previewAssessmentLevel,
			mustHaveFlagsCount: input.mustHaveFlags.length,
			recommendedTopicsCount: input.recommendedTopicIds.length,
		},
	};
}

export async function submitFinalMentorScorecard(
	mentorUserId: string,
	interviewId: string,
	input: ValidateMentorScorecardBody,
) {
	const saved = await submitMentorScorecard({
		interviewId,
		mentorUserId,
		...input,
	});
	return sanitizeScorecardForViewer(saved, mentorUserId);
}

export async function getSubmittedScorecardDetail(
	mentorUserId: string,
	scorecardId: string,
) {
	const db = getDb();
	const [card] = await db
		.select()
		.from(scorecards)
		.where(eq(scorecards.id, scorecardId))
		.limit(1);

	if (!card) {
		throw new AppError(404, "SCORECARD_NOT_FOUND", "Scorecard not found.");
	}
	if (card.evaluatorUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only inspect scorecards you submitted.",
		);
	}

	const [correctionChain, relatedReviews] = await Promise.all([
		card.interviewId
			? db
					.select({
						id: scorecards.id,
						supersedesId: scorecards.supersedesId,
						overallNormalized: scorecards.overallNormalized,
						correctionReason: scorecards.correctionReason,
						evaluatorUserId: scorecards.evaluatorUserId,
						submittedAt: scorecards.submittedAt,
					})
					.from(scorecards)
					.where(
						and(
							eq(scorecards.interviewId, card.interviewId),
							eq(scorecards.scorecardType, "professional"),
						),
					)
					.orderBy(desc(scorecards.submittedAt))
			: Promise.resolve([]),
		db
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.targetType, "scorecard"),
					eq(reviewRequests.targetId, card.id),
					inArray(reviewRequests.requestType, [
						"score_dispute",
						"scorecard_correction",
					]),
				),
			)
			.orderBy(desc(reviewRequests.createdAt)),
	]);

	return {
		scorecard: sanitizeScorecardForViewer(card, mentorUserId),
		correctionHistory: correctionChain.map((c) => ({
			...c,
			overallNormalized: Number(c.overallNormalized),
			submittedAt: c.submittedAt.toISOString(),
		})),
		reviewRequests: relatedReviews,
	};
}

export async function submitScorecardCorrectionRequest(
	mentorUserId: string,
	scorecardId: string,
	input: SubmitCorrectionRequestBody,
) {
	const db = getDb();
	const [card] = await db
		.select()
		.from(scorecards)
		.where(
			and(
				eq(scorecards.id, scorecardId),
				eq(scorecards.scorecardType, "professional"),
			),
		)
		.limit(1);

	if (!card) {
		throw new AppError(404, "SCORECARD_NOT_FOUND", "Scorecard not found.");
	}
	if (card.evaluatorUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only request corrections for scorecards you submitted.",
		);
	}

	const [existingOpen] = await db
		.select({ id: reviewRequests.id })
		.from(reviewRequests)
		.where(
			and(
				eq(reviewRequests.requestType, "scorecard_correction"),
				eq(reviewRequests.targetType, "scorecard"),
				eq(reviewRequests.targetId, card.id),
				inArray(reviewRequests.status, ["open", "in_review"]),
			),
		)
		.limit(1);

	if (existingOpen) {
		throw new AppError(
			409,
			"CORRECTION_REQUEST_ALREADY_OPEN",
			"A scorecard correction request is already open for this scorecard.",
		);
	}

	return db.transaction(async (tx) => {
		const [created] = await tx
			.insert(reviewRequests)
			.values({
				requestType: "scorecard_correction",
				targetType: "scorecard",
				targetId: card.id,
				submittedByUserId: mentorUserId,
				status: "open",
				reason: input.reason,
				payload: {
					initiatedByRole: "mentor",
					interviewId: card.interviewId,
					proposedCriteriaScores: input.proposedCriteriaScores ?? null,
					proposedStrength: input.proposedStrength ?? null,
					proposedImprovementPoint: input.proposedImprovementPoint ?? null,
					proposedAssessmentNote: input.proposedAssessmentNote ?? null,
				},
			})
			.returning();

		if (!created) {
			throw new AppError(
				500,
				"CORRECTION_REQUEST_FAILED",
				"Failed to create scorecard correction request.",
			);
		}

		await recordAuditLog(
			{
				category: "score_correction",
				actorUserId: mentorUserId,
				targetType: "scorecard",
				targetId: card.id,
				action: "mentor_scorecard_correction_requested",
				metadata: {
					reviewRequestId: created.id,
				},
			},
			tx,
		);

		return created;
	});
}

export async function respondToScorecardDispute(
	mentorUserId: string,
	reviewRequestId: string,
	input: RespondToDisputeBody,
) {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const [dispute] = await tx
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.id, reviewRequestId),
					eq(reviewRequests.requestType, "score_dispute"),
					eq(reviewRequests.targetType, "scorecard"),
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
				"Cannot respond to a closed dispute.",
			);
		}

		const [card] = await tx
			.select({
				id: scorecards.id,
				evaluatorUserId: scorecards.evaluatorUserId,
			})
			.from(scorecards)
			.where(
				and(
					eq(scorecards.id, dispute.targetId),
					or(
						eq(scorecards.evaluatorUserId, mentorUserId),
						eq(scorecards.scorecardType, "professional"),
					),
				),
			)
			.limit(1);

		if (!card || card.evaluatorUserId !== mentorUserId) {
			throw new AppError(
				403,
				"FORBIDDEN_ROLE",
				"You can only respond to disputes on scorecards you submitted.",
			);
		}

		const nextPayload = {
			...(dispute.payload ?? {}),
			mentorResponse: {
				mentorUserId,
				responseText: input.responseText,
				supportsCorrection: input.supportsCorrection,
				respondedAt: now.toISOString(),
			},
		};

		const [updated] = await tx
			.update(reviewRequests)
			.set({ payload: nextPayload })
			.where(eq(reviewRequests.id, dispute.id))
			.returning();

		await recordAuditLog(
			{
				category: "score_correction",
				actorUserId: mentorUserId,
				targetType: "review_request",
				targetId: dispute.id,
				action: "mentor_dispute_response_recorded",
				metadata: {
					scorecardId: card.id,
					supportsCorrection: input.supportsCorrection,
				},
			},
			tx,
		);

		return updated ?? dispute;
	});
}

export const mentorScorecardService = {
	initOrRecoverMentorScorecard,
	saveMentorScorecardDraft,
	generateAiAssessmentNoteDraft,
	validateMentorScorecardDryRun,
	submitFinalMentorScorecard,
	getSubmittedScorecardDetail,
	submitScorecardCorrectionRequest,
	respondToScorecardDispute,
};
