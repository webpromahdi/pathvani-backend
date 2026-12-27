import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type SkillNode, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	type MissionAttempt,
	missionAttempts,
	type QuestMission,
	questMissions,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import { sprintDays } from "../../db/schema/sprint.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { UserRole } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getEnrollmentProgress } from "../scoring/scoring.service.js";
import { parseNumeric } from "../scoring/scoring.types.js";
import { loadCareerQuestConfigBundle } from "./career-quest.config.js";
import type {
	CareerRoadSummaryView,
	MissionCatalogItem,
	MissionDisplayStatus,
	SkillMapNodeEnrichedView,
} from "./career-quest.types.js";
import type {
	ListMissionsQuery,
	SkillHistoryQuery,
	SkillMapQuery,
} from "./career-quest.validation.js";
import {
	buildCareerQuestAccessState,
	evaluateMissionLockState,
} from "./career-quest-attempt.service.js";
import {
	getDailyQuestForEnrollment,
	shouldAllowDailyQuestGenerationForCaller,
} from "./career-quest-daily.service.js";
import {
	getTargetedReviewQueue,
	resolveEffectiveReviewItemStatus,
} from "./career-quest-review.service.js";
import {
	computeCareerRoadSummary,
	getDailyXpEarned,
	listRecentXpEvents,
} from "./career-quest-xp.service.js";
import {
	computeSkillProgressSummary,
	computeTopicProgressMetrics,
	type SkillFreshnessStatus,
	selectRecommendedNextAction,
} from "./skill-progress.helper.js";

const UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildAttemptsByMissionMap(
	attempts: readonly MissionAttempt[],
): Map<string, MissionAttempt[]> {
	const map = new Map<string, MissionAttempt[]>();
	for (const a of attempts) {
		const bucket = map.get(a.missionId) ?? [];
		bucket.push(a);
		map.set(a.missionId, bucket);
	}
	for (const bucket of map.values()) {
		bucket.sort((a, b) => b.attemptNumber - a.attemptNumber);
	}
	return map;
}

function buildCatalogItem(params: {
	mission: QuestMission;
	attemptsForMission: readonly MissionAttempt[];
	nodeById: ReadonlyMap<string, SkillNode>;
	isLocked: boolean;
	lockedReason: string | null;
}): MissionCatalogItem {
	const { mission, attemptsForMission, nodeById, isLocked, lockedReason } =
		params;

	const activeAttempt =
		attemptsForMission.find((a) => a.status === "in_progress") ?? null;
	const completed = attemptsForMission.filter(
		(a) => a.status === "submitted" || a.status === "evaluated",
	);
	const passed = completed.some((a) => a.passed);
	const latestCompleted = completed[0] ?? null;
	const bestScore =
		completed.length > 0
			? Math.max(...completed.map((a) => Number(a.score ?? 0)))
			: null;

	let status: MissionDisplayStatus = "available";
	if (passed) {
		status = "passed";
	} else if (activeAttempt) {
		status = "in_progress";
	} else if (completed.length > 0) {
		status =
			mission.missionType === "chapter_checkpoint" ? "failed" : "completed";
	} else if (isLocked) {
		status = "locked";
	}

	const skillNode = mission.skillNodeId
		? nodeById.get(mission.skillNodeId)
		: undefined;
	const chapterNode = mission.chapterNodeId
		? nodeById.get(mission.chapterNodeId)
		: undefined;
	const conceptNode = mission.conceptNodeId
		? nodeById.get(mission.conceptNodeId)
		: undefined;

	return {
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
		status,
		lockedReason: status === "locked" ? lockedReason : null,
		bestScore,
		latestScore:
			latestCompleted?.score !== null && latestCompleted?.score !== undefined
				? Number(latestCompleted.score)
				: null,
		attemptsCount: attemptsForMission.length,
		activeAttemptId: activeAttempt?.id ?? null,
		lastAttemptedAt: attemptsForMission[0]?.startedAt.toISOString() ?? null,
		packVersion: mission.packVersion ?? null,
		sortOrder: mission.sortOrder,
	};
}

/**
 * Computes passed prerequisite chapters synchronously from enrollment skillMap + attempts
 * to avoid N+1 DB queries across catalog/overview lists.
 */
function computePassedChapterIds(
	enrollment: Enrollment,
	missions: readonly QuestMission[],
	attempts: readonly MissionAttempt[],
): Set<string> {
	const passed = new Set<string>();
	for (const [nodeId, entry] of Object.entries(enrollment.skillMap ?? {})) {
		if (entry.checkpointPassed) {
			passed.add(nodeId);
		}
	}
	const missionById = new Map(missions.map((m) => [m.id, m]));
	for (const a of attempts) {
		if (a.passed && a.isIndependent) {
			const m = missionById.get(a.missionId);
			if (m?.missionType === "chapter_checkpoint" && m.chapterNodeId) {
				passed.add(m.chapterNodeId);
			}
		}
	}
	return passed;
}

function checkMissionLockFast(params: {
	mission: QuestMission;
	nodeById: ReadonlyMap<string, SkillNode>;
	passedChapterIds: ReadonlySet<string>;
	chapterStdMissionsByChapter: ReadonlyMap<string, QuestMission[]>;
	completedMissionIds: ReadonlySet<string>;
	enrollment: Enrollment;
}): { isLocked: boolean; reason: string | null } {
	const {
		mission,
		nodeById,
		passedChapterIds,
		chapterStdMissionsByChapter,
		completedMissionIds,
		enrollment,
	} = params;
	if (
		mission.missionType === "daily_quest" ||
		mission.missionType === "review"
	) {
		return { isLocked: false, reason: null };
	}
	if (mission.prerequisiteChapterNodeId) {
		const prereq = nodeById.get(mission.prerequisiteChapterNodeId);
		if (prereq?.isCheckpointRequired && !passedChapterIds.has(prereq.id)) {
			return {
				isLocked: true,
				reason: `Pass the Chapter Checkpoint for "${prereq.name}" to unlock this chapter.`,
			};
		}
	}
	if (mission.missionType === "chapter_checkpoint" && mission.chapterNodeId) {
		const stds = chapterStdMissionsByChapter.get(mission.chapterNodeId) ?? [];
		const hasDoneStd = stds.some((m) => completedMissionIds.has(m.id));
		const skillMastery = mission.skillNodeId
			? (enrollment.skillMap?.[mission.skillNodeId]?.masteryScore ?? 0)
			: 0;
		if (stds.length > 0 && !hasDoneStd && skillMastery < 60) {
			return {
				isLocked: true,
				reason:
					"Complete at least one mission in this chapter before attempting the Chapter Checkpoint.",
			};
		}
	}
	return { isLocked: false, reason: null };
}

