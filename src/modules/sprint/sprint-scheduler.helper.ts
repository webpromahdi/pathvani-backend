import crypto from "node:crypto";
import type { SkillNode } from "../../db/schema/career-track.js";
import type { MockInterview } from "../../db/schema/interview.js";
import type { QuestMission } from "../../db/schema/quest-mission.js";
import {
	type PlannedTaskJson,
	type PlannedTasksJson,
	plannedTasksJsonSchema,
	type SprintDay,
	type SprintWhyThisSprintJson,
} from "../../db/schema/sprint.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
} from "../../utils/dhaka-date.js";
import type { SprintPlanRecommendationsOutput } from "../ai-gateway/ai-gateway.validation.js";
import type {
	DhakaWeekBounds,
	IsoWeekdayNumber,
	PreparationGoal,
	SprintPace,
} from "./sprint.types.js";

export interface SchedulerAssessedSkill {
	skillNodeId: string;
	name: string;
	slug: string;
	status: string;
	isMustHave: boolean;
	masteryScore: number;
	freshnessFactor: number;
	priorityScore: number;
	prerequisiteSkillIds?: string[];
	actionHint?: string;
}

export interface SchedulerUnassessedSkill {
	skillNodeId: string;
	name: string;
	slug: string;
	isMustHave: boolean;
}

export interface SchedulerMissingCheckpoint {
	topicNodeId: string;
	name: string;
	parentSkillNodeId: string | null;
	parentSkillName: string | null;
	priorityScore: number;
}

export interface SchedulerReviewTarget {
	nodeId: string | null;
	skillName?: string | null;
	title: string;
	source: string;
	priority: number;
}

export interface ScheduledSprintDayDraft {
	calendarDate: string;
	dayType: "planned" | "rest";
	plannedBudgetMinutes: number;
	daySummary: string | null;
	plannedTasks: PlannedTasksJson;
}

export interface DeterministicScheduleInput {
	careerTrack: {
		id: string;
		name: string;
		slug: string;
	};
	packVersion: string | null;
	weekBounds: DhakaWeekBounds;
	todayDhaka: string;
	passExpiryDate: string | null;
	batchId: string | null;
	userId: string;
	preferences: {
		preferredStudyDays: readonly IsoWeekdayNumber[];
		dailyMinutes: number;
		dailyMinuteOverrides: Readonly<Record<string, number>>;
		preferredPace: SprintPace;
		preparationGoal: PreparationGoal;
		upcomingInterviewDate: string | null;
	};
	assessedWeakSkills: readonly SchedulerAssessedSkill[];
	unassessedSkills: readonly SchedulerUnassessedSkill[];
	missingCheckpoints: readonly SchedulerMissingCheckpoint[];
	reviewTargets: readonly SchedulerReviewTarget[];
	approvedMissions: readonly QuestMission[];
	rootSkillByNodeId: ReadonlyMap<string, SkillNode>;
	passedMissionIds: ReadonlySet<string>;
	scheduledInterviewsInWeek: readonly MockInterview[];
	activePausedDates: ReadonlySet<string>;
	lockedDates: ReadonlySet<string>;
	peerPracticeEnabled: boolean;
	professionalMockInterviewUnlocked: boolean;
	preMentorThreshold: number;
	aiRecommendations?: SprintPlanRecommendationsOutput | null;
	carryoverFocusSkillIds?: ReadonlySet<string>;
}

export interface DeterministicScheduleOutput {
	days: ScheduledSprintDayDraft[];
	whyThisSprint: SprintWhyThisSprintJson;
	nextAvailablePreparationDate: string | null;
	approvedMissionsMatchedCount: number;
	scheduledInterviewsIncorporatedCount: number;
}

const DEFERRED_AVAILABILITY_NOTES: Readonly<
	Record<PlannedTaskJson["taskType"], string>
> = {
	quest_mission: "Career Quest missions launch in the next milestone.",
	independent_challenge: "Independent challenges launch in the next milestone.",
	daily_quest: "Daily Quests launch in the next milestone.",
	targeted_review: "Targeted Review sessions launch in the next milestone.",
	chapter_checkpoint: "Chapter Checkpoints launch in the next milestone.",
	peer_interview: "Peer Mock Interviews launch in the next milestone.",
	peer_interviewer: "Peer Interviewer sessions launch in the next milestone.",
	mentor_interview:
		"Professional Mock Interviews launch in the next milestone.",
	diagnostic_review: "Available now in your Diagnostic Skill Map.",
};

function buildDestinationRef(
	taskType: PlannedTaskJson["taskType"],
	referenceId?: string,
): string {
	switch (taskType) {
		case "diagnostic_review":
			return "/learner/diagnose/report?tab=skill-map";
		case "quest_mission":
		case "independent_challenge":
			return referenceId
				? `/learner/career-quest/missions/${referenceId}`
				: "/learner/career-quest";
		case "chapter_checkpoint":
			return referenceId
				? `/learner/career-quest/checkpoints/${referenceId}`
				: "/learner/career-quest";
		case "daily_quest":
			return referenceId
				? `/learner/career-quest/daily/${referenceId}`
				: "/learner/career-quest";
		case "targeted_review":
			return "/learner/career-quest/review";
		case "peer_interview":
		case "peer_interviewer":
			return referenceId
				? `/learner/interviews/peer/${referenceId}`
				: "/learner/interviews/peer";
		case "mentor_interview":
			return referenceId
				? `/learner/interviews/professional/${referenceId}`
				: "/learner/interviews/professional";
	}
}

function resolveDayBudget(
	isoDow: number,
	dailyMinutes: number,
	dailyMinuteOverrides: Readonly<Record<string, number>>,
): number {
	return dailyMinuteOverrides[String(isoDow)] ?? dailyMinutes;
}

