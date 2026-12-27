import type { SkillNode } from "../../db/schema/career-track.js";
import type { DiagnosticReport } from "../../db/schema/diagnose.js";
import type {
	MissionAttempt,
	QuestMission,
	TargetedReviewItem,
} from "../../db/schema/quest-mission.js";
import type { ScoreLedgerEntry } from "../../db/schema/scoring.js";
import {
	computeBestOfLastAverage,
	mapMasteryScoreToStatus,
} from "../scoring/mastery.service.js";
import type { SkillMapStatus } from "../scoring/scoring.types.js";
import { resolveEffectiveReviewItemStatus } from "./career-quest-review.service.js";

export type SkillTopicActionType = "review" | "practice" | "explore";

export type SkillFreshnessStatus =
	| "fresh"
	| "cooling"
	| "decayed"
	| "suspended";

export type EffectiveFreshnessStatus = SkillFreshnessStatus | null;

export type RecommendedNextReasonSource =
	| "targeted_review"
	| "freshness_decay"
	| "weak_skill"
	| "diagnostic_priority"
	| "next_unassessed"
	| "reinforcement";

export interface TopicProgressMetric {
	topicNodeId: string;
	status: SkillMapStatus;
	masteryPercent: number | null;
	lastPracticedAt: string | null;
	actionType: SkillTopicActionType;
	missionId: string | null;
	reviewItemId: string | null;
	estimatedMinutes: number;
	dueReviewsCount: number;
	weakConceptNames: string[];
	requiresGeneration: boolean;
}

export interface SkillProgressSummaryCounts {
	totalSkillsCount: number;
	assessedSkillsCount: number;
	needsImprovementCount: number;
	developingCount: number;
	proficientCount: number;
	masteredCount: number;
	notAssessedCount: number;
	dueReviewsCount: number;
	decayedSkillsCount: number;
}

export interface SkillProgressRecommendedNext {
	id: string;
	skillNodeId: string;
	skillName: string;
	topicNodeId: string;
	topicName: string;
	title: string;
	reason: string;
	reasonSource: RecommendedNextReasonSource;
	estimatedMinutes: number;
	ctaLabel: "Start review" | "Start practice" | "Explore topic";
	actionType: SkillTopicActionType;
	missionId: string | null;
	reviewItemId: string | null;
	requiresGeneration: boolean;
}

export interface ComputeTopicProgressInput {
	trackNodes: readonly SkillNode[];
	approvedMissions: readonly QuestMission[];
	attempts: readonly MissionAttempt[];
	reviewItems: readonly TargetedReviewItem[];
	diagnosticReport: DiagnosticReport | null;
	scoreLedgerEntries: readonly ScoreLedgerEntry[];
	skillFreshnessBySkillId: ReadonlyMap<string, SkillFreshnessStatus>;
	masteryBestOfLast?: { best: number; last: number };
	todayDhaka: string;
}

export interface SkillProgressSummarySkillInput {
	status: SkillMapStatus;
	freshnessStatus: SkillFreshnessStatus;
	dueReviewsCount: number;
}

export interface RecommendedNextChapterInput {
	chapterNodeId: string;
	name: string;
	isCheckpointRequired: boolean;
	checkpointPassed: boolean;
	status: SkillMapStatus;
	masteryPercent: number | null;
	actionType: SkillTopicActionType;
	missionId: string | null;
	reviewItemId: string | null;
	estimatedMinutes: number;
	dueReviewsCount: number;
	weakConceptNames: readonly string[];
	requiresGeneration: boolean;
}

export interface RecommendedNextSkillInput {
	skillNodeId: string;
	name: string;
	isMustHave: boolean;
	status: SkillMapStatus;
	masteryScore: number;
	freshnessStatus: SkillFreshnessStatus;
	chapters: readonly RecommendedNextChapterInput[];
}

export interface SelectRecommendedNextInput {
	skills: readonly RecommendedNextSkillInput[];
	diagnosticPrioritySkillIds: ReadonlySet<string>;
	dueReviewPriorityByTopicId: ReadonlyMap<string, number>;
}

const DEFAULT_REVIEW_MINUTES = 10;
const DEFAULT_PRACTICE_MINUTES = 15;

