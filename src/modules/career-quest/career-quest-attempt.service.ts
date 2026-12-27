import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type SkillNode, skillNodes } from "../../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import {
	type AttemptAssistanceEventJson,
	type AttemptEvaluationJson,
	type ChallengeEvaluationDetailJson,
	type MissionAttempt,
	missionAttempts,
	type QuestChallengeRetryVariantJson,
	type QuestMission,
	questMissions,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import { appendLedgerEntry } from "../scoring/score-ledger.service.js";
import {
	getEnrollmentProgress,
	recalculateEnrollmentScoring,
} from "../scoring/scoring.service.js";
import { sprintActivityService } from "../sprint/sprint-activity.service.js";
import type { PlannedTaskType } from "../sprint/sprint.types.js";
import {
	type CareerQuestConfigBundle,
	loadCareerQuestConfigBundle,
} from "./career-quest.config.js";
import {
	evaluateSingleChallengeResponse,
	generateCareerQuestMission,
	generateEquivalentRetryOverrides,
} from "./career-quest-ai.service.js";
import { applyAttemptToTargetedReview } from "./career-quest-review.service.js";
import {
	extractEvaluatedChallengesMap,
	normalizePlayerStage,
	resolveChallengeResponseMode,
	serializeAttemptForLearner,
	serializeMissionForLearner,
} from "./career-quest-serializer.js";
import type {
	AttemptSummaryView,
	CareerQuestAccessState,
	ChallengeEvaluationResponse,
	CheckpointAttemptQuotaInfo,
	MissionCatalogItem,
	MissionCompletionSummaryResponse,
	MissionSessionResponse,
} from "./career-quest.types.js";
import type {
	ChallengeResponsePayload,
	CheckSimplerPracticeBody,
	EvaluateChallengeBody,
	RecordAssistanceBody,
	SaveDraftBody,
	StartAttemptBody,
	SubmitAttemptBody,
} from "./career-quest.validation.js";
import {
	awardXpForAttempt,
	computeCareerRoadSummary,
	getDailyXpEarned,
} from "./career-quest-xp.service.js";

export interface MissionRewardEligibility {
	isApprovedAndValidated: boolean;
	isScoringEligible: boolean;
	canAwardXp: boolean;
	canRecordSprintActivity: boolean;
}

/**
 * Enforces Doc §7.4 & §11.8: unapproved or failed-validation missions never
 * contribute to Mastery, XP, Streak, or active_day Consistency points (F-25).
 */
export function resolveMissionRewardEligibility(
	mission: Pick<QuestMission, "reviewStatus" | "validationStatus">,
	isIndependent: boolean,
): MissionRewardEligibility {
	const isApprovedAndValidated =
		mission.reviewStatus === "approved" &&
		mission.validationStatus === "passed";
	return {
		isApprovedAndValidated,
		isScoringEligible: isIndependent && isApprovedAndValidated,
		canAwardXp: isApprovedAndValidated,
		canRecordSprintActivity: isApprovedAndValidated,
	};
}

export type AttemptStartDecision<
	TAttempt extends { id: string; attemptNumber: number; status: string },
> =
	| { action: "resume"; existingAttempt: TAttempt }
	| {
			action: "create";
			nextAttemptNumber: number;
			isEquivalentRetry: boolean;
	  };

/**
 * Pure transactional decision gate for `startOrResumeAttempt` (F-24):
 * resumes active attempts on `start_or_resume`, rejects `equivalent_retry`
 * while an `in_progress` draft exists (`409 ACTIVE_ATTEMPT_IN_PROGRESS`),
 * and enforces weekly Chapter Checkpoint quota inside row locks.
 */
export function resolveAttemptStartDecision<
	TAttempt extends { id: string; attemptNumber: number; status: string },
>(params: {
	mode: StartAttemptBody["mode"];
	missionType: QuestMission["missionType"];
	existingAttempts: readonly TAttempt[];
	checkpointQuota: CheckpointAttemptQuotaInfo | null;
}): AttemptStartDecision<TAttempt> {
	const existingInProgress =
		params.existingAttempts.find((a) => a.status === "in_progress") ?? null;

	if (existingInProgress) {
		if (params.mode === "start_or_resume") {
			return { action: "resume", existingAttempt: existingInProgress };
		}
		throw new AppError(
			409,
			"ACTIVE_ATTEMPT_IN_PROGRESS",
			"Finish or submit your active in-progress attempt before starting an equivalent retry.",
		);
	}

	if (params.checkpointQuota && !params.checkpointQuota.canAttemptNow) {
		throw new AppError(
			429,
			"CHECKPOINT_WEEKLY_LIMIT_REACHED",
			params.checkpointQuota.blockedReason ??
				"Weekly Chapter Checkpoint attempt limit reached.",
		);
	}

	const maxAttemptNumber = params.existingAttempts.reduce(
		(maxNum, attempt) => Math.max(maxNum, attempt.attemptNumber),
		0,
	);
	const nextAttemptNumber = maxAttemptNumber + 1;
	const isEquivalentRetry =
		params.mode === "equivalent_retry" ||
		(params.missionType === "chapter_checkpoint" && nextAttemptNumber > 1);

	return {
		action: "create",
		nextAttemptNumber,
		isEquivalentRetry,
	};
}

export function buildCareerQuestAccessState(
	enrollment: Enrollment,
	now: Date = new Date(),
): CareerQuestAccessState {
	const activePaid = hasActivePaidPass(enrollment, now);
	const expired =
		isPassExpired(enrollment, now) || enrollment.status === "expired";

	let readOnlyReason: string | null = null;
	if (enrollment.accessTier !== "paid_pass") {
		readOnlyReason =
			"An active 3-Month Pass is required to start or submit Career Quest missions.";
	} else if (!activePaid) {
		readOnlyReason =
			"Your 3-Month Pass has expired. Historical progress remains preserved in read-only mode.";
	}

	return {
		accessTier: enrollment.accessTier,
		enrollmentStatus: enrollment.status,
		hasActivePaidPass: activePaid,
		isPassExpired: expired,
		canStartOrEdit: activePaid,
		readOnlyReason,
		passExpiresAt: enrollment.passExpiresAt
			? enrollment.passExpiresAt.toISOString()
			: null,
	};
}

function technicalAccuracyLabelForScore(
	score: number,
): NonNullable<AttemptEvaluationJson["technicalAccuracyLabel"]> {
	if (score >= 85) {
		return "Strong understanding";
	}
	if (score >= 70) {
		return "Proficient";
	}
	if (score >= 45) {
		return "Developing";
	}
	return "Needs revision";
}

function coerceResponsePayload(
	raw: unknown,
	expectedMode: "single_choice" | "multiple_choice" | "text" | "code_response",
): ChallengeResponsePayload | null {
	if (raw === null || raw === undefined) {
		return null;
	}
	if (typeof raw === "object" && !Array.isArray(raw) && "mode" in raw) {
		const obj = raw as Record<string, unknown>;
		if (
			obj.mode === "single_choice" &&
			typeof obj.selectedOptionId === "string" &&
			obj.selectedOptionId.trim().length > 0
		) {
			return {
				mode: "single_choice",
				selectedOptionId: obj.selectedOptionId.trim(),
			};
		}
		if (
			obj.mode === "multiple_choice" &&
			Array.isArray(obj.selectedOptionIds) &&
			obj.selectedOptionIds.length > 0
		) {
			const ids = obj.selectedOptionIds.filter(
				(x): x is string => typeof x === "string" && x.trim().length > 0,
			);
			if (ids.length > 0) {
				return { mode: "multiple_choice", selectedOptionIds: ids };
			}
		}
		if (
			obj.mode === "text" &&
			typeof obj.answerText === "string" &&
			obj.answerText.trim().length > 0
		) {
			return { mode: "text", answerText: obj.answerText.trim() };
		}
		if (
			obj.mode === "code_response" &&
			typeof obj.code === "string" &&
			obj.code.trim().length > 0
		) {
			return {
				mode: "code_response",
				code: obj.code.trim(),
				...(typeof obj.explanation === "string" &&
				obj.explanation.trim().length > 0
					? { explanation: obj.explanation.trim() }
					: {}),
			};
		}
	}

	// Legacy / simplified draft fallback coercion
	if (
		expectedMode === "single_choice" &&
		typeof raw === "string" &&
		raw.trim()
	) {
		return { mode: "single_choice", selectedOptionId: raw.trim() };
	}
	if (expectedMode === "multiple_choice" && Array.isArray(raw)) {
		const ids = raw.filter(
			(x): x is string => typeof x === "string" && x.trim().length > 0,
		);
		if (ids.length > 0) {
			return { mode: "multiple_choice", selectedOptionIds: ids };
		}
	}
	if (expectedMode === "text" && typeof raw === "string" && raw.trim()) {
		return { mode: "text", answerText: raw.trim() };
	}
	if (
		expectedMode === "code_response" &&
		typeof raw === "string" &&
		raw.trim()
	) {
		return { mode: "code_response", code: raw.trim() };
	}
	return null;
}

