import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import type {
	Enrollment,
	IntakeProfileJson,
} from "../../db/schema/enrollment.js";
import {
	type MockInterview,
	mockInterviews,
	type Scorecard,
	scorecards,
} from "../../db/schema/interview.js";
import {
	type AttemptEvaluationJson,
	missionAttempts,
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import {
	type PlannedTasksJson,
	plannedTasksJsonSchema,
} from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { getEnrollmentProgress } from "../scoring/scoring.service.js";
import { toDhakaDateString } from "../scoring/scoring.types.js";
import {
	type DhakaWeekBounds,
	getIsoDayOfWeek,
	type PlannedTaskItem,
	type SprintPersonalizationSummary,
} from "./sprint.types.js";

const DEFAULT_STUDY_WEEKDAYS: Readonly<Record<number, readonly number[]>> = {
	1: [1],
	2: [1, 4],
	3: [1, 3, 5],
	4: [1, 2, 4, 6],
	5: [1, 2, 3, 4, 5],
	6: [1, 2, 3, 4, 5, 6],
	7: [1, 2, 3, 4, 5, 6, 7],
};

interface PrioritizedSkill {
	skillNodeId: string;
	name: string;
	slug: string;
	status: string;
	isMustHave: boolean;
	masteryScore: number;
	freshnessFactor: number;
	priorityScore: number;
	reasons: string[];
}

interface MissingCheckpointItem {
	topicNodeId: string;
	name: string;
	parentSkillNodeId: string | null;
	parentSkillName: string | null;
	priorityScore: number;
}

interface ReviewTargetItem {
	nodeId: string | null;
	title: string;
	source: string;
	priority: number;
}

export interface SprintPlanningContext {
	careerTrack: {
		id: string;
		name: string;
		slug: string;
	};
	activePack: RoleKnowledgePack | null;
	trackNodes: SkillNode[];
	rootSkillByNodeId: Map<string, SkillNode>;
	nodeById: Map<string, SkillNode>;
	diagnosticCompleted: boolean;
	diagnosticSkillGapReport: NonNullable<
		AttemptEvaluationJson["skillGapReport"]
	> | null;
	prioritizedSkills: PrioritizedSkill[];
	missingCheckpoints: MissingCheckpointItem[];
	reviewTargets: ReviewTargetItem[];
	recentInterviewFocusPoints: string[];
	approvedMissions: QuestMission[];
	passedMissionIds: Set<string>;
	scheduledInterviewsInWeek: MockInterview[];
	peerPracticeEnabled: boolean;
	professionalMockInterviewUnlocked: boolean;
	scoringWeightsConfigId: string;
}

export interface PlannedWeekDayDraft {
	calendarDate: string;
	dayType: "planned" | "rest";
	plannedTasks: PlannedTasksJson;
}

export interface WeeklySprintPlanDraft {
	days: PlannedWeekDayDraft[];
	personalization: SprintPersonalizationSummary;
	scoringWeightsConfigId: string;
}

export function resolveStudyWeekdays(
	weeklyStudyDays: number,
	preferredStudyDays?: readonly number[],
): Set<number> {
	if (preferredStudyDays && preferredStudyDays.length > 0) {
		return new Set(preferredStudyDays);
	}
	const clamped = Math.min(7, Math.max(1, Math.round(weeklyStudyDays)));
	return new Set(DEFAULT_STUDY_WEEKDAYS[clamped] ?? [1, 2, 3, 4, 5]);
}

function buildNodeAncestry(trackNodes: readonly SkillNode[]): {
	nodeById: Map<string, SkillNode>;
	rootSkillByNodeId: Map<string, SkillNode>;
} {
	const nodeById = new Map<string, SkillNode>(
		trackNodes.map((node) => [node.id, node]),
	);
	const rootSkillByNodeId = new Map<string, SkillNode>();

	for (const node of trackNodes) {
		let cursor: SkillNode | undefined = node;
		const visited = new Set<string>();
		while (cursor && !visited.has(cursor.id)) {
			visited.add(cursor.id);
			if (cursor.nodeType === "skill") {
				rootSkillByNodeId.set(node.id, cursor);
				break;
			}
			cursor = cursor.parentId ? nodeById.get(cursor.parentId) : undefined;
		}
	}

	return { nodeById, rootSkillByNodeId };
}

function resolveEffectiveRecentScorecards(
	rawScorecards: readonly Scorecard[],
): Scorecard[] {
	const supersededIds = new Set<string>();
	for (const sc of rawScorecards) {
		if (sc.supersedesId) {
			supersededIds.add(sc.supersedesId);
		}
	}
	return rawScorecards.filter((sc) => !supersededIds.has(sc.id)).slice(0, 6);
}

/**
 * Loads all personalization signals for an enrollment's target week:
 * - Diagnostic Skill-Gap Report
 * - Skill Map weaknesses, freshness, checkpoints & reviewQueue
 * - Recent Peer & Professional Mock Interview Scorecards
 * - Scheduled interviews in the target week
 * - Available approved Quest Missions (standard, checkpoint, daily_quest, review)
 * - Active scoring_weights config
 */
export async function loadSprintPlanningContext(
	enrollment: Enrollment,
	weekBounds: DhakaWeekBounds,
	asOfDate: Date = new Date(),
): Promise<SprintPlanningContext> {
	const db = getDb();
	const weekStartUtc = new Date(`${weekBounds.weekStartDate}T00:00:00+06:00`);
	const weekEndUtc = new Date(`${weekBounds.weekEndDate}T23:59:59.999+06:00`);

	const [
		trackRows,
		trackNodes,
		progress,
		diagnosticRows,
		approvedMissions,
		passedAttemptRows,
		recentScorecardsRaw,
		scheduledInterviewsInWeek,
		scoringWeightsConfig,
	] = await Promise.all([
		db
			.select()
			.from(careerTracks)
			.where(eq(careerTracks.id, enrollment.careerTrackId))
			.limit(1),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
		getEnrollmentProgress(enrollment, asOfDate),
		db
			.select({
				aiEvaluation: missionAttempts.aiEvaluation,
				submittedAt: missionAttempts.submittedAt,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(questMissions.missionType, "diagnostic"),
					eq(missionAttempts.status, "evaluated"),
				),
			)
			.orderBy(
				desc(missionAttempts.submittedAt),
				desc(missionAttempts.createdAt),
			)
			.limit(1),
		db
			.select()
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, enrollment.careerTrackId),
					eq(questMissions.reviewStatus, "approved"),
					inArray(questMissions.missionType, [
						"standard",
						"chapter_checkpoint",
						"daily_quest",
						"review",
					]),
				),
			)
			.orderBy(asc(questMissions.difficulty), asc(questMissions.createdAt)),
		db
			.select({ missionId: missionAttempts.missionId })
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(missionAttempts.isIndependent, true),
					eq(missionAttempts.passed, true),
				),
			),
		db
			.select()
			.from(scorecards)
			.where(
				and(
					eq(scorecards.candidateUserId, enrollment.userId),
					eq(scorecards.careerTrackId, enrollment.careerTrackId),
					inArray(scorecards.scorecardType, ["peer", "professional"]),
				),
			)
			.orderBy(desc(scorecards.submittedAt))
			.limit(12),
		db
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.careerTrackId, enrollment.careerTrackId),
					inArray(mockInterviews.status, ["scheduled", "in_progress"]),
					gte(mockInterviews.scheduledStartAt, weekStartUtc),
					lte(mockInterviews.scheduledStartAt, weekEndUtc),
					or(
						eq(mockInterviews.candidateUserId, enrollment.userId),
						eq(mockInterviews.interviewerUserId, enrollment.userId),
					),
				),
			)
			.orderBy(asc(mockInterviews.scheduledStartAt)),
		getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
	]);

	const careerTrack = trackRows[0];
	if (!careerTrack) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Enrollment Career Track not found.",
		);
	}

	const activePackRows = careerTrack.activePackId
		? await db
				.select()
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.id, careerTrack.activePackId))
				.limit(1)
		: [];
	const activePack = activePackRows[0] ?? null;

	const { nodeById, rootSkillByNodeId } = buildNodeAncestry(trackNodes);

	const diagnosticRow = diagnosticRows[0];
	const diagnosticSkillGapReport =
		diagnosticRow?.aiEvaluation?.skillGapReport ?? null;
	const diagnosticCompleted = diagnosticRow !== undefined;

	const effectiveScorecards =
		resolveEffectiveRecentScorecards(recentScorecardsRaw);

	// Collect feedback signals from recent peer & professional scorecards
	const flaggedSkillIds = new Set<string>();
	const recommendedNodeIds = new Set<string>();
	const lowCriterionSkillIds = new Set<string>();
	const recentInterviewFocusPoints: string[] = [];

	for (const sc of effectiveScorecards) {
		if (
			sc.improvementPoint.trim().length > 0 &&
			recentInterviewFocusPoints.length < 4
		) {
			const label =
				sc.scorecardType === "professional"
					? `Mentor feedback: ${sc.improvementPoint.trim()}`
					: `Peer feedback: ${sc.improvementPoint.trim()}`;
			if (!recentInterviewFocusPoints.includes(label)) {
				recentInterviewFocusPoints.push(label);
			}
		}

		for (const flag of sc.mustHaveFlags ?? []) {
			const root = rootSkillByNodeId.get(flag.skillNodeId);
			flaggedSkillIds.add(root?.id ?? flag.skillNodeId);
		}

		for (const topicId of sc.recommendedTopicIds ?? []) {
			recommendedNodeIds.add(topicId);
			const root = rootSkillByNodeId.get(topicId);
			if (root) {
				recommendedNodeIds.add(root.id);
			}
		}

		for (const criterion of sc.criteriaScores ?? []) {
			if (criterion.level <= 2 && criterion.skillNodeId) {
				const root = rootSkillByNodeId.get(criterion.skillNodeId);
				lowCriterionSkillIds.add(root?.id ?? criterion.skillNodeId);
			}
		}
	}

	const weakConceptsLower = (diagnosticSkillGapReport?.weakConcepts ?? []).map(
		(c) => c.toLowerCase(),
	);
	const prioritiesLower = (
		diagnosticSkillGapReport?.recommendedPriorities ?? []
	).map((p) => p.toLowerCase());

	const prioritizedSkills: PrioritizedSkill[] = progress.skillMap.skills
		.map((skill) => {
			let priorityScore = (100 - skill.masteryScore) * 0.5;
			const reasons: string[] = [];

			if (flaggedSkillIds.has(skill.skillNodeId)) {
				priorityScore += 55;
				reasons.push("mentor_must_have_flag");
			}
			if (recommendedNodeIds.has(skill.skillNodeId)) {
				priorityScore += 35;
				reasons.push("interview_recommended_topic");
			}
			if (lowCriterionSkillIds.has(skill.skillNodeId)) {
				priorityScore += 25;
				reasons.push("low_interview_criterion");
			}
			if (skill.isMustHave) {
				priorityScore += 22;
				reasons.push("must_have_skill");
			}
			if (skill.freshnessFactor < 1 || skill.decayDays > 0) {
				priorityScore += 20;
				reasons.push("freshness_decay_risk");
			}
			if (skill.status === "needs_improvement") {
				priorityScore += 20;
				reasons.push("needs_improvement");
			} else if (skill.status === "developing") {
				priorityScore += 12;
				reasons.push("developing");
			} else if (skill.status === "not_assessed") {
				priorityScore += 10;
				reasons.push("not_assessed");
			}

			const skillNameLower = skill.name.toLowerCase();
			if (
				weakConceptsLower.some(
					(concept) =>
						concept.includes(skillNameLower) ||
						skillNameLower.includes(concept),
				) ||
				prioritiesLower.some((prio) => prio.includes(skillNameLower))
			) {
				priorityScore += 16;
				reasons.push("diagnostic_skill_gap");
			}

			const diagSeed =
				diagnosticSkillGapReport?.skillSeedScores?.[skill.skillNodeId];
			if (typeof diagSeed === "number" && diagSeed < 60) {
				priorityScore += 10;
			}

			return {
				skillNodeId: skill.skillNodeId,
				name: skill.name,
				slug: skill.slug,
				status: skill.status,
				isMustHave: skill.isMustHave,
				masteryScore: skill.masteryScore,
				freshnessFactor: skill.freshnessFactor,
				priorityScore,
				reasons,
			};
		})
		.sort(
			(a, b) =>
				b.priorityScore - a.priorityScore ||
				a.masteryScore - b.masteryScore ||
				a.name.localeCompare(b.name),
		);

	const skillPriorityById = new Map<string, number>(
		prioritizedSkills.map((s) => [s.skillNodeId, s.priorityScore]),
	);

	// Missing mandatory Chapter Checkpoints (must never be bypassed!)
	const missingCheckpoints: MissingCheckpointItem[] = [];
	for (const skill of progress.skillMap.skills) {
		for (const topic of skill.topics) {
			if (topic.isCheckpointRequired && !topic.checkpointPassed) {
				missingCheckpoints.push({
					topicNodeId: topic.topicNodeId,
					name: topic.name,
					parentSkillNodeId: skill.skillNodeId,
					parentSkillName: skill.name,
					priorityScore:
						(skillPriorityById.get(skill.skillNodeId) ?? 0) +
						(recommendedNodeIds.has(topic.topicNodeId) ? 30 : 0),
				});
			}
		}
	}
	missingCheckpoints.sort(
		(a, b) => b.priorityScore - a.priorityScore || a.name.localeCompare(b.name),
	);

	// Build prioritized Targeted Review items (reviewQueue -> interview recommendations -> decaying skills -> diagnostic gaps)
	const reviewTargets: ReviewTargetItem[] = [];
	const seenReviewNodeIds = new Set<string>();

	for (const item of progress.skillMap.reviewQueueItems) {
		seenReviewNodeIds.add(item.skillNodeId);
		const isDue = item.dueAt <= asOfDate.toISOString();
		reviewTargets.push({
			nodeId: item.skillNodeId,
			title: `Targeted Review: ${item.nodeName ?? "Priority Concept"} (${item.source})`,
			source: item.source,
			priority: isDue ? 100 : 70,
		});
	}

	for (const sc of effectiveScorecards) {
		for (const topicId of sc.recommendedTopicIds ?? []) {
			if (seenReviewNodeIds.has(topicId)) {
				continue;
			}
			seenReviewNodeIds.add(topicId);
			const node = nodeById.get(topicId);
			reviewTargets.push({
				nodeId: topicId,
				title: `Targeted Review: ${node?.name ?? "Interview Feedback Topic"}`,
				source:
					sc.scorecardType === "professional"
						? "mentor_scorecard"
						: "peer_scorecard",
				priority: sc.scorecardType === "professional" ? 95 : 85,
			});
		}
	}

	for (const skill of prioritizedSkills) {
		if (
			skill.freshnessFactor < 1 &&
			!seenReviewNodeIds.has(skill.skillNodeId)
		) {
			seenReviewNodeIds.add(skill.skillNodeId);
			reviewTargets.push({
				nodeId: skill.skillNodeId,
				title: `Freshness Restoration Review: ${skill.name}`,
				source: "skill_freshness",
				priority: 80,
			});
		}
	}

	for (const weakConcept of diagnosticSkillGapReport?.weakConcepts ?? []) {
		reviewTargets.push({
			nodeId: null,
			title: `Targeted Review: ${weakConcept}`,
			source: "diagnostic",
			priority: 60,
		});
	}

	reviewTargets.sort((a, b) => b.priority - a.priority);

	return {
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			slug: careerTrack.slug,
		},
		activePack,
		trackNodes,
		rootSkillByNodeId,
		nodeById,
		diagnosticCompleted,
		diagnosticSkillGapReport,
		prioritizedSkills,
		missingCheckpoints,
		reviewTargets,
		recentInterviewFocusPoints,
		approvedMissions,
		passedMissionIds: new Set(passedAttemptRows.map((row) => row.missionId)),
		scheduledInterviewsInWeek,
		peerPracticeEnabled: scoringWeightsConfig.payload.peerWeight > 0,
		professionalMockInterviewUnlocked:
			enrollment.mockInterviewUnlocked &&
			hasActivePaidPass(enrollment, asOfDate),
		scoringWeightsConfigId: scoringWeightsConfig.id,
	};
}