export function deriveTopicActionType(input: {
	status: SkillMapStatus;
	hasDueReview: boolean;
	parentFreshnessStatus: SkillFreshnessStatus;
}): SkillTopicActionType {
	if (
		input.hasDueReview ||
		input.parentFreshnessStatus === "decayed" ||
		input.status === "needs_improvement"
	) {
		return "review";
	}
	if (input.status === "not_assessed") {
		return "explore";
	}
	return "practice";
}

function ctaLabelForAction(
	actionType: SkillTopicActionType,
): SkillProgressRecommendedNext["ctaLabel"] {
	if (actionType === "review") return "Start review";
	if (actionType === "explore") return "Explore topic";
	return "Start practice";
}

function normalizeLabel(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, " ");
}

interface TopicEvidenceEvent {
	score: number;
	occurredAt: Date;
	sortKey: string;
	isDiagnostic: boolean;
}

/**
 * Computes honest topic-level mastery, status, freshness-aware actionType,
 * weak concepts, and best launchable approved missionId for every topic node.
 *
 * Strictly enforces:
 * - Diagnostic-only evidence caps at `"proficient"` (never `"mastered"`).
 * - Unassessed sibling topics never inherit a parent skill score (`masteryPercent: null`).
 * - Assisted attempts (`isIndependent === false`) are excluded from mastery status.
 */
