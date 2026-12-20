import { and, eq, gte, lte } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import type {
	RoleKnowledgePack,
	SkillNode,
} from "../../db/schema/career-track.js";
import type { Enrollment, SkillMapJson } from "../../db/schema/enrollment.js";
import type { ScorecardCriteriaJson } from "../../db/schema/interview.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import type { SprintDay } from "../../db/schema/sprint.js";
import { isPassExpired } from "../../middleware/require-enrollment.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import {
	appendLedgerEntry,
	type EffectiveScoreLedgerEntry,
	type LedgerEventType,
} from "./score-ledger.service.js";
import {
	clamp,
	diffCalendarDays,
	type FreshnessRulesPayload,
	type MasteryCalculationResult,
	normalizeFloat,
	parseNumeric,
	type ScoringWeightsPayload,
	type SkillMapStatus,
	type SkillMasteryBreakdown,
	type TopicCheckpointStatus,
	toDhakaDateString,
} from "./scoring.types.js";

export interface MissionAttemptScoringInfo {
	id: string;
	isIndependent: boolean;
	isScoringEligible: boolean;
	passed: boolean;
	status: string;
	skillNodeId: string | null;
}

export interface MentorScorecardSkillEvidence {
	scorecardId: string;
	submittedAt: Date;
	criteriaScores: ScorecardCriteriaJson;
}

export interface CalculateMasteryInput {
	enrollment: Enrollment;
	trackNodes: readonly SkillNode[];
	activePack: RoleKnowledgePack | null;
	effectiveLedgerEntries: readonly EffectiveScoreLedgerEntry[];
	missionAttemptsById: ReadonlyMap<string, MissionAttemptScoringInfo>;
	effectiveMentorScorecards?: readonly MentorScorecardSkillEvidence[];
	sprintDaysList: readonly SprintDay[];
	scoringWeights: ScoringWeightsPayload;
	freshnessRules: FreshnessRulesPayload;
	asOfDate: Date;
}

export interface RecordFreshnessRestorationInput {
	enrollment: Enrollment;
	skillNodeId: string;
	restoringNormalizedScore: number;
	previousFreshnessFactor: number;
	previousEffectiveMastery: number;
	restoredEffectiveMastery: number;
	freshnessRules: FreshnessRulesPayload;
	configId?: string;
	packId?: string | null;
	packVersion?: string;
	sourceSummary?: string;
}

const MASTERY_ELIGIBLE_EVENT_TYPES: ReadonlySet<LedgerEventType> = new Set([
	"diagnostic",
	"quest_mission",
	"chapter_checkpoint",
	"daily_quest",
	"mentor_scorecard",
]);

interface SkillTimelineEvent {
	kind: "assessment" | "freshness_restore";
	score: number;
	occurredAt: Date;
	sortKey: string;
	eventType?: LedgerEventType;
}

interface FreshnessIntervalComputation {
	rawElapsedDays: number;
	pausedDays: number;
	expiredSuspensionDays: number;
	effectiveInactiveDays: number;
	decayDays: number;
	freshnessFactor: number;
	decaySuspended: boolean;
}

/**
 * Self-declared exam/holiday pauses and Admin-approved extended pauses suspend
 * Skill Freshness decay (Doc §7.5). Regular weekly rest days do not.
 */
export function isFreshnessPauseDay(day: SprintDay): boolean {
	if (day.dayType === "exam_pause" || day.dayType === "holiday_pause") {
		return (
			day.pauseStatus === "self_declared" || day.pauseStatus === "approved"
		);
	}
	if (day.dayType === "extended_pause") {
		return day.pauseStatus === "approved";
	}
	return false;
}

export function mapMasteryScoreToStatus(
	effectiveMastery: number,
	assessmentsCount: number,
	options?: { hasNonDiagnosticEvidence?: boolean },
): SkillMapStatus {
	if (assessmentsCount === 0) {
		return "not_assessed";
	}
	if (effectiveMastery < 40) {
		return "needs_improvement";
	}
	if (effectiveMastery < 60) {
		return "developing";
	}
	if (effectiveMastery < 80) {
		return "proficient";
	}
	return options?.hasNonDiagnosticEvidence ? "mastered" : "proficient";
}