function orderSkillsWithPrerequisites(
	skills: readonly SchedulerAssessedSkill[],
	aiFocusMap: ReadonlyMap<string, { priorityRank: number; focusHint: string }>,
	carryoverFocusSkillIds?: ReadonlySet<string>,
): SchedulerAssessedSkill[] {
	const weighted = skills
		.map((skill) => {
			const aiEntry = aiFocusMap.get(skill.skillNodeId);
			const aiBoost = aiEntry ? Math.max(0, 35 - aiEntry.priorityRank * 4) : 0;
			const carryoverBoost = carryoverFocusSkillIds?.has(skill.skillNodeId)
				? 20
				: 0;
			return {
				...skill,
				priorityScore: skill.priorityScore + aiBoost + carryoverBoost,
				actionHint: aiEntry?.focusHint ?? skill.actionHint,
			};
		})
		.sort(
			(a, b) =>
				b.priorityScore - a.priorityScore ||
				a.masteryScore - b.masteryScore ||
				a.name.localeCompare(b.name),
		);

	// Lightweight topological ordering respecting prerequisites within the list
	const byId = new Map(weighted.map((s) => [s.skillNodeId, s]));
	const visited = new Set<string>();
	const ordered: SchedulerAssessedSkill[] = [];

	const visit = (skill: SchedulerAssessedSkill, stack: Set<string>) => {
		if (visited.has(skill.skillNodeId) || stack.has(skill.skillNodeId)) {
			return;
		}
		stack.add(skill.skillNodeId);
		for (const prereqId of skill.prerequisiteSkillIds ?? []) {
			const prereq = byId.get(prereqId);
			if (prereq && !visited.has(prereq.skillNodeId)) {
				visit(prereq, stack);
			}
		}
		stack.delete(skill.skillNodeId);
		visited.add(skill.skillNodeId);
		ordered.push(skill);
	};

	for (const skill of weighted) {
		visit(skill, new Set());
	}

	return ordered;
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

	return (
		candidates.find((m) => matchesTarget(m) && !passedMissionIds.has(m.id)) ??
		candidates.find((m) => matchesTarget(m)) ??
		candidates.find((m) => !passedMissionIds.has(m.id)) ??
		candidates[0] ??
		null
	);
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
	return (
		dailyMissions.find(
			(m) => m.batchId === batchId && m.questDate === calendarDate,
		) ??
		dailyMissions.find((m) => m.questDate === calendarDate) ??
		(batchId ? dailyMissions.find((m) => m.batchId === batchId) : undefined) ??
		dailyMissions[0] ??
		null
	);
}

function sumTaskMinutes(tasks: readonly PlannedTaskJson[]): number {
	return tasks.reduce((sum, task) => sum + (task.estimatedMinutes ?? 15), 0);
}

function buildCoreMissionMinutes(
	pace: SprintPace,
	remainingBudget: number,
): number {
	const preferred = pace === "intensive" ? 30 : pace === "relaxed" ? 15 : 25;
	if (remainingBudget <= preferred) {
		return Math.max(5, remainingBudget);
	}
	return preferred;
}

function computeNextAvailablePreparationDate(params: {
	weekEndDate: string;
	todayDhaka: string;
	passExpiryDate: string | null;
	preferredStudyDays: readonly IsoWeekdayNumber[];
	activePausedDates: ReadonlySet<string>;
	plannedDatesThisWeek: readonly string[];
}): string | null {
	if (params.plannedDatesThisWeek.length > 0) {
		return params.plannedDatesThisWeek[0] ?? null;
	}
	if (params.preferredStudyDays.length === 0) {
		return null;
	}
	const studySet = new Set<number>(params.preferredStudyDays);
	const searchStart = addDaysToDateKey(params.weekEndDate, 1);
	for (let offset = 0; offset < 28; offset += 1) {
		const candidate = addDaysToDateKey(searchStart, offset);
		if (candidate < params.todayDhaka) {
			continue;
		}
		if (params.passExpiryDate && candidate > params.passExpiryDate) {
			return null;
		}
		if (
			studySet.has(getIsoWeekdayOfDateKey(candidate)) &&
			!params.activePausedDates.has(candidate)
		) {
			return candidate;
		}
	}
	return null;
}

