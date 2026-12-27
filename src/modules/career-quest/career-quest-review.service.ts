import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type SkillNode, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import {
	type Enrollment,
	enrollments,
	type SkillMapJson,
} from "../../db/schema/enrollment.js";
import { scorecards } from "../../db/schema/interview.js";
import {
	type ReviewHistoryEntryJson,
	type TargetedReviewItem,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import {
	type CareerQuestConfigBundle,
	loadCareerQuestConfigBundle,
} from "./career-quest.config.js";
import type { TargetedReviewItemView } from "./career-quest.types.js";
import type { ReviewQueueQuery } from "./career-quest.validation.js";

export interface UpsertReviewTargetInput {
	enrollment: Enrollment;
	skillNodeId: string;
	chapterNodeId?: string | null;
	conceptNodeId?: string | null;
	missionId?: string | null;
	source: TargetedReviewItem["source"];
	priority: number;
	reason: string;
	scheduledFor: string;
	intervalDays?: number;
}

export interface ReviewQueueListResult {
	summary: {
		dueCount: number;
		upcomingCount: number;
		completedCount: number;
		weakConceptsCount: number;
	};
	items: TargetedReviewItemView[];
	meta: PaginationMeta;
}

function buildNodeAncestry(nodes: readonly SkillNode[]): {
	nodeById: Map<string, SkillNode>;
	rootSkillByNodeId: Map<string, SkillNode>;
	chapterByNodeId: Map<string, SkillNode>;
} {
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const rootSkillByNodeId = new Map<string, SkillNode>();
	const chapterByNodeId = new Map<string, SkillNode>();

	for (const node of nodes) {
		let cur: SkillNode | undefined = node;
		const seen = new Set<string>();
		while (cur && !seen.has(cur.id)) {
			seen.add(cur.id);
			if (cur.nodeType === "topic" && !chapterByNodeId.has(node.id)) {
				chapterByNodeId.set(node.id, cur);
			}
			if (cur.nodeType === "skill") {
				rootSkillByNodeId.set(node.id, cur);
				break;
			}
			cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
		}
	}

	return { nodeById, rootSkillByNodeId, chapterByNodeId };
}

/**
 * Projects due promotions in memory on read paths so `GET` endpoints never mutate
 * `targeted_review_items` or overwrite `enrollments.skill_map` without row locks (F-23).
 */
export function resolveEffectiveReviewItemStatus(
	status: TargetedReviewItem["status"],
	scheduledFor: string,
	todayDhaka: string,
): TargetedReviewItem["status"] {
	if (status === "upcoming" && scheduledFor <= todayDhaka) {
		return "due";
	}
	return status;
}

async function mirrorReviewQueueToSkillMap(
	enrollmentId: string,
	dbOrTx: DbOrTx = getDb(),
): Promise<void> {
	const baseSelect = dbOrTx
		.select({ skillMap: enrollments.skillMap })
		.from(enrollments)
		.where(eq(enrollments.id, enrollmentId));
	const [enrollmentRow] =
		dbOrTx !== getDb()
			? await baseSelect.for("update").limit(1)
			: await baseSelect.limit(1);
	if (!enrollmentRow) {
		return;
	}

	const items = await dbOrTx
		.select()
		.from(targetedReviewItems)
		.where(eq(targetedReviewItems.enrollmentId, enrollmentId));

	const nextSkillMap: SkillMapJson = { ...(enrollmentRow.skillMap ?? {}) };
	for (const item of items) {
		const targetKey = item.conceptNodeId ?? item.skillNodeId;
		const existing = nextSkillMap[targetKey];
		if (item.status === "completed") {
			if (existing?.reviewQueue) {
				const { reviewQueue: _removed, ...rest } = existing;
				nextSkillMap[targetKey] = rest;
			}
			continue;
		}

		const queueSource: "diagnostic" | "mission" | "checkpoint" | "interview" =
			item.source === "diagnostic"
				? "diagnostic"
				: item.source === "chapter_checkpoint"
					? "checkpoint"
					: item.source === "peer_interview" ||
							item.source === "mentor_interview"
						? "interview"
						: "mission";

		nextSkillMap[targetKey] = {
			status: existing?.status ?? "needs_improvement",
			masteryScore: existing?.masteryScore ?? 0,
			bestScore: existing?.bestScore ?? 0,
			freshnessFactor: existing?.freshnessFactor ?? 1,
			...(existing?.lastPracticedAt
				? { lastPracticedAt: existing.lastPracticedAt }
				: {}),
			checkpointPassed: existing?.checkpointPassed ?? false,
			reviewQueue: {
				dueAt: `${item.scheduledFor}T00:00:00+06:00`,
				intervalDays: item.intervalDays,
				consecutivePasses: item.consecutivePasses,
				source: queueSource,
			},
		};
	}

	await dbOrTx
		.update(enrollments)
		.set({ skillMap: nextSkillMap })
		.where(eq(enrollments.id, enrollmentId));
}

export async function upsertTargetedReviewItem(
	input: UpsertReviewTargetInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<TargetedReviewItem> {
	const existingRows = await dbOrTx
		.select()
		.from(targetedReviewItems)
		.where(
			and(
				eq(targetedReviewItems.enrollmentId, input.enrollment.id),
				input.conceptNodeId
					? eq(targetedReviewItems.conceptNodeId, input.conceptNodeId)
					: and(
							eq(targetedReviewItems.skillNodeId, input.skillNodeId),
							isNull(targetedReviewItems.conceptNodeId),
						),
			),
		)
		.limit(1);

	const existing = existingRows[0];
	if (existing) {
		const nextPriority = Math.max(existing.priority, input.priority);
		let nextScheduled = existing.scheduledFor;
		if (input.scheduledFor < existing.scheduledFor) {
			nextScheduled = input.scheduledFor;
		}
		const updatedRows = await dbOrTx
			.update(targetedReviewItems)
			.set({
				priority: nextPriority,
				reason: input.reason,
				missionId: input.missionId ?? existing.missionId,
				chapterNodeId: input.chapterNodeId ?? existing.chapterNodeId,
				status: existing.status === "completed" ? "due" : existing.status,
				scheduledFor:
					existing.status === "completed" ? input.scheduledFor : nextScheduled,
			})
			.where(eq(targetedReviewItems.id, existing.id))
			.returning();
		return updatedRows[0] ?? existing;
	}

	const inserted = await dbOrTx
		.insert(targetedReviewItems)
		.values({
			enrollmentId: input.enrollment.id,
			userId: input.enrollment.userId,
			careerTrackId: input.enrollment.careerTrackId,
			skillNodeId: input.skillNodeId,
			chapterNodeId: input.chapterNodeId ?? null,
			conceptNodeId: input.conceptNodeId ?? null,
			missionId: input.missionId ?? null,
			source: input.source,
			priority: input.priority,
			reason: input.reason,
			status: "due",
			scheduledFor: input.scheduledFor,
			intervalDays: input.intervalDays ?? 1,
			consecutivePasses: 0,
			history: [],
		})
		.returning();

	const created = inserted[0];
	if (!created) {
		throw new AppError(
			500,
			"REVIEW_ITEM_CREATE_FAILED",
			"Failed to create targeted review item.",
		);
	}
	return created;
}

/**
 * Synchronizes due Targeted Review items from all Pathvani evidence sources:
 * 1. Diagnostic reports (weak priorities & low skill assessments)
 * 2. Skill Freshness decay in `enrollment.skillMap`
 * 3. Peer & Professional Mock Interview scorecards (must-have flags, recommended topics, low criteria)
 * 4. Promotes `upcoming` items whose `scheduledFor <= todayDhaka` to `due`
 */
export async function syncTargetedReviewItems(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
	dbOrTx: DbOrTx = getDb(),
): Promise<void> {
	const todayDhaka = getDhakaDateString(asOfDate);

	// 1. Promote due upcoming items
	await dbOrTx
		.update(targetedReviewItems)
		.set({ status: "due" })
		.where(
			and(
				eq(targetedReviewItems.enrollmentId, enrollment.id),
				eq(targetedReviewItems.status, "upcoming"),
				sql`${targetedReviewItems.scheduledFor} <= ${todayDhaka}`,
			),
		);

	const trackNodes = await dbOrTx
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId));
	const { nodeById, rootSkillByNodeId, chapterByNodeId } =
		buildNodeAncestry(trackNodes);

	let mutated = false;

	// 2. Diagnostic weaknesses
	const diagRows = await dbOrTx
		.select()
		.from(diagnosticReports)
		.where(
			and(
				eq(diagnosticReports.enrollmentId, enrollment.id),
				eq(diagnosticReports.analysisStatus, "completed"),
			),
		)
		.limit(1);
	const diag = diagRows[0];
	if (diag) {
		for (const priority of (diag.priorities ?? []).slice(0, 6)) {
			const rootSkill = rootSkillByNodeId.get(priority.skillNodeId);
			if (!rootSkill) {
				continue;
			}
			const existing = await dbOrTx
				.select({ id: targetedReviewItems.id })
				.from(targetedReviewItems)
				.where(
					and(
						eq(targetedReviewItems.enrollmentId, enrollment.id),
						eq(targetedReviewItems.skillNodeId, rootSkill.id),
						isNull(targetedReviewItems.conceptNodeId),
					),
				)
				.limit(1);
			if (existing.length === 0) {
				await upsertTargetedReviewItem(
					{
						enrollment,
						skillNodeId: rootSkill.id,
						source: "diagnostic",
						priority: Math.max(40, 95 - priority.rank * 8),
						reason: `Diagnostic priority: ${priority.whatToImprove}`.slice(
							0,
							400,
						),
						scheduledFor: todayDhaka,
					},
					dbOrTx,
				);
				mutated = true;
			}
		}
	}

	// 3. Skill Freshness decay
	for (const [nodeId, entry] of Object.entries(enrollment.skillMap ?? {})) {
		if (entry.freshnessFactor < 0.99 && entry.masteryScore > 0) {
			const rootSkill = rootSkillByNodeId.get(nodeId);
			if (!rootSkill) {
				continue;
			}
			const existing = await dbOrTx
				.select({
					id: targetedReviewItems.id,
					status: targetedReviewItems.status,
				})
				.from(targetedReviewItems)
				.where(
					and(
						eq(targetedReviewItems.enrollmentId, enrollment.id),
						eq(targetedReviewItems.skillNodeId, rootSkill.id),
						isNull(targetedReviewItems.conceptNodeId),
					),
				)
				.limit(1);
			if (existing.length === 0 || existing[0]?.status === "completed") {
				await upsertTargetedReviewItem(
					{
						enrollment,
						skillNodeId: rootSkill.id,
						source: "skill_freshness",
						priority: Math.round((1 - entry.freshnessFactor) * 100) + 60,
						reason: `Skill freshness has declined to ${Math.round(entry.freshnessFactor * 100)}%. Complete an independent refresh mission to restore full freshness.`,
						scheduledFor: todayDhaka,
					},
					dbOrTx,
				);
				mutated = true;
			}
		}
	}

	// 4. Peer & Professional Mock Interview Scorecards
	const recentScorecards = await dbOrTx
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
		.limit(6);

	for (const sc of recentScorecards) {
		const source: TargetedReviewItem["source"] =
			sc.scorecardType === "professional"
				? "mentor_interview"
				: "peer_interview";

		const candidateNodeIds = new Set<string>([
			...(sc.recommendedTopicIds ?? []),
			...(sc.mustHaveFlags ?? []).map((f) => f.skillNodeId),
			...(sc.criteriaScores ?? [])
				.filter((c) => c.normalizedScore < 70 && c.skillNodeId)
				.map((c) => c.skillNodeId as string),
		]);

		for (const nodeId of candidateNodeIds) {
			const node = nodeById.get(nodeId);
			const rootSkill = rootSkillByNodeId.get(nodeId);
			if (!node || !rootSkill) {
				continue;
			}
			const conceptId = node.nodeType === "concept" ? node.id : null;
			const chapterId = chapterByNodeId.get(node.id)?.id ?? null;

			const existing = await dbOrTx
				.select({ id: targetedReviewItems.id })
				.from(targetedReviewItems)
				.where(
					and(
						eq(targetedReviewItems.enrollmentId, enrollment.id),
						conceptId
							? eq(targetedReviewItems.conceptNodeId, conceptId)
							: and(
									eq(targetedReviewItems.skillNodeId, rootSkill.id),
									isNull(targetedReviewItems.conceptNodeId),
								),
					),
				)
				.limit(1);

			if (existing.length === 0) {
				await upsertTargetedReviewItem(
					{
						enrollment,
						skillNodeId: rootSkill.id,
						chapterNodeId: chapterId,
						conceptNodeId: conceptId,
						source,
						priority: source === "mentor_interview" ? 95 : 80,
						reason:
							sc.improvementPoint ||
							`Recommended for review from ${sc.scorecardType} mock interview feedback.`,
						scheduledFor: todayDhaka,
					},
					dbOrTx,
				);
				mutated = true;
			}
		}
	}

	if (mutated) {
		await mirrorReviewQueueToSkillMap(enrollment.id, dbOrTx);
	}
}