export function computeTopicProgressMetrics(
	input: ComputeTopicProgressInput,
): Map<string, TopicProgressMetric> {
	const {
		trackNodes,
		approvedMissions,
		attempts,
		reviewItems,
		diagnosticReport,
		scoreLedgerEntries,
		skillFreshnessBySkillId,
		masteryBestOfLast = { best: 3, last: 5 },
		todayDhaka,
	} = input;

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const topicNodes = trackNodes.filter((n) => n.nodeType === "topic");
	const topicById = new Map(topicNodes.map((t) => [t.id, t]));
	const topicByNormalizedName = new Map<string, SkillNode>();
	for (const topic of topicNodes) {
		topicByNormalizedName.set(normalizeLabel(topic.name), topic);
	}

	// Map any topic or concept node ID -> its owning topic node ID
	const topicIdByNodeId = new Map<string, string>();
	for (const node of trackNodes) {
		if (node.nodeType === "topic") {
			topicIdByNodeId.set(node.id, node.id);
		} else if (node.nodeType === "concept" && node.parentId) {
			if (topicById.has(node.parentId)) {
				topicIdByNodeId.set(node.id, node.parentId);
			}
		}
	}

	const missionById = new Map(approvedMissions.map((m) => [m.id, m]));
	const missionsByTopicId = new Map<string, QuestMission[]>();
	for (const mission of approvedMissions) {
		const resolvedTopicId =
			(mission.chapterNodeId && topicById.has(mission.chapterNodeId)
				? mission.chapterNodeId
				: null) ??
			(mission.conceptNodeId
				? (topicIdByNodeId.get(mission.conceptNodeId) ?? null)
				: null);
		if (!resolvedTopicId) continue;
		const bucket = missionsByTopicId.get(resolvedTopicId) ?? [];
		bucket.push(mission);
		missionsByTopicId.set(resolvedTopicId, bucket);
	}

	const eventsByTopicId = new Map<string, TopicEvidenceEvent[]>();
	const seenLedgerAttemptIds = new Set<string>();
	for (const topic of topicNodes) {
		eventsByTopicId.set(topic.id, []);
	}

	// 1. Independent eligible non-diagnostic mission attempts mapped to this topic
	for (const attempt of attempts) {
		if (attempt.status !== "submitted" && attempt.status !== "evaluated") {
			continue;
		}
		if (
			!attempt.isIndependent ||
			!attempt.isScoringEligible ||
			attempt.score === null
		) {
			continue;
		}
		const mission = missionById.get(attempt.missionId);
		if (!mission) continue;
		const resolvedTopicId =
			(mission.chapterNodeId && topicById.has(mission.chapterNodeId)
				? mission.chapterNodeId
				: null) ??
			(mission.conceptNodeId
				? (topicIdByNodeId.get(mission.conceptNodeId) ?? null)
				: null);
		if (!resolvedTopicId) continue;

		const numericScore = Number(attempt.score);
		if (!Number.isFinite(numericScore)) continue;

		seenLedgerAttemptIds.add(attempt.id);
		eventsByTopicId.get(resolvedTopicId)?.push({
			score: numericScore,
			occurredAt: attempt.submittedAt ?? attempt.updatedAt ?? attempt.startedAt,
			sortKey: `att:${attempt.id}`,
			isDiagnostic: false,
		});
	}

	// 2. Score ledger rows directly scoped to a topic or its child concepts (never root skills)
	for (const entry of scoreLedgerEntries) {
		if (!entry.skillNodeId) continue;
		const resolvedTopicId = topicIdByNodeId.get(entry.skillNodeId);
		if (!resolvedTopicId) continue;

		if (
			entry.missionAttemptId &&
			seenLedgerAttemptIds.has(entry.missionAttemptId)
		) {
			continue;
		}

		const isDiagnostic = entry.eventType === "diagnostic";
		const isEligibleNonDiag =
			entry.eventType === "quest_mission" ||
			entry.eventType === "chapter_checkpoint" ||
			entry.eventType === "daily_quest" ||
			entry.eventType === "mentor_scorecard";

		if (!isDiagnostic && !isEligibleNonDiag) continue;

		const numericScore = Number(entry.normalizedScore);
		if (!Number.isFinite(numericScore)) continue;

		eventsByTopicId.get(resolvedTopicId)?.push({
			score: numericScore,
			occurredAt: entry.createdAt,
			sortKey: `led:${entry.id}`,
			isDiagnostic,
		});
	}

	// 3. Diagnostic question feedback explicitly matching a topic or child concept
	if (diagnosticReport?.questionFeedback) {
		for (const qf of diagnosticReport.questionFeedback) {
			if (qf.status !== "assessed" || qf.score === null) continue;
			if (!Number.isFinite(qf.score)) continue;

			const matchedTopicId =
				(qf.skillNodeId ? topicIdByNodeId.get(qf.skillNodeId) : undefined) ??
				topicByNormalizedName.get(normalizeLabel(qf.topic))?.id;

			if (!matchedTopicId) continue;

			const existingEvents = eventsByTopicId.get(matchedTopicId) ?? [];
			const alreadyHasLedgerDiag = existingEvents.some((e) => e.isDiagnostic);
			if (alreadyHasLedgerDiag) continue;

			existingEvents.push({
				score: qf.score,
				occurredAt:
					diagnosticReport.analysisCompletedAt ?? diagnosticReport.updatedAt,
				sortKey: `diag-q:${qf.questionId}:${qf.questionNumber}`,
				isDiagnostic: true,
			});
			eventsByTopicId.set(matchedTopicId, existingEvents);
		}
	}

	// 4. Review items mapped strictly in memory via resolveEffectiveReviewItemStatus
	const activeReviewsByTopicId = new Map<
		string,
		Array<{
			item: TargetedReviewItem;
			effectiveStatus: TargetedReviewItem["status"];
		}>
	>();
	for (const item of reviewItems) {
		const effectiveStatus = resolveEffectiveReviewItemStatus(
			item.status,
			item.scheduledFor,
			todayDhaka,
		);
		if (effectiveStatus === "completed") continue;

		const resolvedTopicId =
			(item.chapterNodeId && topicById.has(item.chapterNodeId)
				? item.chapterNodeId
				: null) ??
			(item.conceptNodeId
				? (topicIdByNodeId.get(item.conceptNodeId) ?? null)
				: null);
		if (!resolvedTopicId) continue;

		const bucket = activeReviewsByTopicId.get(resolvedTopicId) ?? [];
		bucket.push({ item, effectiveStatus });
		activeReviewsByTopicId.set(resolvedTopicId, bucket);
	}

	const completedMissionIds = new Set<string>();
	const activeMissionIds = new Set<string>();
	for (const attempt of attempts) {
		if (attempt.status === "in_progress") {
			activeMissionIds.add(attempt.missionId);
		} else if (
			attempt.status === "submitted" ||
			attempt.status === "evaluated"
		) {
			completedMissionIds.add(attempt.missionId);
		}
	}

	const result = new Map<string, TopicProgressMetric>();

	for (const topic of topicNodes) {
		const events = (eventsByTopicId.get(topic.id) ?? []).sort(
			(a, b) =>
				a.occurredAt.getTime() - b.occurredAt.getTime() ||
				a.sortKey.localeCompare(b.sortKey),
		);

		const scores = events.map((e) => e.score);
		const hasNonDiagnosticEvidence = events.some((e) => !e.isDiagnostic);
		const { average } = computeBestOfLastAverage(
			scores,
			masteryBestOfLast.best,
			masteryBestOfLast.last,
		);

		const status = mapMasteryScoreToStatus(average, scores.length, {
			hasNonDiagnosticEvidence,
		});
		const masteryPercent =
			status === "not_assessed" ? null : Math.round(average);
		const lastPracticedAt =
			events.length > 0
				? (events[events.length - 1]?.occurredAt.toISOString() ?? null)
				: null;

		const topicReviews = (activeReviewsByTopicId.get(topic.id) ?? []).sort(
			(a, b) => b.item.priority - a.item.priority,
		);
		const dueReviews = topicReviews.filter((r) => r.effectiveStatus === "due");
		const topDueReview = dueReviews[0]?.item ?? null;

		const weakConceptNames: string[] = [];
		const seenNames = new Set<string>();
		for (const { item } of topicReviews) {
			const conceptName = item.conceptNodeId
				? (nodeById.get(item.conceptNodeId)?.name ?? null)
				: null;
			const label = conceptName ?? topic.name;
			if (!seenNames.has(label)) {
				seenNames.add(label);
				weakConceptNames.push(label);
			}
		}

		const parentFreshnessStatus: SkillFreshnessStatus = topic.parentId
			? (skillFreshnessBySkillId.get(topic.parentId) ?? "fresh")
			: "fresh";

		const actionType = deriveTopicActionType({
			status,
			hasDueReview: dueReviews.length > 0,
			parentFreshnessStatus,
		});

		const topicMissions = missionsByTopicId.get(topic.id) ?? [];
		const inProgressMission =
			topicMissions.find((m) => activeMissionIds.has(m.id)) ?? null;
		const linkedDueReviewMission = topDueReview?.missionId
			? (missionById.get(topDueReview.missionId) ?? null)
			: null;
		const reviewMission =
			topicMissions.find((m) => m.missionType === "review") ?? null;
		const nextUncompletedStd =
			topicMissions.find(
				(m) => m.missionType === "standard" && !completedMissionIds.has(m.id),
			) ?? null;
		const anyStdOrReview =
			topicMissions.find(
				(m) => m.missionType === "standard" || m.missionType === "review",
			) ?? null;

		let selectedMission: QuestMission | null = null;
		if (inProgressMission) {
			selectedMission = inProgressMission;
		} else if (actionType === "review") {
			selectedMission =
				linkedDueReviewMission ??
				reviewMission ??
				nextUncompletedStd ??
				anyStdOrReview;
		} else {
			selectedMission = nextUncompletedStd ?? anyStdOrReview;
		}

		const estimatedMinutes =
			selectedMission?.estimatedMinutes ??
			(actionType === "review"
				? DEFAULT_REVIEW_MINUTES
				: DEFAULT_PRACTICE_MINUTES);

		result.set(topic.id, {
			topicNodeId: topic.id,
			status,
			masteryPercent,
			lastPracticedAt,
			actionType,
			missionId: selectedMission?.id ?? null,
			reviewItemId: topDueReview?.id ?? null,
			estimatedMinutes,
			dueReviewsCount: dueReviews.length,
			weakConceptNames,
			requiresGeneration: selectedMission === null,
		});
	}

	return result;
}

