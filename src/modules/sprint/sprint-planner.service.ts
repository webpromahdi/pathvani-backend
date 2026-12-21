import { and, asc, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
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
	type SprintWhyThisSprintJson,
	sprintPauses,
} from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	enumerateDhakaDateKeys,
	getDhakaDateString,
} from "../../utils/dhaka-date.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { SprintPlanRecommendationsOutput } from "../ai-gateway/ai-gateway.validation.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { getEnrollmentProgress } from "../scoring/scoring.service.js";
import type {
	DhakaWeekBounds,
	IsoWeekdayNumber,
	SprintPersonalizationSummary,
} from "./sprint.types.js";
import {
	normalizePreferredStudyDays,
	normalizeSprintPreferencesFromEnrollment,
} from "./sprint-preferences.helper.js";
import {
	buildDeterministicWeeklySchedule,
	type ScheduledSprintDayDraft,
	type SchedulerAssessedSkill,
	type SchedulerMissingCheckpoint,
	type SchedulerReviewTarget,
	type SchedulerUnassessedSkill,
} from "./sprint-scheduler.helper.js";

const DEFAULT_STUDY_WEEKDAYS: Readonly<Record<number, readonly number[]>> = {
	1: [1],
	2: [1, 4],
	3: [1, 3, 5],
	4: [1, 2, 4, 6],
	5: [1, 2, 3, 4, 5],
	6: [1, 2, 3, 4, 5, 6],
	7: [1, 2, 3, 4, 5, 6, 7],
};

interface PrioritizedSkill extends SchedulerAssessedSkill {
	reasons: string[];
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
	diagnosticReport: DiagnosticReport | null;
	diagnosticSkillGapReport: NonNullable<
		AttemptEvaluationJson["skillGapReport"]
	> | null;
	assessedWeakSkills: PrioritizedSkill[];
	assessedStrongSkills: Array<{
		skillNodeId: string;
		name: string;
		score: number | null;
	}>;
	unassessedSkills: SchedulerUnassessedSkill[];
	unassessedSkillIds: Set<string>;
	prioritizedSkills: PrioritizedSkill[];
	missingCheckpoints: SchedulerMissingCheckpoint[];
	reviewTargets: SchedulerReviewTarget[];
	recentInterviewFocusPoints: string[];
	approvedMissions: QuestMission[];
	passedMissionIds: Set<string>;
	scheduledInterviewsInWeek: MockInterview[];
	activePausedDates: Set<string>;
	peerPracticeEnabled: boolean;
	professionalMockInterviewUnlocked: boolean;
	preMentorThreshold: number;
	scoringWeightsConfigId: string;
}

export type PlannedWeekDayDraft = ScheduledSprintDayDraft;

export interface SprintGenerationAiMeta {
	packId: string | null;
	packVersion: string | null;
	aiWorkflow: string;
	aiProvider: string | null;
	aiModel: string | null;
	promptVersion: string | null;
	generatorMode: string;
}

export interface WeeklySprintPlanDraft {
	days: PlannedWeekDayDraft[];
	whyThisSprint: SprintWhyThisSprintJson;
	nextAvailablePreparationDate: string | null;
	personalization: SprintPersonalizationSummary;
	scoringWeightsConfigId: string;
	aiMeta: SprintGenerationAiMeta;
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
 * - Persisted `diagnostic_reports` (latest completed) + fallback legacy `mission_attempts`
 * - Skill Map weaknesses, freshness, checkpoints & reviewQueue (strictly separating unassessed areas)
 * - Overlapping `sprint_pauses` records
 * - Recent Peer & Professional Mock Interview Scorecards
 * - Scheduled interviews in the target week
 * - Approved Quest Missions (standard, checkpoint, daily_quest, review)
 * - Active `scoring_weights` and `unlock_thresholds` configurations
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
		diagnosticReportRows,
		diagnosticAttemptRows,
		approvedMissions,
		passedAttemptRows,
		recentScorecardsRaw,
		scheduledInterviewsInWeek,
		overlappingPauses,
		scoringWeightsConfig,
		unlockThresholdsConfig,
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
			.select()
			.from(diagnosticReports)
			.where(
				and(
					eq(diagnosticReports.enrollmentId, enrollment.id),
					eq(diagnosticReports.analysisStatus, "completed"),
				),
			)
			.orderBy(desc(diagnosticReports.analysisCompletedAt))
			.limit(1),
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
		db
			.select()
			.from(sprintPauses)
			.where(
				and(
					eq(sprintPauses.enrollmentId, enrollment.id),
					inArray(sprintPauses.lifecycleState, [
						"active",
						"scheduled",
						"approved",
					]),
					lte(sprintPauses.startDate, weekBounds.weekEndDate),
					gte(sprintPauses.endDate, weekBounds.weekStartDate),
				),
			),
		getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
		getActiveConfiguration("unlock_thresholds", enrollment.careerTrackId),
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