export async function evaluateMissionLockState(params: {
	enrollment: Enrollment;
	mission: QuestMission;
	trackNodes: readonly SkillNode[];
	enrollmentAttempts?: readonly MissionAttempt[];
	chapterMissions?: readonly QuestMission[];
}): Promise<{
	isLocked: boolean;
	reason: string | null;
	prerequisiteChapterId: string | null;
	prerequisiteChapterName: string | null;
}> {
	const { enrollment, mission, trackNodes } = params;

	// Daily Quests and Targeted Reviews are never blocked by chapter prerequisites
	if (
		mission.missionType === "daily_quest" ||
		mission.missionType === "review"
	) {
		return {
			isLocked: false,
			reason: null,
			prerequisiteChapterId: null,
			prerequisiteChapterName: null,
		};
	}

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));

	// 1. Prerequisite chapter checkpoint gate
	if (mission.prerequisiteChapterNodeId) {
		const prereqChapter = nodeById.get(mission.prerequisiteChapterNodeId);
		if (prereqChapter?.isCheckpointRequired) {
			const passedInSkillMap =
				enrollment.skillMap?.[prereqChapter.id]?.checkpointPassed === true;
			if (!passedInSkillMap) {
				// Also verify via passed checkpoint attempts on that chapter
				const db = getDb();
				const passedPrereqRows = await db
					.select({ id: missionAttempts.id })
					.from(missionAttempts)
					.innerJoin(
						questMissions,
						eq(missionAttempts.missionId, questMissions.id),
					)
					.where(
						and(
							eq(missionAttempts.enrollmentId, enrollment.id),
							eq(questMissions.chapterNodeId, prereqChapter.id),
							eq(questMissions.missionType, "chapter_checkpoint"),
							eq(missionAttempts.passed, true),
							eq(missionAttempts.isIndependent, true),
						),
					)
					.limit(1);

				if (passedPrereqRows.length === 0) {
					return {
						isLocked: true,
						reason: `Pass the Chapter Checkpoint for "${prereqChapter.name}" to unlock this chapter.`,
						prerequisiteChapterId: prereqChapter.id,
						prerequisiteChapterName: prereqChapter.name,
					};
				}
			}
		}
	}

	// 2. Chapter Checkpoint requires at least one completed standard mission in the chapter if standard missions exist
	if (mission.missionType === "chapter_checkpoint" && mission.chapterNodeId) {
		const db = getDb();
		const chapterStdMissions =
			params.chapterMissions?.filter(
				(m) =>
					m.chapterNodeId === mission.chapterNodeId &&
					m.missionType === "standard" &&
					m.reviewStatus === "approved",
			) ??
			(await db
				.select()
				.from(questMissions)
				.where(
					and(
						eq(questMissions.careerTrackId, enrollment.careerTrackId),
						eq(questMissions.chapterNodeId, mission.chapterNodeId),
						eq(questMissions.missionType, "standard"),
						eq(questMissions.reviewStatus, "approved"),
					),
				));

		if (chapterStdMissions.length > 0) {
			const stdIds = chapterStdMissions.map((m) => m.id);
			const completedStd =
				params.enrollmentAttempts?.some(
					(a) =>
						stdIds.includes(a.missionId) &&
						(a.status === "submitted" || a.status === "evaluated"),
				) ??
				(
					await db
						.select({ id: missionAttempts.id })
						.from(missionAttempts)
						.where(
							and(
								eq(missionAttempts.enrollmentId, enrollment.id),
								inArray(missionAttempts.missionId, stdIds),
								inArray(missionAttempts.status, ["submitted", "evaluated"]),
							),
						)
						.limit(1)
				).length > 0;

			const skillMastery = mission.skillNodeId
				? (enrollment.skillMap?.[mission.skillNodeId]?.masteryScore ?? 0)
				: 0;

			if (!completedStd && skillMastery < 60) {
				return {
					isLocked: true,
					reason:
						"Complete at least one mission in this chapter before attempting the Chapter Checkpoint.",
					prerequisiteChapterId: mission.chapterNodeId,
					prerequisiteChapterName:
						nodeById.get(mission.chapterNodeId)?.name ?? null,
				};
			}
		}
	}

	return {
		isLocked: false,
		reason: null,
		prerequisiteChapterId: mission.prerequisiteChapterNodeId,
		prerequisiteChapterName: mission.prerequisiteChapterNodeId
			? (nodeById.get(mission.prerequisiteChapterNodeId)?.name ?? null)
			: null,
	};
}

async function computeCheckpointQuota(params: {
	enrollmentId: string;
	mission: QuestMission;
	configs: CareerQuestConfigBundle;
	hasActiveAttempt: boolean;
	now?: Date;
	dbOrTx?: DbOrTx;
}): Promise<CheckpointAttemptQuotaInfo | null> {
	if (params.mission.missionType !== "chapter_checkpoint") {
		return null;
	}
	const now = params.now ?? new Date();
	const weekStartDate = getMondayOfDhakaWeek(now);
	const weekStartUtc = startOfDhakaDateUtc(weekStartDate);
	const maxPerWeek =
		params.configs.aiLimits.payload.checkpointMaxAttemptsPerWeek;

	const db = params.dbOrTx ?? getDb();
	const weeklyAttempts = await db
		.select({ id: missionAttempts.id, status: missionAttempts.status })
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.enrollmentId, params.enrollmentId),
				eq(missionAttempts.missionId, params.mission.id),
				gte(missionAttempts.startedAt, weekStartUtc),
			),
		);

	const used = weeklyAttempts.length;
	const remaining = Math.max(0, maxPerWeek - used);
	const canAttemptNow = params.hasActiveAttempt || remaining > 0;

	return {
		maxAttemptsPerWeek: maxPerWeek,
		attemptsUsedThisWeek: used,
		attemptsRemainingThisWeek: remaining,
		weekStartDate,
		canAttemptNow,
		blockedReason: canAttemptNow
			? null
			: `Weekly Chapter Checkpoint attempt limit (${maxPerWeek}/week) reached. Review weak concepts and try again next week.`,
	};
}

async function loadMissionForEnrollment(
	enrollment: Enrollment,
	missionId: string,
	allowUnapprovedForAdmin = false,
): Promise<QuestMission> {
	const db = getDb();
	const rows = await db
		.select()
		.from(questMissions)
		.where(eq(questMissions.id, missionId))
		.limit(1);

	const mission = rows[0];
	if (!mission || mission.missionType === "diagnostic") {
		throw new AppError(
			404,
			"MISSION_NOT_FOUND",
			"Career Quest mission not found.",
		);
	}
	if (mission.careerTrackId !== enrollment.careerTrackId) {
		throw new AppError(
			403,
			"MISSION_TRACK_MISMATCH",
			"This mission does not belong to your enrollment's Career Track.",
		);
	}
	if (!allowUnapprovedForAdmin && mission.reviewStatus === "archived") {
		throw new AppError(
			404,
			"MISSION_ARCHIVED",
			"This mission is no longer available.",
		);
	}
	return mission;
}