/**
 * Computes best-of-last average (Doc §7.4) with initialization rules when fewer
 * assessments exist:
 * - 0 assessments -> 0
 * - 1..best assessments -> average of all available
 * - (best+1)..last assessments -> average of best `best`
 * - >last assessments -> average of best `best` of the last `last`
 */
export function computeBestOfLastAverage(
	scores: readonly number[],
	best: number,
	last: number,
): { average: number; windowScoresUsed: number[] } {
	if (scores.length === 0) {
		return { average: 0, windowScoresUsed: [] };
	}
	const recentWindow = scores.slice(-last);
	const sortedDesc = [...recentWindow].sort((a, b) => b - a);
	const selected = sortedDesc.slice(0, Math.min(best, sortedDesc.length));
	const sum = selected.reduce((acc, value) => acc + value, 0);
	return {
		average: normalizeFloat(clamp(sum / selected.length, 0, 100)),
		windowScoresUsed: selected,
	};
}

/**
 * Computes Skill Freshness decay across (lastPracticedDate, asOfDateStr] while
 * excluding eligible pause days and suspending decay after pass expiry (Doc §7.5 & §7.17).
 */
export function computeFreshnessInterval(params: {
	lastPracticedDate: string;
	asOfDateStr: string;
	decayCutoffDate: string | null;
	suspendAllDecay: boolean;
	pauseDates: ReadonlySet<string>;
	freshnessRules: FreshnessRulesPayload;
}): FreshnessIntervalComputation {
	const {
		lastPracticedDate,
		asOfDateStr,
		decayCutoffDate,
		suspendAllDecay,
		pauseDates,
		freshnessRules,
	} = params;

	const rawElapsedDays = Math.max(
		0,
		diffCalendarDays(lastPracticedDate, asOfDateStr),
	);

	if (suspendAllDecay || rawElapsedDays === 0) {
		return {
			rawElapsedDays,
			pausedDays: 0,
			expiredSuspensionDays: suspendAllDecay ? rawElapsedDays : 0,
			effectiveInactiveDays: 0,
			decayDays: 0,
			freshnessFactor: 1,
			decaySuspended: suspendAllDecay,
		};
	}

	const effectiveEnd =
		decayCutoffDate && decayCutoffDate < asOfDateStr
			? decayCutoffDate
			: asOfDateStr;
	const decaySuspendedByCutoff =
		decayCutoffDate !== null && decayCutoffDate < asOfDateStr;

	if (effectiveEnd <= lastPracticedDate) {
		return {
			rawElapsedDays,
			pausedDays: 0,
			expiredSuspensionDays: rawElapsedDays,
			effectiveInactiveDays: 0,
			decayDays: 0,
			freshnessFactor: 1,
			decaySuspended: decaySuspendedByCutoff,
		};
	}

	const expiredSuspensionDays = Math.max(
		0,
		diffCalendarDays(effectiveEnd, asOfDateStr),
	);

	let pausedDays = 0;
	for (const pauseDate of pauseDates) {
		if (pauseDate > lastPracticedDate && pauseDate <= effectiveEnd) {
			pausedDays += 1;
		}
	}

	const effectiveInactiveDays = Math.max(
		0,
		rawElapsedDays - expiredSuspensionDays - pausedDays,
	);
	const decayDays = Math.max(
		0,
		effectiveInactiveDays - freshnessRules.gracePeriodDays,
	);
	const rawFactor = normalizeFloat(
		1 - (decayDays * freshnessRules.dailyDecayPercent) / 100,
	);
	const freshnessFactor = normalizeFloat(
		clamp(rawFactor, freshnessRules.floorRatioOfBestScore, 1),
	);

	const asOfIsPaused = pauseDates.has(asOfDateStr);

	return {
		rawElapsedDays,
		pausedDays,
		expiredSuspensionDays,
		effectiveInactiveDays,
		decayDays,
		freshnessFactor,
		decaySuspended: decaySuspendedByCutoff || asOfIsPaused,
	};
}

/**
 * Resolves any skill/topic/concept node ID up to its root `skill` node ID
 * and (if applicable) its `topic` node ID.
 */