export function buildDeterministicWhyThisSprint(params: {
	careerTrackName: string;
	packVersion: string | null;
	assessedWeakSkills: readonly SchedulerAssessedSkill[];
	unassessedSkills: readonly SchedulerUnassessedSkill[];
	missingCheckpoints: readonly SchedulerMissingCheckpoint[];
	preparationGoal: PreparationGoal;
	preferredPace: SprintPace;
	upcomingInterviewDate: string | null;
	totalWeeklyMinutes: number;
	aiWhy?: SprintWhyThisSprintJson | null;
}): SprintWhyThisSprintJson {
	const {
		careerTrackName,
		packVersion,
		assessedWeakSkills,
		unassessedSkills,
		missingCheckpoints,
		preparationGoal,
		preferredPace,
		upcomingInterviewDate,
		totalWeeklyMinutes,
		aiWhy,
	} = params;

	// Guard AI rationale against mislabeling unassessed skills as weaknesses
	if (aiWhy && aiWhy.summary.trim().length > 0 && aiWhy.reasons.length > 0) {
		const combinedText =
			`${aiWhy.summary} ${aiWhy.reasons.join(" ")}`.toLowerCase();
		const mislabeledUnassessed = unassessedSkills.some((u) => {
			const lowerName = u.name.toLowerCase();
			return (
				combinedText.includes(lowerName) &&
				(combinedText.includes("weak") || combinedText.includes("gap"))
			);
		});
		if (!mislabeledUnassessed) {
			return {
				summary: aiWhy.summary.trim(),
				reasons: aiWhy.reasons.slice(0, 6),
				evidenceSources:
					aiWhy.evidenceSources.length > 0
						? aiWhy.evidenceSources.slice(0, 6)
						: [
								packVersion
									? `Role Knowledge Pack v${packVersion}`
									: careerTrackName,
							],
			};
		}
	}

	const topAssessedNames = assessedWeakSkills.slice(0, 2).map((s) => s.name);
	const reasons: string[] = [];
	const evidenceSources: string[] = [];

	if (packVersion) {
		evidenceSources.push(`Role Knowledge Pack v${packVersion}`);
	}

	if (topAssessedNames.length > 0) {
		evidenceSources.push("Persisted Diagnostic Report");
		reasons.push(
			`Focuses first on ${topAssessedNames.join(" and ")} based on your assessed diagnostic performance.`,
		);
	} else {
		evidenceSources.push("Career Track Baseline Curriculum");
		reasons.push(
			`Provides neutral baseline exploration across ${careerTrackName} areas without assuming unassessed areas are weaknesses.`,
		);
	}

	if (missingCheckpoints.length > 0 && missingCheckpoints[0]) {
		reasons.push(
			`Keeps mandatory Chapter Checkpoint progress on schedule (${missingCheckpoints[0].name}).`,
		);
	}

	if (upcomingInterviewDate) {
		reasons.push(
			`Prioritizes interview-ready reasoning ahead of ${upcomingInterviewDate}.`,
		);
	} else {
		const goalLabelMap: Record<PreparationGoal, string> = {
			balanced: "balanced preparation",
			fundamentals: "technical fundamentals",
			problem_solving: "problem-solving depth",
			interview_performance: "interview performance",
			upcoming_interview: "upcoming interview readiness",
		};
		reasons.push(
			`Balanced for ${goalLabelMap[preparationGoal]} at a ${preferredPace} pace within your ${totalWeeklyMinutes}-minute weekly budget.`,
		);
	}

	const summary =
		topAssessedNames.length > 0
			? `Prioritizes ${topAssessedNames.join(" and ")} within your ${totalWeeklyMinutes}-minute weekly schedule.`
			: `Builds a structured ${careerTrackName} baseline within your ${totalWeeklyMinutes}-minute weekly schedule.`;

	return {
		summary,
		reasons,
		evidenceSources,
	};
}

/**
 * Pure deterministic time-budgeted weekly Sprint scheduler.
 * Guarantees:
 * - Strict adherence to per-day minute caps (`dailyMinuteOverrides[dow] ?? dailyMinutes`)
 * - Zero unassessed-as-weakness hallucination
 * - Midweek & 0-remaining-day safety (past days `< todayDhaka` are never marked missed)
 * - Honest `availableInCurrentPhase` and `destinationRef` metadata for deferred modules
 */