async function findNextRecommendedMission(
	enrollment: Enrollment,
	currentMission: QuestMission,
	trackNodes: readonly SkillNode[],
): Promise<MissionCatalogItem | null> {
	const db = getDb();
	const candidateMissions = await db
		.select()
		.from(questMissions)
		.where(
			and(
				eq(questMissions.careerTrackId, enrollment.careerTrackId),
				eq(questMissions.reviewStatus, "approved"),
				inArray(questMissions.missionType, ["standard", "chapter_checkpoint"]),
			),
		)
		.orderBy(asc(questMissions.sortOrder), asc(questMissions.title));

	const attempts = await db
		.select()
		.from(missionAttempts)
		.where(eq(missionAttempts.enrollmentId, enrollment.id));
	const passedIds = new Set(
		attempts.filter((a) => a.passed).map((a) => a.missionId),
	);

	// Prefer next unpassed mission in same chapter -> same skill -> any track mission
	const orderedCandidates = [
		...candidateMissions.filter(
			(m) =>
				m.id !== currentMission.id &&
				m.chapterNodeId &&
				m.chapterNodeId === currentMission.chapterNodeId &&
				!passedIds.has(m.id),
		),
		...candidateMissions.filter(
			(m) =>
				m.id !== currentMission.id &&
				m.skillNodeId &&
				m.skillNodeId === currentMission.skillNodeId &&
				!passedIds.has(m.id),
		),
		...candidateMissions.filter(
			(m) => m.id !== currentMission.id && !passedIds.has(m.id),
		),
	];

	const next = orderedCandidates[0];
	if (!next) {
		return null;
	}
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const nextAttempts = attempts.filter((a) => a.missionId === next.id);
	const activeAttempt =
		nextAttempts.find((a) => a.status === "in_progress") ?? null;

	return {
		id: next.id,
		title: next.title,
		briefHeadline: next.content.briefHeadline ?? next.title,
		missionType: next.missionType,
		difficulty: next.difficulty,
		skillNodeId: next.skillNodeId,
		skillName: next.skillNodeId
			? (nodeById.get(next.skillNodeId)?.name ?? null)
			: null,
		skillSlug: next.skillNodeId
			? (nodeById.get(next.skillNodeId)?.slug ?? null)
			: null,
		chapterNodeId: next.chapterNodeId,
		chapterName: next.chapterNodeId
			? (nodeById.get(next.chapterNodeId)?.name ?? null)
			: null,
		conceptNodeId: next.conceptNodeId,
		conceptName: next.conceptNodeId
			? (nodeById.get(next.conceptNodeId)?.name ?? null)
			: null,
		estimatedMinutes: next.estimatedMinutes,
		challengeCount: next.content.challenges.length,
		maxXp: next.maxXp,
		passThreshold: next.passThreshold,
		restrictsAssistanceDuringAttempt: next.restrictsAssistanceDuringAttempt,
		status: activeAttempt ? "in_progress" : "available",
		lockedReason: null,
		bestScore: null,
		latestScore: null,
		attemptsCount: nextAttempts.length,
		activeAttemptId: activeAttempt?.id ?? null,
		lastAttemptedAt: nextAttempts[0]?.startedAt.toISOString() ?? null,
		packVersion: next.packVersion ?? null,
		sortOrder: next.sortOrder,
	};
}

export async function getMissionSession(
	enrollment: Enrollment,
	missionId: string,
	isAdmin = false,
): Promise<MissionSessionResponse> {
	const db = getDb();
	const mission = await loadMissionForEnrollment(
		enrollment,
		missionId,
		isAdmin,
	);
	const [trackNodes, attempts, configs] = await Promise.all([
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
		db
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(missionAttempts.missionId, mission.id),
				),
			)
			.orderBy(desc(missionAttempts.attemptNumber)),
		loadCareerQuestConfigBundle(enrollment.careerTrackId),
	]);

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const activeAttempt =
		attempts.find((a) => a.status === "in_progress") ?? null;
	const latestCompleted =
		attempts.find(
			(a) => a.status === "submitted" || a.status === "evaluated",
		) ?? null;

	const lockState = await evaluateMissionLockState({
		enrollment,
		mission,
		trackNodes,
	});
	const checkpointQuota = await computeCheckpointQuota({
		enrollmentId: enrollment.id,
		mission,
		configs,
		hasActiveAttempt: activeAttempt !== null,
	});
	const nextRecommendedMission = await findNextRecommendedMission(
		enrollment,
		mission,
		trackNodes,
	);

	return {
		accessState: buildCareerQuestAccessState(enrollment),
		mission: serializeMissionForLearner({
			mission,
			activeOrViewedAttempt: activeAttempt ?? latestCompleted,
			nodeById,
		}),
		lockState,
		checkpointQuota,
		activeAttempt: activeAttempt
			? serializeAttemptForLearner(activeAttempt)
			: null,
		latestCompletedAttempt: latestCompleted
			? serializeAttemptForLearner(latestCompleted)
			: null,
		attemptHistory: attempts.map((a) => ({
			id: a.id,
			attemptNumber: a.attemptNumber,
			status: a.status,
			score: a.score !== null ? Number(a.score) : null,
			passed: a.passed,
			isIndependent: a.isIndependent,
			isScoringEligible: a.isScoringEligible,
			isEquivalentRetry: a.isEquivalentRetry,
			xpAwarded: a.xpAwarded,
			startedAt: a.startedAt.toISOString(),
			submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
		})),
		nextRecommendedMission,
	};
}

export async function startOrResumeAttempt(
	enrollment: Enrollment,
	actorUserId: string,
	missionId: string,
	body: StartAttemptBody,
): Promise<{
	attempt: AttemptSummaryView;
	mission: ReturnType<typeof serializeMissionForLearner>;
	resumed: boolean;
}> {
	const db = getDb();
	const mission = await loadMissionForEnrollment(enrollment, missionId);
	const [trackNodes, configs] = await Promise.all([
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
		loadCareerQuestConfigBundle(enrollment.careerTrackId),
	]);
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));

	const lockState = await evaluateMissionLockState({
		enrollment,
		mission,
		trackNodes,
	});
	if (lockState.isLocked) {
		throw new AppError(
			403,
			"MISSION_LOCKED",
			lockState.reason ?? "Complete prerequisite requirements first.",
		);
	}

	// Pre-flight read outside lock so AI retry variant generation never runs while holding FOR UPDATE
	const preflightAttempts = await db
		.select()
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.enrollmentId, enrollment.id),
				eq(missionAttempts.missionId, mission.id),
			),
		)
		.orderBy(desc(missionAttempts.attemptNumber));

	const preflightQuota = await computeCheckpointQuota({
		enrollmentId: enrollment.id,
		mission,
		configs,
		hasActiveAttempt: preflightAttempts.some((a) => a.status === "in_progress"),
	});

	const preflightDecision = resolveAttemptStartDecision({
		mode: body.mode,
		missionType: mission.missionType,
		existingAttempts: preflightAttempts,
		checkpointQuota: preflightQuota,
	});

	if (preflightDecision.action === "resume") {
		return {
			attempt: serializeAttemptForLearner(preflightDecision.existingAttempt),
			mission: serializeMissionForLearner({
				mission,
				activeOrViewedAttempt: preflightDecision.existingAttempt,
				nodeById,
			}),
			resumed: true,
		};
	}

	let preflightParentId: string | null = body.parentAttemptId ?? null;
	if (preflightParentId) {
		const validParent = preflightAttempts.find(
			(a) => a.id === preflightParentId,
		);
		if (!validParent) {
			throw new AppError(
				404,
				"PARENT_ATTEMPT_NOT_FOUND",
				"Specified parent attempt does not belong to this mission.",
			);
		}
	} else if (preflightDecision.isEquivalentRetry && preflightAttempts[0]) {
		preflightParentId = preflightAttempts[0].id;
	}

	let retryChallengeOverrides: Record<string, QuestChallengeRetryVariantJson> =
		{};
	if (preflightDecision.isEquivalentRetry) {
		retryChallengeOverrides = await generateEquivalentRetryOverrides({
			actorUserId,
			enrollment,
			mission,
			attemptNumber: preflightDecision.nextAttemptNumber,
			priorAttemptId: preflightParentId,
		});
	}

	// Atomically lock enrollment FOR UPDATE, re-verify active attempt + weekly checkpoint quota, and insert (F-24)
	const txOutcome = await db.transaction(async (tx) => {
		await tx
			.select({ id: enrollments.id })
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.for("update")
			.limit(1);

		const existingAttempts = await tx
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(missionAttempts.missionId, mission.id),
				),
			)
			.orderBy(desc(missionAttempts.attemptNumber));

		const checkpointQuota = await computeCheckpointQuota({
			enrollmentId: enrollment.id,
			mission,
			configs,
			hasActiveAttempt: existingAttempts.some(
				(a) => a.status === "in_progress",
			),
			dbOrTx: tx,
		});

		const decision = resolveAttemptStartDecision({
			mode: body.mode,
			missionType: mission.missionType,
			existingAttempts,
			checkpointQuota,
		});

		if (decision.action === "resume") {
			return { attempt: decision.existingAttempt, resumed: true as const };
		}

		let parentAttemptId: string | null = body.parentAttemptId ?? null;
		if (parentAttemptId) {
			const validParent = existingAttempts.find(
				(a) => a.id === parentAttemptId,
			);
			if (!validParent) {
				throw new AppError(
					404,
					"PARENT_ATTEMPT_NOT_FOUND",
					"Specified parent attempt does not belong to this mission.",
				);
			}
		} else if (decision.isEquivalentRetry && existingAttempts[0]) {
			parentAttemptId = existingAttempts[0].id;
		}

		const inserted = await tx
			.insert(missionAttempts)
			.values({
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				missionId: mission.id,
				packId: mission.packId,
				packVersion: mission.packVersion,
				contentVersion: mission.contentVersion,
				scoringConfigId: configs.scoringWeights.id,
				parentAttemptId,
				attemptNumber: decision.nextAttemptNumber,
				status: "in_progress",
				currentStage: decision.isEquivalentRetry ? "challenge" : "brief",
				savedState: {
					evaluatedChallenges: {},
					elapsedSeconds: 0,
				},
				responses: {},
				retryChallengeOverrides,
				flaggedQuestionIds: [],
				currentQuestionIndex: 0,
				lastSavedAt: new Date(),
				version: 1,
				usedHint: false,
				usedWorkedExample: false,
				usedReview: false,
				usedSimplerPractice: false,
				isEquivalentRetry: decision.isEquivalentRetry,
				assistanceEvents: [],
				isIndependent: true,
				isScoringEligible: false,
			})
			.returning();

		const created = inserted[0];
		if (!created) {
			throw new AppError(
				500,
				"ATTEMPT_CREATE_FAILED",
				"Failed to start mission attempt.",
			);
		}
		return { attempt: created, resumed: false as const };
	});

	return {
		attempt: serializeAttemptForLearner(txOutcome.attempt),
		mission: serializeMissionForLearner({
			mission,
			activeOrViewedAttempt: txOutcome.attempt,
			nodeById,
		}),
		resumed: txOutcome.resumed,
	};
}