function buildNodeAncestryMaps(trackNodes: readonly SkillNode[]): {
	nodeById: Map<string, SkillNode>;
	rootSkillByNodeId: Map<string, SkillNode>;
	topicByNodeId: Map<string, SkillNode>;
} {
	const nodeById = new Map<string, SkillNode>(
		trackNodes.map((node) => [node.id, node]),
	);
	const rootSkillByNodeId = new Map<string, SkillNode>();
	const topicByNodeId = new Map<string, SkillNode>();

	for (const node of trackNodes) {
		let cursor: SkillNode | undefined = node;
		const visited = new Set<string>();
		while (cursor && !visited.has(cursor.id)) {
			visited.add(cursor.id);
			if (cursor.nodeType === "topic" && !topicByNodeId.has(node.id)) {
				topicByNodeId.set(node.id, cursor);
			}
			if (cursor.nodeType === "skill") {
				rootSkillByNodeId.set(node.id, cursor);
				break;
			}
			cursor = cursor.parentId ? nodeById.get(cursor.parentId) : undefined;
		}
	}

	return { nodeById, rootSkillByNodeId, topicByNodeId };
}

function isLedgerEntryEligibleForMastery(
	entry: EffectiveScoreLedgerEntry,
	missionAttemptsById: ReadonlyMap<string, MissionAttemptScoringInfo>,
): boolean {
	if (!MASTERY_ELIGIBLE_EVENT_TYPES.has(entry.originalEntry.eventType)) {
		return false;
	}
	const attemptId = entry.originalEntry.missionAttemptId;
	if (!attemptId) {
		return true;
	}
	const attempt = missionAttemptsById.get(attemptId);
	if (!attempt) {
		// Attempt metadata missing: fall back to trusting ledger row only if not explicitly flagged ineligible.
		return true;
	}
	return attempt.isIndependent && attempt.isScoringEligible;
}

function didCheckpointEntryPass(
	entry: EffectiveScoreLedgerEntry,
	missionAttemptsById: ReadonlyMap<string, MissionAttemptScoringInfo>,
	restoreOnPassScoreMin: number,
): boolean {
	if (entry.originalEntry.eventType !== "chapter_checkpoint") {
		return false;
	}
	const attemptId = entry.originalEntry.missionAttemptId;
	if (attemptId) {
		const attempt = missionAttemptsById.get(attemptId);
		if (attempt) {
			return (
				attempt.isIndependent && attempt.isScoringEligible && attempt.passed
			);
		}
	}

	const inputs = entry.originalEntry.evidence.calculationInputs;
	if (inputs && typeof inputs.passed === "boolean") {
		return inputs.passed;
	}

	return entry.effectiveNormalizedScore >= restoreOnPassScoreMin;
}

/**
 * Computes Mastery, Skill Freshness decay/suspension/restoration, Chapter Checkpoints,
 * and rebuilds the derived `skillMap` from append-only `score_ledger` entries (Doc §7.4–§7.5).
 */