export function buildDeterministicWeeklySchedule(
	input: DeterministicScheduleInput,
): DeterministicScheduleOutput {
	const {
		careerTrack,
		packVersion,
		weekBounds,
		todayDhaka,
		passExpiryDate,
		batchId,
		userId,
		preferences,
		assessedWeakSkills,
		unassessedSkills,
		missingCheckpoints,
		reviewTargets,
		approvedMissions,
		rootSkillByNodeId,
		passedMissionIds,
		scheduledInterviewsInWeek,
		activePausedDates,
		lockedDates,
		peerPracticeEnabled,
		professionalMockInterviewUnlocked,
		preMentorThreshold,
		aiRecommendations,
		carryoverFocusSkillIds,
	} = input;

	const studyWeekdaySet = new Set<number>(preferences.preferredStudyDays);
	const aiFocusMap = new Map<
		string,
		{
			priorityRank: number;
			focusHint: string;
			recommendedActivityType:
				| "quest_mission"
				| "independent_challenge"
				| "targeted_review"
				| "chapter_checkpoint";
		}
	>();
	for (const rec of aiRecommendations?.recommendedFocusOrder ?? []) {
		aiFocusMap.set(rec.skillNodeId, {
			priorityRank: rec.priorityRank,
			focusHint: rec.focusHint,
			recommendedActivityType: rec.recommendedActivityType,
		});
	}

	const orderedSkills = orderSkillsWithPrerequisites(
		assessedWeakSkills,
		aiFocusMap,
		carryoverFocusSkillIds,
	);

	const tasksByDate = new Map<string, PlannedTaskJson[]>();
	const budgetByDate = new Map<string, number>();
	const plannedDates: string[] = [];

	for (const dateStr of weekBounds.calendarDates) {
		tasksByDate.set(dateStr, []);
		const isoDow = getIsoWeekdayOfDateKey(dateStr);
		const isStudyWeekday = studyWeekdaySet.has(isoDow);
		const isPast = dateStr < todayDhaka;
		const isPostExpiry = Boolean(passExpiryDate && dateStr > passExpiryDate);
		const isPaused = activePausedDates.has(dateStr);
		const isLocked = lockedDates.has(dateStr);

		if (isStudyWeekday && !isPast && !isPostExpiry && !isPaused && !isLocked) {
			plannedDates.push(dateStr);
			budgetByDate.set(
				dateStr,
				resolveDayBudget(
					isoDow,
					preferences.dailyMinutes,
					preferences.dailyMinuteOverrides,
				),
			);
		} else {
			budgetByDate.set(dateStr, 0);
		}
	}

	const usedMissionIds = new Set<string>();
	let approvedMissionsMatchedCount = 0;
	let scheduledInterviewsIncorporatedCount = 0;
	let hasScheduledProInterview = false;
	let scheduledPeerInterviewsCount = 0;

	// 1. Pin already-scheduled Peer & Professional Mock Interviews on their exact Dhaka date
	for (const interview of scheduledInterviewsInWeek) {
		const dateStr = getDhakaDateString(interview.scheduledStartAt);
		const bucket = tasksByDate.get(dateStr);
		if (!bucket) {
			continue;
		}
		scheduledInterviewsIncorporatedCount += 1;
		const isPro = interview.interviewType === "professional";
		const taskType: PlannedTaskJson["taskType"] = isPro
			? "mentor_interview"
			: interview.interviewerUserId === userId &&
					interview.candidateUserId !== userId
				? "peer_interviewer"
				: "peer_interview";

		if (isPro) {
			hasScheduledProInterview = true;
		} else {
			scheduledPeerInterviewsCount += 1;
		}

		bucket.push({
			id: crypto.randomUUID(),
			taskType,
			title: isPro
				? "Attend scheduled 10-minute Professional Mock Interview"
				: taskType === "peer_interviewer"
					? "Conduct scheduled Peer Mock Interview as interviewer"
					: "Attend scheduled Peer Mock Interview",
			referenceId: interview.id,
			completed: false,
			estimatedMinutes: isPro ? 10 : 20,
			status: "booked",
			completedAt: null,
			isMandatoryCheckpoint: false,
			actionHint: "Join your live session on time.",
			destinationRef: buildDestinationRef(taskType, interview.id),
			appointment: {
				interviewId: interview.id,
				interviewType: interview.interviewType,
				scheduledStartAt: interview.scheduledStartAt.toISOString(),
				scheduledEndAt: interview.scheduledEndAt.toISOString(),
			},
			availableInCurrentPhase: false,
			availabilityNote: DEFERRED_AVAILABILITY_NOTES[taskType],
			eligibility: {
				requiredTier: "paid_pass",
				requiresPreMentorThreshold: isPro,
				minPreMentorScore: isPro ? preMentorThreshold : null,
			},
		});
	}

	const totalPlannedDays = plannedDates.length;

	// 2. Place mandatory Chapter Checkpoint on the last available study day (never bypassed!)
	if (totalPlannedDays > 0 && missingCheckpoints.length > 0) {
		const checkpointTarget = missingCheckpoints[0];
		const checkpointDate = plannedDates[totalPlannedDays - 1];
		if (checkpointTarget && checkpointDate) {
			const bucket = tasksByDate.get(checkpointDate) ?? [];
			const dayBudget =
				budgetByDate.get(checkpointDate) ?? preferences.dailyMinutes;
			const remaining = Math.max(0, dayBudget - sumTaskMinutes(bucket));
			if (remaining >= 10 || bucket.length === 0) {
				const matchedCheckpoint = pickMissionForNode({
					missions: approvedMissions,
					missionType: "chapter_checkpoint",
					targetNodeId: checkpointTarget.topicNodeId,
					rootSkillByNodeId,
					passedMissionIds,
					usedMissionIds,
				});
				if (matchedCheckpoint) {
					usedMissionIds.add(matchedCheckpoint.id);
					approvedMissionsMatchedCount += 1;
				}
				const duration = Math.min(Math.max(10, remaining), 15, dayBudget);
				bucket.push({
					id: crypto.randomUUID(),
					taskType: "chapter_checkpoint",
					title: matchedCheckpoint
						? matchedCheckpoint.title
						: `Chapter Checkpoint: ${checkpointTarget.name}`,
					...(matchedCheckpoint ? { referenceId: matchedCheckpoint.id } : {}),
					completed: false,
					skillNodeId:
						checkpointTarget.parentSkillNodeId ?? checkpointTarget.topicNodeId,
					skillName: checkpointTarget.parentSkillName ?? checkpointTarget.name,
					conceptLabel: checkpointTarget.name,
					estimatedMinutes: duration,
					status: "planned",
					completedAt: null,
					isMandatoryCheckpoint: true,
					actionHint:
						"Complete independently without hints to verify chapter mastery.",
					destinationRef: buildDestinationRef(
						"chapter_checkpoint",
						matchedCheckpoint?.id,
					),
					availableInCurrentPhase: false,
					availabilityNote: DEFERRED_AVAILABILITY_NOTES.chapter_checkpoint,
					eligibility: {
						requiredTier: "paid_pass",
						requiresPreMentorThreshold: false,
						minPreMentorScore: null,
					},
				});
				tasksByDate.set(checkpointDate, bucket);
			}
		}
	}

	// 3. Weekly Professional Mock Interview slot if unlocked & budget allows
	if (
		totalPlannedDays > 0 &&
		professionalMockInterviewUnlocked &&
		!hasScheduledProInterview
	) {
		const mentorIndex = Math.max(0, Math.floor((totalPlannedDays - 1) * 0.6));
		const mentorDate = plannedDates[mentorIndex];
		if (mentorDate) {
			const bucket = tasksByDate.get(mentorDate) ?? [];
			const dayBudget =
				budgetByDate.get(mentorDate) ?? preferences.dailyMinutes;
			const remaining = dayBudget - sumTaskMinutes(bucket);
			if (remaining >= 10) {
				bucket.push({
					id: crypto.randomUUID(),
					taskType: "mentor_interview",
					title: `Book & attend weekly Professional Mock Interview (${careerTrack.name})`,
					completed: false,
					skillNodeId: null,
					skillName: careerTrack.name,
					estimatedMinutes: 10,
					status: "planned",
					completedAt: null,
					isMandatoryCheckpoint: false,
					actionHint: "Live 10-minute professional technical evaluation.",
					destinationRef: buildDestinationRef("mentor_interview"),
					availableInCurrentPhase: false,
					availabilityNote: DEFERRED_AVAILABILITY_NOTES.mentor_interview,
					eligibility: {
						requiredTier: "paid_pass",
						requiresPreMentorThreshold: true,
						minPreMentorScore: preMentorThreshold,
					},
				});
				tasksByDate.set(mentorDate, bucket);
			}
		}
	}

	// 4. Peer Mock Interview slot when peer practice is enabled and budget >= 20 min
	if (
		totalPlannedDays >= 2 &&
		peerPracticeEnabled &&
		scheduledPeerInterviewsCount === 0 &&
		(preferences.preparationGoal === "interview_performance" ||
			preferences.preparationGoal === "upcoming_interview" ||
			preferences.preferredPace !== "relaxed")
	) {
		const candidateDate = plannedDates[Math.floor(totalPlannedDays / 2)];
		if (candidateDate) {
			const bucket = tasksByDate.get(candidateDate) ?? [];
			const dayBudget =
				budgetByDate.get(candidateDate) ?? preferences.dailyMinutes;
			const remaining = dayBudget - sumTaskMinutes(bucket);
			if (remaining >= 20) {
				bucket.push({
					id: crypto.randomUUID(),
					taskType: "peer_interview",
					title: `Peer Mock Interview practice (${careerTrack.name})`,
					completed: false,
					skillNodeId: null,
					skillName: careerTrack.name,
					estimatedMinutes: 20,
					status: "planned",
					completedAt: null,
					isMandatoryCheckpoint: false,
					actionHint: "Practice explaining technical trade-offs aloud.",
					destinationRef: buildDestinationRef("peer_interview"),
					availableInCurrentPhase: false,
					availabilityNote: DEFERRED_AVAILABILITY_NOTES.peer_interview,
					eligibility: {
						requiredTier: "paid_pass",
						requiresPreMentorThreshold: false,
						minPreMentorScore: null,
					},
				});
				tasksByDate.set(candidateDate, bucket);
			}
		}
	}

	// 5. Fill each unlocked planned day strictly within its per-day minute budget
	let skillCursor = 0;
	let unassessedCursor = 0;
	let reviewCursor = 0;

	const makeNextPracticeTask = (
		remainingBudget: number,
		dayIndex: number,
	): PlannedTaskJson | null => {
		if (remainingBudget < 10) {
			return null;
		}
		const duration = buildCoreMissionMinutes(
			preferences.preferredPace,
			remainingBudget,
		);

		// Prefer assessed weak skills first; only fall back to neutral unassessed exploration if none exist
		if (orderedSkills.length > 0) {
			const targetSkill = orderedSkills[skillCursor % orderedSkills.length];
			skillCursor += 1;
			if (!targetSkill) {
				return null;
			}
			const aiRec = aiFocusMap.get(targetSkill.skillNodeId);
			const useIndependent =
				aiRec?.recommendedActivityType === "independent_challenge" ||
				(preferences.preferredPace === "intensive" && dayIndex % 2 === 1) ||
				preferences.preparationGoal === "problem_solving";
			const taskType: PlannedTaskJson["taskType"] = useIndependent
				? "independent_challenge"
				: "quest_mission";
			const matchedMission = pickMissionForNode({
				missions: approvedMissions,
				missionType: "standard",
				targetNodeId: targetSkill.skillNodeId,
				rootSkillByNodeId,
				passedMissionIds,
				usedMissionIds,
			});
			if (matchedMission) {
				usedMissionIds.add(matchedMission.id);
				approvedMissionsMatchedCount += 1;
			}
			return {
				id: crypto.randomUUID(),
				taskType,
				title: matchedMission
					? matchedMission.title
					: `${targetSkill.name} — ${useIndependent ? "Independent Challenge" : "Practice Mission"}`,
				...(matchedMission ? { referenceId: matchedMission.id } : {}),
				completed: false,
				skillNodeId: targetSkill.skillNodeId,
				skillName: targetSkill.name,
				conceptLabel: targetSkill.name,
				estimatedMinutes: duration,
				status: "planned",
				completedAt: null,
				isMandatoryCheckpoint: false,
				actionHint:
					targetSkill.actionHint ??
					`Practice core concepts and trade-offs in ${targetSkill.name}.`,
				destinationRef: buildDestinationRef(taskType, matchedMission?.id),
				availableInCurrentPhase: false,
				availabilityNote: DEFERRED_AVAILABILITY_NOTES[taskType],
				eligibility: {
					requiredTier: "paid_pass",
					requiresPreMentorThreshold: false,
					minPreMentorScore: null,
				},
			};
		}

		// Neutral baseline exploration for zero-answer / all-unassessed learners (NEVER called weakness!)
		const unassessedTarget =
			unassessedSkills.length > 0
				? unassessedSkills[unassessedCursor % unassessedSkills.length]
				: undefined;
		unassessedCursor += 1;

		if (dayIndex === 0 && unassessedCursor === 1) {
			return {
				id: crypto.randomUUID(),
				taskType: "diagnostic_review",
				title: `Review Initial Skill Map (${careerTrack.name})`,
				completed: false,
				skillNodeId: unassessedTarget?.skillNodeId ?? null,
				skillName: unassessedTarget?.name ?? careerTrack.name,
				conceptLabel: "Baseline overview",
				estimatedMinutes: Math.min(15, remainingBudget),
				status: "ready",
				completedAt: null,
				isMandatoryCheckpoint: false,
				actionHint:
					"Inspect your Initial Skill Map to confirm your starting focus areas.",
				destinationRef: buildDestinationRef("diagnostic_review"),
				availableInCurrentPhase: true,
				availabilityNote: DEFERRED_AVAILABILITY_NOTES.diagnostic_review,
				eligibility: {
					requiredTier: "free",
					requiresPreMentorThreshold: false,
					minPreMentorScore: null,
				},
			};
		}

		const focusName = unassessedTarget?.name ?? careerTrack.name;
		return {
			id: crypto.randomUUID(),
			taskType: "quest_mission",
			title: `Baseline Exploration: ${focusName}`,
			completed: false,
			skillNodeId: unassessedTarget?.skillNodeId ?? null,
			skillName: focusName,
			conceptLabel: "Baseline exploration",
			estimatedMinutes: duration,
			status: "planned",
			completedAt: null,
			isMandatoryCheckpoint: false,
			actionHint: `Explore foundational ${focusName} concepts to establish a verified baseline.`,
			destinationRef: buildDestinationRef("quest_mission"),
			availableInCurrentPhase: false,
			availabilityNote: DEFERRED_AVAILABILITY_NOTES.quest_mission,
			eligibility: {
				requiredTier: "paid_pass",
				requiresPreMentorThreshold: false,
				minPreMentorScore: null,
			},
		};
	};

	const makeNextReviewTask = (
		remainingBudget: number,
	): PlannedTaskJson | null => {
		if (remainingBudget < 10 || reviewCursor >= reviewTargets.length) {
			return null;
		}
		const target = reviewTargets[reviewCursor];
		reviewCursor += 1;
		if (!target) {
			return null;
		}
		const matchedReview = pickMissionForNode({
			missions: approvedMissions,
			missionType: "review",
			targetNodeId: target.nodeId,
			rootSkillByNodeId,
			passedMissionIds,
			usedMissionIds,
		});
		if (matchedReview) {
			usedMissionIds.add(matchedReview.id);
			approvedMissionsMatchedCount += 1;
		}
		const duration = Math.min(15, remainingBudget);
		return {
			id: crypto.randomUUID(),
			taskType: "targeted_review",
			title: matchedReview ? matchedReview.title : target.title,
			...(matchedReview ? { referenceId: matchedReview.id } : {}),
			completed: false,
			skillNodeId: target.nodeId,
			skillName: target.skillName ?? null,
			conceptLabel: target.source,
			estimatedMinutes: duration,
			status: "planned",
			completedAt: null,
			isMandatoryCheckpoint: false,
			actionHint: "Review key concepts before your next independent attempt.",
			destinationRef: buildDestinationRef("targeted_review", matchedReview?.id),
			availableInCurrentPhase: false,
			availabilityNote: DEFERRED_AVAILABILITY_NOTES.targeted_review,
			eligibility: {
				requiredTier: "paid_pass",
				requiresPreMentorThreshold: false,
				minPreMentorScore: null,
			},
		};
	};

	const maxTasksPerDay =
		preferences.preferredPace === "relaxed"
			? 2
			: preferences.preferredPace === "intensive"
				? 4
				: 3;

	for (let i = 0; i < plannedDates.length; i += 1) {
		const dateStr = plannedDates[i];
		if (!dateStr) {
			continue;
		}
		const bucket = tasksByDate.get(dateStr) ?? [];
		const dayBudget = budgetByDate.get(dateStr) ?? preferences.dailyMinutes;

		// Add compact Daily Quest (5 min) on standard/intensive paces when remaining budget >= 15 min
		const hasDailyQuest = bucket.some((t) => t.taskType === "daily_quest");
		const remainingBeforeDaily = dayBudget - sumTaskMinutes(bucket);
		if (
			!hasDailyQuest &&
			preferences.preferredPace !== "relaxed" &&
			remainingBeforeDaily >= 15 &&
			bucket.length < maxTasksPerDay
		) {
			const matchedDaily = pickDailyQuestMission({
				missions: approvedMissions,
				batchId,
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
					: `Daily Quest (${careerTrack.name})`,
				...(matchedDaily ? { referenceId: matchedDaily.id } : {}),
				completed: false,
				skillNodeId: matchedDaily?.skillNodeId ?? null,
				skillName: careerTrack.name,
				conceptLabel: "Daily warm-up",
				estimatedMinutes: 5,
				status: "planned",
				completedAt: null,
				isMandatoryCheckpoint: false,
				actionHint: "Short 5-minute warm-up to keep concepts fresh.",
				destinationRef: buildDestinationRef("daily_quest", matchedDaily?.id),
				availableInCurrentPhase: false,
				availabilityNote: DEFERRED_AVAILABILITY_NOTES.daily_quest,
				eligibility: {
					requiredTier: "paid_pass",
					requiresPreMentorThreshold: false,
					minPreMentorScore: null,
				},
			});
		}

		// Fill remaining minute budget strictly without exceeding `dayBudget`
		let guard = 0;
		while (bucket.length < maxTasksPerDay && guard < 6) {
			guard += 1;
			const remaining = dayBudget - sumTaskMinutes(bucket);
			if (remaining < 10) {
				break;
			}

			const shouldTryReview =
				reviewCursor < reviewTargets.length &&
				!bucket.some((t) => t.taskType === "targeted_review") &&
				(preferences.preferredPace === "relaxed" ||
					preferences.preparationGoal === "fundamentals" ||
					bucket.some(
						(t) =>
							t.taskType === "quest_mission" ||
							t.taskType === "independent_challenge",
					));

			const nextTask = shouldTryReview
				? makeNextReviewTask(remaining)
				: makeNextPracticeTask(remaining, i);

			if (!nextTask) {
				break;
			}
			if (
				sumTaskMinutes(bucket) + (nextTask.estimatedMinutes ?? 0) >
				dayBudget
			) {
				break;
			}
			bucket.push(nextTask);
		}

		// Guarantee at least 1 task within dayBudget on an empty unlocked planned day
		if (bucket.length === 0 && dayBudget >= 10) {
			const fallbackTask = makeNextPracticeTask(dayBudget, i);
			if (fallbackTask) {
				bucket.push(fallbackTask);
			}
		}

		tasksByDate.set(dateStr, bucket);
	}

	const plannedDateSet = new Set(plannedDates);
	const days: ScheduledSprintDayDraft[] = weekBounds.calendarDates.map(
		(dateStr) => {
			const isPlanned = plannedDateSet.has(dateStr);
			const rawTasks = tasksByDate.get(dateStr) ?? [];
			const validatedTasks = plannedTasksJsonSchema.parse(rawTasks);
			const dayBudget = budgetByDate.get(dateStr) ?? 0;

			const primaryTask = validatedTasks.find(
				(t) => t.taskType !== "daily_quest",
			);
			const daySummary =
				validatedTasks.length > 0
					? (
							primaryTask?.skillName ??
							primaryTask?.title ??
							"Focused practice"
						).slice(0, 160)
					: isPlanned
						? "Scheduled preparation"
						: "Rest day";

			return {
				calendarDate: dateStr,
				dayType: isPlanned || validatedTasks.length > 0 ? "planned" : "rest",
				plannedBudgetMinutes:
					dayBudget > 0 ? dayBudget : sumTaskMinutes(validatedTasks),
				daySummary,
				plannedTasks: validatedTasks,
			};
		},
	);

	const totalWeeklyMinutes = preferences.preferredStudyDays.reduce(
		(sum, day) =>
			sum +
			(preferences.dailyMinuteOverrides[String(day)] ??
				preferences.dailyMinutes),
		0,
	);

	const whyThisSprint = buildDeterministicWhyThisSprint({
		careerTrackName: careerTrack.name,
		packVersion,
		assessedWeakSkills: orderedSkills,
		unassessedSkills,
		missingCheckpoints,
		preparationGoal: preferences.preparationGoal,
		preferredPace: preferences.preferredPace,
		upcomingInterviewDate: preferences.upcomingInterviewDate,
		totalWeeklyMinutes,
		aiWhy: aiRecommendations?.whyThisSprint ?? null,
	});

	const nextAvailablePreparationDate = computeNextAvailablePreparationDate({
		weekEndDate: weekBounds.weekEndDate,
		todayDhaka,
		passExpiryDate,
		preferredStudyDays: preferences.preferredStudyDays,
		activePausedDates,
		plannedDatesThisWeek: plannedDates,
	});

	return {
		days,
		whyThisSprint,
		nextAvailablePreparationDate,
		approvedMissionsMatchedCount,
		scheduledInterviewsIncorporatedCount,
	};
}