	const diagnosticReport = diagnosticReportRows[0] ?? null;
	const diagnosticAttemptRow = diagnosticAttemptRows[0];
	const diagnosticSkillGapReport =
		diagnosticReport?.legacySkillGapReport ??
		diagnosticAttemptRow?.aiEvaluation?.skillGapReport ??
		null;
	const diagnosticCompleted = Boolean(
		diagnosticReport !== null || diagnosticAttemptRow !== undefined,
	);

	// Collect overlapping paused dates within the target week
	const activePausedDates = new Set<string>();
	for (const pause of overlappingPauses) {
		let clippedStart = pause.startDate;
		if (clippedStart.localeCompare(weekBounds.weekStartDate) < 0) {
			clippedStart = weekBounds.weekStartDate;
		}
		let clippedEnd = pause.endDate;
		if (clippedEnd.localeCompare(weekBounds.weekEndDate) > 0) {
			clippedEnd = weekBounds.weekEndDate;
		}
		for (const dateKey of enumerateDhakaDateKeys(clippedStart, clippedEnd)) {
			activePausedDates.add(dateKey);
		}
	}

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

	// Build diagnostic skill lookup and strictly identify unassessed skills
	const diagnosticAssessmentBySkillId = new Map(
		(diagnosticReport?.skillAssessments ?? []).map((item) => [
			item.skillNodeId,
			item,
		]),
	);
	const diagnosticPriorityBySkillId = new Map(
		(diagnosticReport?.priorities ?? []).map((item) => [
			item.skillNodeId,
			item,
		]),
	);
	const explicitUnassessedSkillIds = new Set<string>();
	for (const area of diagnosticReport?.unassessedAreas ?? []) {
		if (area.skillNodeId) {
			explicitUnassessedSkillIds.add(area.skillNodeId);
		}
	}

	const weakConceptsLower = (diagnosticSkillGapReport?.weakConcepts ?? []).map(
		(c) => c.toLowerCase(),
	);
	const prioritiesLower = (
		diagnosticSkillGapReport?.recommendedPriorities ?? []
	).map((p) => p.toLowerCase());

	const assessedWeakSkills: PrioritizedSkill[] = [];
	const assessedStrongSkills: Array<{
		skillNodeId: string;
		name: string;
		score: number | null;
	}> = [];
	const unassessedSkills: SchedulerUnassessedSkill[] = [];
	const unassessedSkillIds = new Set<string>();

	// Sort root skills by sortOrder so foundational skills naturally order before advanced ones
	const rootSkillOrder = new Map<string, number>();
	for (const node of trackNodes) {
		if (node.nodeType === "skill") {
			rootSkillOrder.set(node.id, node.sortOrder);
		}
	}