export function calculateMasteryAndFreshness(
	input: CalculateMasteryInput,
): MasteryCalculationResult {
	const {
		enrollment,
		trackNodes,
		activePack,
		effectiveLedgerEntries,
		missionAttemptsById,
		effectiveMentorScorecards = [],
		sprintDaysList,
		scoringWeights,
		freshnessRules,
		asOfDate,
	} = input;

	const asOfDateStr = toDhakaDateString(asOfDate);
	const { rootSkillByNodeId, topicByNodeId } =
		buildNodeAncestryMaps(trackNodes);

	const rootSkills = trackNodes.filter((node) => node.nodeType === "skill");
	const topicNodes = trackNodes.filter((node) => node.nodeType === "topic");

	const pauseDates = new Set<string>();
	for (const day of sprintDaysList) {
		if (isFreshnessPauseDay(day)) {
			pauseDates.add(day.calendarDate);
		}
	}

	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";
	const suspendAllDecay = passExpired && enrollment.passExpiresAt === null;
	const decayCutoffDate =
		passExpired && enrollment.passExpiresAt !== null
			? toDhakaDateString(enrollment.passExpiresAt)
			: null;

	const timelineBySkillId = new Map<string, SkillTimelineEvent[]>();
	for (const skill of rootSkills) {
		timelineBySkillId.set(skill.id, []);
	}

	const passedTopicIds = new Set<string>();
	const mentorScorecardIdsWithPerSkillLedger = new Set<string>();

	for (const entry of effectiveLedgerEntries) {
		const orig = entry.originalEntry;
		const resolvedNodeId =
			entry.effectiveSkillNodeId ??
			(orig.missionAttemptId
				? (missionAttemptsById.get(orig.missionAttemptId)?.skillNodeId ?? null)
				: null);

		if (orig.eventType === "freshness_restore" && resolvedNodeId) {
			const rootSkill = rootSkillByNodeId.get(resolvedNodeId);
			if (rootSkill) {
				timelineBySkillId.get(rootSkill.id)?.push({
					kind: "freshness_restore",
					score: entry.effectiveNormalizedScore,
					occurredAt: orig.createdAt,
					sortKey: orig.id,
				});
			}
			continue;
		}

		if (orig.eventType === "chapter_checkpoint" && resolvedNodeId) {
			const topicNode = topicByNodeId.get(resolvedNodeId);
			if (
				topicNode &&
				didCheckpointEntryPass(
					entry,
					missionAttemptsById,
					freshnessRules.restoreOnPassScoreMin,
				)
			) {
				passedTopicIds.add(topicNode.id);
			}
		}

		if (!isLedgerEntryEligibleForMastery(entry, missionAttemptsById)) {
			continue;
		}

		if (
			orig.eventType === "mentor_scorecard" &&
			orig.scorecardId &&
			resolvedNodeId
		) {
			mentorScorecardIdsWithPerSkillLedger.add(orig.scorecardId);
		}

		if (!resolvedNodeId) {
			continue;
		}

		const rootSkill = rootSkillByNodeId.get(resolvedNodeId);
		if (!rootSkill) {
			continue;
		}

		timelineBySkillId.get(rootSkill.id)?.push({
			kind: "assessment",
			score: clamp(entry.effectiveNormalizedScore, 0, 100),
			occurredAt: orig.createdAt,
			sortKey: orig.id,
			eventType: orig.eventType,
		});
	}

	// Include criterion-level skill assessments from qualifying professional Mentor Scorecards
	// when per-skill mentor_scorecard ledger entries were not separately emitted for that scorecard.
	for (const sc of effectiveMentorScorecards) {
		if (mentorScorecardIdsWithPerSkillLedger.has(sc.scorecardId)) {
			continue;
		}
		for (let idx = 0; idx < sc.criteriaScores.length; idx += 1) {
			const criterion = sc.criteriaScores[idx];
			if (!criterion?.skillNodeId) {
				continue;
			}
			const rootSkill = rootSkillByNodeId.get(criterion.skillNodeId);
			if (!rootSkill) {
				continue;
			}
			timelineBySkillId.get(rootSkill.id)?.push({
				kind: "assessment",
				score: clamp(criterion.normalizedScore, 0, 100),
				occurredAt: sc.submittedAt,
				sortKey: `${sc.scorecardId}:${idx}`,
				eventType: "mentor_scorecard",
			});
		}
	}

	const topicCheckpoints: TopicCheckpointStatus[] = topicNodes.map((topic) => ({
		topicNodeId: topic.id,
		parentSkillNodeId: topic.parentId,
		name: topic.name,
		slug: topic.slug,
		isCheckpointRequired: topic.isCheckpointRequired,
		checkpointPassed: passedTopicIds.has(topic.id),
	}));

	const requiredTopicCheckpoints = topicCheckpoints.filter(
		(topic) => topic.isCheckpointRequired,
	);
	const missingCheckpointTopicIds = requiredTopicCheckpoints
		.filter((topic) => !topic.checkpointPassed)
		.map((topic) => topic.topicNodeId);

	const { best, last } = scoringWeights.masteryBestOfLast;
	const existingSkillMap = enrollment.skillMap ?? {};
	const nextSkillMap: SkillMapJson = {};

	// Preserve non-root skillMap entries (e.g., concept-level reviewQueue schedules)
	const rootSkillIdSet = new Set(rootSkills.map((s) => s.id));
	for (const [nodeId, existingEntry] of Object.entries(existingSkillMap)) {
		if (!rootSkillIdSet.has(nodeId)) {
			const topicMatch = topicCheckpoints.find((t) => t.topicNodeId === nodeId);
			nextSkillMap[nodeId] = topicMatch
				? { ...existingEntry, checkpointPassed: topicMatch.checkpointPassed }
				: existingEntry;
		}
	}

	const skillsBreakdown: SkillMasteryBreakdown[] = [];
	let weightedMasterySum = 0;
	let totalWeight = 0;
	let assessedSkillsCount = 0;

	for (const skill of rootSkills) {
		const events = timelineBySkillId.get(skill.id) ?? [];
		events.sort(
			(a, b) =>
				a.occurredAt.getTime() - b.occurredAt.getTime() ||
				a.sortKey.localeCompare(b.sortKey),
		);

		const assessmentScores: number[] = [];
		let bestScore = 0;
		let lastFreshPracticeAt: Date | null = null;

		for (const ev of events) {
			if (ev.kind === "freshness_restore") {
				lastFreshPracticeAt = ev.occurredAt;
				continue;
			}

			assessmentScores.push(ev.score);
			const prefixResult = computeBestOfLastAverage(
				assessmentScores,
				best,
				last,
			);
			if (prefixResult.average > bestScore) {
				bestScore = prefixResult.average;
			}

			if (lastFreshPracticeAt === null) {
				lastFreshPracticeAt = ev.occurredAt;
			} else {
				const priorInterval = computeFreshnessInterval({
					lastPracticedDate: toDhakaDateString(lastFreshPracticeAt),
					asOfDateStr: toDhakaDateString(ev.occurredAt),
					decayCutoffDate,
					suspendAllDecay,
					pauseDates,
					freshnessRules,
				});
				// Within grace period: any eligible practice keeps skill fresh.
				// Once decayed: only a passing assessment (>= restoreOnPassScoreMin) restores freshness (Doc §7.5).
				if (
					priorInterval.decayDays === 0 ||
					ev.score >= freshnessRules.restoreOnPassScoreMin
				) {
					lastFreshPracticeAt = ev.occurredAt;
				}
			}
		}

		const { average: baseMastery, windowScoresUsed } = computeBestOfLastAverage(
			assessmentScores,
			best,
			last,
		);
		bestScore = Math.max(bestScore, baseMastery);

		const assessmentsCount = assessmentScores.length;
		if (assessmentsCount > 0) {
			assessedSkillsCount += 1;
		}

		const freshness =
			lastFreshPracticeAt !== null
				? computeFreshnessInterval({
						lastPracticedDate: toDhakaDateString(lastFreshPracticeAt),
						asOfDateStr,
						decayCutoffDate,
						suspendAllDecay,
						pauseDates,
						freshnessRules,
					})
				: {
						rawElapsedDays: 0,
						pausedDays: 0,
						expiredSuspensionDays: 0,
						effectiveInactiveDays: 0,
						decayDays: 0,
						freshnessFactor: 1,
						decaySuspended: passExpired,
					};

		let effectiveMastery = 0;
		if (assessmentsCount > 0 && baseMastery > 0) {
			const decayed = normalizeFloat(baseMastery * freshness.freshnessFactor);
			const floorScore = normalizeFloat(
				bestScore * freshnessRules.floorRatioOfBestScore,
			);
			effectiveMastery = normalizeFloat(
				clamp(Math.max(decayed, Math.min(baseMastery, floorScore)), 0, 100),
			);
		}

		const hasNonDiagnosticEvidence = events.some(
			(event) =>
				event.kind === "assessment" &&
				event.eventType !== undefined &&
				event.eventType !== "diagnostic",
		);
		const status = mapMasteryScoreToStatus(
			effectiveMastery,
			assessmentsCount,
			{ hasNonDiagnosticEvidence },
		);

		const skillTopics = topicCheckpoints.filter(
			(topic) => topic.parentSkillNodeId === skill.id,
		);
		const skillRequiredTopics = skillTopics.filter(
			(topic) => topic.isCheckpointRequired,
		);
		const passedRequiredCount = skillRequiredTopics.filter(
			(topic) => topic.checkpointPassed,
		).length;
		const skillCheckpointPassed =
			skillRequiredTopics.length > 0
				? passedRequiredCount === skillRequiredTopics.length
				: skillTopics.some((topic) => topic.checkpointPassed);

		const packWeight = activePack?.skillWeights?.[skill.id];
		const skillWeight =
			typeof packWeight === "number" && Number.isFinite(packWeight)
				? packWeight
				: parseNumeric(skill.weight);

		totalWeight += skillWeight;
		weightedMasterySum += effectiveMastery * skillWeight;

		const previousEntry = existingSkillMap[skill.id];
		nextSkillMap[skill.id] = {
			status,
			masteryScore: effectiveMastery,
			bestScore,
			freshnessFactor: freshness.freshnessFactor,
			...(lastFreshPracticeAt
				? { lastPracticedAt: lastFreshPracticeAt.toISOString() }
				: {}),
			checkpointPassed: skillCheckpointPassed,
			...(previousEntry?.reviewQueue
				? { reviewQueue: previousEntry.reviewQueue }
				: {}),
		};

		skillsBreakdown.push({
			skillNodeId: skill.id,
			name: skill.name,
			slug: skill.slug,
			weight: skillWeight,
			isMustHave:
				skill.isMustHave ||
				(activePack?.mustHaveSkillIds?.includes(skill.id) ?? false),
			status,
			baseMastery,
			bestScore,
			freshnessFactor: freshness.freshnessFactor,
			effectiveMastery,
			rawElapsedDays: freshness.rawElapsedDays,
			pausedDays: freshness.pausedDays,
			expiredSuspensionDays: freshness.expiredSuspensionDays,
			effectiveInactiveDays: freshness.effectiveInactiveDays,
			decayDays: freshness.decayDays,
			decaySuspended: freshness.decaySuspended,
			lastPracticedAt: lastFreshPracticeAt
				? lastFreshPracticeAt.toISOString()
				: null,
			assessmentsCount,
			windowScoresUsed,
			checkpointPassed: skillCheckpointPassed,
			requiredCheckpointTopicsCount: skillRequiredTopics.length,
			passedCheckpointTopicsCount: passedRequiredCount,
		});
	}

	let overallMastery = 0;
	if (totalWeight > 0) {
		overallMastery = normalizeFloat(
			clamp(weightedMasterySum / totalWeight, 0, 100),
		);
	} else if (skillsBreakdown.length > 0) {
		const simpleSum = skillsBreakdown.reduce(
			(acc, s) => acc + s.effectiveMastery,
			0,
		);
		overallMastery = normalizeFloat(
			clamp(simpleSum / skillsBreakdown.length, 0, 100),
		);
	}

	const totalPassedCheckpointsCount = passedTopicIds.size;

	return {
		overallMastery,
		assessedSkillsCount,
		totalSkillsCount: rootSkills.length,
		totalWeight: normalizeFloat(totalWeight),
		skills: skillsBreakdown,
		skillMap: nextSkillMap,
		topicCheckpoints,
		requiredCheckpointsTotal: requiredTopicCheckpoints.length,
		requiredCheckpointsPassed:
			requiredTopicCheckpoints.length - missingCheckpointTopicIds.length,
		missingCheckpointTopicIds,
		allRequiredCheckpointsPassed: missingCheckpointTopicIds.length === 0,
		totalPassedCheckpointsCount,
		completedChaptersCount: totalPassedCheckpointsCount,
		decaySuspendedByPassExpiry: passExpired,
	};
}