/**
 * Updates Targeted Review Queue spaced-repetition schedule after a mission attempt is finalized.
 * - Independent passing attempt (`isIndependent && isScoringEligible && score >= reviewPassScoreMin`):
 *   advances interval along `career_quest_rules.reviewIntervalsDays`, increments `consecutivePasses`,
 *   marks `completed` once `consecutivePasses >= reviewMasteryConsecutivePasses`.
 * - Assisted attempt (`!isIndependent`): appends history entry without advancing schedule!
 * - Failing / weak attempt (`score < reviewPassScoreMin`): queues or resets item to due on next day.
 */
export async function applyAttemptToTargetedReview(
	params: {
		enrollment: Enrollment;
		missionId: string;
		missionType: string;
		skillNodeId: string | null;
		chapterNodeId: string | null;
		conceptNodeId: string | null;
		attemptId: string;
		score: number;
		passed: boolean;
		isIndependent: boolean;
		isScoringEligible: boolean;
		occurredAt?: Date;
		configs?: CareerQuestConfigBundle;
	},
	dbOrTx: DbOrTx = getDb(),
): Promise<
	Array<{
		reviewItemId: string;
		conceptName: string;
		action: "scheduled" | "advanced" | "mastered" | "retained_assisted";
		nextReviewDate: string;
		intervalDays: number;
	}>