/**
 * Screen 1 — Personalized Career Quest Overview (Prompt §3).
 */
export async function getCareerQuestOverview(
	enrollment: Enrollment,
	actorUserId: string,
	asOfDate: Date = new Date(),
	options?: { callerRole?: UserRole },
) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);
	const allowDailyQuestGeneration = shouldAllowDailyQuestGenerationForCaller({
		callerRole: options?.callerRole,
		hasActivePaidPass: hasActivePaidPass(enrollment, asOfDate),
	});

	const [
		{ careerTrack, activePack },
		configs,
		progress,
		trackNodes,
		approvedMissions,
		attempts,
		dailyXpEarned,
		dailyQuest,
		reviewQueue,
		todaySprintRows,
		recentSprintDays,
	] = await Promise.all([
		getActiveTrackWithPack(enrollment.careerTrackId),
		loadCareerQuestConfigBundle(enrollment.careerTrackId),
		getEnrollmentProgress(enrollment, asOfDate),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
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
						"review",
					]),
				),
			)
			.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
		db
			.select()
			.from(missionAttempts)
			.where(eq(missionAttempts.enrollmentId, enrollment.id))
			.orderBy(desc(missionAttempts.updatedAt)),
		getDailyXpEarned(enrollment.id, todayDhaka, db),
		getDailyQuestForEnrollment(enrollment, actorUserId, asOfDate, {
			allowGeneration: allowDailyQuestGeneration,
		}),
		getTargetedReviewQueue(
			enrollment,
			{ page: 1, limit: 5, status: "due" },
			asOfDate,
		),
		db
			.select()
			.from(sprintDays)
			.where(
				and(
					eq(sprintDays.enrollmentId, enrollment.id),
					eq(sprintDays.calendarDate, todayDhaka),
				),
			)
			.limit(1),
		db
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(desc(sprintDays.calendarDate))
			.limit(14),
	]);

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const attemptsByMission = buildAttemptsByMissionMap(attempts);
	const passedChapterIds = computePassedChapterIds(
		enrollment,
		approvedMissions,
		attempts,
	);
	const completedMissionIds = new Set(
		attempts
			.filter((a) => a.status === "submitted" || a.status === "evaluated")
			.map((a) => a.missionId),
	);
	const chapterStdByChapter = new Map<string, QuestMission[]>();
	for (const m of approvedMissions) {
		if (m.missionType === "standard" && m.chapterNodeId) {
			const bucket = chapterStdByChapter.get(m.chapterNodeId) ?? [];
			bucket.push(m);
			chapterStdByChapter.set(m.chapterNodeId, bucket);
		}
	}

	const catalogItems: MissionCatalogItem[] = approvedMissions.map((mission) => {
		const lock = checkMissionLockFast({
			mission,
			nodeById,
			passedChapterIds,
			chapterStdMissionsByChapter: chapterStdByChapter,
			completedMissionIds,
			enrollment,
		});
		return buildCatalogItem({
			mission,
			attemptsForMission: attemptsByMission.get(mission.id) ?? [],
			nodeById,
			isLocked: lock.isLocked,
			lockedReason: lock.reason,
		});
	});

	// Continue/resume mission (most recently active in-progress attempt)
	const inProgressAttempt = attempts.find((a) => a.status === "in_progress");
	const continueMission = inProgressAttempt
		? (catalogItems.find((item) => item.id === inProgressAttempt.missionId) ??
			null)
		: null;

	// Recommended next mission: prefer weakest assessed skill's next unlocked mission -> first available standard mission
	const weakestSkillIds = progress.skillMap.weaknesses.map(
		(w) => w.skillNodeId,
	);
	const availableMissions = catalogItems.filter(
		(m) =>
			(m.status === "available" || m.status === "in_progress") &&
			m.missionType !== "review",
	);
	const recommendedMission =
		continueMission ??
		availableMissions.find(
			(m) => m.skillNodeId && weakestSkillIds.includes(m.skillNodeId),
		) ??
		availableMissions[0] ??
		null;

	// Build per-skill learning path cards
	const skillsSummary = progress.skillMap.skills.map((skill) => {
		const skillMissions = catalogItems.filter(
			(m) =>
				m.skillNodeId === skill.skillNodeId && m.missionType === "standard",
		);
		const completedMissionsCount = skillMissions.filter(
			(m) => m.status === "passed" || m.status === "completed",
		).length;
		const chaptersCount = skill.topics.length;
		const passedChaptersCount = skill.topics.filter(
			(t) => t.checkpointPassed || passedChapterIds.has(t.topicNodeId),
		).length;
		const nextSkillMission =
			catalogItems.find(
				(m) =>
					m.skillNodeId === skill.skillNodeId &&
					(m.status === "in_progress" || m.status === "available"),
			) ?? null;

		return {
			skillNodeId: skill.skillNodeId,
			name: skill.name,
			slug: skill.slug,
			isMustHave: skill.isMustHave,
			status: skill.status,
			masteryScore: skill.masteryScore,
			freshnessFactor: skill.freshnessFactor,
			chaptersTotal: chaptersCount,
			chaptersCompleted: passedChaptersCount,
			missionsTotal: skillMissions.length,
			missionsCompleted: completedMissionsCount,
			checkpointPassed: skill.checkpointPassed,
			nextMissionId: nextSkillMission?.id ?? null,
			nextMissionTitle: nextSkillMission?.title ?? null,
		};
	});

	const totalStandardMissions = catalogItems.filter(
		(m) => m.missionType === "standard",
	).length;
	const completedStandardMissions = catalogItems.filter(
		(m) =>
			m.missionType === "standard" &&
			(m.status === "passed" || m.status === "completed"),
	).length;
	const totalChapters = trackNodes.filter((n) => n.nodeType === "topic").length;

	// 7-day Asia/Dhaka activity strip
	const sprintDayByDate = new Map(
		recentSprintDays.map((d) => [d.calendarDate, d]),
	);
	const sevenDayActivity = Array.from({ length: 7 }, (_, idx) => {
		const date = addDaysToDateKey(todayDhaka, -(6 - idx));
		const day = sprintDayByDate.get(date);
		return {
			calendarDate: date,
			isActiveDay: day?.isActiveDay ?? false,
			dayType: day?.dayType ?? "planned",
			focusedMinutes: day?.focusedMinutes ?? 0,
		};
	});

	const careerRoad: CareerRoadSummaryView = computeCareerRoadSummary({
		xpTotal: enrollment.xpTotal,
		dailyXpEarned,
		configs,
	});

	const todaySprintDay = todaySprintRows[0] ?? null;

	return {
		accessState: buildCareerQuestAccessState(enrollment, asOfDate),
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			slug: careerTrack.slug,
			category: careerTrack.category,
			activePackId: activePack.id,
			activePackVersion: activePack.version,
		},
		overallProgress: {
			completedMissions: completedStandardMissions,
			totalMissions: totalStandardMissions,
			completedChapters: passedChapterIds.size,
			totalChapters,
			requiredCheckpointsPassed: progress.overview.requiredCheckpointsPassed,
			requiredCheckpointsTotal: progress.overview.requiredCheckpointsTotal,
			overallMastery: progress.overview.overallMastery,
			consistencyScore: progress.overview.consistencyScore,
			preMentorScore: progress.overview.preMentorScore,
			preMentorMaxPoints: progress.overview.preMentorMaxPoints,
			readinessScore: progress.overview.readinessScore,
			readinessMaxPoints: progress.overview.readinessMaxPoints,
			unlockRequirements: {
				mockInterviewUnlocked:
					progress.achievements.currentEligibility.mockInterviewUnlocked,
				mockInterviewMinPreMentorScore:
					configs.unlockThresholds.payload.mockInterviewMinPreMentorScore,
				mockInterviewRequireAllCheckpoints:
					configs.unlockThresholds.payload.mockInterviewRequireAllCheckpoints,
				verifiedJobsUnlocked:
					progress.achievements.currentEligibility.verifiedJobsUnlocked,
				verifiedJobsInitialReadinessScore:
					configs.unlockThresholds.payload.verifiedJobsInitialReadinessScore,
				verifiedJobsContinuedReadinessScore:
					configs.unlockThresholds.payload.verifiedJobsContinuedReadinessScore,
			},
		},
		continueMission,
		recommendedMission,
		todaysPractice: {
			calendarDate: todayDhaka,
			dayType: todaySprintDay?.dayType ?? "planned",
			focusedMinutes: todaySprintDay?.focusedMinutes ?? 0,
			isActiveDay: todaySprintDay?.isActiveDay ?? false,
			tasks: todaySprintDay?.plannedTasks ?? [],
		},
		dailyQuest,
		reviewQueueSummary: {
			...reviewQueue.summary,
			topDueItems: reviewQueue.items,
		},
		skills: skillsSummary,
		careerRoad,
		streak: {
			currentStreak: enrollment.currentStreak,
			longestStreak: enrollment.longestStreak,
			activeToday: todaySprintDay?.isActiveDay ?? false,
			sevenDayActivity,
		},
		achievements: {
			earnedCount: progress.achievements.earned.length,
			totalCatalogCount: progress.achievements.catalog.length,
			recentEarned: progress.achievements.earned.slice(-4),
		},
	};
}