export interface RebalanceRemainingWeekInput {
	currentDays: readonly SprintDay[];
	weekBounds: DhakaWeekBounds;
	todayDhaka: string;
	passExpiryDate: string | null;
	newPreferences: {
		preferredStudyDays: readonly IsoWeekdayNumber[];
		dailyMinutes: number;
		dailyMinuteOverrides: Readonly<Record<string, number>>;
		preferredPace: SprintPace;
	};
	pausedDates: ReadonlySet<string>;
	candidateTaskPool?: readonly PlannedTaskJson[];
}

export interface RebalanceRemainingWeekOutput {
	updatedDays: ScheduledSprintDayDraft[];
	deferredTasksCount: number;
}

function isTaskLockedForRebalance(task: PlannedTaskJson): boolean {
	return (
		task.completed === true ||
		task.status === "in_progress" ||
		Boolean(task.appointment)
	);
}

function isSprintDayPausedForRebalance(
	day: SprintDay | undefined,
	pausedDates: ReadonlySet<string>,
	calendarDate: string,
): boolean {
	if (pausedDates.has(calendarDate)) {
		return true;
	}
	if (!day) {
		return false;
	}
	return (
		day.pauseStatus === "self_declared" ||
		day.pauseStatus === "approved" ||
		day.pauseStatus === "pending_approval"
	);
}

