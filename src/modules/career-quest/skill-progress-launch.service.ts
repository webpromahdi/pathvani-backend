import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type SkillNode, skillNodes } from "../../db/schema/career-track.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	type MissionAttempt,
	type MissionGeneration,
	missionAttempts,
	type QuestMission,
	questMissions,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import { getDhakaDateString } from "../../utils/dhaka-date.js";
import type { LaunchSkillProgressTopicBody } from "./career-quest.validation.js";
import { careerQuestAiService } from "./career-quest-ai.service.js";
import {
	careerQuestAttemptService,
	evaluateMissionLockState,
} from "./career-quest-attempt.service.js";
import { resolveEffectiveReviewItemStatus } from "./career-quest-review.service.js";
import type { SkillTopicActionType } from "./skill-progress.helper.js";

export interface TopicMissionCandidateResult {
	mission: QuestMission;
	resumedAttemptId: string | null;
}

export interface SerializedGenerationSummary {
	id: string;
	status: MissionGeneration["status"];
	stage: string | null;
	targetMissionId: string | null;
	packId: string | null;
	packVersion: string | null;
	promptVersion: string | null;
	generatorMode: MissionGeneration["generatorMode"];
	errorCode: string | null;
	errorMessage: string | null;
	startedAt: string;
	completedAt: string | null;
}

export interface LaunchSkillProgressTopicResponse {
	topicNodeId: string;
	actionType: SkillTopicActionType;
	missionId: string | null;
	reviewItemId: string | null;
	resumedAttemptId: string | null;
	generation: SerializedGenerationSummary | null;
	destinationPath: string | null;
}

function serializeGeneration(
	generation: MissionGeneration,
): SerializedGenerationSummary {
	return {
		id: generation.id,
		status: generation.status,
		stage: generation.stage,
		targetMissionId: generation.targetMissionId,
		packId: generation.packId,
		packVersion: generation.packVersion,
		promptVersion: generation.promptVersion,
		generatorMode: generation.generatorMode,
		errorCode: generation.errorCode,
		errorMessage: generation.errorMessage,
		startedAt: generation.startedAt.toISOString(),
		completedAt: generation.completedAt
			? generation.completedAt.toISOString()
			: null,
	};
}

function buildDestinationPath(
	missionId: string | null,
	actionType: SkillTopicActionType,
): string | null {
	if (!missionId) return null;
	return `/learner/career-quest/missions/${missionId}?from=skill-progress&mode=${actionType}`;
}

/**
 * Pure deterministic mission candidate selector for a topic launch:
 * 1. Active `in_progress` attempt's approved mission
 * 2. First uncompleted approved mission matching preferred type (`review` for review, `standard` for practice/explore)
 * 3. Lowest-best-score completed approved mission for reinforcement
 * 4. null -> caller invokes RKP-grounded AI mission generation
 */
export function selectTopicMissionCandidate(params: {
	actionType: SkillTopicActionType;
	topicMissions: readonly QuestMission[];
	attempts: readonly MissionAttempt[];
}): TopicMissionCandidateResult | null {
	const { actionType, topicMissions, attempts } = params;
	if (topicMissions.length === 0) {
		return null;
	}

	const approvedEligible = topicMissions.filter(
		(m) =>
			m.reviewStatus === "approved" &&
			(m.missionType === "standard" || m.missionType === "review"),
	);
	if (approvedEligible.length === 0) {
		return null;
	}

	const attemptsByMissionId = new Map<string, MissionAttempt[]>();
	for (const a of attempts) {
		const bucket = attemptsByMissionId.get(a.missionId) ?? [];
		bucket.push(a);
		attemptsByMissionId.set(a.missionId, bucket);
	}

	// 1. Active in_progress attempt takes highest priority
	for (const mission of approvedEligible) {
		const activeAttempt = (attemptsByMissionId.get(mission.id) ?? []).find(
			(a) => a.status === "in_progress",
		);
		if (activeAttempt) {
			return { mission, resumedAttemptId: activeAttempt.id };
		}
	}

	const preferredType: QuestMission["missionType"] =
		actionType === "review" ? "review" : "standard";
	const orderedPreferred = [
		...approvedEligible.filter((m) => m.missionType === preferredType),
		...approvedEligible.filter((m) => m.missionType !== preferredType),
	];

	// 2. First uncompleted approved mission matching preferred type
	for (const mission of orderedPreferred) {
		const completed = (attemptsByMissionId.get(mission.id) ?? []).some(
			(a) => a.status === "submitted" || a.status === "evaluated",
		);
		if (!completed) {
			return { mission, resumedAttemptId: null };
		}
	}

	// 3. Lowest-best-score completed mission for reinforcement
	let bestCandidate: QuestMission | null = null;
	let lowestBestScore = Number.POSITIVE_INFINITY;
	for (const mission of orderedPreferred) {
		const completedAttempts = (
			attemptsByMissionId.get(mission.id) ?? []
		).filter(
			(a) =>
				(a.status === "submitted" || a.status === "evaluated") &&
				a.score !== null,
		);
		const bestScore =
			completedAttempts.length > 0
				? Math.max(...completedAttempts.map((a) => Number(a.score)))
				: 0;
		if (bestScore < lowestBestScore) {
			lowestBestScore = bestScore;
			bestCandidate = mission;
		}
	}

	return bestCandidate
		? { mission: bestCandidate, resumedAttemptId: null }
		: null;
}