export function computeSkillProgressSummary(
	skills: readonly SkillProgressSummarySkillInput[],
): SkillProgressSummaryCounts {
	let assessedSkillsCount = 0;
	let needsImprovementCount = 0;
	let developingCount = 0;
	let proficientCount = 0;
	let masteredCount = 0;
	let notAssessedCount = 0;
	let dueReviewsCount = 0;
	let decayedSkillsCount = 0;

	for (const skill of skills) {
		dueReviewsCount += skill.dueReviewsCount;
		if (skill.status === "not_assessed") {
			notAssessedCount += 1;
			continue;
		}
		assessedSkillsCount += 1;
		if (skill.freshnessStatus === "decayed") {
			decayedSkillsCount += 1;
		}
		switch (skill.status) {
			case "needs_improvement":
				needsImprovementCount += 1;
				break;
			case "developing":
				developingCount += 1;
				break;
			case "proficient":
				proficientCount += 1;
				break;
			case "mastered":
				masteredCount += 1;
				break;
		}
	}

	return {
		totalSkillsCount: skills.length,
		assessedSkillsCount,
		needsImprovementCount,
		developingCount,
		proficientCount,
		masteredCount,
		notAssessedCount,
		dueReviewsCount,
		decayedSkillsCount,
	};
}

function buildRecommendationObject(params: {
	skill: RecommendedNextSkillInput;
	chapter: RecommendedNextChapterInput;
	reason: string;
	reasonSource: RecommendedNextReasonSource;
	actionType: SkillTopicActionType;
}): SkillProgressRecommendedNext {
	const { skill, chapter, reason, reasonSource, actionType } = params;
	return {
		id: `rec:${chapter.chapterNodeId}`,
		skillNodeId: skill.skillNodeId,
		skillName: skill.name,
		topicNodeId: chapter.chapterNodeId,
		topicName: chapter.name,
		title:
			reasonSource === "targeted_review" && chapter.weakConceptNames[0]
				? chapter.weakConceptNames[0]
				: chapter.name,
		reason,
		reasonSource,
		estimatedMinutes: chapter.estimatedMinutes,
		ctaLabel: ctaLabelForAction(actionType),
		actionType,
		missionId: chapter.missionId,
		reviewItemId: actionType === "review" ? chapter.reviewItemId : null,
		requiresGeneration: chapter.requiresGeneration,
	};
}