async function loadOwnedAttemptWithMission(
	enrollment: Enrollment,
	attemptId: string,
): Promise<{ attempt: MissionAttempt; mission: QuestMission }> {
	const db = getDb();
	const rows = await db
		.select()
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.id, attemptId),
				eq(missionAttempts.enrollmentId, enrollment.id),
			),
		)
		.limit(1);

	const attempt = rows[0];
	if (!attempt) {
		throw new AppError(
			404,
			"ATTEMPT_NOT_FOUND",
			"Mission attempt not found for this enrollment.",
		);
	}

	const missionRows = await db
		.select()
		.from(questMissions)
		.where(eq(questMissions.id, attempt.missionId))
		.limit(1);
	const mission = missionRows[0];
	if (!mission || mission.missionType === "diagnostic") {
		throw new AppError(
			404,
			"MISSION_NOT_FOUND",
			"Associated Career Quest mission not found.",
		);
	}

	return { attempt, mission };
}

export async function getAttemptDetail(
	enrollment: Enrollment,
	attemptId: string,
): Promise<{
	attempt: AttemptSummaryView;
	mission: ReturnType<typeof serializeMissionForLearner>;
}> {
	const { attempt, mission } = await loadOwnedAttemptWithMission(
		enrollment,
		attemptId,
	);
	const db = getDb();
	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId));
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));

	return {
		attempt: serializeAttemptForLearner(attempt),
		mission: serializeMissionForLearner({
			mission,
			activeOrViewedAttempt: attempt,
			nodeById,
		}),
	};
}

export async function saveAttemptDraft(
	enrollment: Enrollment,
	attemptId: string,
	body: SaveDraftBody,
): Promise<AttemptSummaryView> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.id, attemptId),
					eq(missionAttempts.enrollmentId, enrollment.id),
				),
			)
			.for("update")
			.limit(1);

		const attempt = rows[0];
		if (!attempt) {
			throw new AppError(
				404,
				"ATTEMPT_NOT_FOUND",
				"Mission attempt not found.",
			);
		}
		if (attempt.status !== "in_progress") {
			throw new AppError(
				409,
				"ATTEMPT_ALREADY_FINALIZED",
				"A submitted or evaluated attempt cannot be modified.",
			);
		}
		if (
			body.expectedVersion !== undefined &&
			body.expectedVersion !== attempt.version
		) {
			throw new AppError(
				409,
				"ATTEMPT_VERSION_CONFLICT",
				`Draft version conflict: expected version ${attempt.version}, received ${body.expectedVersion}.`,
			);
		}

		// Prevent silently overwriting already-evaluated challenges!
		const evaluatedMap = extractEvaluatedChallengesMap(attempt);
		const mergedResponses: Record<string, unknown> = {
			...(attempt.responses ?? {}),
		};
		if (body.responses) {
			for (const [challengeId, value] of Object.entries(body.responses)) {
				if (evaluatedMap.has(challengeId)) {
					throw new AppError(
						409,
						"CHALLENGE_ALREADY_EVALUATED",
						`Challenge "${challengeId}" has already been evaluated and cannot be overwritten. Start an equivalent retry to re-attempt.`,
					);
				}
				mergedResponses[challengeId] = value;
			}
		}

		const nextSavedState: Record<string, unknown> = {
			...(attempt.savedState ?? {}),
			...(body.savedState ?? {}),
		};

		const updatedRows = await tx
			.update(missionAttempts)
			.set({
				currentStage: body.currentStage ?? attempt.currentStage,
				currentQuestionIndex:
					body.currentQuestionIndex ?? attempt.currentQuestionIndex,
				responses: mergedResponses,
				flaggedQuestionIds:
					body.flaggedQuestionIds ?? attempt.flaggedQuestionIds,
				savedState: nextSavedState,
				lastSavedAt: new Date(),
				version: attempt.version + 1,
			})
			.where(eq(missionAttempts.id, attempt.id))
			.returning();

		return serializeAttemptForLearner(updatedRows[0] ?? attempt);
	});
}

export async function recordAttemptAssistance(
	enrollment: Enrollment,
	attemptId: string,
	body: RecordAssistanceBody,
): Promise<{
	attempt: AttemptSummaryView;
	event: AttemptAssistanceEventJson;
	revealedContent: {
		hint?: string | null;
		workedExample?: string | null;
		simplerPractice?: {
			prompt: string;
			options: Array<{ id: string; label: string }>;
		} | null;
		discoverStageAvailable?: boolean;
	};
}> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.id, attemptId),
					eq(missionAttempts.enrollmentId, enrollment.id),
				),
			)
			.for("update")
			.limit(1);

		const attempt = rows[0];
		if (!attempt) {
			throw new AppError(
				404,
				"ATTEMPT_NOT_FOUND",
				"Mission attempt not found.",
			);
		}
		if (attempt.status !== "in_progress") {
			throw new AppError(
				409,
				"ATTEMPT_ALREADY_FINALIZED",
				"Assistance cannot be recorded after an attempt is finalized.",
			);
		}

		const missionRows = await tx
			.select()
			.from(questMissions)
			.where(eq(questMissions.id, attempt.missionId))
			.limit(1);
		const mission = missionRows[0];
		if (!mission) {
			throw new AppError(404, "MISSION_NOT_FOUND", "Mission not found.");
		}

		// Strictly enforce checkpoint assistance restriction (Doc §4.6, Prompt §9)
		if (mission.restrictsAssistanceDuringAttempt) {
			throw new AppError(
				403,
				"ASSISTANCE_RESTRICTED_FOR_CHECKPOINT",
				"Hints, worked examples, simpler practice, and concept review are disabled during Chapter Checkpoints.",
			);
		}

		const challenge = body.challengeId
			? mission.content.challenges.find((c) => c.id === body.challengeId)
			: (mission.content.challenges[attempt.currentQuestionIndex] ??
				mission.content.challenges[0]);

		if (body.challengeId && !challenge) {
			throw new AppError(
				404,
				"CHALLENGE_NOT_FOUND",
				`Challenge "${body.challengeId}" was not found in this mission.`,
			);
		}

		// Learning assistance during challenge/feedback permanently removes independent Mastery eligibility!
		// Visiting back_to_discover BEFORE viewing/entering challenge stage still flags review when done from challenge/feedback.
		const affectsIndependence =
			body.type === "hint" ||
			body.type === "worked_example" ||
			body.type === "simpler_practice" ||
			body.type === "review" ||
			(body.type === "back_to_discover" &&
				(attempt.currentStage === "challenge" ||
					attempt.currentStage === "feedback"));

		const event: AttemptAssistanceEventJson = {
			id: crypto.randomUUID(),
			attemptId: attempt.id,
			missionId: mission.id,
			challengeId: challenge?.id ?? null,
			type: body.type,
			recordedAt: new Date().toISOString(),
			affectsIndependence,
		};

		const nextEvents = [...(attempt.assistanceEvents ?? []), event];
		const nextIsIndependent = attempt.isIndependent && !affectsIndependence;

		const updatedRows = await tx
			.update(missionAttempts)
			.set({
				usedHint: attempt.usedHint || body.type === "hint",
				usedWorkedExample:
					attempt.usedWorkedExample || body.type === "worked_example",
				usedReview:
					attempt.usedReview ||
					body.type === "review" ||
					(body.type === "back_to_discover" && affectsIndependence),
				usedSimplerPractice:
					attempt.usedSimplerPractice || body.type === "simpler_practice",
				isIndependent: nextIsIndependent,
				isScoringEligible: nextIsIndependent
					? attempt.isScoringEligible
					: false,
				assistanceEvents: nextEvents,
				currentStage:
					body.type === "back_to_discover" ? "discover" : attempt.currentStage,
				lastSavedAt: new Date(),
				version: attempt.version + 1,
			})
			.where(eq(missionAttempts.id, attempt.id))
			.returning();

		const revealedContent: {
			hint?: string | null;
			workedExample?: string | null;
			simplerPractice?: {
				prompt: string;
				options: Array<{ id: string; label: string }>;
			} | null;
			discoverStageAvailable?: boolean;
		} = {};

		if (body.type === "hint") {
			revealedContent.hint = challenge?.hint ?? null;
		} else if (body.type === "worked_example") {
			revealedContent.workedExample = challenge?.workedExample ?? null;
		} else if (body.type === "simpler_practice") {
			revealedContent.simplerPractice = challenge?.simplerPractice
				? {
						prompt: challenge.simplerPractice.prompt,
						// NEVER expose correctOptionId or explanation here!
						options: challenge.simplerPractice.options.map((opt) => ({
							id: opt.id,
							label: opt.label,
						})),
					}
				: null;
		} else if (body.type === "back_to_discover" || body.type === "review") {
			revealedContent.discoverStageAvailable = Boolean(
				mission.content.discoverStage,
			);
		}

		return {
			attempt: serializeAttemptForLearner(updatedRows[0] ?? attempt),
			event,
			revealedContent,
		};
	});
}