> {
	if (!params.skillNodeId) {
		return [];
	}

	const occurredAt = params.occurredAt ?? new Date();
	const todayDhaka = getDhakaDateString(occurredAt);
	const configs =
		params.configs ??
		(await loadCareerQuestConfigBundle(
			params.enrollment.careerTrackId,
			dbOrTx,
		));
	const rules = configs.careerQuestRules.payload;
	const intervals = rules.reviewIntervalsDays;
	const firstInterval = intervals[0] ?? 1;

	const nodeLookupIds = [params.conceptNodeId, params.skillNodeId].filter(
		(id): id is string => Boolean(id),
	);
	const nodeRows = await dbOrTx
		.select({ id: skillNodes.id, name: skillNodes.name })
		.from(skillNodes)
		.where(inArray(skillNodes.id, nodeLookupIds));
	const nameById = new Map(nodeRows.map((n) => [n.id, n.name]));
	const targetLabel =
		(params.conceptNodeId ? nameById.get(params.conceptNodeId) : null) ??
		nameById.get(params.skillNodeId) ??
		"Core Concept";

	// Find matching review items for this concept or root skill
	const matchingItems = await dbOrTx
		.select()
		.from(targetedReviewItems)
		.where(
			and(
				eq(targetedReviewItems.enrollmentId, params.enrollment.id),
				params.conceptNodeId
					? eq(targetedReviewItems.conceptNodeId, params.conceptNodeId)
					: and(
							eq(targetedReviewItems.skillNodeId, params.skillNodeId),
							isNull(targetedReviewItems.conceptNodeId),
						),
			),
		);

	const updates: Array<{
		reviewItemId: string;
		conceptName: string;
		action: "scheduled" | "advanced" | "mastered" | "retained_assisted";
		nextReviewDate: string;
		intervalDays: number;
	}> = [];

	const meetsReviewPass =
		params.passed && params.score >= rules.reviewPassScoreMin;

	// Case 1: Weak / failing attempt -> enqueue or reset review item
	if (!meetsReviewPass) {
		const nextReviewDate = addDaysToDateKey(todayDhaka, firstInterval);
		const reviewSource: TargetedReviewItem["source"] =
			params.missionType === "chapter_checkpoint"
				? "chapter_checkpoint"
				: "quest_mission";

		const item = await upsertTargetedReviewItem(
			{
				enrollment: params.enrollment,
				skillNodeId: params.skillNodeId,
				chapterNodeId: params.chapterNodeId,
				conceptNodeId: params.conceptNodeId,
				missionId: params.missionId,
				source: reviewSource,
				priority: params.missionType === "chapter_checkpoint" ? 90 : 75,
				reason: `Scored ${Math.round(params.score)}% on ${targetLabel}; scheduled for targeted review to build independent mastery.`,
				scheduledFor: nextReviewDate,
				intervalDays: firstInterval,
			},
			dbOrTx,
		);

		const historyEntry: ReviewHistoryEntryJson = {
			id: crypto.randomUUID(),
			reviewedAt: occurredAt.toISOString(),
			attemptId: params.attemptId,
			score: Math.round(params.score),
			passed: false,
			isIndependent: params.isIndependent,
			nextIntervalDays: firstInterval,
		};

		await dbOrTx
			.update(targetedReviewItems)
			.set({
				status: "due",
				scheduledFor: nextReviewDate,
				intervalDays: firstInterval,
				consecutivePasses: 0,
				lastReviewedAt: occurredAt,
				history: [...(item.history ?? []), historyEntry].slice(-25),
			})
			.where(eq(targetedReviewItems.id, item.id));

		updates.push({
			reviewItemId: item.id,
			conceptName: targetLabel,
			action: "scheduled",
			nextReviewDate,
			intervalDays: firstInterval,
		});

		await mirrorReviewQueueToSkillMap(params.enrollment.id, dbOrTx);
		return updates;
	}

	// Case 2: Passing attempt -> advance existing matching review item(s) ONLY if independent & scoring-eligible
	if (matchingItems.length === 0) {
		return [];
	}

	for (const item of matchingItems) {
		if (!params.isIndependent || !params.isScoringEligible) {
			const historyEntry: ReviewHistoryEntryJson = {
				id: crypto.randomUUID(),
				reviewedAt: occurredAt.toISOString(),
				attemptId: params.attemptId,
				score: Math.round(params.score),
				passed: true,
				isIndependent: false,
				nextIntervalDays: item.intervalDays,
			};
			await dbOrTx
				.update(targetedReviewItems)
				.set({
					lastReviewedAt: occurredAt,
					history: [...(item.history ?? []), historyEntry].slice(-25),
				})
				.where(eq(targetedReviewItems.id, item.id));

			updates.push({
				reviewItemId: item.id,
				conceptName: targetLabel,
				action: "retained_assisted",
				nextReviewDate: item.scheduledFor,
				intervalDays: item.intervalDays,
			});
			continue;
		}

		const nextPasses = item.consecutivePasses + 1;
		const nextIntervalIdx = Math.min(intervals.length - 1, nextPasses);
		const nextIntervalDays =
			intervals[nextIntervalIdx] ?? intervals[intervals.length - 1] ?? 30;
		const nextReviewDate = addDaysToDateKey(todayDhaka, nextIntervalDays);
		const isMastered = nextPasses >= rules.reviewMasteryConsecutivePasses;

		const historyEntry: ReviewHistoryEntryJson = {
			id: crypto.randomUUID(),
			reviewedAt: occurredAt.toISOString(),
			attemptId: params.attemptId,
			score: Math.round(params.score),
			passed: true,
			isIndependent: true,
			nextIntervalDays,
		};

		await dbOrTx
			.update(targetedReviewItems)
			.set({
				status: isMastered ? "completed" : "upcoming",
				scheduledFor: nextReviewDate,
				intervalDays: nextIntervalDays,
				consecutivePasses: nextPasses,
				lastReviewedAt: occurredAt,
				history: [...(item.history ?? []), historyEntry].slice(-25),
			})
			.where(eq(targetedReviewItems.id, item.id));

		updates.push({
			reviewItemId: item.id,
			conceptName: targetLabel,
			action: isMastered ? "mastered" : "advanced",
			nextReviewDate,
			intervalDays: nextIntervalDays,
		});
	}

	await mirrorReviewQueueToSkillMap(params.enrollment.id, dbOrTx);
	return updates;
}