/**
 * Appends daily `freshness_decay` entries to `score_ledger` for any skills whose
 * freshness factor decreased compared to their previously persisted `skillMap` state.
 * Idempotent per (enrollment, skillNode, Asia/Dhaka date) so repeated runs do not duplicate rows.
 */
export async function recordFreshnessDecayEntries(
	params: {
		enrollment: Enrollment;
		masteryResult: MasteryCalculationResult;
		previousSkillMap: SkillMapJson;
		configId: string;
		packId?: string | null;
		packVersion?: string;
		asOfDate: Date;
	},
	dbOrTx: DbOrTx = getDb(),
): Promise<number> {
	const {
		enrollment,
		masteryResult,
		previousSkillMap,
		configId,
		packId,
		packVersion,
		asOfDate,
	} = params;

	if (masteryResult.decaySuspendedByPassExpiry) {
		return 0;
	}

	const asOfDateStr = toDhakaDateString(asOfDate);
	const dayStartUtc = new Date(`${asOfDateStr}T00:00:00+06:00`);
	const dayEndUtc = new Date(`${asOfDateStr}T23:59:59.999+06:00`);

	const existingToday = await dbOrTx
		.select({ skillNodeId: scoreLedger.skillNodeId })
		.from(scoreLedger)
		.where(
			and(
				eq(scoreLedger.enrollmentId, enrollment.id),
				eq(scoreLedger.eventType, "freshness_decay"),
				gte(scoreLedger.createdAt, dayStartUtc),
				lte(scoreLedger.createdAt, dayEndUtc),
			),
		);

	const alreadyLoggedSkillIds = new Set(
		existingToday
			.map((row) => row.skillNodeId)
			.filter((id): id is string => id !== null),
	);

	let createdCount = 0;

	for (const skill of masteryResult.skills) {
		if (skill.assessmentsCount === 0 || skill.decayDays <= 0) {
			continue;
		}
		if (alreadyLoggedSkillIds.has(skill.skillNodeId)) {
			continue;
		}

		const prev = previousSkillMap[skill.skillNodeId];
		const previousFactor = prev?.freshnessFactor ?? 1;
		const previousMastery = prev?.masteryScore ?? skill.baseMastery;

		if (skill.freshnessFactor >= previousFactor - 1e-6) {
			continue;
		}

		const delta = normalizeFloat(skill.effectiveMastery - previousMastery);

		await appendLedgerEntry(
			{
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				careerTrackId: enrollment.careerTrackId,
				configId,
				packId: packId ?? null,
				skillNodeId: skill.skillNodeId,
				eventType: "freshness_decay",
				normalizedScore: skill.effectiveMastery,
				pointsDelta: delta,
				evidence: {
					summary: `Skill freshness decayed for ${skill.name} (${skill.decayDays} day(s) past grace period; factor ${skill.freshnessFactor.toFixed(2)}).`,
					packVersion,
					calculationInputs: {
						asOfDate: asOfDateStr,
						baseMastery: skill.baseMastery,
						bestScore: skill.bestScore,
						previousFreshnessFactor: previousFactor,
						newFreshnessFactor: skill.freshnessFactor,
						effectiveInactiveDays: skill.effectiveInactiveDays,
						pausedDays: skill.pausedDays,
						decayDays: skill.decayDays,
					},
				},
			},
			dbOrTx,
		);

		createdCount += 1;
	}

	return createdCount;
}