/**
 * Server-side check for Simpler Practice warm-up so `simplerPractice.correctOptionId`
 * never leaks to the browser.
 */
export async function checkSimplerPracticeAnswer(
	enrollment: Enrollment,
	attemptId: string,
	body: CheckSimplerPracticeBody,
): Promise<{
	challengeId: string;
	selectedOptionId: string;
	isCorrect: boolean;
	explanation: string;
}> {
	const { attempt, mission } = await loadOwnedAttemptWithMission(
		enrollment,
		attemptId,
	);
	if (mission.restrictsAssistanceDuringAttempt) {
		throw new AppError(
			403,
			"ASSISTANCE_RESTRICTED_FOR_CHECKPOINT",
			"Simpler practice is disabled during Chapter Checkpoints.",
		);
	}
	const challenge = mission.content.challenges.find(
		(c) => c.id === body.challengeId,
	);
	if (!challenge?.simplerPractice) {
		throw new AppError(
			404,
			"SIMPLER_PRACTICE_NOT_FOUND",
			"Simpler practice warm-up not found for this challenge.",
		);
	}

	const validOption = challenge.simplerPractice.options.some(
		(o) => o.id === body.selectedOptionId,
	);
	if (!validOption) {
		throw new AppError(
			422,
			"INVALID_CHOICE_OPTION",
			"Selected warm-up option is not valid.",
		);
	}

	// Ensure assistance was recorded if learner directly hit check
	if (attempt.status === "in_progress" && !attempt.usedSimplerPractice) {
		await recordAttemptAssistance(enrollment, attempt.id, {
			type: "simpler_practice",
			challengeId: challenge.id,
		});
	}

	return {
		challengeId: challenge.id,
		selectedOptionId: body.selectedOptionId,
		isCorrect:
			body.selectedOptionId === challenge.simplerPractice.correctOptionId,
		explanation: challenge.simplerPractice.explanation,
	};
}

export async function evaluateAttemptChallenge(
	enrollment: Enrollment,
	actorUserId: string,
	attemptId: string,
	challengeId: string,
	body: EvaluateChallengeBody,
): Promise<ChallengeEvaluationResponse> {
	const { attempt, mission } = await loadOwnedAttemptWithMission(
		enrollment,
		attemptId,
	);
	if (attempt.status !== "in_progress") {
		throw new AppError(
			409,
			"ATTEMPT_ALREADY_FINALIZED",
			"This mission attempt has already been submitted.",
		);
	}

	const challenge = mission.content.challenges.find(
		(c) => c.id === challengeId,
	);
	if (!challenge) {
		throw new AppError(
			404,
			"CHALLENGE_NOT_FOUND",
			`Challenge "${challengeId}" not found in this mission.`,
		);
	}

	// Idempotent: if already evaluated, return immutable prior evaluation without re-scoring
	const existingEvaluated = extractEvaluatedChallengesMap(attempt);
	const priorEval = existingEvaluated.get(challengeId);
	const missionIsApproved =
		mission.reviewStatus === "approved" &&
		mission.validationStatus === "passed";
	const willCountTowardMastery = attempt.isIndependent && missionIsApproved;

	if (priorEval) {
		return {
			attemptId: attempt.id,
			missionId: mission.id,
			challengeId,
			version: attempt.version,
			currentStage: normalizePlayerStage(attempt.currentStage),
			allChallengesEvaluated:
				existingEvaluated.size >= mission.content.challenges.length,
			evaluation: priorEval,
			assessmentEligibility: {
				isIndependent: attempt.isIndependent,
				willCountTowardMastery,
				reason: willCountTowardMastery
					? "Independent attempt on an approved mission — counts toward Mastery once submitted."
					: !attempt.isIndependent
						? "Assistance was used during this attempt — completes practice but does not count toward Mastery. Use Equivalent Retry for independent credit."
						: "Mission content is pending administrative approval and does not count toward Mastery.",
			},
			recommendedNextAction:
				priorEval.recommendedAction ??
				(priorEval.passed
					? "Continue to the next challenge."
					: "Review the concept explanation or try an equivalent retry."),
		};
	}

	// Perform evaluation outside DB row lock so AI latency doesn't hold a Postgres lock
	const retryOverride = attempt.retryChallengeOverrides?.[challengeId] ?? null;
	const detail = await evaluateSingleChallengeResponse({
		actorUserId,
		enrollment,
		mission,
		challenge,
		retryOverride,
		response: body.response,
	});

	// Persist evaluated challenge atomically with row lock (prevents race/overwrite)
	const db = getDb();
	const updated = await db.transaction(async (tx) => {
		const lockedRows = await tx
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.id, attempt.id),
					eq(missionAttempts.enrollmentId, enrollment.id),
				),
			)
			.for("update")
			.limit(1);
		const locked = lockedRows[0];
		if (!locked) {
			throw new AppError(
				404,
				"ATTEMPT_NOT_FOUND",
				"Mission attempt not found.",
			);
		}
		if (locked.status !== "in_progress") {
			throw new AppError(
				409,
				"ATTEMPT_ALREADY_FINALIZED",
				"This attempt was finalized concurrently.",
			);
		}

		const lockedEvalMap = extractEvaluatedChallengesMap(locked);
		const existingLockedDetail = lockedEvalMap.get(challengeId);
		if (existingLockedDetail) {
			return { attempt: locked, detail: existingLockedDetail };
		}

		const nextEvaluatedObj: Record<string, ChallengeEvaluationDetailJson> = {};
		for (const [k, v] of lockedEvalMap.entries()) {
			nextEvaluatedObj[k] = v;
		}
		nextEvaluatedObj[challengeId] = detail;

		const nextResponses: Record<string, unknown> = {
			...(locked.responses ?? {}),
			[challengeId]: body.response,
		};

		const nextSavedState: Record<string, unknown> = {
			...(locked.savedState ?? {}),
			evaluatedChallenges: nextEvaluatedObj,
			activeChallengeId: challengeId,
		};

		const savedRows = await tx
			.update(missionAttempts)
			.set({
				responses: nextResponses,
				savedState: nextSavedState,
				currentStage: "feedback",
				lastSavedAt: new Date(),
				version: locked.version + 1,
			})
			.where(eq(missionAttempts.id, locked.id))
			.returning();

		return { attempt: savedRows[0] ?? locked, detail };
	});

	const updatedEvalMap = extractEvaluatedChallengesMap(updated.attempt);
	const updatedWillCount = updated.attempt.isIndependent && missionIsApproved;

	return {
		attemptId: updated.attempt.id,
		missionId: mission.id,
		challengeId,
		version: updated.attempt.version,
		currentStage: "feedback",
		allChallengesEvaluated:
			updatedEvalMap.size >= mission.content.challenges.length,
		evaluation: updated.detail,
		assessmentEligibility: {
			isIndependent: updated.attempt.isIndependent,
			willCountTowardMastery: updatedWillCount,
			reason: updatedWillCount
				? "Independent attempt on an approved mission — counts toward Mastery once submitted."
				: !updated.attempt.isIndependent
					? "Assistance was used during this attempt — completes practice but does not count toward Mastery. Use Equivalent Retry for independent credit."
					: "Mission content is pending administrative approval and does not count toward Mastery.",
		},
		recommendedNextAction:
			updated.detail.recommendedAction ??
			(updated.detail.passed
				? "Continue to the next challenge."
				: "Review the concept explanation or try an equivalent retry."),
	};
}