/**
 * Rebalances remaining unlocked days (`>= todayDhaka`, `<= passExpiryDate`, not paused)
 * after a schedule edit or early pause resumption (Phases 10 & 11).
 */
export function rebalanceRemainingWeekDays(
	input: RebalanceRemainingWeekInput,
): RebalanceRemainingWeekOutput {
	const {
		currentDays,
		weekBounds,
		todayDhaka,
		passExpiryDate,
		newPreferences,
		pausedDates,
		candidateTaskPool = [],
	} = input;

	const dayByDate = new Map<string, SprintDay>(
		currentDays.map((day) => [day.calendarDate, day]),
	);
	const studySet = new Set<number>(newPreferences.preferredStudyDays);

	const unlockedDates: string[] = [];
	const preservedByDate = new Map<string, PlannedTaskJson[]>();
	const mandatoryQueue: PlannedTaskJson[] = [];
	const movableQueue: PlannedTaskJson[] = [];
	const seenMovableIds = new Set<string>();

	for (const dateKey of weekBounds.calendarDates) {
		if (dateKey < todayDhaka) {
			continue;
		}
		if (passExpiryDate && dateKey > passExpiryDate) {
			continue;
		}
		const existing = dayByDate.get(dateKey);
		if (isSprintDayPausedForRebalance(existing, pausedDates, dateKey)) {
			continue;
		}

		unlockedDates.push(dateKey);
		const existingTasks = existing?.plannedTasks ?? [];
		const preserved: PlannedTaskJson[] = [];
		const isoDow = getIsoWeekdayOfDateKey(dateKey);
		const willBeStudyDay = studySet.has(isoDow);

		for (const task of existingTasks) {
			if (isTaskLockedForRebalance(task)) {
				preserved.push({ ...task });
				continue;
			}
			if (task.taskType === "daily_quest" && !willBeStudyDay) {
				continue;
			}
			if (seenMovableIds.has(task.id)) {
				continue;
			}
			seenMovableIds.add(task.id);
			if (
				task.isMandatoryCheckpoint ||
				task.taskType === "chapter_checkpoint"
			) {
				mandatoryQueue.push({ ...task });
			} else {
				movableQueue.push({ ...task });
			}
		}

		preservedByDate.set(dateKey, preserved);
	}

	const candidateExtras: PlannedTaskJson[] = [];
	for (const candidate of candidateTaskPool) {
		if (seenMovableIds.has(candidate.id) || candidate.completed) {
			continue;
		}
		seenMovableIds.add(candidate.id);
		if (
			candidate.isMandatoryCheckpoint ||
			candidate.taskType === "chapter_checkpoint"
		) {
			mandatoryQueue.push({ ...candidate });
		} else {
			candidateExtras.push({ ...candidate });
		}
	}

	const targetStudyDates = unlockedDates.filter((dateKey) =>
		studySet.has(getIsoWeekdayOfDateKey(dateKey)),
	);

	const assignedByDate = new Map<string, PlannedTaskJson[]>();
	const budgetByDate = new Map<string, number>();

	for (const dateKey of unlockedDates) {
		assignedByDate.set(dateKey, [...(preservedByDate.get(dateKey) ?? [])]);
		const isoDow = getIsoWeekdayOfDateKey(dateKey);
		const isStudy = studySet.has(isoDow);
		budgetByDate.set(
			dateKey,
			isStudy
				? resolveDayBudget(
						isoDow,
						newPreferences.dailyMinutes,
						newPreferences.dailyMinuteOverrides,
					)
				: 0,
		);
	}

	let deferredTasksCount = 0;

	const checkpointStudyOrder = [...targetStudyDates].reverse();
	for (const checkpoint of mandatoryQueue) {
		const est = checkpoint.estimatedMinutes ?? 15;
		const placedDate =
			checkpointStudyOrder.find((dateKey) => {
				const bucket = assignedByDate.get(dateKey) ?? [];
				const budget = budgetByDate.get(dateKey) ?? 0;
				return sumTaskMinutes(bucket) + est <= budget;
			}) ?? checkpointStudyOrder[0];

		if (placedDate) {
			const bucket = assignedByDate.get(placedDate) ?? [];
			const budget = budgetByDate.get(placedDate) ?? est;
			const adjustedEst = Math.min(
				est,
				Math.max(10, budget - sumTaskMinutes(bucket)),
			);
			if (
				sumTaskMinutes(bucket) + adjustedEst <= budget ||
				bucket.length === 0
			) {
				bucket.push({
					...checkpoint,
					estimatedMinutes: Math.min(adjustedEst, budget > 0 ? budget : est),
				});
				assignedByDate.set(placedDate, bucket);
			} else {
				deferredTasksCount += 1;
			}
		} else {
			deferredTasksCount += 1;
		}
	}

	const maxTasksPerDay =
		newPreferences.preferredPace === "relaxed"
			? 2
			: newPreferences.preferredPace === "intensive"
				? 4
				: 3;

	const placeQueue = (
		queue: readonly PlannedTaskJson[],
		countDeferred: boolean,
	) => {
		for (const task of queue) {
			const est = task.estimatedMinutes ?? 15;
			let placed = false;
			for (const dateKey of targetStudyDates) {
				const bucket = assignedByDate.get(dateKey) ?? [];
				const budget = budgetByDate.get(dateKey) ?? 0;
				if (bucket.length >= maxTasksPerDay) {
					continue;
				}
				if (
					task.taskType === "daily_quest" &&
					bucket.some((t) => t.taskType === "daily_quest")
				) {
					continue;
				}
				if (sumTaskMinutes(bucket) + est <= budget) {
					bucket.push(task);
					assignedByDate.set(dateKey, bucket);
					placed = true;
					break;
				}
			}
			if (!placed && countDeferred) {
				deferredTasksCount += 1;
			}
		}
	};

	placeQueue(movableQueue, true);

	const emptyStudyDates = targetStudyDates.filter(
		(dateKey) => (assignedByDate.get(dateKey)?.length ?? 0) === 0,
	);
	if (emptyStudyDates.length > 0 && candidateExtras.length > 0) {
		for (const dateKey of emptyStudyDates) {
			const bucket = assignedByDate.get(dateKey) ?? [];
			const budget = budgetByDate.get(dateKey) ?? 0;
			const matching = candidateExtras.find(
				(task) => (task.estimatedMinutes ?? 15) <= budget,
			);
			if (matching) {
				bucket.push(matching);
				assignedByDate.set(dateKey, bucket);
				const idx = candidateExtras.indexOf(matching);
				if (idx >= 0) {
					candidateExtras.splice(idx, 1);
				}
			}
		}
	}

	const updatedDays: ScheduledSprintDayDraft[] = unlockedDates.map(
		(dateKey) => {
			const isoDow = getIsoWeekdayOfDateKey(dateKey);
			const isStudy = studySet.has(isoDow);
			const tasks = plannedTasksJsonSchema.parse(
				assignedByDate.get(dateKey) ?? [],
			);
			const budget = budgetByDate.get(dateKey) ?? 0;
			const hasBookedAppointment = tasks.some((t) => Boolean(t.appointment));
			const dayType: "planned" | "rest" =
				isStudy || hasBookedAppointment ? "planned" : "rest";
			const primaryTask = tasks.find((t) => t.taskType !== "daily_quest");
			const daySummary =
				dayType === "rest"
					? "Rest day"
					: tasks.length > 0
						? (
								primaryTask?.skillName ??
								primaryTask?.title ??
								"Focused practice"
							).slice(0, 160)
						: "Scheduled preparation";

			return {
				calendarDate: dateKey,
				dayType,
				plannedBudgetMinutes: budget > 0 ? budget : sumTaskMinutes(tasks),
				daySummary,
				plannedTasks: tasks,
			};
		},
	);

	return {
		updatedDays,
		deferredTasksCount,
	};
}