/**
 * Searchable, filterable, paginated Career Quest Mission catalog.
 */
export async function listCareerQuestMissions(
	enrollment: Enrollment,
	query: ListMissionsQuery,
): Promise<{
	items: MissionCatalogItem[];
	meta: PaginationMeta;
}> {
	const db = getDb();
	const conditions = [
		eq(questMissions.careerTrackId, enrollment.careerTrackId),
		eq(questMissions.reviewStatus, "approved"),
		query.missionType
			? eq(questMissions.missionType, query.missionType)
			: inArray(questMissions.missionType, [
					"standard",
					"chapter_checkpoint",
					"daily_quest",
					"review",
				]),
	];
	if (query.skillNodeId) {
		conditions.push(eq(questMissions.skillNodeId, query.skillNodeId));
	}
	if (query.chapterNodeId) {
		conditions.push(eq(questMissions.chapterNodeId, query.chapterNodeId));
	}
	if (query.difficulty) {
		conditions.push(eq(questMissions.difficulty, query.difficulty));
	}

	const [missions, trackNodes, attempts] = await Promise.all([
		db
			.select()
			.from(questMissions)
			.where(and(...conditions))
			.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
		db
			.select()
			.from(missionAttempts)
			.where(eq(missionAttempts.enrollmentId, enrollment.id)),
	]);

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const attemptsByMission = buildAttemptsByMissionMap(attempts);
	const passedChapterIds = computePassedChapterIds(
		enrollment,
		missions,
		attempts,
	);
	const completedMissionIds = new Set(
		attempts
			.filter((a) => a.status === "submitted" || a.status === "evaluated")
			.map((a) => a.missionId),
	);
	const chapterStdByChapter = new Map<string, QuestMission[]>();
	for (const m of missions) {
		if (m.missionType === "standard" && m.chapterNodeId) {
			const bucket = chapterStdByChapter.get(m.chapterNodeId) ?? [];
			bucket.push(m);
			chapterStdByChapter.set(m.chapterNodeId, bucket);
		}
	}

	const searchLower = query.search?.toLowerCase();
	const mapped = missions
		.map((mission) => {
			const lock = checkMissionLockFast({
				mission,
				nodeById,
				passedChapterIds,
				chapterStdMissionsByChapter: chapterStdByChapter,
				completedMissionIds,
				enrollment,
			});
			return buildCatalogItem({
				mission,
				attemptsForMission: attemptsByMission.get(mission.id) ?? [],
				nodeById,
				isLocked: lock.isLocked,
				lockedReason: lock.reason,
			});
		})
		.filter((item) => {
			if (searchLower) {
				const haystack = [
					item.title,
					item.briefHeadline,
					item.skillName ?? "",
					item.chapterName ?? "",
					item.conceptName ?? "",
				]
					.join(" ")
					.toLowerCase();
				if (!haystack.includes(searchLower)) {
					return false;
				}
			}
			if (query.status === "available") {
				return item.status === "available";
			}
			if (query.status === "in_progress") {
				return item.status === "in_progress";
			}
			if (query.status === "completed") {
				return item.status === "completed" || item.status === "passed";
			}
			if (query.status === "locked") {
				return item.status === "locked";
			}
			return true;
		});

	const total = mapped.length;
	const offset = (query.page - 1) * query.limit;
	return {
		items: mapped.slice(offset, offset + query.limit),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

async function resolveSkillNodeByRef(
	careerTrackId: string,
	skillRef: string,
	allNodes: readonly SkillNode[],
): Promise<SkillNode> {
	const rootSkills = allNodes.filter((n) => n.nodeType === "skill");
	const found = UUID_REGEX.test(skillRef)
		? rootSkills.find((s) => s.id === skillRef)
		: rootSkills.find((s) => s.slug.toLowerCase() === skillRef.toLowerCase());
	if (!found) {
		throw new AppError(
			404,
			"SKILL_NODE_NOT_FOUND",
			`Skill "${skillRef}" was not found in this Career Track.`,
		);
	}
	return found;
}

/**
 * Screen 2 — Skill Detail with Chapters, Missions, Checkpoints, and Skill Switcher.
 */
export async function getSkillDetail(
	enrollment: Enrollment,
	skillRef: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const [trackNodes, progress, approvedMissions, attempts, reviewQueue] =
		await Promise.all([
			db
				.select()
				.from(skillNodes)
				.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
				.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
			getEnrollmentProgress(enrollment, asOfDate),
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
							"review",
						]),
					),
				)
				.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
			db
				.select()
				.from(missionAttempts)
				.where(eq(missionAttempts.enrollmentId, enrollment.id)),
			getTargetedReviewQueue(
				enrollment,
				{ page: 1, limit: 20, status: "due" },
				asOfDate,
			),
		]);

	const targetSkill = await resolveSkillNodeByRef(
		enrollment.careerTrackId,
		skillRef,
		trackNodes,
	);
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const attemptsByMission = buildAttemptsByMissionMap(attempts);
	const passedChapterIds = computePassedChapterIds(
		enrollment,
		approvedMissions,
		attempts,
	);
	const completedMissionIds = new Set(
		attempts
			.filter((a) => a.status === "submitted" || a.status === "evaluated")
			.map((a) => a.missionId),
	);
	const chapterStdByChapter = new Map<string, QuestMission[]>();
	for (const m of approvedMissions) {
		if (m.missionType === "standard" && m.chapterNodeId) {
			const bucket = chapterStdByChapter.get(m.chapterNodeId) ?? [];
			bucket.push(m);
			chapterStdByChapter.set(m.chapterNodeId, bucket);
		}
	}

	const skillProgress = progress.skillMap.skills.find(
		(s) => s.skillNodeId === targetSkill.id,
	);
	const skillChapters = trackNodes
		.filter((n) => n.nodeType === "topic" && n.parentId === targetSkill.id)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

	const chapters = skillChapters.map((chapter, idx) => {
		const concepts = trackNodes
			.filter((n) => n.nodeType === "concept" && n.parentId === chapter.id)
			.sort(
				(a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
			);
		const prereqChapter = idx > 0 ? (skillChapters[idx - 1] ?? null) : null;
		const chapterLocked = Boolean(
			prereqChapter?.isCheckpointRequired &&
				!passedChapterIds.has(prereqChapter.id),
		);
		const prereqLabel = prereqChapter?.name ?? "the previous chapter";

		const chapterMissions = approvedMissions
			.filter(
				(m) => m.chapterNodeId === chapter.id && m.missionType === "standard",
			)
			.map((mission) => {
				const lock = checkMissionLockFast({
					mission,
					nodeById,
					passedChapterIds,
					chapterStdMissionsByChapter: chapterStdByChapter,
					completedMissionIds,
					enrollment,
				});
				return buildCatalogItem({
					mission,
					attemptsForMission: attemptsByMission.get(mission.id) ?? [],
					nodeById,
					isLocked: chapterLocked || lock.isLocked,
					lockedReason: chapterLocked
						? `Pass the Chapter Checkpoint for "${prereqLabel}" first.`
						: lock.reason,
				});
			});

		const checkpointMission =
			approvedMissions.find(
				(m) =>
					m.chapterNodeId === chapter.id &&
					m.missionType === "chapter_checkpoint",
			) ?? null;

		const checkpointItem = checkpointMission
			? (() => {
					const lock = checkMissionLockFast({
						mission: checkpointMission,
						nodeById,
						passedChapterIds,
						chapterStdMissionsByChapter: chapterStdByChapter,
						completedMissionIds,
						enrollment,
					});
					return buildCatalogItem({
						mission: checkpointMission,
						attemptsForMission:
							attemptsByMission.get(checkpointMission.id) ?? [],
						nodeById,
						isLocked: chapterLocked || lock.isLocked,
						lockedReason: chapterLocked
							? `Pass the Chapter Checkpoint for "${prereqLabel}" first.`
							: lock.reason,
					});
				})()
			: null;

		const completedCount = chapterMissions.filter(
			(m) => m.status === "passed" || m.status === "completed",
		).length;

		return {
			chapterNodeId: chapter.id,
			name: chapter.name,
			slug: chapter.slug,
			description: chapter.description,
			sortOrder: idx + 1,
			isCheckpointRequired: chapter.isCheckpointRequired,
			checkpointPassed: passedChapterIds.has(chapter.id),
			isLocked: chapterLocked,
			lockedReason: chapterLocked
				? `Pass the Chapter Checkpoint for "${prereqLabel}" to unlock this chapter.`
				: null,
			prerequisiteChapterId: prereqChapter?.id ?? null,
			prerequisiteChapterName: prereqChapter?.name ?? null,
			conceptCount: concepts.length,
			concepts: concepts.map((c) => ({
				conceptNodeId: c.id,
				name: c.name,
				slug: c.slug,
			})),
			completedMissions: completedCount,
			totalMissions: chapterMissions.length,
			missions: chapterMissions,
			checkpoint: checkpointItem,
		};
	});

	const skillDueReviews = reviewQueue.items.filter(
		(r) => r.skillNodeId === targetSkill.id,
	);
	const allSkillMissions = chapters.flatMap((c) => c.missions);
	const recommendedMission =
		allSkillMissions.find(
			(m) => m.status === "in_progress" || m.status === "available",
		) ??
		chapters.find((c) => c.checkpoint?.status === "available")?.checkpoint ??
		null;

	return {
		accessState: buildCareerQuestAccessState(enrollment, asOfDate),
		skill: {
			skillNodeId: targetSkill.id,
			name: targetSkill.name,
			slug: targetSkill.slug,
			description: targetSkill.description,
			isMustHave: skillProgress?.isMustHave ?? targetSkill.isMustHave,
			status: skillProgress?.status ?? "not_assessed",
			masteryScore: skillProgress?.masteryScore ?? 0,
			baseMastery: skillProgress?.baseMastery ?? 0,
			bestScore: skillProgress?.bestScore ?? 0,
			freshnessFactor: skillProgress?.freshnessFactor ?? 1,
			decayDays: skillProgress?.decayDays ?? 0,
			lastPracticedAt: skillProgress?.lastPracticedAt ?? null,
			assessmentsCount: skillProgress?.assessmentsCount ?? 0,
			checkpointPassed: skillProgress?.checkpointPassed ?? false,
			requiredCheckpointTopicsCount:
				skillProgress?.requiredCheckpointTopicsCount ?? 0,
			passedCheckpointTopicsCount:
				skillProgress?.passedCheckpointTopicsCount ?? 0,
		},
		availableSkills: progress.skillMap.skills.map((s) => ({
			skillNodeId: s.skillNodeId,
			name: s.name,
			slug: s.slug,
			status: s.status,
			masteryScore: s.masteryScore,
		})),
		chapters,
		dueReviews: skillDueReviews,
		recommendedMission,
	};
}