function mapMissionTypeToSprintTaskType(
	missionType: QuestMission["missionType"],
	isIndependent: boolean,
): PlannedTaskType {
	switch (missionType) {
		case "chapter_checkpoint":
			return "chapter_checkpoint";
		case "daily_quest":
			return "daily_quest";
		case "review":
			return "targeted_review";
		default:
			return isIndependent ? "independent_challenge" : "quest_mission";
	}
}

export async function submitMissionAttempt(
	enrollment: Enrollment,
	actorUserId: string,
	attemptId: string,
	body: SubmitAttemptBody,
	headerIdempotencyKey?: string,
): Promise<MissionCompletionSummaryResponse> {
	const db = getDb();
	const idempotencyKey =
		body.idempotencyKey ?? headerIdempotencyKey ?? `submit:${attemptId}`;

	const { attempt: initialAttempt, mission } =
		await loadOwnedAttemptWithMission(enrollment, attemptId);

	// Fast idempotent replay if already finalized
	const existingReplay =
		initialAttempt.status === "evaluated"
			? initialAttempt
			: ((
					await db
						.select()
						.from(missionAttempts)
						.where(
							and(
								eq(missionAttempts.enrollmentId, enrollment.id),
								eq(missionAttempts.submissionIdempotencyKey, idempotencyKey),
								eq(missionAttempts.status, "evaluated"),
							),
						)
						.limit(1)
				)[0] ?? null);

	if (existingReplay) {
		const cachedSummary = existingReplay.savedState?.completionSummary as
			| MissionCompletionSummaryResponse
			| undefined;
		if (cachedSummary) {
			return cachedSummary;
		}
	}

	const configs = await loadCareerQuestConfigBundle(enrollment.careerTrackId);
	const priorEvalMap = extractEvaluatedChallengesMap(initialAttempt);
	const mergedInputResponses: Record<string, unknown> = {
		...(initialAttempt.responses ?? {}),
		...(body.responses ?? {}),
	};

	// Evaluate any remaining unevaluated challenges OUTSIDE the DB lock
	const evaluatedDetails: ChallengeEvaluationDetailJson[] = [];
	const normalizedSubmittedResponses: Record<string, unknown> = {
		...mergedInputResponses,
	};

	for (const challenge of mission.content.challenges) {
		const already = priorEvalMap.get(challenge.id);
		if (already) {
			evaluatedDetails.push(already);
			continue;
		}
		const retryOverride =
			initialAttempt.retryChallengeOverrides?.[challenge.id] ?? null;
		const expectedMode = resolveChallengeResponseMode(challenge, retryOverride);
		const rawResponse = mergedInputResponses[challenge.id];
		const parsedResponse = coerceResponsePayload(rawResponse, expectedMode);

		if (!parsedResponse) {
			throw new AppError(
				422,
				"INCOMPLETE_MISSION_RESPONSES",
				`Challenge "${challenge.shortTitle ?? challenge.id}" requires a valid "${expectedMode}" response before submission.`,
			);
		}

		normalizedSubmittedResponses[challenge.id] = parsedResponse;
		const detail = await evaluateSingleChallengeResponse({
			actorUserId,
			enrollment,
			mission,
			challenge,
			retryOverride,
			response: parsedResponse,
		});
		evaluatedDetails.push(detail);
	}

	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId));
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));

	// Baseline snapshot before transaction so we can compute exact before/after deltas
	const progressBefore = await getEnrollmentProgress(enrollment);
	const skillBefore = mission.skillNodeId
		? progressBefore.skillMap.skills.find(
				(s) => s.skillNodeId === mission.skillNodeId,
			)
		: undefined;

	const now = new Date();
	const todayDhaka = getDhakaDateString(now);

	// Transactional finalization with row-level locking + idempotency
	const txResult = await db.transaction(async (tx) => {
		const lockedAttemptRows = await tx
			.select()
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.id, initialAttempt.id),
					eq(missionAttempts.enrollmentId, enrollment.id),
				),
			)
			.for("update")
			.limit(1);

		const lockedAttempt = lockedAttemptRows[0];
		if (!lockedAttempt) {
			throw new AppError(
				404,
				"ATTEMPT_NOT_FOUND",
				"Mission attempt not found.",
			);
		}

		// Re-check inside lock for concurrent duplicate submit!
		if (lockedAttempt.status === "evaluated") {
			const cached = lockedAttempt.savedState?.completionSummary as
				| MissionCompletionSummaryResponse
				| undefined;
			if (cached) {
				return { replayedSummary: cached };
			}
		}

		const lockedEnrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollment.id))
			.for("update")
			.limit(1);
		const lockedEnrollment = lockedEnrollmentRows[0] ?? enrollment;

		const totalEarnedPoints = evaluatedDetails.reduce(
			(sum, d) => sum + d.score,
			0,
		);
		const totalPossiblePoints = evaluatedDetails.reduce(
			(sum, d) => sum + d.maxPoints,
			0,
		);
		const normalizedScore =
			totalPossiblePoints > 0
				? Number(
						Math.min(
							100,
							Math.max(0, (totalEarnedPoints / totalPossiblePoints) * 100),
						).toFixed(2),
					)
				: 0;
		const passed = normalizedScore >= mission.passThreshold;

		// Strict server-side Mastery, XP, and Sprint Consistency eligibility gate (Doc §7.4, §11.8, F-25)
		const rewardEligibility = resolveMissionRewardEligibility(
			mission,
			lockedAttempt.isIndependent,
		);
		const isScoringEligible = rewardEligibility.isScoringEligible;

		const allCorrect = Array.from(
			new Set(evaluatedDetails.flatMap((d) => d.correctlyExplained)),
		).slice(0, 12);
		const allMissing = Array.from(
			new Set(evaluatedDetails.flatMap((d) => d.missingOrIncorrect)),
		).slice(0, 12);
		const firstStrength =
			evaluatedDetails.find((d) => d.strength)?.strength ??
			"Completed all mission challenges.";
		const firstImprovement =
			evaluatedDetails.find((d) => !d.passed && d.improvementPoint)
				?.improvementPoint ??
			evaluatedDetails.find((d) => d.improvementPoint)?.improvementPoint ??
			"Continue practicing with higher-difficulty scenarios.";
		const combinedReference = evaluatedDetails
			.map((d, i) => `Q${i + 1}: ${d.referenceExplanation}`)
			.join("\n\n")
			.slice(0, 2000);

		const aiEvaluation: AttemptEvaluationJson = {
			score: normalizedScore,
			passed,
			technicalAccuracyLabel: technicalAccuracyLabelForScore(normalizedScore),
			correctlyExplained: allCorrect,
			missingOrIncorrect: allMissing,
			strength: firstStrength,
			improvementPoint: firstImprovement,
			referenceExplanation: combinedReference,
			recommendedAction: passed
				? isScoringEligible
					? "Great independent work — move on to the next mission or Chapter Checkpoint."
					: "You completed this mission with assistance. Try an equivalent retry independently to earn Mastery credit."
				: "Review the highlighted concepts in Discover and try an equivalent retry challenge.",
			isIndependentEvidence: lockedAttempt.isIndependent,
			isScoringEligible,
			evidenceStatusLabel: isScoringEligible
				? "Counts toward Mastery & Readiness Score"
				: !lockedAttempt.isIndependent
					? "Assisted practice — does not count toward Mastery"
					: "Unapproved content — does not count toward Mastery",
			perChallenge: evaluatedDetails,
		};

		// 1. Award XP via append-only xp_events ledger ONLY for approved+validated missions (F-25)
		const xpResult = rewardEligibility.canAwardXp
			? await awardXpForAttempt(
					{
						enrollment: lockedEnrollment,
						mission,
						attemptId: lockedAttempt.id,
						score: normalizedScore,
						passed,
						isIndependent: lockedAttempt.isIndependent,
						occurredAt: now,
						configs,
					},
					tx,
				)
			: await (async () => {
					const dailyXpBefore = await getDailyXpEarned(
						lockedEnrollment.id,
						todayDhaka,
						tx,
					);
					const roadSummary = computeCareerRoadSummary({
						xpTotal: lockedEnrollment.xpTotal,
						dailyXpEarned: dailyXpBefore,
						configs,
					});
					return {
						xpEvent: null,
						awardedXp: 0,
						baseXp: 0,
						capApplied: true,
						capReason:
							"Unapproved or unvalidated mission — practice preview does not award XP.",
						xpTotalAfter: lockedEnrollment.xpTotal,
						dailyXpEarnedAfter: dailyXpBefore,
						dailyXpCap: configs.xpCaps.payload.dailyXpCap,
						levelBefore: roadSummary.currentLevel,
						levelAfter: roadSummary.currentLevel,
					};
				})();

		const evaluatedMapObj: Record<string, ChallengeEvaluationDetailJson> = {};
		for (const d of evaluatedDetails) {
			evaluatedMapObj[d.challengeId] = d;
		}

		// 2. Persist finalized attempt state BEFORE score_ledger / scoring recalculation
		const finalizedAttemptRows = await tx
			.update(missionAttempts)
			.set({
				status: "evaluated",
				currentStage: "summary",
				responses: normalizedSubmittedResponses,
				savedState: {
					...(lockedAttempt.savedState ?? {}),
					evaluatedChallenges: evaluatedMapObj,
					elapsedSeconds:
						body.elapsedSeconds ??
						(typeof lockedAttempt.savedState?.elapsedSeconds === "number"
							? lockedAttempt.savedState.elapsedSeconds
							: 0),
				},
				isScoringEligible,
				score: normalizedScore.toFixed(2),
				passed,
				xpAwarded: xpResult.awardedXp,
				xpCapNote: xpResult.capReason,
				submissionIdempotencyKey: idempotencyKey,
				aiEvaluation,
				submittedAt: now,
				lastSavedAt: now,
				version: lockedAttempt.version + 1,
			})
			.where(eq(missionAttempts.id, lockedAttempt.id))
			.returning();

		const finalizedAttempt = finalizedAttemptRows[0] ?? lockedAttempt;

		// 3. Append immutable Score Ledger row ONLY when independently eligible & mission is approved+validated
		let scoreLedgerEntryId: string | null = null;
		let freshnessRestored = false;
		if (isScoringEligible) {
			const ledgerEventType =
				mission.missionType === "chapter_checkpoint"
					? ("chapter_checkpoint" as const)
					: mission.missionType === "daily_quest"
						? ("daily_quest" as const)
						: ("quest_mission" as const);

			// For chapter_checkpoint, store chapterNodeId (topic) so mastery.service marks topic checkpoint passed
			// AND walks up to parent root skill for Mastery scoring!
			const ledgerSkillNodeId =
				mission.missionType === "chapter_checkpoint"
					? (mission.chapterNodeId ?? mission.skillNodeId)
					: (mission.conceptNodeId ??
						mission.chapterNodeId ??
						mission.skillNodeId);

			const ledgerEntry = await appendLedgerEntry(
				{
					enrollmentId: lockedEnrollment.id,
					userId: lockedEnrollment.userId,
					careerTrackId: lockedEnrollment.careerTrackId,
					configId: configs.scoringWeights.id ?? undefined,
					packId: mission.packId,
					skillNodeId: ledgerSkillNodeId,
					eventType: ledgerEventType,
					missionAttemptId: finalizedAttempt.id,
					normalizedScore,
					pointsDelta: 0,
					evidence: {
						summary: `${mission.missionType === "chapter_checkpoint" ? "Chapter Checkpoint" : mission.missionType === "daily_quest" ? "Daily Quest" : "Career Quest"} "${mission.title}" completed independently (${normalizedScore}%).`,
						packVersion: mission.packVersion ?? undefined,
						calculationInputs: {
							missionId: mission.id,
							missionType: mission.missionType,
							attemptNumber: finalizedAttempt.attemptNumber,
							passed,
							passThreshold: mission.passThreshold,
							isIndependent: true,
							isEquivalentRetry: finalizedAttempt.isEquivalentRetry,
							contentVersion: mission.contentVersion,
							chapterNodeId: mission.chapterNodeId,
							conceptNodeId: mission.conceptNodeId,
						},
					},
				},
				tx,
			);
			scoreLedgerEntryId = ledgerEntry.id;

			// Record explicit freshness_restore ledger entry if the parent skill was decayed and score meets threshold
			if (
				skillBefore &&
				skillBefore.freshnessFactor < 0.999 &&
				normalizedScore >=
					configs.freshnessRules.payload.restoreOnPassScoreMin &&
				mission.skillNodeId
			) {
				await appendLedgerEntry(
					{
						enrollmentId: lockedEnrollment.id,
						userId: lockedEnrollment.userId,
						careerTrackId: lockedEnrollment.careerTrackId,
						configId: configs.freshnessRules.id ?? undefined,
						packId: mission.packId,
						skillNodeId: mission.skillNodeId,
						eventType: "freshness_restore",
						normalizedScore: 100,
						pointsDelta: 0,
						evidence: {
							summary: `Skill freshness restored for ${skillBefore.name} via independent pass on "${mission.title}".`,
							packVersion: mission.packVersion ?? undefined,
							calculationInputs: {
								restoredByAttemptId: finalizedAttempt.id,
								previousFreshnessFactor: skillBefore.freshnessFactor,
								restoringScore: normalizedScore,
							},
						},
					},
					tx,
				);
				freshnessRestored = true;
			}
		}

		// 4. Update Targeted Review Queue & spaced-repetition schedule
		const reviewUpdates = await applyAttemptToTargetedReview(
			{
				enrollment: lockedEnrollment,
				missionId: mission.id,
				missionType: mission.missionType,
				skillNodeId: mission.skillNodeId,
				chapterNodeId: mission.chapterNodeId,
				conceptNodeId: mission.conceptNodeId,
				attemptId: finalizedAttempt.id,
				score: normalizedScore,
				passed,
				isIndependent: finalizedAttempt.isIndependent,
				isScoringEligible,
				occurredAt: now,
				configs,
			},
			tx,
		);

		// 5. Synchronize Sprint daily activity, focused minutes, active_day ledger & Streak ONLY for approved+validated missions (F-25)
		const elapsedMins =
			typeof body.elapsedSeconds === "number" && body.elapsedSeconds > 0
				? Math.max(1, Math.round(body.elapsedSeconds / 60))
				: Math.max(5, mission.estimatedMinutes);

		const sprintSyncResult = rewardEligibility.canRecordSprintActivity
			? await sprintActivityService.recordCompletedActivityInternal(tx, {
					enrollmentId: lockedEnrollment.id,
					taskType: mapMissionTypeToSprintTaskType(
						mission.missionType,
						finalizedAttempt.isIndependent,
					),
					sourceEntityId: mission.id,
					taskTitle: mission.title,
					minutesSpent: elapsedMins,
					completedAt: now,
					calendarDateDhaka: todayDhaka,
					summary: `Completed Career Quest ${mission.missionType} "${mission.title}" (${normalizedScore}%).`,
					skipScoreRecalculation: true,
				})
			: null;

		// 6. Recalculate Mastery, Consistency, Readiness Score, Eligibility Gates & Achievements
		const recalc = await recalculateEnrollmentScoring(lockedEnrollment.id, {
			asOfDate: now,
			saveDailySnapshot: true,
			dbOrTx: tx,
		});

		// 7. Compute Chapter Progression snapshot
		let chapterProgress: MissionCompletionSummaryResponse["chapterProgress"] =
			null;
		if (mission.chapterNodeId) {
			const chapterMissions = await tx
				.select()
				.from(questMissions)
				.where(
					and(
						eq(questMissions.careerTrackId, lockedEnrollment.careerTrackId),
						eq(questMissions.chapterNodeId, mission.chapterNodeId),
						eq(questMissions.reviewStatus, "approved"),
					),
				);
			const stdMissions = chapterMissions.filter(
				(m) => m.missionType === "standard",
			);
			const chapterMissionIds = chapterMissions.map((m) => m.id);
			const chapterAttempts =
				chapterMissionIds.length > 0
					? await tx
							.select({
								missionId: missionAttempts.missionId,
								passed: missionAttempts.passed,
								status: missionAttempts.status,
							})
							.from(missionAttempts)
							.where(
								and(
									eq(missionAttempts.enrollmentId, lockedEnrollment.id),
									inArray(missionAttempts.missionId, chapterMissionIds),
								),
							)
					: [];

			const completedStdSet = new Set(
				chapterAttempts
					.filter((a) => a.status === "submitted" || a.status === "evaluated")
					.map((a) => a.missionId),
			);
			const completedMissionsCount = stdMissions.filter((m) =>
				completedStdSet.has(m.id),
			).length;
			const topicCheckpoint = recalc.snapshot.mastery.topicCheckpoints.find(
				(t) => t.topicNodeId === mission.chapterNodeId,
			);
			const checkpointPassed = topicCheckpoint?.checkpointPassed ?? false;

			chapterProgress = {
				chapterNodeId: mission.chapterNodeId,
				chapterName: nodeById.get(mission.chapterNodeId)?.name ?? null,
				completedMissions: completedMissionsCount,
				totalMissions: stdMissions.length,
				checkpointAvailable:
					stdMissions.length === 0 || completedMissionsCount >= 1,
				checkpointPassed,
				chapterCompleted: checkpointPassed,
			};
		}

		const skillAfter = mission.skillNodeId
			? recalc.snapshot.mastery.skills.find(
					(s) => s.skillNodeId === mission.skillNodeId,
				)
			: undefined;

		const summary: MissionCompletionSummaryResponse = {
			attempt: serializeAttemptForLearner(finalizedAttempt),
			mission: {
				id: mission.id,
				title: mission.title,
				missionType: mission.missionType,
				skillNodeId: mission.skillNodeId,
				chapterNodeId: mission.chapterNodeId,
				passThreshold: mission.passThreshold,
			},
			scoring: {
				recordedToScoreLedger: scoreLedgerEntryId !== null,
				scoreLedgerEntryId,
				freshnessRestored,
				masteryDelta: {
					skillNodeId: mission.skillNodeId,
					skillName: mission.skillNodeId
						? (nodeById.get(mission.skillNodeId)?.name ?? null)
						: null,
					before: skillBefore ? skillBefore.masteryScore : null,
					after: skillAfter ? skillAfter.effectiveMastery : null,
					overallBefore: progressBefore.overview.overallMastery,
					overallAfter: recalc.snapshot.mastery.overallMastery,
				},
				readinessDelta: {
					before: progressBefore.overview.readinessScore,
					after: recalc.snapshot.scores.readinessScore,
					preMentorBefore: progressBefore.overview.preMentorScore,
					preMentorAfter: recalc.snapshot.scores.preMentorScore,
					mockInterviewUnlocked: recalc.snapshot.gates.mockInterviewUnlocked,
					newlyUnlockedMockInterview:
						!recalc.persisted.gateChanges.mockInterviewUnlocked.before &&
						recalc.persisted.gateChanges.mockInterviewUnlocked.after,
				},
			},
			xp: {
				awarded: xpResult.awardedXp,
				baseXp: xpResult.baseXp,
				capApplied: xpResult.capApplied,
				capReason: xpResult.capReason,
				xpTotal: xpResult.xpTotalAfter,
				dailyXpEarned: xpResult.dailyXpEarnedAfter,
				dailyXpCap: xpResult.dailyXpCap,
				levelBefore: xpResult.levelBefore,
				levelAfter: xpResult.levelAfter,
			},
			achievements: {
				newlyEarned: recalc.persisted.newlyEarnedAchievements,
				totalEarned: recalc.snapshot.achievements.earned.length,
			},
			chapterProgress,
			sprintSync: sprintSyncResult
				? {
						synced: true,
						calendarDate: sprintSyncResult.calendarDate,
						isActiveDay: sprintSyncResult.isActiveDay,
						newlyQualifiedActiveDay: sprintSyncResult.newlyQualifiedActiveDay,
						currentStreak: sprintSyncResult.streak.currentStreak,
						longestStreak: sprintSyncResult.streak.longestStreak,
					}
				: {
						synced: false,
						calendarDate: todayDhaka,
						isActiveDay: false,
						newlyQualifiedActiveDay: false,
						currentStreak: lockedEnrollment.currentStreak,
						longestStreak: lockedEnrollment.longestStreak,
					},
			reviewUpdates,
			nextRecommendedMission: null,
		};

		// Store summary snapshot for idempotent replay
		await tx
			.update(missionAttempts)
			.set({
				savedState: {
					...(finalizedAttempt.savedState ?? {}),
					completionSummary: summary,
				},
			})
			.where(eq(missionAttempts.id, finalizedAttempt.id));

		return { summary };
	});

	if ("replayedSummary" in txResult && txResult.replayedSummary) {
		return txResult.replayedSummary;
	}

	const nextRecommended = await findNextRecommendedMission(
		enrollment,
		mission,
		trackNodes,
	);
	return {
		...txResult.summary,
		nextRecommendedMission: nextRecommended,
	};
}

