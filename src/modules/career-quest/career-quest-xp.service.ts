import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	type QuestMission,
	type XpEvent,
	xpEvents,
} from "../../db/schema/quest-mission.js";
import { getDhakaDateString } from "../../utils/dhaka-date.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import {
	type CareerQuestConfigBundle,
	loadCareerQuestConfigBundle,
} from "./career-quest.config.js";
import type {
	CareerRoadMilestoneView,
	CareerRoadSummaryView,
} from "./career-quest.types.js";

export interface AwardMissionXpInput {
	enrollment: Enrollment;
	mission: QuestMission;
	attemptId: string;
	score: number;
	passed: boolean;
	isIndependent: boolean;
	occurredAt?: Date;
	configs?: CareerQuestConfigBundle;
}

export interface AwardMissionXpResult {
	xpEvent: XpEvent | null;
	baseXp: number;
	awardedXp: number;
	capApplied: boolean;
	capReason: string | null;
	xpTotalAfter: number;
	dailyXpEarnedAfter: number;
	dailyXpCap: number;
	levelBefore: number;
	levelAfter: number;
}

export function computeCareerRoadSummary(params: {
	xpTotal: number;
	dailyXpEarned: number;
	configs: CareerQuestConfigBundle;
}): CareerRoadSummaryView {
	const { xpTotal, dailyXpEarned, configs } = params;
	const milestonesCfg = [
		...configs.careerQuestRules.payload.careerRoadMilestones,
	].sort((a, b) => a.xpRequired - b.xpRequired || a.level - b.level);
	const dailyXpCap = configs.xpCaps.payload.dailyXpCap;

	let currentIdx = 0;
	for (let i = 0; i < milestonesCfg.length; i += 1) {
		const m = milestonesCfg[i];
		if (m && xpTotal >= m.xpRequired) {
			currentIdx = i;
		}
	}

	const currentMilestone = milestonesCfg[currentIdx] ?? {
		id: "road-1",
		level: 1,
		title: "Starter Pace",
		xpRequired: 0,
		rewardLabel: "Quest Log",
		rewardDetail: "Begin your Career Quest learning pathway.",
	};
	const nextMilestone = milestonesCfg[currentIdx + 1] ?? null;

	const xpToNextLevel = nextMilestone
		? Math.max(0, nextMilestone.xpRequired - xpTotal)
		: 0;
	const levelSpan = nextMilestone
		? Math.max(1, nextMilestone.xpRequired - currentMilestone.xpRequired)
		: 1;
	const progressPercentInLevel = nextMilestone
		? Math.min(
				100,
				Math.max(
					0,
					Math.round(
						((xpTotal - currentMilestone.xpRequired) / levelSpan) * 100,
					),
				),
			)
		: 100;

	const milestones: CareerRoadMilestoneView[] = milestonesCfg.map((m, idx) => ({
		id: m.id,
		level: m.level,
		title: m.title,
		xpRequired: m.xpRequired,
		rewardLabel: m.rewardLabel,
		rewardDetail: m.rewardDetail,
		reached: xpTotal >= m.xpRequired,
		isCurrent: idx === currentIdx,
	}));

	return {
		xpTotal,
		dailyXpEarned,
		dailyXpCap,
		dailyXpRemaining: Math.max(0, dailyXpCap - dailyXpEarned),
		currentLevel: currentMilestone.level,
		currentLevelTitle: currentMilestone.title,
		nextLevel: nextMilestone?.level ?? null,
		nextLevelTitle: nextMilestone?.title ?? null,
		nextLevelXpRequired: nextMilestone?.xpRequired ?? null,
		xpToNextLevel,
		progressPercentInLevel,
		milestones,
	};
}

export async function getDailyXpEarned(
	enrollmentId: string,
	calendarDate: string,
	dbOrTx: DbOrTx = getDb(),
): Promise<number> {
	const rows = await dbOrTx
		.select({
			total: sql<number>`COALESCE(SUM(${xpEvents.awardedXp}), 0)::int`,
		})
		.from(xpEvents)
		.where(
			and(
				eq(xpEvents.enrollmentId, enrollmentId),
				eq(xpEvents.calendarDate, calendarDate),
			),
		);
	return rows[0]?.total ?? 0;
}

export async function listRecentXpEvents(
	enrollmentId: string,
	limit = 20,
	dbOrTx: DbOrTx = getDb(),
): Promise<XpEvent[]> {
	return dbOrTx
		.select()
		.from(xpEvents)
		.where(eq(xpEvents.enrollmentId, enrollmentId))
		.orderBy(desc(xpEvents.createdAt), desc(xpEvents.id))
		.limit(limit);
}