	for (const skill of progress.skillMap.skills) {
		const diagAssessment = diagnosticAssessmentBySkillId.get(skill.skillNodeId);
		const isUnassessedInDiag =
			diagAssessment !== undefined
				? diagAssessment.status === "not_assessed" ||
					diagAssessment.answeredQuestions === 0
				: explicitUnassessedSkillIds.has(skill.skillNodeId);

		const isStrictlyUnassessed =
			skill.status === "not_assessed" &&
			(diagnosticReport === null ||
				isUnassessedInDiag ||
				diagAssessment === undefined);

		if (isStrictlyUnassessed) {
			unassessedSkillIds.add(skill.skillNodeId);
			unassessedSkills.push({
				skillNodeId: skill.skillNodeId,
				name: skill.name,
				slug: skill.slug,
				isMustHave: skill.isMustHave,
			});
			continue;
		}

		const effectiveStatus =
			skill.status !== "not_assessed"
				? skill.status
				: (diagAssessment?.status ?? "developing");
		const effectiveScore =
			skill.status !== "not_assessed"
				? skill.masteryScore
				: (diagAssessment?.seededScore ?? skill.masteryScore);

		if (effectiveStatus === "proficient" || effectiveStatus === "mastered") {
			assessedStrongSkills.push({
				skillNodeId: skill.skillNodeId,
				name: skill.name,
				score: effectiveScore,
			});
		}

		let priorityScore = (100 - effectiveScore) * 0.5;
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
		const diagPriority = diagnosticPriorityBySkillId.get(skill.skillNodeId);
		if (diagPriority) {
			priorityScore += Math.max(10, 34 - diagPriority.rank * 4);
			reasons.push("diagnostic_priority");
		}
		if (skill.isMustHave) {
			priorityScore += 22;
			reasons.push("must_have_skill");
		}
		if (skill.freshnessFactor < 1 || skill.decayDays > 0) {
			priorityScore += 20;
			reasons.push("freshness_decay_risk");
		}
		if (effectiveStatus === "needs_improvement") {
			priorityScore += 22;
			reasons.push("needs_improvement");
		} else if (effectiveStatus === "developing") {
			priorityScore += 12;
			reasons.push("developing");
		}

		const skillNameLower = skill.name.toLowerCase();
		if (
			weakConceptsLower.some(
				(concept) =>
					concept.includes(skillNameLower) || skillNameLower.includes(concept),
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

		assessedWeakSkills.push({
			skillNodeId: skill.skillNodeId,
			name: skill.name,
			slug: skill.slug,
			status: effectiveStatus,
			isMustHave: skill.isMustHave,
			masteryScore: effectiveScore,
			freshnessFactor: skill.freshnessFactor,
			priorityScore,
			actionHint: diagPriority?.practiceNext,
			reasons,
		});
	}

	assessedWeakSkills.sort(
		(a, b) =>
			b.priorityScore - a.priorityScore ||
			a.masteryScore - b.masteryScore ||
			(rootSkillOrder.get(a.skillNodeId) ?? 999) -
				(rootSkillOrder.get(b.skillNodeId) ?? 999) ||
			a.name.localeCompare(b.name),
	);

	const skillPriorityById = new Map<string, number>(
		assessedWeakSkills.map((s) => [s.skillNodeId, s.priorityScore]),
	);

	// Missing mandatory Chapter Checkpoints (must never be bypassed!)
	const missingCheckpoints: SchedulerMissingCheckpoint[] = [];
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

	// Build prioritized Targeted Review items (strictly excluding unassessed skills)
	const reviewTargets: SchedulerReviewTarget[] = [];
	const seenReviewNodeIds = new Set<string>();

	for (const item of progress.skillMap.reviewQueueItems) {
		if (unassessedSkillIds.has(item.skillNodeId)) {
			continue;
		}
		seenReviewNodeIds.add(item.skillNodeId);
		const isDue = item.dueAt <= asOfDate.toISOString();
		reviewTargets.push({
			nodeId: item.skillNodeId,
			skillName: item.nodeName ?? null,
			title: `Targeted Review: ${item.nodeName ?? "Priority Concept"}`,
			source: item.source,
			priority: isDue ? 100 : 70,
		});
	}

	for (const sc of effectiveScorecards) {
		for (const topicId of sc.recommendedTopicIds ?? []) {
			if (seenReviewNodeIds.has(topicId) || unassessedSkillIds.has(topicId)) {
				continue;
			}
			seenReviewNodeIds.add(topicId);
			const node = nodeById.get(topicId);
			reviewTargets.push({
				nodeId: topicId,
				skillName: node?.name ?? null,
				title: `Targeted Review: ${node?.name ?? "Interview Feedback Topic"}`,
				source:
					sc.scorecardType === "professional"
						? "mentor_scorecard"
						: "peer_scorecard",
				priority: sc.scorecardType === "professional" ? 95 : 85,
			});
		}
	}

	for (const skill of assessedWeakSkills) {
		if (
			skill.freshnessFactor < 1 &&
			!seenReviewNodeIds.has(skill.skillNodeId)
		) {
			seenReviewNodeIds.add(skill.skillNodeId);
			reviewTargets.push({
				nodeId: skill.skillNodeId,
				skillName: skill.name,
				title: `Freshness Restoration Review: ${skill.name}`,
				source: "skill_freshness",
				priority: 80,
			});
		}
	}

	for (const priority of diagnosticReport?.priorities ?? []) {
		if (
			seenReviewNodeIds.has(priority.skillNodeId) ||
			unassessedSkillIds.has(priority.skillNodeId)
		) {
			continue;
		}
		seenReviewNodeIds.add(priority.skillNodeId);
		reviewTargets.push({
			nodeId: priority.skillNodeId,
			skillName: priority.title,
			title: `Targeted Review: ${priority.title}`,
			source: "diagnostic_priority",
			priority: Math.max(55, 75 - priority.rank * 3),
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
		diagnosticReport,
		diagnosticSkillGapReport,
		assessedWeakSkills,
		assessedStrongSkills,
		unassessedSkills,
		unassessedSkillIds,
		prioritizedSkills: assessedWeakSkills,
		missingCheckpoints,
		reviewTargets,
		recentInterviewFocusPoints,
		approvedMissions,
		passedMissionIds: new Set(passedAttemptRows.map((row) => row.missionId)),
		scheduledInterviewsInWeek,
		activePausedDates,
		peerPracticeEnabled: scoringWeightsConfig.payload.peerWeight > 0,
		professionalMockInterviewUnlocked:
			enrollment.mockInterviewUnlocked &&
			hasActivePaidPass(enrollment, asOfDate),
		preMentorThreshold:
			unlockThresholdsConfig.payload.mockInterviewMinPreMentorScore,
		scoringWeightsConfigId: scoringWeightsConfig.id,
	};
}

function sanitizeAiRecommendations(
	raw: SprintPlanRecommendationsOutput,
	context: SprintPlanningContext,
): SprintPlanRecommendationsOutput {
	const validFocus = raw.recommendedFocusOrder.filter(
		(item) =>
			context.nodeById.has(item.skillNodeId) &&
			!context.unassessedSkillIds.has(item.skillNodeId),
	);

	return {
		whyThisSprint: raw.whyThisSprint,
		recommendedFocusOrder: validFocus,
	};
}

function buildPersonalizationSummary(
	context: SprintPlanningContext,
	approvedMissionsMatchedCount: number,
	scheduledInterviewsIncorporatedCount: number,
): SprintPersonalizationSummary {
	return {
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
			context.diagnosticReport?.priorities.map((p) => p.title) ??
			context.diagnosticSkillGapReport?.recommendedPriorities ??
			[]
		).slice(0, 6),
		priorityWeakSkills: context.assessedWeakSkills.slice(0, 5).map((s) => ({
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
}

/**
 * Hybrid AI + Deterministic weekly Sprint generator (Phase 08).
 * - Invokes AI Gateway `sprint_plan_recommendations` grounded in active Role Knowledge Pack
 *   with strict schema + unassessed-area validation.
 * - Falls back cleanly to deterministic scheduling (`generatorMode: 'deterministic_fallback'`)
 *   whenever external AI is unavailable, rate-limited, or errors.
 * - Deterministic time-budgeted scheduler guarantees per-day minute caps, rest/pause day preservation,
 *   midweek/0-remaining-day safety, mandatory Chapter Checkpoints, and honest `availableInCurrentPhase`.
 */
export async function generateHybridWeeklySprintPlan(params: {
	enrollment: Enrollment;
	weekBounds: DhakaWeekBounds;
	context: SprintPlanningContext;
	todayDhaka: string;
	passExpiryDate: string | null;
	preferredStudyDays?: readonly number[];
	lockedDates?: ReadonlySet<string>;
	carryoverFocusSkillIds?: ReadonlySet<string>;
	skipAiQuotaCheck?: boolean;
}): Promise<WeeklySprintPlanDraft> {
	const {
		enrollment,
		weekBounds,
		context,
		todayDhaka,
		passExpiryDate,
		preferredStudyDays,
		lockedDates = new Set<string>(),
		carryoverFocusSkillIds,
		skipAiQuotaCheck = false,
	} = params;

	const normalizedPrefs = normalizeSprintPreferencesFromEnrollment(enrollment);
	const resolvedStudyDays: IsoWeekdayNumber[] =
		preferredStudyDays && preferredStudyDays.length > 0
			? normalizePreferredStudyDays(preferredStudyDays)
			: normalizedPrefs.preferredStudyDays;

	const weeklyMinutes = resolvedStudyDays.reduce(
		(sum, day) =>
			sum +
			(normalizedPrefs.dailyMinuteOverrides[String(day)] ??
				normalizedPrefs.dailyMinutes),
		0,
	);

	let aiRecommendations: SprintPlanRecommendationsOutput | null = null;
	let aiMeta: SprintGenerationAiMeta = {
		packId: context.activePack?.id ?? null,
		packVersion: context.activePack?.version ?? null,
		aiWorkflow: "sprint_plan_recommendations",
		aiProvider: null,
		aiModel: null,
		promptVersion: null,
		generatorMode: "deterministic_fallback",
	};

	if (context.activePack) {
		try {
			const aiResult = await aiGatewayService.executeWorkflow({
				workflow: "sprint_plan_recommendations",
				actorUserId: enrollment.userId,
				careerTrackId: enrollment.careerTrackId,
				enrollmentId: enrollment.id,
				skipQuotaCheck: skipAiQuotaCheck,
				ragOptions: {
					skillNodeIds: context.assessedWeakSkills
						.slice(0, 6)
						.map((s) => s.skillNodeId),
					queryText: `${context.careerTrack.name} ${normalizedPrefs.preparationGoal}`,
				},
				input: {
					careerTrackTitle: context.careerTrack.name,
					preparationGoal: normalizedPrefs.preparationGoal,
					preferredPace: normalizedPrefs.preferredPace,
					weeklyMinutes,
					upcomingInterviewDate: normalizedPrefs.upcomingInterviewDate,
					customGoalsText: enrollment.intakeProfile?.goals ?? undefined,
					assessedWeakSkills: context.assessedWeakSkills
						.slice(0, 8)
						.map((s) => ({
							skillNodeId: s.skillNodeId,
							name: s.name,
							score: s.masteryScore,
							status: s.status,
							isMustHave: s.isMustHave,
						})),
					assessedStrongSkills: context.assessedStrongSkills.slice(0, 4),
					unassessedAreaTitles: context.unassessedSkills.map((u) => u.name),
					diagnosticPriorities: (context.diagnosticReport?.priorities ?? [])
						.filter((p) => !context.unassessedSkillIds.has(p.skillNodeId))
						.slice(0, 5)
						.map((p) => ({
							rank: p.rank,
							skillNodeId: p.skillNodeId,
							title: p.title,
						})),
					missingCheckpointNames: context.missingCheckpoints
						.slice(0, 4)
						.map((c) => c.name),
					recentFeedbackPoints: context.recentInterviewFocusPoints.slice(0, 4),
				},
			});

			aiRecommendations = sanitizeAiRecommendations(aiResult.data, context);
			aiMeta = {
				packId: aiResult.metadata.packId,
				packVersion: aiResult.metadata.packVersion,
				aiWorkflow: aiResult.metadata.workflow,
				aiProvider: aiResult.metadata.provider,
				aiModel: aiResult.metadata.model,
				promptVersion: aiResult.metadata.promptVersion,
				generatorMode: aiResult.metadata.generatorMode,
			};
		} catch {
			// Graceful deterministic fallback (Phase 08 requirement: AI failure/quota must never block Sprint generation)
			aiRecommendations = null;
		}
	}

	const scheduled = buildDeterministicWeeklySchedule({
		careerTrack: context.careerTrack,
		packVersion: aiMeta.packVersion ?? context.activePack?.version ?? null,
		weekBounds,
		todayDhaka,
		passExpiryDate,
		batchId: enrollment.batchId,
		userId: enrollment.userId,
		preferences: {
			preferredStudyDays: resolvedStudyDays,
			dailyMinutes: normalizedPrefs.dailyMinutes,
			dailyMinuteOverrides: normalizedPrefs.dailyMinuteOverrides,
			preferredPace: normalizedPrefs.preferredPace,
			preparationGoal: normalizedPrefs.preparationGoal,
			upcomingInterviewDate: normalizedPrefs.upcomingInterviewDate,
		},
		assessedWeakSkills: context.assessedWeakSkills,
		unassessedSkills: context.unassessedSkills,
		missingCheckpoints: context.missingCheckpoints,
		reviewTargets: context.reviewTargets,
		approvedMissions: context.approvedMissions,
		rootSkillByNodeId: context.rootSkillByNodeId,
		passedMissionIds: context.passedMissionIds,
		scheduledInterviewsInWeek: context.scheduledInterviewsInWeek,
		activePausedDates: context.activePausedDates,
		lockedDates,
		peerPracticeEnabled: context.peerPracticeEnabled,
		professionalMockInterviewUnlocked:
			context.professionalMockInterviewUnlocked,
		preMentorThreshold: context.preMentorThreshold,
		aiRecommendations,
		carryoverFocusSkillIds,
	});

	return {
		days: scheduled.days,
		whyThisSprint: scheduled.whyThisSprint,
		nextAvailablePreparationDate: scheduled.nextAvailablePreparationDate,
		personalization: buildPersonalizationSummary(
			context,
			scheduled.approvedMissionsMatchedCount,
			scheduled.scheduledInterviewsIncorporatedCount,
		),
		scoringWeightsConfigId: context.scoringWeightsConfigId,
		aiMeta,
	};
}

/**
 * Synchronous deterministic wrapper retained for backward-compatible callers/tests.
 */
export function buildWeeklySprintPlan(params: {
	enrollment: Enrollment;
	weekBounds: DhakaWeekBounds;
	context: SprintPlanningContext;
	preferredStudyDays?: readonly number[];
	lockedDates?: ReadonlySet<string>;
	asOfDate?: Date;
}): WeeklySprintPlanDraft {
	const {
		enrollment,
		weekBounds,
		context,
		preferredStudyDays,
		lockedDates = new Set<string>(),
		asOfDate = new Date(),
	} = params;

	const normalizedPrefs = normalizeSprintPreferencesFromEnrollment(enrollment);
	const resolvedStudyDays: IsoWeekdayNumber[] =
		preferredStudyDays && preferredStudyDays.length > 0
			? normalizePreferredStudyDays(preferredStudyDays)
			: normalizedPrefs.preferredStudyDays;

	const todayDhaka = getDhakaDateString(asOfDate);
	const passExpiryDate = enrollment.passExpiresAt
		? getDhakaDateString(enrollment.passExpiresAt)
		: null;

	const scheduled = buildDeterministicWeeklySchedule({
		careerTrack: context.careerTrack,
		packVersion: context.activePack?.version ?? null,
		weekBounds,
		todayDhaka,
		passExpiryDate,
		batchId: enrollment.batchId,
		userId: enrollment.userId,
		preferences: {
			preferredStudyDays: resolvedStudyDays,
			dailyMinutes: normalizedPrefs.dailyMinutes,
			dailyMinuteOverrides: normalizedPrefs.dailyMinuteOverrides,
			preferredPace: normalizedPrefs.preferredPace,
			preparationGoal: normalizedPrefs.preparationGoal,
			upcomingInterviewDate: normalizedPrefs.upcomingInterviewDate,
		},
		assessedWeakSkills: context.assessedWeakSkills,
		unassessedSkills: context.unassessedSkills,
		missingCheckpoints: context.missingCheckpoints,
		reviewTargets: context.reviewTargets,
		approvedMissions: context.approvedMissions,
		rootSkillByNodeId: context.rootSkillByNodeId,
		passedMissionIds: context.passedMissionIds,
		scheduledInterviewsInWeek: context.scheduledInterviewsInWeek,
		activePausedDates: context.activePausedDates,
		lockedDates,
		peerPracticeEnabled: context.peerPracticeEnabled,
		professionalMockInterviewUnlocked:
			context.professionalMockInterviewUnlocked,
		preMentorThreshold: context.preMentorThreshold,
		aiRecommendations: null,
	});

	return {
		days: scheduled.days,
		whyThisSprint: scheduled.whyThisSprint,
		nextAvailablePreparationDate: scheduled.nextAvailablePreparationDate,
		personalization: buildPersonalizationSummary(
			context,
			scheduled.approvedMissionsMatchedCount,
			scheduled.scheduledInterviewsIncorporatedCount,
		),
		scoringWeightsConfigId: context.scoringWeightsConfigId,
		aiMeta: {
			packId: context.activePack?.id ?? null,
			packVersion: context.activePack?.version ?? null,
			aiWorkflow: "sprint_plan_recommendations",
			aiProvider: null,
			aiModel: null,
			promptVersion: null,
			generatorMode: "deterministic_fallback",
		},
	};
}

export type { PlannedTasksJson };