/**
 * Records a `freshness_restore` Score Ledger entry when a passing review or assessment
 * restores a previously decayed skill back to 1.0 freshness (Doc §7.5).
 */
export async function recordFreshnessRestoration(
	input: RecordFreshnessRestorationInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<{ restored: boolean; ledgerEntryId: string | null }> {
	const {
		enrollment,
		skillNodeId,
		restoringNormalizedScore,
		previousFreshnessFactor,
		previousEffectiveMastery,
		restoredEffectiveMastery,
		freshnessRules,
		configId,
		packId,
		packVersion,
		sourceSummary,
	} = input;

	if (
		previousFreshnessFactor >= 1 ||
		restoringNormalizedScore < freshnessRules.restoreOnPassScoreMin
	) {
		return { restored: false, ledgerEntryId: null };
	}

	const delta = normalizeFloat(
		Math.max(0, restoredEffectiveMastery - previousEffectiveMastery),
	);

	const created = await appendLedgerEntry(
		{
			enrollmentId: enrollment.id,
			userId: enrollment.userId,
			careerTrackId: enrollment.careerTrackId,
			configId,
			packId: packId ?? null,
			skillNodeId,
			eventType: "freshness_restore",
			normalizedScore: clamp(restoredEffectiveMastery, 0, 100),
			pointsDelta: delta,
			evidence: {
				summary:
					sourceSummary ??
					`Skill freshness restored from ${previousFreshnessFactor.toFixed(2)} to 1.00 after passing assessment (${restoringNormalizedScore.toFixed(2)}%).`,
				packVersion,
				calculationInputs: {
					restoringNormalizedScore,
					restoreOnPassScoreMin: freshnessRules.restoreOnPassScoreMin,
					previousFreshnessFactor,
					restoredFreshnessFactor: 1,
					previousEffectiveMastery,
					restoredEffectiveMastery,
				},
			},
		},
		dbOrTx,
	);

	return { restored: true, ledgerEntryId: created.id };
}

export const masteryService = {
	isFreshnessPauseDay,
	mapMasteryScoreToStatus,
	computeBestOfLastAverage,
	computeFreshnessInterval,
	calculateMasteryAndFreshness,
	recordFreshnessDecayEntries,
	recordFreshnessRestoration,
};