/**
 * Skill-specific assessment history (eligible Score Ledger + Mission Attempts).
 */
export async function getSkillAssessmentHistory(
	enrollment: Enrollment,
	skillRef: string,
	query: SkillHistoryQuery,
) {
	const db = getDb();
	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId));
	const targetSkill = await resolveSkillNodeByRef(
		enrollment.careerTrackId,
		skillRef,
		trackNodes,
	);

	// Collect skill + all descendant topics & concepts
	const scopedNodeIds = new Set<string>([targetSkill.id]);
	for (const n of trackNodes) {
		if (n.parentId === targetSkill.id) {
			scopedNodeIds.add(n.id);
		}
	}
	for (const n of trackNodes) {
		if (n.parentId && scopedNodeIds.has(n.parentId)) {
			scopedNodeIds.add(n.id);
		}
	}
	const scopedArray = Array.from(scopedNodeIds);
	const offset = (query.page - 1) * query.limit;

	const [countRows, ledgerRows, recentAttempts] = await Promise.all([
		db
			.select({ total: count() })
			.from(scoreLedger)
			.where(
				and(
					eq(scoreLedger.enrollmentId, enrollment.id),
					inArray(scoreLedger.skillNodeId, scopedArray),
				),
			),
		db
			.select()
			.from(scoreLedger)
			.where(
				and(
					eq(scoreLedger.enrollmentId, enrollment.id),
					inArray(scoreLedger.skillNodeId, scopedArray),
				),
			)
			.orderBy(desc(scoreLedger.createdAt))
			.limit(query.limit)
			.offset(offset),
		db
			.select({
				attemptId: missionAttempts.id,
				missionId: missionAttempts.missionId,
				missionTitle: questMissions.title,
				missionType: questMissions.missionType,
				attemptNumber: missionAttempts.attemptNumber,
				status: missionAttempts.status,
				score: missionAttempts.score,
				passed: missionAttempts.passed,
				isIndependent: missionAttempts.isIndependent,
				isScoringEligible: missionAttempts.isScoringEligible,
				xpAwarded: missionAttempts.xpAwarded,
				submittedAt: missionAttempts.submittedAt,
				startedAt: missionAttempts.startedAt,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(questMissions.skillNodeId, targetSkill.id),
				),
			)
			.orderBy(desc(missionAttempts.startedAt))
			.limit(20),
	]);

	return {
		skill: {
			skillNodeId: targetSkill.id,
			name: targetSkill.name,
			slug: targetSkill.slug,
		},
		ledgerEvidence: ledgerRows.map((r) => ({
			id: r.id,
			eventType: r.eventType,
			normalizedScore: parseNumeric(r.normalizedScore),
			pointsDelta: parseNumeric(r.pointsDelta),
			missionAttemptId: r.missionAttemptId,
			packId: r.packId,
			evidence: r.evidence,
			createdAt: r.createdAt.toISOString(),
		})),
		missionAttempts: recentAttempts.map((a) => ({
			...a,
			score: a.score !== null ? Number(a.score) : null,
			startedAt: a.startedAt.toISOString(),
			submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: countRows[0]?.total ?? 0,
		},
	};
}

/**
 * Screen 3 — Chapter Detail with Concepts, Missions, Checkpoint Status, and Lock Info.
 */
export async function getChapterDetail(
	enrollment: Enrollment,
	chapterId: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const [trackNodes, configs, approvedMissions, attempts, reviewQueue] =
		await Promise.all([
			db
				.select()
				.from(skillNodes)
				.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
				.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
			loadCareerQuestConfigBundle(enrollment.careerTrackId),
			db
				.select()
				.from(questMissions)
				.where(
					and(
						eq(questMissions.careerTrackId, enrollment.careerTrackId),
						eq(questMissions.chapterNodeId, chapterId),
						eq(questMissions.reviewStatus, "approved"),
					),
				)
				.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
			db
				.select()
				.from(missionAttempts)
				.where(eq(missionAttempts.enrollmentId, enrollment.id)),
			getTargetedReviewQueue(
				enrollment,
				{ page: 1, limit: 20, status: "all" },
				asOfDate,
			),
		]);

	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const chapter = nodeById.get(chapterId);
	if (chapter?.nodeType !== "topic") {
		throw new AppError(
			404,
			"CHAPTER_NODE_NOT_FOUND",
			"Chapter was not found in this Career Track.",
		);
	}

	const parentSkill = chapter.parentId ? nodeById.get(chapter.parentId) : null;
	const siblingChapters = trackNodes
		.filter((n) => n.nodeType === "topic" && n.parentId === chapter.parentId)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
	const chapterIndex = siblingChapters.findIndex((c) => c.id === chapter.id);
	const prereqChapter =
		chapterIndex > 0 ? siblingChapters[chapterIndex - 1] : null;
	const nextChapter =
		chapterIndex >= 0 && chapterIndex + 1 < siblingChapters.length
			? siblingChapters[chapterIndex + 1]
			: null;

	const concepts = trackNodes
		.filter((n) => n.nodeType === "concept" && n.parentId === chapter.id)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

	const attemptsByMission = buildAttemptsByMissionMap(attempts);
	const allChapterReviews = reviewQueue.items.filter(
		(r) =>
			r.chapterNodeId === chapter.id ||
			concepts.some((c) => c.id === r.conceptNodeId),
	);

	const standardMissionsRaw = approvedMissions.filter(
		(m) => m.missionType === "standard",
	);
	const checkpointMissionRaw =
		approvedMissions.find((m) => m.missionType === "chapter_checkpoint") ??
		null;

	const missions: MissionCatalogItem[] = [];
	for (const m of standardMissionsRaw) {
		const lock = await evaluateMissionLockState({
			enrollment,
			mission: m,
			trackNodes,
			enrollmentAttempts: attempts,
			chapterMissions: approvedMissions,
		});
		missions.push(
			buildCatalogItem({
				mission: m,
				attemptsForMission: attemptsByMission.get(m.id) ?? [],
				nodeById,
				isLocked: lock.isLocked,
				lockedReason: lock.reason,
			}),
		);
	}

	let checkpointDetail: {
		available: boolean;
		mission: MissionCatalogItem | null;
		passThreshold: number;
		maxAttemptsPerWeek: number;
		attemptsUsedThisWeek: number;
		attemptsRemainingThisWeek: number;
		passed: boolean;
		lockedReason: string | null;
	} = {
		available: false,
		mission: null,
		passThreshold: configs.careerQuestRules.payload.checkpointPassThreshold,
		maxAttemptsPerWeek: configs.aiLimits.payload.checkpointMaxAttemptsPerWeek,
		attemptsUsedThisWeek: 0,
		attemptsRemainingThisWeek:
			configs.aiLimits.payload.checkpointMaxAttemptsPerWeek,
		passed: enrollment.skillMap?.[chapter.id]?.checkpointPassed === true,
		lockedReason: null,
	};

	if (checkpointMissionRaw) {
		const lock = await evaluateMissionLockState({
			enrollment,
			mission: checkpointMissionRaw,
			trackNodes,
			enrollmentAttempts: attempts,
			chapterMissions: approvedMissions,
		});
		const cpItem = buildCatalogItem({
			mission: checkpointMissionRaw,
			attemptsForMission: attemptsByMission.get(checkpointMissionRaw.id) ?? [],
			nodeById,
			isLocked: lock.isLocked,
			lockedReason: lock.reason,
		});
		const weekStartUtc = startOfDhakaDateUtc(getMondayOfDhakaWeek(asOfDate));
		const cpAttemptsThisWeek = (
			attemptsByMission.get(checkpointMissionRaw.id) ?? []
		).filter((a) => a.startedAt.getTime() >= weekStartUtc.getTime()).length;
		const maxPerWeek = configs.aiLimits.payload.checkpointMaxAttemptsPerWeek;

		checkpointDetail = {
			available: !lock.isLocked,
			mission: cpItem,
			passThreshold: checkpointMissionRaw.passThreshold,
			maxAttemptsPerWeek: maxPerWeek,
			attemptsUsedThisWeek: cpAttemptsThisWeek,
			attemptsRemainingThisWeek: Math.max(0, maxPerWeek - cpAttemptsThisWeek),
			passed: cpItem.status === "passed" || checkpointDetail.passed,
			lockedReason: lock.reason,
		};
	}

	const reviewByConceptId = new Map(
		allChapterReviews
			.filter((r) => r.conceptNodeId)
			.map((r) => [r.conceptNodeId as string, r]),
	);

	return {
		accessState: buildCareerQuestAccessState(enrollment, asOfDate),
		chapter: {
			chapterNodeId: chapter.id,
			name: chapter.name,
			slug: chapter.slug,
			description: chapter.description,
			sortOrder: chapterIndex + 1,
			isCheckpointRequired: chapter.isCheckpointRequired,
			checkpointPassed: checkpointDetail.passed,
			skillNodeId: parentSkill?.id ?? null,
			skillName: parentSkill?.name ?? null,
			skillSlug: parentSkill?.slug ?? null,
			prerequisiteChapterId: prereqChapter?.id ?? null,
			prerequisiteChapterName: prereqChapter?.name ?? null,
			nextChapterId: nextChapter?.id ?? null,
			nextChapterName: nextChapter?.name ?? null,
		},
		concepts: concepts.map((c) => {
			const missionForConcept =
				missions.find((m) => m.conceptNodeId === c.id) ?? null;
			const reviewItem = reviewByConceptId.get(c.id) ?? null;
			return {
				conceptNodeId: c.id,
				name: c.name,
				slug: c.slug,
				description: c.description,
				missionId: missionForConcept?.id ?? null,
				missionStatus: missionForConcept?.status ?? "available",
				dueReview: reviewItem
					? {
							reviewItemId: reviewItem.id,
							status: reviewItem.status,
							scheduledFor: reviewItem.scheduledFor,
							reason: reviewItem.reason,
						}
					: null,
			};
		}),
		missions,
		checkpoint: checkpointDetail,
		dueReviews: allChapterReviews.filter((r) => r.status === "due"),
	};
}

/**
 * Screen 7 — Enriched Dynamic Skill Map reusing `scoringService.getEnrollmentProgress`.
 * Accessible read-only to Free learners (Initial Skill Map preview per Doc §5.1) and Paid/Expired learners.
 */
export async function getEnrichedSkillMap(
	enrollment: Enrollment,
	query: SkillMapQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);

	const [
		progress,
		configs,
		trackNodes,
		approvedMissions,
		attempts,
		reviewItems,
		diagnosticRows,
		ledgerRows,
	] = await Promise.all([
		getEnrollmentProgress(enrollment, asOfDate),
		loadCareerQuestConfigBundle(enrollment.careerTrackId),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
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
						"review",
					]),
				),
			)
			.orderBy(asc(questMissions.sortOrder), asc(questMissions.title)),
		db
			.select()
			.from(missionAttempts)
			.where(eq(missionAttempts.enrollmentId, enrollment.id)),
		db
			.select()
			.from(targetedReviewItems)
			.where(eq(targetedReviewItems.enrollmentId, enrollment.id)),
		db
			.select()
			.from(diagnosticReports)
			.where(eq(diagnosticReports.enrollmentId, enrollment.id))
			.limit(1),
		db
			.select()
			.from(scoreLedger)
			.where(eq(scoreLedger.enrollmentId, enrollment.id)),
	]);

	const diagnosticReport = diagnosticRows[0] ?? null;
	const nodeById = new Map(trackNodes.map((n) => [n.id, n]));
	const attemptsByMission = buildAttemptsByMissionMap(attempts);
	const passedChapterIds = computePassedChapterIds(
		enrollment,
		approvedMissions,
		attempts,
	);
	const completedMissionIds = new Set(
		attempts
			.filter((a) => a.status === "submitted" || a.status === "evaluated")
			.map((a) => a.missionId),
	);
	const chapterStdByChapter = new Map<string, QuestMission[]>();
	for (const m of approvedMissions) {
		if (m.missionType === "standard" && m.chapterNodeId) {
			const bucket = chapterStdByChapter.get(m.chapterNodeId) ?? [];
			bucket.push(m);
			chapterStdByChapter.set(m.chapterNodeId, bucket);
		}
	}

	const assessedConceptIds = new Set<string>();
	for (const m of approvedMissions) {
		if (m.conceptNodeId && completedMissionIds.has(m.id)) {
			assessedConceptIds.add(m.conceptNodeId);
		}
	}

	const skillFreshnessBySkillId = new Map<string, SkillFreshnessStatus>();
	for (const skill of progress.skillMap.skills) {
		const fStatus: SkillFreshnessStatus = skill.decaySuspended
			? "suspended"
			: skill.freshnessFactor >= 0.99
				? "fresh"
				: skill.freshnessFactor >= 0.9
					? "cooling"
					: "decayed";
		skillFreshnessBySkillId.set(skill.skillNodeId, fStatus);
	}

	const topicMetricsById = computeTopicProgressMetrics({
		trackNodes,
		approvedMissions,
		attempts,
		reviewItems,
		diagnosticReport,
		scoreLedgerEntries: ledgerRows,
		skillFreshnessBySkillId,
		masteryBestOfLast: configs.scoringWeights.payload.masteryBestOfLast,
		todayDhaka,
	});

	const dueReviewPriorityByTopicId = new Map<string, number>();
	for (const item of reviewItems) {
		const effStatus = resolveEffectiveReviewItemStatus(
			item.status,
			item.scheduledFor,
			todayDhaka,
		);
		if (effStatus !== "due") continue;
		const resolvedTopicId =
			item.chapterNodeId ??
			(item.conceptNodeId
				? (nodeById.get(item.conceptNodeId)?.parentId ?? null)
				: null);
		if (!resolvedTopicId) continue;
		const prevPrio = dueReviewPriorityByTopicId.get(resolvedTopicId) ?? 0;
		if (item.priority > prevPrio) {
			dueReviewPriorityByTopicId.set(resolvedTopicId, item.priority);
		}
	}

	const diagnosticPrioritySkillIds = new Set(
		(diagnosticReport?.priorities ?? []).map((p) => p.skillNodeId),
	);

	// Compute all enriched skills BEFORE status/search filtering so summary & recommendedNext
	// reflect the complete Career Track accurately.
	const allEnrichedSkills: SkillMapNodeEnrichedView[] =
		progress.skillMap.skills.map((skill) => {
			const skillMissions = approvedMissions.filter(
				(m) => m.skillNodeId === skill.skillNodeId,
			);
			const stdMissions = skillMissions.filter(
				(m) => m.missionType === "standard",
			);
			const completedStdCount = stdMissions.filter((m) =>
				completedMissionIds.has(m.id),
			).length;

			const skillReviews = reviewItems
				.map((r) => ({
					...r,
					effectiveStatus: resolveEffectiveReviewItemStatus(
						r.status,
						r.scheduledFor,
						todayDhaka,
					),
				}))
				.filter(
					(r) =>
						r.skillNodeId === skill.skillNodeId &&
						r.effectiveStatus !== "completed",
				);
			const dueReviewsCount = skillReviews.filter(
				(r) => r.effectiveStatus === "due",
			).length;

			const weakConcepts = skillReviews.map((r) => ({
				conceptNodeId: r.conceptNodeId,
				name:
					(r.conceptNodeId ? nodeById.get(r.conceptNodeId)?.name : null) ??
					skill.name,
				reason: r.reason,
				reviewItemId: r.id,
				dueDate: r.scheduledFor,
			}));

			const unassessedConcepts = skill.topics.flatMap((topic) =>
				topic.concepts
					.filter((c) => !assessedConceptIds.has(c.conceptNodeId))
					.slice(0, 6)
					.map((c) => ({
						conceptNodeId: c.conceptNodeId,
						name: c.name,
						chapterNodeId: topic.topicNodeId,
						chapterName: topic.name,
					})),
			);

			const nextMissionRaw =
				stdMissions.find((m) => !completedMissionIds.has(m.id)) ??
				skillMissions[0] ??
				null;
			const recommendedMission = nextMissionRaw
				? (() => {
						const lock = checkMissionLockFast({
							mission: nextMissionRaw,
							nodeById,
							passedChapterIds,
							chapterStdMissionsByChapter: chapterStdByChapter,
							completedMissionIds,
							enrollment,
						});
						return buildCatalogItem({
							mission: nextMissionRaw,
							attemptsForMission:
								attemptsByMission.get(nextMissionRaw.id) ?? [],
							nodeById,
							isLocked: lock.isLocked,
							lockedReason: lock.reason,
						});
					})()
				: null;

			const freshnessStatus: SkillMapNodeEnrichedView["freshnessStatus"] =
				skillFreshnessBySkillId.get(skill.skillNodeId) ?? "fresh";

			const chapters = skill.topics.map((topic) => {
				const chMissions = stdMissions.filter(
					(m) => m.chapterNodeId === topic.topicNodeId,
				);
				const metric = topicMetricsById.get(topic.topicNodeId);
				return {
					chapterNodeId: topic.topicNodeId,
					name: topic.name,
					slug: topic.slug,
					isCheckpointRequired: topic.isCheckpointRequired,
					checkpointPassed:
						topic.checkpointPassed || passedChapterIds.has(topic.topicNodeId),
					conceptCount: topic.concepts.length,
					completedMissions: chMissions.filter((m) =>
						completedMissionIds.has(m.id),
					).length,
					totalMissions: chMissions.length,
					status: metric?.status ?? "not_assessed",
					masteryPercent: metric?.masteryPercent ?? null,
					lastPracticedAt: metric?.lastPracticedAt ?? null,
					actionType: metric?.actionType ?? "explore",
					missionId: metric?.missionId ?? null,
					reviewItemId: metric?.reviewItemId ?? null,
					estimatedMinutes: metric?.estimatedMinutes ?? 15,
					dueReviewsCount: metric?.dueReviewsCount ?? 0,
					weakConceptNames: metric?.weakConceptNames ?? [],
					requiresGeneration: metric?.requiresGeneration ?? true,
				};
			});

			return {
				skillNodeId: skill.skillNodeId,
				name: skill.name,
				slug: skill.slug,
				weight: skill.weight,
				isMustHave: skill.isMustHave,
				status: skill.status,
				masteryScore: skill.masteryScore,
				masteryPercent:
					skill.status === "not_assessed"
						? null
						: Math.round(skill.masteryScore),
				baseMastery: skill.baseMastery,
				bestScore: skill.bestScore,
				freshnessFactor: skill.freshnessFactor,
				freshnessStatus,
				effectiveFreshnessStatus:
					skill.status === "not_assessed" ? null : freshnessStatus,
				decayDays: skill.decayDays,
				lastPracticedAt: skill.lastPracticedAt,
				assessmentsCount: skill.assessmentsCount,
				checkpointPassed: skill.checkpointPassed,
				requiredCheckpointTopicsCount: skill.requiredCheckpointTopicsCount,
				passedCheckpointTopicsCount: skill.passedCheckpointTopicsCount,
				completedMissions: completedStdCount,
				totalMissions: stdMissions.length,
				weakConcepts,
				unassessedConcepts: unassessedConcepts.slice(0, 10),
				recommendedMission,
				dueReviewsCount,
				chapters,
			};
		});

	const summary = computeSkillProgressSummary(allEnrichedSkills);
	const recommendedNext = selectRecommendedNextAction({
		skills: allEnrichedSkills,
		diagnosticPrioritySkillIds,
		dueReviewPriorityByTopicId,
	});

	const searchLower = query.search?.toLowerCase();
	const enrichedSkills = allEnrichedSkills.filter((skill) => {
		if (query.status !== "all" && skill.status !== query.status) {
			return false;
		}
		if (searchLower) {
			const hay = [
				skill.name,
				...skill.chapters.map((c) => c.name),
				...skill.weakConcepts.map((w) => w.name),
			]
				.join(" ")
				.toLowerCase();
			if (!hay.includes(searchLower)) {
				return false;
			}
		}
		return true;
	});

	return {
		accessState: buildCareerQuestAccessState(enrollment, asOfDate),
		careerTrack: progress.careerTrack,
		overview: progress.overview,
		summary,
		recommendedNext,
		skills: enrichedSkills,
		strengths: progress.skillMap.strengths,
		weaknesses: progress.skillMap.weaknesses,
		mustHaveFlags: progress.skillMap.mustHaveFlags,
	};
}