/**
 * Starts a Targeted Review Mission via the unified Quest Mission Engine (Prompt §11).
 * Reuses an associated or matching approved mission or generates a fresh RKP-grounded review mission.
 */
export async function startTargetedReviewMission(
	enrollment: Enrollment,
	actorUserId: string,
	reviewItemId: string,
): Promise<{
	reviewItemId: string;
	missionId: string;
	attempt: AttemptSummaryView;
	mission: ReturnType<typeof serializeMissionForLearner>;
	resumed: boolean;
}> {
	const db = getDb();
	const rows = await db
		.select()
		.from(targetedReviewItems)
		.where(
			and(
				eq(targetedReviewItems.id, reviewItemId),
				eq(targetedReviewItems.enrollmentId, enrollment.id),
			),
		)
		.limit(1);

	const item = rows[0];
	if (!item) {
		throw new AppError(
			404,
			"REVIEW_ITEM_NOT_FOUND",
			"Targeted review item not found.",
		);
	}

	let missionId = item.missionId;

	// Check if existing linked mission is still valid & approved
	if (missionId) {
		const mRows = await db
			.select({
				id: questMissions.id,
				reviewStatus: questMissions.reviewStatus,
			})
			.from(questMissions)
			.where(eq(questMissions.id, missionId))
			.limit(1);
		if (mRows[0]?.reviewStatus !== "approved") {
			missionId = null;
		}
	}

	if (!missionId) {
		const generated = await generateCareerQuestMission({
			actorUserId,
			careerTrackId: enrollment.careerTrackId,
			enrollment,
			skillNodeId: item.skillNodeId,
			chapterNodeId: item.chapterNodeId ?? undefined,
			conceptNodeId: item.conceptNodeId ?? undefined,
			missionType: "review",
			challengeCount: 2,
			forceNew: false,
		});
		if (!generated.mission) {
			throw new AppError(
				500,
				"REVIEW_MISSION_GENERATION_FAILED",
				"Could not prepare a review mission for this concept.",
			);
		}
		missionId = generated.mission.id;
		await db
			.update(targetedReviewItems)
			.set({ missionId })
			.where(eq(targetedReviewItems.id, item.id));
	}

	const started = await startOrResumeAttempt(
		enrollment,
		actorUserId,
		missionId,
		{ mode: "start_or_resume" },
	);

	return {
		reviewItemId: item.id,
		missionId,
		attempt: started.attempt,
		mission: started.mission,
		resumed: started.resumed,
	};
}

export const careerQuestAttemptService = {
	buildCareerQuestAccessState,
	evaluateMissionLockState,
	getMissionSession,
	startOrResumeAttempt,
	getAttemptDetail,
	saveAttemptDraft,
	recordAttemptAssistance,
	checkSimplerPracticeAnswer,
	evaluateAttemptChallenge,
	submitMissionAttempt,
	startTargetedReviewMission,
};
