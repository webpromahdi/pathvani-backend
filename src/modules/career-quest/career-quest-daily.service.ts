import crypto from "node:crypto";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { skillNodes } from "../../db/schema/career-track.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { getRedisClient } from "../../lib/redis.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { getDhakaDateString } from "../../utils/dhaka-date.js";
import type { UserRole } from "../../utils/jwt.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { loadCareerQuestConfigBundle } from "./career-quest.config.js";
import { generateCareerQuestMission } from "./career-quest-ai.service.js";
import type {
	DailyQuestShareCardView,
	DailyQuestView,
	MissionCatalogItem,
} from "./career-quest.types.js";

function isPgUniqueViolation(err: unknown): boolean {
	if (typeof err !== "object" || err === null) {
		return false;
	}
	const pgErr = err as { code?: string; cause?: { code?: string } };
	return (pgErr.code ?? pgErr.cause?.code) === "23505";
}

function deterministicDateIndex(seedKey: string, length: number): number {
	if (length <= 1) {
		return 0;
	}
	let hash = 0;
	for (let i = 0; i < seedKey.length; i += 1) {
		hash = (hash * 31 + seedKey.charCodeAt(i)) >>> 0;
	}
	return hash % length;
}

async function findExistingDailyQuest(params: {
	careerTrackId: string;
	batchId: string | null;
	dateDhaka: string;
}): Promise<QuestMission | null> {
	const db = getDb();
	if (params.batchId) {
		const batchRows = await db
			.select()
			.from(questMissions)
			.where(
				and(
					eq(questMissions.missionType, "daily_quest"),
					eq(questMissions.batchId, params.batchId),
					eq(questMissions.questDate, params.dateDhaka),
				),
			)
			.limit(1);
		if (batchRows[0]) {
			return batchRows[0];
		}
	}

	const trackRows = await db
		.select()
		.from(questMissions)
		.where(
			and(
				eq(questMissions.missionType, "daily_quest"),
				eq(questMissions.careerTrackId, params.careerTrackId),
				isNull(questMissions.batchId),
				eq(questMissions.questDate, params.dateDhaka),
			),
		)
		.limit(1);
	return trackRows[0] ?? null;
}

/**
 * Resolves or idempotently generates today's Asia/Dhaka Daily Quest for the learner's Batch
 * (falling back to Career Track scope when the learner is not yet in a Batch).
 * Concurrent requests from Batchmates race cleanly onto the unique index so every
 * learner in the same Batch shares the exact same Daily Quest (Doc §4.9, Prompt §10).
 */
const inFlightDailyQuestGenerations = new Map<string, Promise<unknown>>();
const DAILY_QUEST_REDIS_LOCK_TTL_SECONDS = 60;
const DAILY_QUEST_POLL_ATTEMPTS = 12;
const DAILY_QUEST_POLL_DELAY_MS = 250;

export function shouldAllowDailyQuestGenerationForCaller(params: {
	callerRole?: UserRole;
	hasActivePaidPass: boolean;
}): boolean {
	if (params.callerRole === "platform_admin") {
		return false;
	}
	return params.hasActivePaidPass;
}

/**
 * Single-flight coordinator for Daily Quest generation (F-23):
 * - Coalesces concurrent requests in the same Node process via an in-memory promise map.
 * - Coordinates across multiple Node replicas via Redis `SET NX EX 60`, polling
 *   `findExisting` while another instance generates.
 */