/**
 * Selects a single prioritized learner-facing recommendation across all track skills
 * using a deterministic 6-tier priority order:
 * 1. Highest-priority due targeted review item
 * 2. Decayed assessed skill needing a refresh (must-have first)
 * 3. Needs-improvement topic (diagnostic priority first, then must-have, then lowest mastery)
 * 4. Lowest-mastery developing topic (must-have first)
 * 5. First unlocked not_assessed foundational topic
 * 6. Lowest-mastery proficient/mastered topic for reinforcement
 */
export function selectRecommendedNextAction(
	input: SelectRecommendedNextInput,
): SkillProgressRecommendedNext | null {
	const { skills, diagnosticPrioritySkillIds, dueReviewPriorityByTopicId } =
		input;

	const pairs: Array<{
		skill: RecommendedNextSkillInput;
		chapter: RecommendedNextChapterInput;
	}> = [];

	for (const skill of skills) {
		for (const chapter of skill.chapters) {
			pairs.push({ skill, chapter });
		}
	}

	if (pairs.length === 0) {
		return null;
	}

	// Tier 1: Due targeted review item
	const dueCandidates = pairs
		.filter((p) => p.chapter.dueReviewsCount > 0)
		.sort((a, b) => {
			const prioA =
				dueReviewPriorityByTopicId.get(a.chapter.chapterNodeId) ?? 0;
			const prioB =
				dueReviewPriorityByTopicId.get(b.chapter.chapterNodeId) ?? 0;
			return (
				prioB - prioA ||
				Number(b.skill.isMustHave) - Number(a.skill.isMustHave) ||
				a.skill.masteryScore - b.skill.masteryScore
			);
		});
	if (dueCandidates[0]) {
		const { skill, chapter } = dueCandidates[0];
		const focusLabel = chapter.weakConceptNames[0] ?? chapter.name;
		return buildRecommendationObject({
			skill,
			chapter,
			reason: `${focusLabel} is due for a quick review in ${skill.name}.`,
			reasonSource: "targeted_review",
			actionType: "review",
		});
	}

	// Tier 2: Decayed skill topic needing refresh (must-have first)
	const decayedCandidates = pairs
		.filter(
			(p) =>
				p.skill.status !== "not_assessed" &&
				p.skill.freshnessStatus === "decayed",
		)
		.sort(
			(a, b) =>
				Number(b.skill.isMustHave) - Number(a.skill.isMustHave) ||
				(a.chapter.masteryPercent ?? 100) - (b.chapter.masteryPercent ?? 100),
		);
	if (decayedCandidates[0]) {
		const { skill, chapter } = decayedCandidates[0];
		return buildRecommendationObject({
			skill,
			chapter,
			reason: `It has been a while since you practiced ${skill.name}. A short refresh keeps it sharp.`,
			reasonSource: "freshness_decay",
			actionType: "review",
		});
	}

	// Tier 3: needs_improvement topic (diagnostic priority first)
	const weakCandidates = pairs
		.filter((p) => p.chapter.status === "needs_improvement")
		.sort((a, b) => {
			const diagA = Number(diagnosticPrioritySkillIds.has(a.skill.skillNodeId));
			const diagB = Number(diagnosticPrioritySkillIds.has(b.skill.skillNodeId));
			return (
				diagB - diagA ||
				Number(b.skill.isMustHave) - Number(a.skill.isMustHave) ||
				(a.chapter.masteryPercent ?? 100) - (b.chapter.masteryPercent ?? 100)
			);
		});
	if (weakCandidates[0]) {
		const { skill, chapter } = weakCandidates[0];
		const isDiagPriority = diagnosticPrioritySkillIds.has(skill.skillNodeId);
		return buildRecommendationObject({
			skill,
			chapter,
			reason: isDiagPriority
				? `Your Skill Test highlighted ${skill.name} as a top priority to strengthen first.`
				: `Strengthening ${chapter.name} will build a stronger foundation in ${skill.name}.`,
			reasonSource: isDiagPriority ? "diagnostic_priority" : "weak_skill",
			actionType: "review",
		});
	}

	// Tier 4: Lowest-mastery developing topic
	const developingCandidates = pairs
		.filter((p) => p.chapter.status === "developing")
		.sort(
			(a, b) =>
				Number(b.skill.isMustHave) - Number(a.skill.isMustHave) ||
				(a.chapter.masteryPercent ?? 100) - (b.chapter.masteryPercent ?? 100),
		);
	if (developingCandidates[0]) {
		const { skill, chapter } = developingCandidates[0];
		return buildRecommendationObject({
			skill,
			chapter,
			reason: `Targeted practice on ${chapter.name} will help move ${skill.name} forward.`,
			reasonSource: "weak_skill",
			actionType: "practice",
		});
	}

	// Tier 5: First unlocked not_assessed topic (must-have first, preserving chapter order)
	const unlockedUnassessed: Array<{
		skill: RecommendedNextSkillInput;
		chapter: RecommendedNextChapterInput;
	}> = [];
	for (const skill of skills) {
		for (let i = 0; i < skill.chapters.length; i += 1) {
			const chapter = skill.chapters[i];
			if (chapter?.status !== "not_assessed") continue;
			const prev = i > 0 ? skill.chapters[i - 1] : null;
			const isLocked = Boolean(
				prev?.isCheckpointRequired && !prev.checkpointPassed,
			);
			if (!isLocked) {
				unlockedUnassessed.push({ skill, chapter });
				break;
			}
		}
	}
	unlockedUnassessed.sort(
		(a, b) => Number(b.skill.isMustHave) - Number(a.skill.isMustHave),
	);
	if (unlockedUnassessed[0]) {
		const { skill, chapter } = unlockedUnassessed[0];
		return buildRecommendationObject({
			skill,
			chapter,
			reason: `Explore ${chapter.name} to start building verified progress in ${skill.name}.`,
			reasonSource: "next_unassessed",
			actionType: "explore",
		});
	}

	// Tier 6: Reinforcement on lowest-mastery proficient/mastered topic
	const reinforcementCandidates = [...pairs].sort(
		(a, b) =>
			(a.chapter.masteryPercent ?? 100) - (b.chapter.masteryPercent ?? 100),
	);
	const pick = reinforcementCandidates[0];
	if (!pick) return null;

	return buildRecommendationObject({
		skill: pick.skill,
		chapter: pick.chapter,
		reason: `Keep ${pick.chapter.name} fresh with a focused practice session.`,
		reasonSource: "reinforcement",
		actionType: "practice",
	});
}