function getDailyTaskTarget(pace: IntakeProfileJson["preferredPace"]): number {
	if (pace === "relaxed") {
		return 1;
	}
	if (pace === "intensive") {
		return 3;
	}
	return 2;
}

function pickMissionForNode(params: {
	missions: readonly QuestMission[];
	missionType: QuestMission["missionType"];
	targetNodeId: string | null;
	rootSkillByNodeId: ReadonlyMap<string, SkillNode>;
	passedMissionIds: ReadonlySet<string>;
	usedMissionIds: ReadonlySet<string>;
}): QuestMission | null {
	const {
		missions,
		missionType,
		targetNodeId,
		rootSkillByNodeId,
		passedMissionIds,
		usedMissionIds,
	} = params;

	const candidates = missions.filter(
		(m) => m.missionType === missionType && !usedMissionIds.has(m.id),
	);
	if (candidates.length === 0) {
		return null;
	}

	const matchesTarget = (mission: QuestMission): boolean => {
		if (!targetNodeId || !mission.skillNodeId) {
			return false;
		}
		if (mission.skillNodeId === targetNodeId) {
			return true;
		}
		const missionRoot = rootSkillByNodeId.get(mission.skillNodeId);
		const targetRoot = rootSkillByNodeId.get(targetNodeId);
		return Boolean(
			missionRoot && targetRoot && missionRoot.id === targetRoot.id,
		);
	};

	const exactUnpassed = candidates.find(
		(m) => matchesTarget(m) && !passedMissionIds.has(m.id),
	);
	if (exactUnpassed) {
		return exactUnpassed;
	}

	const exactAny = candidates.find((m) => matchesTarget(m));
	if (exactAny) {
		return exactAny;
	}

	const fallbackUnpassed = candidates.find((m) => !passedMissionIds.has(m.id));
	if (fallbackUnpassed) {
		return fallbackUnpassed;
	}

	return candidates[0] ?? null;
}