export async function runSingleFlightDailyQuestGeneration<T>(
	scopeKey: string,
	generateFn: () => Promise<T>,
	options?: {
		findExisting?: () => Promise<T | null>;
		skipRedisLock?: boolean;
	},
): Promise<T> {
	const activePromise = inFlightDailyQuestGenerations.get(scopeKey) as
		| Promise<T>
		| undefined;
	if (activePromise) {
		return activePromise;
	}

	const task = (async (): Promise<T> => {
		if (!options?.skipRedisLock) {
			const lockKey = `daily_quest:gen:${scopeKey}`;
			const lockToken = crypto.randomUUID();
			try {
				const redis = await getRedisClient();
				if (redis.isReady) {
					const acquired = await redis.set(lockKey, lockToken, {
						NX: true,
						EX: DAILY_QUEST_REDIS_LOCK_TTL_SECONDS,
					});
					if (!acquired && options?.findExisting) {
						for (
							let attempt = 0;
							attempt < DAILY_QUEST_POLL_ATTEMPTS;
							attempt += 1
						) {
							await new Promise((resolve) =>
								setTimeout(resolve, DAILY_QUEST_POLL_DELAY_MS),
							);
							const existing = await options.findExisting();
							if (existing) {
								return existing;
							}
						}
					}
					if (acquired) {
						try {
							if (options?.findExisting) {
								const existing = await options.findExisting();
								if (existing) {
									return existing;
								}
							}
							return await generateFn();
						} finally {
							await redis
								.eval(
									`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
									{ keys: [lockKey], arguments: [lockToken] },
								)
								.catch(() => {
									// Best-effort unlock; TTL guarantees cleanup
								});
						}
					}
				}
			} catch {
				// Fall through to in-process single-flight when Redis is unavailable
			}
		}

		if (options?.findExisting) {
			const existing = await options.findExisting();
			if (existing) {
				return existing;
			}
		}
		return generateFn();
	})();

	inFlightDailyQuestGenerations.set(scopeKey, task);
	try {
		return await task;
	} finally {
		if (inFlightDailyQuestGenerations.get(scopeKey) === task) {
			inFlightDailyQuestGenerations.delete(scopeKey);
		}
	}
}

export async function resolveOrCreateDailyQuestMission(params: {
	enrollment: Enrollment;
	actorUserId: string;
	asOfDate?: Date;
	allowGeneration?: boolean;
}): Promise<QuestMission | null> {
	const dateDhaka = getDhakaDateString(params.asOfDate ?? new Date());
	const lookupExisting = () =>
		findExistingDailyQuest({
			careerTrackId: params.enrollment.careerTrackId,
			batchId: params.enrollment.batchId,
			dateDhaka,
		});

	const existing = await lookupExisting();
	if (existing) {
		return existing;
	}

	const canGenerate =
		params.allowGeneration ?? hasActivePaidPass(params.enrollment);
	if (!canGenerate) {
		return null;
	}

	const scopeKey = `${params.enrollment.batchId ?? params.enrollment.careerTrackId}:${dateDhaka}`;

	return runSingleFlightDailyQuestGeneration(
		scopeKey,
		async () => {
			const db = getDb();
			const allNodes = await db
				.select()
				.from(skillNodes)
				.where(eq(skillNodes.careerTrackId, params.enrollment.careerTrackId))
				.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

			const concepts = allNodes.filter((n) => n.nodeType === "concept");
			const topics = allNodes.filter((n) => n.nodeType === "topic");
			const skills = allNodes.filter((n) => n.nodeType === "skill");

			const chosenConcept =
				concepts.length > 0
					? concepts[deterministicDateIndex(scopeKey, concepts.length)]
					: undefined;
			const chosenTopic =
				!chosenConcept && topics.length > 0
					? topics[deterministicDateIndex(scopeKey, topics.length)]
					: undefined;
			const chosenSkill =
				!chosenConcept && !chosenTopic && skills.length > 0
					? skills[deterministicDateIndex(scopeKey, skills.length)]
					: undefined;

			try {
				const generated = await generateCareerQuestMission({
					actorUserId: params.actorUserId,
					careerTrackId: params.enrollment.careerTrackId,
					enrollment: params.enrollment,
					conceptNodeId: chosenConcept?.id,
					chapterNodeId: chosenTopic?.id,
					skillNodeId: chosenSkill?.id,
					missionType: "daily_quest",
					difficulty: "intermediate",
					questDate: dateDhaka,
					batchId: params.enrollment.batchId,
					forceNew: true,
					skipQuotaCheck: true,
					approveOverride: true,
				});
				return generated.mission;
			} catch (error) {
				if (isPgUniqueViolation(error)) {
					return lookupExisting();
				}
				throw error;
			}
		},
		{ findExisting: lookupExisting },
	);
}

export async function getDailyQuestForEnrollment(
	enrollment: Enrollment,
	actorUserId: string,
	asOfDate: Date = new Date(),
	options?: { allowGeneration?: boolean },
): Promise<DailyQuestView> {
	const dateDhaka = getDhakaDateString(asOfDate);
	const configs = await loadCareerQuestConfigBundle(enrollment.careerTrackId);
	const mission = await resolveOrCreateDailyQuestMission({
		enrollment,
		actorUserId,
		asOfDate,
		allowGeneration:
			options?.allowGeneration ?? hasActivePaidPass(enrollment, asOfDate),
	});

	if (!mission) {
		return {
			dateDhaka,
			batchId: enrollment.batchId,
			mission: null,
			completedToday: false,
			passedToday: false,
			xpAwardedToday: 0,
			dailyQuestXpPotential: configs.xpCaps.payload.dailyQuestXp,
			activeAttemptId: null,
			latestAttemptId: null,
			shareCardAvailable: false,
		};
	}

	const db = getDb();
	const [attempts, nodes] = await Promise.all([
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
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
	]);

	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const activeAttempt =
		attempts.find((a) => a.status === "in_progress") ?? null;
	const completedAttempts = attempts.filter(
		(a) => a.status === "submitted" || a.status === "evaluated",
	);
	const latestCompleted = completedAttempts[0] ?? null;
	const bestScore =
		completedAttempts.length > 0
			? Math.max(...completedAttempts.map((a) => Number(a.score ?? 0)))
			: null;
	const passedToday = completedAttempts.some((a) => a.passed);
	const xpAwardedToday = completedAttempts.reduce(
		(sum, a) => sum + a.xpAwarded,
		0,
	);

	const skillNode = mission.skillNodeId
		? nodeById.get(mission.skillNodeId)
		: undefined;
	const chapterNode = mission.chapterNodeId
		? nodeById.get(mission.chapterNodeId)
		: undefined;
	const conceptNode = mission.conceptNodeId
		? nodeById.get(mission.conceptNodeId)
		: undefined;

	const catalogItem: MissionCatalogItem = {
		id: mission.id,
		title: mission.title,
		briefHeadline: mission.content.briefHeadline ?? mission.title,
		missionType: mission.missionType,
		difficulty: mission.difficulty,
		skillNodeId: mission.skillNodeId,
		skillName: skillNode?.name ?? null,
		skillSlug: skillNode?.slug ?? null,
		chapterNodeId: mission.chapterNodeId,
		chapterName: chapterNode?.name ?? null,
		conceptNodeId: mission.conceptNodeId,
		conceptName: conceptNode?.name ?? null,
		estimatedMinutes: mission.estimatedMinutes,
		challengeCount: mission.content.challenges.length,
		maxXp: mission.maxXp,
		passThreshold: mission.passThreshold,
		restrictsAssistanceDuringAttempt: mission.restrictsAssistanceDuringAttempt,
		status: passedToday
			? "passed"
			: completedAttempts.length > 0
				? "completed"
				: activeAttempt
					? "in_progress"
					: "available",
		lockedReason: null,
		bestScore,
		latestScore: latestCompleted?.score ? Number(latestCompleted.score) : null,
		attemptsCount: attempts.length,
		activeAttemptId: activeAttempt?.id ?? null,
		lastAttemptedAt: attempts[0]?.startedAt.toISOString() ?? null,
		packVersion: mission.packVersion ?? null,
		sortOrder: mission.sortOrder,
	};

	return {
		dateDhaka,
		batchId: enrollment.batchId,
		mission: catalogItem,
		completedToday: completedAttempts.length > 0,
		passedToday,
		xpAwardedToday,
		dailyQuestXpPotential: configs.xpCaps.payload.dailyQuestXp,
		activeAttemptId: activeAttempt?.id ?? null,
		latestAttemptId: latestCompleted?.id ?? null,
		shareCardAvailable: completedAttempts.length > 0,
	};
}

/**
 * Generates an answer-free shareable Daily Quest result card (Doc §4.9, Prompt §10).
 * Never exposes challenge prompts, answer options, reference answers, or scoring rubrics.
 */
export async function getDailyQuestShareCard(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<DailyQuestShareCardView> {
	const dateDhaka = getDhakaDateString(asOfDate);
	const mission = await findExistingDailyQuest({
		careerTrackId: enrollment.careerTrackId,
		batchId: enrollment.batchId,
		dateDhaka,
	});
	if (!mission) {
		throw new AppError(
			404,
			"DAILY_QUEST_NOT_FOUND",
			"No Daily Quest exists for today yet.",
		);
	}

	const db = getDb();
	const completedRows = await db
		.select()
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.enrollmentId, enrollment.id),
				eq(missionAttempts.missionId, mission.id),
			),
		)
		.orderBy(
			desc(missionAttempts.submittedAt),
			desc(missionAttempts.attemptNumber),
		);

	const completed = completedRows.find(
		(a) => a.status === "submitted" || a.status === "evaluated",
	);
	if (!completed) {
		throw new AppError(
			409,
			"DAILY_QUEST_NOT_COMPLETED",
			"Complete today's Daily Quest before generating a shareable result card.",
		);
	}

	const [{ careerTrack }, nodes] = await Promise.all([
		getActiveTrackWithPack(enrollment.careerTrackId),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
	]);
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const score = Number(completed.score ?? 0);
	const scoreBand: DailyQuestShareCardView["scoreBand"] =
		score >= 90
			? "Mastery"
			: score >= 70
				? "Proficient"
				: score >= 50
					? "Developing"
					: "Completed";

	return {
		dateDhaka,
		careerTrackName: careerTrack.name,
		skillName: mission.skillNodeId
			? (nodeById.get(mission.skillNodeId)?.name ?? null)
			: null,
		chapterName: mission.chapterNodeId
			? (nodeById.get(mission.chapterNodeId)?.name ?? null)
			: null,
		missionTitle: mission.title,
		scoreBand,
		score: Math.round(score),
		passed: completed.passed,
		isIndependent: completed.isIndependent,
		currentStreak: enrollment.currentStreak,
		xpAwarded: completed.xpAwarded,
		completedAt: (completed.submittedAt ?? completed.updatedAt).toISOString(),
	};
}

export const careerQuestDailyService = {
	resolveOrCreateDailyQuestMission,
	getDailyQuestForEnrollment,
	getDailyQuestShareCard,
};