export async function getTargetedReviewQueue(
	enrollment: Enrollment,
	query: ReviewQueueQuery,
	asOfDate: Date = new Date(),
): Promise<ReviewQueueListResult> {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);

	const configs = await loadCareerQuestConfigBundle(enrollment.careerTrackId);
	const masteryTargetPasses =
		configs.careerQuestRules.payload.reviewMasteryConsecutivePasses;

	const [rawItems, trackNodes] = await Promise.all([
		db
			.select()
			.from(targetedReviewItems)
			.where(eq(targetedReviewItems.enrollmentId, enrollment.id))
			.orderBy(
				asc(targetedReviewItems.scheduledFor),
				desc(targetedReviewItems.priority),
				desc(targetedReviewItems.updatedAt),
			),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
	]);

	const allItems = rawItems.map((item) => ({
		...item,
		status: resolveEffectiveReviewItemStatus(
			item.status,
			item.scheduledFor,
			todayDhaka,
		),
	}));

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));

	const dueCount = allItems.filter((i) => i.status === "due").length;
	const upcomingCount = allItems.filter((i) => i.status === "upcoming").length;
	const completedCount = allItems.filter(
		(i) => i.status === "completed",
	).length;

	const filtered = allItems.filter((item) => {
		if (query.status !== "all" && item.status !== query.status) {
			return false;
		}
		if (query.source && item.source !== query.source) {
			return false;
		}
		if (query.skillNodeId && item.skillNodeId !== query.skillNodeId) {
			return false;
		}
		return true;
	});

	const total = filtered.length;
	const offset = (query.page - 1) * query.limit;
	const pageItems = filtered.slice(offset, offset + query.limit);

	const views: TargetedReviewItemView[] = pageItems.map((item) => {
		const skillNode = nodeById.get(item.skillNodeId);
		const chapterNode = item.chapterNodeId
			? nodeById.get(item.chapterNodeId)
			: undefined;
		const conceptNode = item.conceptNodeId
			? nodeById.get(item.conceptNodeId)
			: undefined;
		const history = item.history ?? [];

		return {
			id: item.id,
			skillNodeId: item.skillNodeId,
			skillName: skillNode?.name ?? "Skill",
			skillSlug: skillNode?.slug ?? "",
			chapterNodeId: item.chapterNodeId,
			chapterName: chapterNode?.name ?? null,
			conceptNodeId: item.conceptNodeId,
			conceptName: conceptNode?.name ?? skillNode?.name ?? "Concept",
			missionId: item.missionId,
			source: item.source,
			priority: item.priority,
			reason: item.reason,
			status: item.status,
			scheduledFor: item.scheduledFor,
			intervalDays: item.intervalDays,
			consecutivePasses: item.consecutivePasses,
			masteryTargetPasses,
			lastReviewedAt: item.lastReviewedAt
				? item.lastReviewedAt.toISOString()
				: null,
			historyCount: history.length,
			latestHistory: history[history.length - 1] ?? null,
		};
	});

	return {
		summary: {
			dueCount,
			upcomingCount,
			completedCount,
			weakConceptsCount: dueCount + upcomingCount,
		},
		items: views,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function getTargetedReviewItemHistory(
	enrollment: Enrollment,
	reviewItemId: string,
): Promise<{
	item: TargetedReviewItemView;
	history: ReviewHistoryEntryJson[];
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

	const configs = await loadCareerQuestConfigBundle(enrollment.careerTrackId);
	const nodeIds = [
		item.skillNodeId,
		item.chapterNodeId,
		item.conceptNodeId,
	].filter((id): id is string => Boolean(id));
	const nodes = await db
		.select()
		.from(skillNodes)
		.where(inArray(skillNodes.id, nodeIds));
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const skillNode = nodeById.get(item.skillNodeId);
	const chapterNode = item.chapterNodeId
		? nodeById.get(item.chapterNodeId)
		: undefined;
	const conceptNode = item.conceptNodeId
		? nodeById.get(item.conceptNodeId)
		: undefined;
	const history = [...(item.history ?? [])].reverse();

	return {
		item: {
			id: item.id,
			skillNodeId: item.skillNodeId,
			skillName: skillNode?.name ?? "Skill",
			skillSlug: skillNode?.slug ?? "",
			chapterNodeId: item.chapterNodeId,
			chapterName: chapterNode?.name ?? null,
			conceptNodeId: item.conceptNodeId,
			conceptName: conceptNode?.name ?? skillNode?.name ?? "Concept",
			missionId: item.missionId,
			source: item.source,
			priority: item.priority,
			reason: item.reason,
			status: item.status,
			scheduledFor: item.scheduledFor,
			intervalDays: item.intervalDays,
			consecutivePasses: item.consecutivePasses,
			masteryTargetPasses:
				configs.careerQuestRules.payload.reviewMasteryConsecutivePasses,
			lastReviewedAt: item.lastReviewedAt
				? item.lastReviewedAt.toISOString()
				: null,
			historyCount: history.length,
			latestHistory: history[0] ?? null,
		},
		history,
	};
}

export const careerQuestReviewService = {
	syncTargetedReviewItems,
	upsertTargetedReviewItem,
	applyAttemptToTargetedReview,
	getTargetedReviewQueue,
	getTargetedReviewItemHistory,
};