/**
 * Screen 8 — Career Road, XP Ledger, Streak & Permanent Achievements.
 */
export async function getCareerRoadAndAchievements(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const todayDhaka = getDhakaDateString(asOfDate);

	const [configs, progress, dailyXpEarned, recentXp, recentDays] =
		await Promise.all([
			loadCareerQuestConfigBundle(enrollment.careerTrackId),
			getEnrollmentProgress(enrollment, asOfDate),
			getDailyXpEarned(enrollment.id, todayDhaka, db),
			listRecentXpEvents(enrollment.id, 25, db),
			db
				.select()
				.from(sprintDays)
				.where(eq(sprintDays.enrollmentId, enrollment.id))
				.orderBy(desc(sprintDays.calendarDate))
				.limit(14),
		]);

	const careerRoad = computeCareerRoadSummary({
		xpTotal: enrollment.xpTotal,
		dailyXpEarned,
		configs,
	});

	const dayByDate = new Map(recentDays.map((d) => [d.calendarDate, d]));
	const sevenDayActivity = Array.from({ length: 7 }, (_, idx) => {
		const date = addDaysToDateKey(todayDhaka, -(6 - idx));
		const day = dayByDate.get(date);
		return {
			calendarDate: date,
			isActiveDay: day?.isActiveDay ?? false,
			dayType: day?.dayType ?? "planned",
			focusedMinutes: day?.focusedMinutes ?? 0,
		};
	});

	return {
		accessState: buildCareerQuestAccessState(enrollment, asOfDate),
		careerTrack: progress.careerTrack,
		careerRoad,
		xpPolicy: {
			dailyXpCap: configs.xpCaps.payload.dailyXpCap,
			maxXpPerMissionRepeat: configs.xpCaps.payload.maxXpPerMissionRepeat,
			maxScoredRepeatsPerMissionPerDay:
				configs.xpCaps.payload.maxScoredRepeatsPerMissionPerDay,
			dailyQuestXp: configs.xpCaps.payload.dailyQuestXp,
			chapterCheckpointXp: configs.xpCaps.payload.chapterCheckpointXp,
			separationNote:
				"XP and Career Road milestones recognize practice effort and never directly increase Readiness Score or bypass assessment gates.",
		},
		recentXpEvents: recentXp.map((ev) => ({
			id: ev.id,
			missionId: ev.missionId,
			attemptId: ev.attemptId,
			calendarDate: ev.calendarDate,
			source: ev.source,
			title: ev.title,
			baseXp: ev.baseXp,
			awardedXp: ev.awardedXp,
			capApplied: ev.capApplied,
			capReason: ev.capReason,
			createdAt: ev.createdAt.toISOString(),
		})),
		streak: {
			currentStreak: enrollment.currentStreak,
			longestStreak: enrollment.longestStreak,
			activeToday: dayByDate.get(todayDhaka)?.isActiveDay ?? false,
			sevenDayActivity,
		},
		achievements: progress.achievements,
	};
}

export const careerQuestCatalogService = {
	getCareerQuestOverview,
	listCareerQuestMissions,
	getSkillDetail,
	getSkillAssessmentHistory,
	getChapterDetail,
	getEnrichedSkillMap,
	getCareerRoadAndAchievements,
};