function mapMissionTypeToXpSource(
	missionType: QuestMission["missionType"],
): XpEvent["source"] {
	switch (missionType) {
		case "chapter_checkpoint":
			return "chapter_checkpoint";
		case "daily_quest":
			return "daily_quest";
		case "review":
			return "review";
		default:
			return "quest_mission";
	}
}

/**
 * Config-driven, idempotent XP award engine (Doc §4.11–§4.12, §7.13).
 * Strictly separate from Mastery and Readiness Score.
 * Enforces:
 * - Idempotency per attemptId (no duplicate XP on retries/concurrent submits)
 * - Daily XP cap (`xp_caps.dailyXpCap`)
 * - Single Daily Quest XP per Asia/Dhaka day (`xp_caps.dailyQuestXp`)
 * - Per-mission repeat XP cap (`xp_caps.maxXpPerMissionRepeat`) & daily repeat cap (`xp_caps.maxScoredRepeatsPerMissionPerDay`)
 * - Prevents farming via repeated failed or easy attempts
 */
export async function awardXpForAttempt(
	input: AwardMissionXpInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<AwardMissionXpResult> {
	const occurredAt = input.occurredAt ?? new Date();
	const calendarDate = getDhakaDateString(occurredAt);
	const configs =
		input.configs ??
		(await loadCareerQuestConfigBundle(input.enrollment.careerTrackId, dbOrTx));
	const xpCaps = configs.xpCaps.payload;

	const idempotencyKey = `attempt:${input.attemptId}`;
	const existingRows = await dbOrTx
		.select()
		.from(xpEvents)
		.where(eq(xpEvents.idempotencyKey, idempotencyKey))
		.limit(1);

	const dailyEarnedBefore = await getDailyXpEarned(
		input.enrollment.id,
		calendarDate,
		dbOrTx,
	);
	const levelBefore = computeCareerRoadSummary({
		xpTotal: input.enrollment.xpTotal,
		dailyXpEarned: dailyEarnedBefore,
		configs,
	}).currentLevel;

	if (existingRows[0]) {
		const existing = existingRows[0];
		return {
			xpEvent: existing,
			baseXp: existing.baseXp,
			awardedXp: existing.awardedXp,
			capApplied: existing.capApplied,
			capReason: existing.capReason ?? null,
			xpTotalAfter: input.enrollment.xpTotal,
			dailyXpEarnedAfter: dailyEarnedBefore,
			dailyXpCap: xpCaps.dailyXpCap,
			levelBefore,
			levelAfter: levelBefore,
		};
	}

	const source = mapMissionTypeToXpSource(input.mission.missionType);

	// Base XP from versioned config (or mission maxXp for standard/review missions)
	const rawBaseXp =
		input.mission.missionType === "daily_quest"
			? xpCaps.dailyQuestXp
			: input.mission.missionType === "chapter_checkpoint"
				? xpCaps.chapterCheckpointXp
				: Math.max(10, input.mission.maxXp);

	// Check whether this mission was already passed previously or repeated today
	const priorPassedRows = await dbOrTx
		.select({ id: missionAttempts.id })
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.enrollmentId, input.enrollment.id),
				eq(missionAttempts.missionId, input.mission.id),
				eq(missionAttempts.passed, true),
				sql`${missionAttempts.id} <> ${input.attemptId}`,
			),
		)
		.limit(1);
	const hasPassedBefore = priorPassedRows.length > 0;

	const todayMissionXpRows = await dbOrTx
		.select({ id: xpEvents.id })
		.from(xpEvents)
		.where(
			and(
				eq(xpEvents.enrollmentId, input.enrollment.id),
				eq(xpEvents.missionId, input.mission.id),
				eq(xpEvents.calendarDate, calendarDate),
			),
		);
	const todayMissionXpCount = todayMissionXpRows.length;

	const todayDailyQuestXpRows =
		input.mission.missionType === "daily_quest"
			? await dbOrTx
					.select({ id: xpEvents.id })
					.from(xpEvents)
					.where(
						and(
							eq(xpEvents.enrollmentId, input.enrollment.id),
							eq(xpEvents.source, "daily_quest"),
							eq(xpEvents.calendarDate, calendarDate),
						),
					)
					.limit(1)
			: [];

	let candidateXp = rawBaseXp;
	let capApplied = false;
	let capReason: string | null = null;

	// Anti-farming & proportional effort logic
	if (!input.passed) {
		if (hasPassedBefore || todayMissionXpCount > 0) {
			candidateXp = 0;
			capApplied = true;
			capReason =
				"Repeated failed attempts on the same mission do not award additional XP.";
		} else {
			// Small constructive effort XP on first incomplete attempt (20% of base, max 10)
			candidateXp =
				input.score >= 30 ? Math.min(10, Math.round(rawBaseXp * 0.2)) : 0;
			capApplied = true;
			capReason =
				candidateXp > 0
					? "Partial effort XP awarded; pass the mission independently to earn full XP."
					: "Pass the mission to earn Career Quest XP.";
		}
	} else if (!input.isIndependent) {
		// Assisted pass earns reduced learning XP (50% of base, capped by repeat rule if previously passed)
		candidateXp = Math.max(5, Math.round(rawBaseXp * 0.5));
		capApplied = true;
		capReason =
			"Assisted practice earns reduced XP and does not contribute to Mastery.";
	}

	// Single Daily Quest XP per Asia/Dhaka day
	if (
		input.mission.missionType === "daily_quest" &&
		todayDailyQuestXpRows.length > 0
	) {
		candidateXp = 0;
		capApplied = true;
		capReason = "Daily Quest XP has already been claimed for today.";
	}

	// Repeat mission anti-farming cap
	if (candidateXp > 0 && hasPassedBefore) {
		if (todayMissionXpCount >= xpCaps.maxScoredRepeatsPerMissionPerDay) {
			candidateXp = 0;
			capApplied = true;
			capReason = `Daily repeat XP limit (${xpCaps.maxScoredRepeatsPerMissionPerDay}/day) reached for this mission.`;
		} else if (candidateXp > xpCaps.maxXpPerMissionRepeat) {
			candidateXp = xpCaps.maxXpPerMissionRepeat;
			capApplied = true;
			capReason = `Repeat completion XP is capped at ${xpCaps.maxXpPerMissionRepeat} XP to encourage exploring new concepts.`;
		}
	} else if (
		candidateXp > 0 &&
		todayMissionXpCount >= xpCaps.maxScoredRepeatsPerMissionPerDay
	) {
		candidateXp = 0;
		capApplied = true;
		capReason = `Daily repeat XP limit (${xpCaps.maxScoredRepeatsPerMissionPerDay}/day) reached for this mission.`;
	}

	// Global daily XP cap
	const remainingDailyCap = Math.max(0, xpCaps.dailyXpCap - dailyEarnedBefore);
	if (candidateXp > remainingDailyCap) {
		candidateXp = remainingDailyCap;
		capApplied = true;
		capReason =
			remainingDailyCap === 0
				? `Daily XP cap (${xpCaps.dailyXpCap} XP/day) reached. Practice still builds Mastery and Readiness!`
				: `Awarded remaining ${remainingDailyCap} XP up to today's ${xpCaps.dailyXpCap} XP cap.`;
	}

	const inserted = await dbOrTx
		.insert(xpEvents)
		.values({
			enrollmentId: input.enrollment.id,
			userId: input.enrollment.userId,
			careerTrackId: input.enrollment.careerTrackId,
			configId: configs.xpCaps.id,
			missionId: input.mission.id,
			attemptId: input.attemptId,
			idempotencyKey,
			calendarDate,
			source,
			title: input.mission.title.slice(0, 200),
			baseXp: rawBaseXp,
			awardedXp: candidateXp,
			capApplied,
			capReason,
		})
		.onConflictDoNothing({ target: xpEvents.idempotencyKey })
		.returning();

	const xpEvent = inserted[0] ?? null;
	const actualAwarded = xpEvent ? xpEvent.awardedXp : 0;

	let xpTotalAfter = input.enrollment.xpTotal;
	if (actualAwarded > 0) {
		const updatedRows = await dbOrTx
			.update(enrollments)
			.set({
				xpTotal: sql`${enrollments.xpTotal} + ${actualAwarded}`,
			})
			.where(eq(enrollments.id, input.enrollment.id))
			.returning({ xpTotal: enrollments.xpTotal });
		xpTotalAfter =
			updatedRows[0]?.xpTotal ?? input.enrollment.xpTotal + actualAwarded;
	}

	const dailyXpEarnedAfter = dailyEarnedBefore + actualAwarded;
	const levelAfter = computeCareerRoadSummary({
		xpTotal: xpTotalAfter,
		dailyXpEarned: dailyXpEarnedAfter,
		configs,
	}).currentLevel;

	return {
		xpEvent,
		baseXp: rawBaseXp,
		awardedXp: actualAwarded,
		capApplied,
		capReason,
		xpTotalAfter,
		dailyXpEarnedAfter,
		dailyXpCap: xpCaps.dailyXpCap,
		levelBefore,
		levelAfter,
	};
}

export const careerQuestXpService = {
	computeCareerRoadSummary,
	getDailyXpEarned,
	listRecentXpEvents,
	awardXpForAttempt,
};