function pickDailyQuestMission(params: {
	missions: readonly QuestMission[];
	batchId: string | null;
	calendarDate: string;
	usedMissionIds: ReadonlySet<string>;
}): QuestMission | null {
	const { missions, batchId, calendarDate, usedMissionIds } = params;
	const dailyMissions = missions.filter(
		(m) => m.missionType === "daily_quest" && !usedMissionIds.has(m.id),
	);
	if (dailyMissions.length === 0) {
		return null;
	}

	const exactBatchDate = dailyMissions.find(
		(m) => m.batchId === batchId && m.questDate === calendarDate,
	);
	if (exactBatchDate) {
		return exactBatchDate;
	}

	const exactDate = dailyMissions.find((m) => m.questDate === calendarDate);
	if (exactDate) {
		return exactDate;
	}

	const batchMatch = batchId
		? dailyMissions.find((m) => m.batchId === batchId)
		: undefined;
	if (batchMatch) {
		return batchMatch;
	}

	return dailyMissions[0] ?? null;
}

/**
 * Generates a personalized 7-day Monday–Sunday Sprint draft for an enrollment.
 * Preserves mandatory Chapter Checkpoint and Professional Mock Interview rules
 * (Doc Feature 3: Adaptive Preparation Rules).
 */
export function buildWeeklySprintPlan(params: {
	enrollment: Enrollment;
	weekBounds: DhakaWeekBounds;
	context: SprintPlanningContext;
	preferredStudyDays?: readonly number[];
	lockedDates?: ReadonlySet<string>;
}): WeeklySprintPlanDraft {
	const {
		enrollment,
		weekBounds,
		context,
		preferredStudyDays,
		lockedDates = new Set<string>(),
	} = params;

	const weeklyStudyDays = enrollment.intakeProfile?.weeklyStudyDays ?? 5;
	const preferredPace: IntakeProfileJson["preferredPace"] =
		enrollment.intakeProfile?.preferredPace ?? "standard";
	const studyWeekdays = resolveStudyWeekdays(
		weeklyStudyDays,
		preferredStudyDays,
	);
	const targetTasksPerDay = getDailyTaskTarget(preferredPace);

	const tasksByDate = new Map<string, PlannedTaskItem[]>();
	const plannedDates: string[] = [];

	for (const dateStr of weekBounds.calendarDates) {
		tasksByDate.set(dateStr, []);
		const isoDow = getIsoDayOfWeek(dateStr);
		if (studyWeekdays.has(isoDow) && !lockedDates.has(dateStr)) {
			plannedDates.push(dateStr);
		}
	}

	const usedMissionIds = new Set<string>();
	let approvedMissionsMatchedCount = 0;
	let scheduledInterviewsIncorporatedCount = 0;
	let hasScheduledProInterview = false;
	let scheduledPeerInterviewsCount = 0;

	// 1. Place already-scheduled Peer and Professional Mock Interviews on their exact dates
	for (const interview of context.scheduledInterviewsInWeek) {
		const dateStr = toDhakaDateString(interview.scheduledStartAt);
		const bucket = tasksByDate.get(dateStr);
		if (!bucket) {
			continue;
		}
		scheduledInterviewsIncorporatedCount += 1;
		if (interview.interviewType === "professional") {
			hasScheduledProInterview = true;
			bucket.push({
				id: crypto.randomUUID(),
				taskType: "mentor_interview",
				title: "Attend scheduled 10-minute Professional Mock Interview",
				referenceId: interview.id,
				completed: false,
			});
		} else {
			scheduledPeerInterviewsCount += 1;
			const roleLabel =
				interview.peerFormat === "role_swap"
					? "role-swap"
					: interview.candidateUserId === enrollment.userId
						? "as candidate"
						: "as interviewer";
			bucket.push({
				id: crypto.randomUUID(),
				taskType: "peer_interview",
				title: `Attend scheduled Peer Mock Interview (${roleLabel})`,
				referenceId: interview.id,
				completed: false,
			});
		}
	}

	const totalPlannedDays = plannedDates.length;

	// 2. Mandatory Chapter Checkpoint placement (never bypassed when checkpoints remain)
	if (totalPlannedDays > 0 && context.missingCheckpoints.length > 0) {
		const checkpointTarget = context.missingCheckpoints[0];
		const checkpointDate = plannedDates[totalPlannedDays - 1];
		if (checkpointTarget && checkpointDate) {
			const matchedCheckpoint = pickMissionForNode({
				missions: context.approvedMissions,
				missionType: "chapter_checkpoint",
				targetNodeId: checkpointTarget.topicNodeId,
				rootSkillByNodeId: context.rootSkillByNodeId,
				passedMissionIds: context.passedMissionIds,
				usedMissionIds,
			});
			if (matchedCheckpoint) {
				usedMissionIds.add(matchedCheckpoint.id);
				approvedMissionsMatchedCount += 1;
			}
			tasksByDate.get(checkpointDate)?.push({
				id: crypto.randomUUID(),
				taskType: "chapter_checkpoint",
				title: matchedCheckpoint
					? matchedCheckpoint.title
					: `Complete Chapter Checkpoint: ${checkpointTarget.name}`,
				...(matchedCheckpoint ? { referenceId: matchedCheckpoint.id } : {}),
				completed: false,
			});
		}
	}

	// 3. Weekly Professional Mock Interview placement once unlocked (Doc Feature 3)
	if (
		totalPlannedDays > 0 &&
		context.professionalMockInterviewUnlocked &&
		!hasScheduledProInterview
	) {
		const targetIndex = Math.max(0, Math.floor((totalPlannedDays - 1) * 0.6));
		const mentorDate = plannedDates[targetIndex];
		if (mentorDate) {
			tasksByDate.get(mentorDate)?.push({
				id: crypto.randomUUID(),
				taskType: "mentor_interview",
				title: `Book & attend weekly Professional Mock Interview (${context.careerTrack.name})`,
				completed: false,
			});
		}
	}

	// 4. Peer Mock Interview placement when peer scoring is active (candidate + interviewer roles)
	if (totalPlannedDays >= 2 && context.peerPracticeEnabled) {
		const desiredPeerSlots =
			totalPlannedDays >= 4 && preferredPace !== "relaxed" ? 2 : 1;
		const neededPeerSlots = Math.max(
			0,
			desiredPeerSlots - scheduledPeerInterviewsCount,
		);

		const candidateSlotIndex = Math.min(
			totalPlannedDays - 1,
			Math.floor(totalPlannedDays / 2),
		);
		const interviewerSlotIndex = Math.max(0, totalPlannedDays - 2);

		if (neededPeerSlots >= 1) {
			const dateStr = plannedDates[candidateSlotIndex];
			if (dateStr) {
				tasksByDate.get(dateStr)?.push({
					id: crypto.randomUUID(),
					taskType: "peer_interview",
					title: `Attend Peer-to-Peer Mock Interview as candidate (${context.careerTrack.name})`,
					completed: false,
				});
			}
		}
		if (neededPeerSlots >= 2) {
			const dateStr =
				plannedDates[
					interviewerSlotIndex === candidateSlotIndex
						? Math.max(0, candidateSlotIndex - 1)
						: interviewerSlotIndex
				];
			if (dateStr) {
				tasksByDate.get(dateStr)?.push({
					id: crypto.randomUUID(),
					taskType: "peer_interview",
					title:
						"Conduct Peer-to-Peer Mock Interview as interviewer & submit Scorecard",
					completed: false,
				});
			}
		}
	}

	// 5. Targeted Review placement (reviewQueue, interview feedback, decaying skills, diagnostic gaps)
	let reviewCursor = 0;
	const reviewSlotsBudget =
		preferredPace === "intensive"
			? Math.min(3, totalPlannedDays)
			: preferredPace === "standard"
				? Math.min(2, totalPlannedDays)
				: totalPlannedDays >= 3
					? 1
					: 0;

	for (
		let slot = 0;
		slot < reviewSlotsBudget && reviewCursor < context.reviewTargets.length;
		slot += 1
	) {
		const reviewTarget = context.reviewTargets[reviewCursor];
		reviewCursor += 1;
		if (!reviewTarget) {
			break;
		}
		// Place reviews on days with the fewest tasks so far
		const targetDate = [...plannedDates].sort(
			(a, b) =>
				(tasksByDate.get(a)?.length ?? 0) - (tasksByDate.get(b)?.length ?? 0),
		)[0];
		if (!targetDate) {
			break;
		}

		const matchedReviewMission = pickMissionForNode({
			missions: context.approvedMissions,
			missionType: "review",
			targetNodeId: reviewTarget.nodeId,
			rootSkillByNodeId: context.rootSkillByNodeId,
			passedMissionIds: context.passedMissionIds,
			usedMissionIds,
		});
		if (matchedReviewMission) {
			usedMissionIds.add(matchedReviewMission.id);
			approvedMissionsMatchedCount += 1;
		}

		tasksByDate.get(targetDate)?.push({
			id: crypto.randomUUID(),
			taskType: "targeted_review",
			title: matchedReviewMission
				? matchedReviewMission.title
				: reviewTarget.title,
			...(matchedReviewMission ? { referenceId: matchedReviewMission.id } : {}),
			completed: false,
		});
	}

	// 6. Fill Core Career Quest Missions prioritizing weak & must-have skills
	let skillCursor = 0;
	const prioritySkillsPool = context.prioritizedSkills;

	const nextQuestMissionTask = (dayIndex: number): PlannedTaskItem => {
		const targetSkill =
			prioritySkillsPool.length > 0
				? prioritySkillsPool[skillCursor % prioritySkillsPool.length]
				: undefined;
		skillCursor += 1;

		const matchedMission = pickMissionForNode({
			missions: context.approvedMissions,
			missionType: "standard",
			targetNodeId: targetSkill?.skillNodeId ?? null,
			rootSkillByNodeId: context.rootSkillByNodeId,
			passedMissionIds: context.passedMissionIds,
			usedMissionIds,
		});

		if (matchedMission) {
			usedMissionIds.add(matchedMission.id);
			approvedMissionsMatchedCount += 1;
			return {
				id: crypto.randomUUID(),
				taskType: "quest_mission",
				title: matchedMission.title,
				referenceId: matchedMission.id,
				completed: false,
			};
		}

		const focusSkillName = targetSkill?.name ?? context.careerTrack.name;
		const missionStyle =
			dayIndex % 3 === 0
				? "fundamental concept mission"
				: dayIndex % 3 === 1
					? "independent technical challenge"
					: "role-specific scenario mission";

		return {
			id: crypto.randomUUID(),
			taskType: "quest_mission",
			title: `Career Quest ${missionStyle}: ${focusSkillName}`,
			completed: false,
		};
	};

	for (let i = 0; i < plannedDates.length; i += 1) {
		const dateStr = plannedDates[i];
		if (!dateStr) {
			continue;
		}
		const bucket = tasksByDate.get(dateStr) ?? [];

		// Ensure at least one core practice/mission/checkpoint/interview task exists on every planned day
		if (bucket.length === 0) {
			bucket.push(nextQuestMissionTask(i));
		}

		// Add Daily Quest on standard & intensive paces when slots allow (supports Doc §7.6 Daily Quest + practice task rule)
		const hasDailyQuest = bucket.some((t) => t.taskType === "daily_quest");
		if (
			!hasDailyQuest &&
			preferredPace !== "relaxed" &&
			bucket.length < targetTasksPerDay
		) {
			const matchedDaily = pickDailyQuestMission({
				missions: context.approvedMissions,
				batchId: enrollment.batchId,
				calendarDate: dateStr,
				usedMissionIds,
			});
			if (matchedDaily) {
				usedMissionIds.add(matchedDaily.id);
				approvedMissionsMatchedCount += 1;
			}
			bucket.unshift({
				id: crypto.randomUUID(),
				taskType: "daily_quest",
				title: matchedDaily
					? matchedDaily.title
					: `Complete Daily Quest (${context.careerTrack.name})`,
				...(matchedDaily ? { referenceId: matchedDaily.id } : {}),
				completed: false,
			});
		}

		// Fill remaining pace capacity with weak-skill Career Quest missions or reviews
		while (bucket.length < targetTasksPerDay) {
			if (
				reviewCursor < context.reviewTargets.length &&
				bucket.every((t) => t.taskType !== "targeted_review")
			) {
				const target = context.reviewTargets[reviewCursor];
				reviewCursor += 1;
				if (target) {
					const matchedReview = pickMissionForNode({
						missions: context.approvedMissions,
						missionType: "review",
						targetNodeId: target.nodeId,
						rootSkillByNodeId: context.rootSkillByNodeId,
						passedMissionIds: context.passedMissionIds,
						usedMissionIds,
					});
					if (matchedReview) {
						usedMissionIds.add(matchedReview.id);
						approvedMissionsMatchedCount += 1;
					}
					bucket.push({
						id: crypto.randomUUID(),
						taskType: "targeted_review",
						title: matchedReview ? matchedReview.title : target.title,
						...(matchedReview ? { referenceId: matchedReview.id } : {}),
						completed: false,
					});
					continue;
				}
			}

			bucket.push(nextQuestMissionTask(i));
		}

		tasksByDate.set(dateStr, bucket);
	}

	const plannedDateSet = new Set(plannedDates);
	const days: PlannedWeekDayDraft[] = weekBounds.calendarDates.map(
		(dateStr) => {
			const isPlanned = plannedDateSet.has(dateStr);
			const rawTasks = tasksByDate.get(dateStr) ?? [];
			const validatedTasks = plannedTasksJsonSchema.parse(rawTasks);

			return {
				calendarDate: dateStr,
				dayType: isPlanned || validatedTasks.length > 0 ? "planned" : "rest",
				plannedTasks: validatedTasks,
			};
		},
	);

	const summary: SprintPersonalizationSummary = {
		careerTrack: {
			id: context.careerTrack.id,
			name: context.careerTrack.name,
			slug: context.careerTrack.slug,
			activePackId: context.activePack?.id ?? null,
			activePackVersion: context.activePack?.version ?? null,
		},
		diagnosticCompleted: context.diagnosticCompleted,
		diagnosticWeakConcepts: (
			context.diagnosticSkillGapReport?.weakConcepts ?? []
		).slice(0, 6),
		diagnosticPriorities: (
			context.diagnosticSkillGapReport?.recommendedPriorities ?? []
		).slice(0, 6),
		priorityWeakSkills: context.prioritizedSkills.slice(0, 5).map((s) => ({
			skillNodeId: s.skillNodeId,
			name: s.name,
			status: s.status,
			isMustHave: s.isMustHave,
			masteryScore: s.masteryScore,
			freshnessFactor: s.freshnessFactor,
		})),
		missingCheckpointTopics: context.missingCheckpoints
			.slice(0, 5)
			.map((c) => ({
				topicNodeId: c.topicNodeId,
				name: c.name,
				parentSkillNodeId: c.parentSkillNodeId,
			})),
		dueReviewQueueCount: context.reviewTargets.filter((t) => t.priority >= 100)
			.length,
		recentInterviewFocusPoints: context.recentInterviewFocusPoints,
		approvedMissionsMatchedCount,
		scheduledInterviewsIncorporatedCount,
		peerPracticeEnabled: context.peerPracticeEnabled,
		professionalMockInterviewUnlocked:
			context.professionalMockInterviewUnlocked,
		mandatoryAssessmentsPreserved: true,
	};

	return {
		days,
		personalization: summary,
		scoringWeightsConfigId: context.scoringWeightsConfigId,
	};
}