function isReviewItemScopedToTopic(params: {
	item: typeof targetedReviewItems.$inferSelect;
	topicNode: SkillNode;
	childConceptIds: ReadonlySet<string>;
}): boolean {
	const { item, topicNode, childConceptIds } = params;
	if (item.chapterNodeId === topicNode.id) return true;
	if (item.conceptNodeId && childConceptIds.has(item.conceptNodeId)) {
		return true;
	}
	if (
		item.chapterNodeId === null &&
		item.conceptNodeId === null &&
		item.skillNodeId === topicNode.parentId
	) {
		return true;
	}
	return false;
}

export async function launchSkillProgressTopic(input: {
	enrollment: Enrollment;
	actorUserId: string;
	topicNodeId: string;
	body: LaunchSkillProgressTopicBody;
	headerIdempotencyKey?: string;
	asOfDate?: Date;
}): Promise<{
	statusCode: 200 | 201 | 202;
	data: LaunchSkillProgressTopicResponse;
}> {
	const {
		enrollment,
		actorUserId,
		topicNodeId,
		body,
		headerIdempotencyKey,
		asOfDate = new Date(),
	} = input;
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);

	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

	const topicNode = trackNodes.find(
		(n) => n.id === topicNodeId && n.nodeType === "topic",
	);
	if (!topicNode) {
		throw new AppError(
			404,
			"CHAPTER_NODE_NOT_FOUND",
			"Topic was not found in this Career Track.",
		);
	}

	const childConceptIds = new Set(
		trackNodes
			.filter((n) => n.nodeType === "concept" && n.parentId === topicNode.id)
			.map((n) => n.id),
	);

	// 1. Explicit reviewItemId -> validate ownership + topic scope, delegate to startTargetedReviewMission
	if (body.reviewItemId) {
		const reviewRows = await db
			.select()
			.from(targetedReviewItems)
			.where(
				and(
					eq(targetedReviewItems.id, body.reviewItemId),
					eq(targetedReviewItems.enrollmentId, enrollment.id),
				),
			)
			.limit(1);
		const reviewItem = reviewRows[0];
		if (
			!reviewItem ||
			!isReviewItemScopedToTopic({
				item: reviewItem,
				topicNode,
				childConceptIds,
			})
		) {
			throw new AppError(
				404,
				"REVIEW_ITEM_NOT_FOUND",
				"Targeted review item was not found for this topic.",
			);
		}

		const started = await careerQuestAttemptService.startTargetedReviewMission(
			enrollment,
			actorUserId,
			reviewItem.id,
		);
		return {
			statusCode: 200,
			data: {
				topicNodeId: topicNode.id,
				actionType: body.actionType,
				missionId: started.missionId,
				reviewItemId: started.reviewItemId,
				resumedAttemptId: started.attempt.id,
				generation: null,
				destinationPath: buildDestinationPath(
					started.missionId,
					body.actionType,
				),
			},
		};
	}

	// 2. actionType === "review" without explicit reviewItemId -> find highest-priority active topic review
	if (body.actionType === "review") {
		const allReviews = await db
			.select()
			.from(targetedReviewItems)
			.where(eq(targetedReviewItems.enrollmentId, enrollment.id));

		const scopedActive = allReviews
			.filter((item) => {
				const effStatus = resolveEffectiveReviewItemStatus(
					item.status,
					item.scheduledFor,
					todayDhaka,
				);
				return (
					(effStatus === "due" || effStatus === "upcoming") &&
					isReviewItemScopedToTopic({
						item,
						topicNode,
						childConceptIds,
					})
				);
			})
			.sort((a, b) => {
				const aDue =
					resolveEffectiveReviewItemStatus(
						a.status,
						a.scheduledFor,
						todayDhaka,
					) === "due"
						? 1
						: 0;
				const bDue =
					resolveEffectiveReviewItemStatus(
						b.status,
						b.scheduledFor,
						todayDhaka,
					) === "due"
						? 1
						: 0;
				return bDue - aDue || b.priority - a.priority;
			});

		const topReview = scopedActive[0];
		if (topReview) {
			const started =
				await careerQuestAttemptService.startTargetedReviewMission(
					enrollment,
					actorUserId,
					topReview.id,
				);
			return {
				statusCode: 200,
				data: {
					topicNodeId: topicNode.id,
					actionType: body.actionType,
					missionId: started.missionId,
					reviewItemId: started.reviewItemId,
					resumedAttemptId: started.attempt.id,
					generation: null,
					destinationPath: buildDestinationPath(
						started.missionId,
						body.actionType,
					),
				},
			};
		}
	}

	// 3. Load approved topic missions and enrollment attempts
	const [topicMissions, enrollmentAttempts] = await Promise.all([
		db
			.select()
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, enrollment.careerTrackId),
					eq(questMissions.chapterNodeId, topicNode.id),
					eq(questMissions.reviewStatus, "approved"),
					inArray(questMissions.missionType, [
						"standard",
						"chapter_checkpoint",
						"review",
					]),
				),
			)
			.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
		db
			.select()
			.from(missionAttempts)
			.where(eq(missionAttempts.enrollmentId, enrollment.id)),
	]);

	const candidate = selectTopicMissionCandidate({
		actionType: body.actionType,
		topicMissions,
		attempts: enrollmentAttempts,
	});

	if (candidate) {
		if (body.actionType === "practice" || body.actionType === "explore") {
			const lock = await evaluateMissionLockState({
				enrollment,
				mission: candidate.mission,
				trackNodes,
				enrollmentAttempts,
				chapterMissions: topicMissions,
			});
			if (lock.isLocked) {
				throw new AppError(
					403,
					"MISSION_LOCKED",
					lock.reason ?? "This topic is currently locked.",
				);
			}
		}

		return {
			statusCode: 200,
			data: {
				topicNodeId: topicNode.id,
				actionType: body.actionType,
				missionId: candidate.mission.id,
				reviewItemId: null,
				resumedAttemptId: candidate.resumedAttemptId,
				generation: null,
				destinationPath: buildDestinationPath(
					candidate.mission.id,
					body.actionType,
				),
			},
		};
	}

	// 4. No existing approved mission -> check sibling chapter checkpoint lock for practice/explore
	if (body.actionType === "practice" || body.actionType === "explore") {
		const siblingTopics = trackNodes
			.filter(
				(n) => n.nodeType === "topic" && n.parentId === topicNode.parentId,
			)
			.sort(
				(a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
			);
		const topicIndex = siblingTopics.findIndex((t) => t.id === topicNode.id);
		const prevTopic = topicIndex > 0 ? siblingTopics[topicIndex - 1] : null;
		if (prevTopic?.isCheckpointRequired) {
			const passed = enrollment.skillMap?.[prevTopic.id]?.checkpointPassed;
			if (!passed) {
				throw new AppError(
					403,
					"MISSION_LOCKED",
					`Pass the Chapter Checkpoint for "${prevTopic.name}" to unlock this topic.`,
				);
			}
		}
	}

	// 5. Generate RKP-grounded mission via Career Quest AI Gateway
	const generated = await careerQuestAiService.generateCareerQuestMission({
		actorUserId,
		careerTrackId: enrollment.careerTrackId,
		enrollment,
		skillNodeId: topicNode.parentId ?? undefined,
		chapterNodeId: topicNode.id,
		missionType: body.actionType === "review" ? "review" : "standard",
		idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
		forceNew: false,
		async: body.async,
	});

	const statusCode: 200 | 201 | 202 =
		body.async && !generated.mission
			? 202
			: generated.reusedExisting
				? 200
				: 201;

	return {
		statusCode,
		data: {
			topicNodeId: topicNode.id,
			actionType: body.actionType,
			missionId: generated.mission?.id ?? null,
			reviewItemId: null,
			resumedAttemptId: null,
			generation: serializeGeneration(generated.generation),
			destinationPath: buildDestinationPath(
				generated.mission?.id ?? null,
				body.actionType,
			),
		},
	};
}

export const skillProgressLaunchService = {
	selectTopicMissionCandidate,
	launchSkillProgressTopic,
};
