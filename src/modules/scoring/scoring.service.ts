import { and, asc, eq, inArray, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type User, users } from "../../db/schema/auth.js";
import {
	type CareerTrack,
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type AchievementsJson,
	type Enrollment,
	enrollments,
} from "../../db/schema/enrollment.js";
import { mockInterviews, scorecards } from "../../db/schema/interview.js";
import {
	missionAttempts,
	questMissions,
	targetedReviewItems,
} from "../../db/schema/quest-mission.js";
import {
	type DailyScoreSnapshotJson,
	dailyScoreSnapshotJsonSchema,
	type SprintDay,
	sprintDays,
} from "../../db/schema/sprint.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import { evaluateAchievements } from "./achievements.service.js";
import {
	calculateConsistency,
	hasPreparationComeback,
} from "./consistency.service.js";
import { evaluateEligibilityGates } from "./eligibility-gate.service.js";
import {
	calculateMasteryAndFreshness,
	type MissionAttemptScoringInfo,
	recordFreshnessDecayEntries,
} from "./mastery.service.js";
import { calculateMentorScore } from "./mentor-score.service.js";
import { calculatePeerScore } from "./peer-score.service.js";
import {
	getEnrollmentLedgerEntries,
	listLedgerEntries,
	resolveEffectiveLedgerEntries,
} from "./score-ledger.service.js";
import {
	clamp,
	loadScoringConfigBundle,
	normalizeFloat,
	roundTo2,
	type ScoringCalculationSnapshot,
	type ScoringConfigBundle,
	type ScoringWeightsPayload,
	type SkillMapStatus,
	toDhakaDateString,
} from "./scoring.types.js";
import type {
	GetReadinessQuery,
	ListScoreLedgerQuery,
} from "./scoring.validation.js";

export interface ReadinessComponentScoresInput {
	masteryScore: number;
	consistencyScore: number;
	peerPoints: number;
	mentorScore: number | null;
	scoringWeights: ScoringWeightsPayload;
}

export interface ReadinessComponentScoresResult {
	practiceComposite: number;
	practicePointsUnrounded: number;
	practicePoints: number;
	practiceMaxPoints: number;
	peerPointsUnrounded: number;
	peerPoints: number;
	peerMaxPoints: number;
	preMentorScoreUnrounded: number;
	preMentorScore: number;
	preMentorMaxPoints: number;
	mentorScoreUnrounded: number | null;
	mentorScore: number | null;
	mentorPointsUnrounded: number | null;
	mentorPoints: number | null;
	mentorMaxPoints: number;
	readinessScoreUnrounded: number;
	readinessScore: number;
	readinessMaxPoints: number;
	isCompleteReadinessScore: boolean;
}

export interface DailyScoreHistoryEntry {
	calendarDate: string;
	scoreConfigId: string | null;
	snapshot: DailyScoreSnapshotJson;
}

export interface ReadinessBreakdownResponse extends ScoringCalculationSnapshot {
	dailyHistory: DailyScoreHistoryEntry[];
}

export interface SkillMapConceptProgress {
	conceptNodeId: string;
	name: string;
	slug: string;
	reviewQueue:
		| NonNullable<Enrollment["skillMap"][string]>["reviewQueue"]
		| null;
}

export interface SkillMapTopicProgress {
	topicNodeId: string;
	name: string;
	slug: string;
	isCheckpointRequired: boolean;
	checkpointPassed: boolean;
	concepts: SkillMapConceptProgress[];
}

export interface SkillMapSkillProgress {
	skillNodeId: string;
	name: string;
	slug: string;
	weight: number;
	isMustHave: boolean;
	status: ScoringCalculationSnapshot["mastery"]["skills"][number]["status"];
	masteryScore: number;
	baseMastery: number;
	bestScore: number;
	freshnessFactor: number;
	rawElapsedDays: number;
	pausedDays: number;
	expiredSuspensionDays: number;
	effectiveInactiveDays: number;
	decayDays: number;
	decaySuspended: boolean;
	lastPracticedAt: string | null;
	assessmentsCount: number;
	checkpointPassed: boolean;
	requiredCheckpointTopicsCount: number;
	passedCheckpointTopicsCount: number;
	reviewQueue:
		| NonNullable<Enrollment["skillMap"][string]>["reviewQueue"]
		| null;
	topics: SkillMapTopicProgress[];
}

export interface EnrollmentProgressResponse {
	asOfDate: string;
	enrollmentId: string;
	careerTrack: {
		id: string;
		name: string;
		slug: string;
		activePackId: string | null;
		activePackVersion: string | null;
	};
	overview: {
		overallMastery: number;
		consistencyScore: number;
		preMentorScore: number;
		preMentorMaxPoints: number;
		mentorScore: number | null;
		mentorStatus: "pending" | "final";
		mentorAssessmentLevel: ScoringCalculationSnapshot["mentor"]["assessmentLevel"];
		readinessScore: number;
		readinessMaxPoints: number;
		isCompleteReadinessScore: boolean;
		requiredCheckpointsPassed: number;
		requiredCheckpointsTotal: number;
		totalLifetimeActiveDays: number;
		xpTotal: number;
		practiceCredits: number;
		currentStreak: number;
		longestStreak: number;
	};
	skillMap: {
		skills: SkillMapSkillProgress[];
		strengths: Array<{
			skillNodeId: string;
			name: string;
			status: string;
			masteryScore: number;
			freshnessFactor: number;
		}>;
		weaknesses: Array<{
			skillNodeId: string;
			name: string;
			status: string;
			isMustHave: boolean;
			masteryScore: number;
			freshnessFactor: number;
		}>;
		mustHaveFlags: ScoringCalculationSnapshot["mentor"]["mustHaveFlags"];
		reviewQueueItems: Array<{
			skillNodeId: string;
			nodeName: string | null;
			nodeType: string | null;
			dueAt: string;
			intervalDays: number;
			consecutivePasses: number;
			source: string;
		}>;
	};
	achievements: {
		earned: AchievementsJson;
		catalog: ScoringCalculationSnapshot["achievements"]["catalog"];
		currentEligibility: {
			mockInterviewUnlocked: boolean;
			verifiedJobsUnlocked: boolean;
			verifiedJobsEverUnlocked: boolean;
			readinessPassportEligibleForApproval: boolean;
		};
	};
}

export interface RecalculateEnrollmentOptions {
	asOfDate?: Date;
	recordFreshnessDecayEvents?: boolean;
	saveDailySnapshot?: boolean;
	triggeredByUserId?: string | null;
	triggerReason?: string;
	dbOrTx?: DbOrTx;
}

export interface RecalculateEnrollmentResult {
	snapshot: ScoringCalculationSnapshot;
	persisted: {
		freshnessDecayEntriesCreated: number;
		dailySnapshotSaved: boolean;
		newlyEarnedAchievements: AchievementsJson;
		gateChanges: {
			mockInterviewUnlocked: { before: boolean; after: boolean };
			verifiedJobsUnlocked: { before: boolean; after: boolean };
			verifiedJobsEverUnlocked: { before: boolean; after: boolean };
		};
	};
}

interface LoadedScoringContext {
	enrollment: Enrollment;
	user: Pick<User, "id" | "emailVerifiedAt" | "phoneVerifiedAt">;
	careerTrack: CareerTrack;
	activePack: RoleKnowledgePack | null;
	trackNodes: SkillNode[];
	sprintDaysList: SprintDay[];
	configs: ScoringConfigBundle;
	snapshot: ScoringCalculationSnapshot;
}

/**
 * Pure Readiness Score calculator (Doc §7.2, §7.3, §7.7, §7.8, §7.9, §7.10).
 * Reads all weights dynamically from `scoring_weights` configuration and preserves
 * full unrounded underlying scores alongside 2-decimal display values.
 */
export function calculateReadinessScoresFromComponents(
	input: ReadinessComponentScoresInput,
): ReadinessComponentScoresResult {
	const {
		masteryScore,
		consistencyScore,
		peerPoints,
		mentorScore,
		scoringWeights,
	} = input;

	const practiceComposite = normalizeFloat(
		clamp(
			scoringWeights.practiceInternal.mastery * clamp(masteryScore, 0, 100) +
				scoringWeights.practiceInternal.consistency *
					clamp(consistencyScore, 0, 100),
			0,
			100,
		),
	);

	const practiceMaxPoints = scoringWeights.practiceWeight;
	const practicePointsUnrounded = normalizeFloat(
		clamp((practiceComposite * practiceMaxPoints) / 100, 0, practiceMaxPoints),
	);

	const peerMaxPoints = scoringWeights.peerWeight;
	const peerPointsUnrounded = normalizeFloat(
		clamp(peerPoints, 0, peerMaxPoints),
	);

	const preMentorMaxPoints = normalizeFloat(practiceMaxPoints + peerMaxPoints);
	const preMentorScoreUnrounded = normalizeFloat(
		clamp(practicePointsUnrounded + peerPointsUnrounded, 0, preMentorMaxPoints),
	);

	const mentorMaxPoints = scoringWeights.mentorWeight;
	const mentorScoreUnrounded =
		mentorScore !== null ? normalizeFloat(clamp(mentorScore, 0, 100)) : null;
	const mentorPointsUnrounded =
		mentorScoreUnrounded !== null
			? normalizeFloat(
					clamp(
						(mentorScoreUnrounded * mentorMaxPoints) / 100,
						0,
						mentorMaxPoints,
					),
				)
			: null;

	const readinessMaxPoints = normalizeFloat(
		preMentorMaxPoints + mentorMaxPoints,
	);
	const isCompleteReadinessScore = mentorPointsUnrounded !== null;
	const readinessScoreUnrounded =
		mentorPointsUnrounded !== null
			? normalizeFloat(
					clamp(
						preMentorScoreUnrounded + mentorPointsUnrounded,
						0,
						readinessMaxPoints,
					),
				)
			: preMentorScoreUnrounded;

	return {
		practiceComposite,
		practicePointsUnrounded,
		practicePoints: roundTo2(practicePointsUnrounded),
		practiceMaxPoints,
		peerPointsUnrounded,
		peerPoints: roundTo2(peerPointsUnrounded),
		peerMaxPoints,
		preMentorScoreUnrounded,
		preMentorScore: roundTo2(preMentorScoreUnrounded),
		preMentorMaxPoints,
		mentorScoreUnrounded,
		mentorScore:
			mentorScoreUnrounded !== null ? roundTo2(mentorScoreUnrounded) : null,
		mentorPointsUnrounded,
		mentorPoints:
			mentorPointsUnrounded !== null ? roundTo2(mentorPointsUnrounded) : null,
		mentorMaxPoints,
		readinessScoreUnrounded,
		readinessScore: roundTo2(readinessScoreUnrounded),
		readinessMaxPoints,
		isCompleteReadinessScore,
	};
}

async function computeEnrollmentScoringContext(
	enrollment: Enrollment,
	asOfDate: Date,
	dbOrTx: DbOrTx = getDb(),
): Promise<LoadedScoringContext> {
	const loadUser = () =>
		dbOrTx
			.select({
				id: users.id,
				emailVerifiedAt: users.emailVerifiedAt,
				phoneVerifiedAt: users.phoneVerifiedAt,
			})
			.from(users)
			.where(eq(users.id, enrollment.userId))
			.limit(1);

	const loadTrack = () =>
		dbOrTx
			.select()
			.from(careerTracks)
			.where(eq(careerTracks.id, enrollment.careerTrackId))
			.limit(1);

	const loadTrackNodes = () =>
		dbOrTx
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

	const loadLedger = () => getEnrollmentLedgerEntries(enrollment.id, dbOrTx);

	const loadSprintDays = () =>
		dbOrTx
			.select()
			.from(sprintDays)
			.where(eq(sprintDays.enrollmentId, enrollment.id))
			.orderBy(asc(sprintDays.calendarDate));

	const loadInterviews = () =>
		dbOrTx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.careerTrackId, enrollment.careerTrackId),
					or(
						eq(mockInterviews.candidateUserId, enrollment.userId),
						eq(mockInterviews.interviewerUserId, enrollment.userId),
					),
				),
			);

	const loadScorecards = () =>
		dbOrTx
			.select()
			.from(scorecards)
			.where(
				and(
					eq(scorecards.careerTrackId, enrollment.careerTrackId),
					or(
						eq(scorecards.candidateUserId, enrollment.userId),
						eq(scorecards.evaluatorUserId, enrollment.userId),
					),
				),
			);

	// Inside a pg transaction, run queries sequentially on the single PoolClient to avoid
	// concurrent client.query() queueing warnings (pg@9 safety).
	const isPool = dbOrTx === getDb();
	let userRows: Awaited<ReturnType<typeof loadUser>>;
	let trackRows: Awaited<ReturnType<typeof loadTrack>>;
	let trackNodes: Awaited<ReturnType<typeof loadTrackNodes>>;
	let rawLedgerEntries: Awaited<ReturnType<typeof loadLedger>>;
	let sprintDaysList: Awaited<ReturnType<typeof loadSprintDays>>;
	let interviews: Awaited<ReturnType<typeof loadInterviews>>;
	let scorecardsList: Awaited<ReturnType<typeof loadScorecards>>;
	let configs: ScoringConfigBundle;

	if (isPool) {
		[
			userRows,
			trackRows,
			trackNodes,
			rawLedgerEntries,
			sprintDaysList,
			interviews,
			scorecardsList,
			configs,
		] = await Promise.all([
			loadUser(),
			loadTrack(),
			loadTrackNodes(),
			loadLedger(),
			loadSprintDays(),
			loadInterviews(),
			loadScorecards(),
			loadScoringConfigBundle(enrollment.careerTrackId),
		]);
	} else {
		userRows = await loadUser();
		trackRows = await loadTrack();
		trackNodes = await loadTrackNodes();
		rawLedgerEntries = await loadLedger();
		sprintDaysList = await loadSprintDays();
		interviews = await loadInterviews();
		scorecardsList = await loadScorecards();
		configs = await loadScoringConfigBundle(enrollment.careerTrackId, dbOrTx);
	}

	const user = userRows[0];
	if (!user) {
		throw new AppError(404, "USER_NOT_FOUND", "Enrollment owner not found.");
	}

	const careerTrack = trackRows[0];
	if (!careerTrack) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Enrollment Career Track not found.",
		);
	}

	const attemptIds = Array.from(
		new Set(
			rawLedgerEntries
				.map((entry) => entry.missionAttemptId)
				.filter((id): id is string => id !== null),
		),
	);

	const loadActivePack = () =>
		careerTrack.activePackId
			? dbOrTx
					.select()
					.from(roleKnowledgePacks)
					.where(eq(roleKnowledgePacks.id, careerTrack.activePackId))
					.limit(1)
			: Promise.resolve([]);

	const loadAttempts = () =>
		attemptIds.length > 0
			? dbOrTx
					.select({
						id: missionAttempts.id,
						isIndependent: missionAttempts.isIndependent,
						isScoringEligible: missionAttempts.isScoringEligible,
						passed: missionAttempts.passed,
						status: missionAttempts.status,
						skillNodeId: questMissions.skillNodeId,
					})
					.from(missionAttempts)
					.innerJoin(
						questMissions,
						eq(missionAttempts.missionId, questMissions.id),
					)
					.where(inArray(missionAttempts.id, attemptIds))
			: Promise.resolve([]);

	const [activePackRows, attemptRows] = isPool
		? await Promise.all([loadActivePack(), loadAttempts()])
		: [await loadActivePack(), await loadAttempts()];

	const activePack = activePackRows[0] ?? null;
	const missionAttemptsById = new Map<string, MissionAttemptScoringInfo>(
		attemptRows.map((row) => [row.id, row]),
	);

	const effectiveLedgerEntries =
		resolveEffectiveLedgerEntries(rawLedgerEntries);
	const scoringWeights = configs.scoringWeightsConfig.payload;
	const unlockThresholds = configs.unlockThresholdsConfig.payload;
	const freshnessRules = configs.freshnessRulesConfig.payload;
	const practiceCredits = configs.practiceCreditsConfig.payload;

	const mentorDetailed = calculateMentorScore({
		enrollment,
		interviews,
		scorecardsList,
		effectiveLedgerEntries,
		scoringWeights,
		unlockThresholds,
		asOfDate,
	});

	const { validQualifyingScorecards, ...mentor } = mentorDetailed;

	const mastery = calculateMasteryAndFreshness({
		enrollment,
		trackNodes,
		activePack,
		effectiveLedgerEntries,
		missionAttemptsById,
		effectiveMentorScorecards: validQualifyingScorecards.map((item) => ({
			scorecardId: item.scorecard.id,
			submittedAt: item.effectiveSubmittedAt,
			criteriaScores: item.scorecard.criteriaScores,
		})),
		sprintDaysList,
		scoringWeights,
		freshnessRules,
		asOfDate,
	});

	const consistency = calculateConsistency({
		enrollment,
		sprintDaysList,
		effectiveLedgerEntries,
		scoringWeights,
		asOfDate,
	});

	const peer = calculatePeerScore({
		enrollment,
		interviews,
		scorecardsList,
		effectiveLedgerEntries,
		scoringWeights,
		practiceCredits,
		asOfDate,
	});

	const scores = calculateReadinessScoresFromComponents({
		masteryScore: mastery.overallMastery,
		consistencyScore: consistency.consistencyScore,
		peerPoints: peer.peerPoints,
		mentorScore: mentor.mentorScore,
		scoringWeights,
	});

	const gates = evaluateEligibilityGates({
		enrollment,
		user,
		preMentorScoreUnrounded: scores.preMentorScoreUnrounded,
		readinessScoreUnrounded: scores.readinessScoreUnrounded,
		mastery,
		mentor,
		unlockThresholds,
		asOfDate,
	});

	const preparationComebackQualified = hasPreparationComeback(
		sprintDaysList,
		effectiveLedgerEntries,
		scoringWeights.activeDayMinMinutes,
	);

	const achievements = evaluateAchievements({
		existingAchievements: enrollment.achievements ?? [],
		preMentorScoreUnrounded: scores.preMentorScoreUnrounded,
		scoringWeights,
		unlockThresholds,
		mastery,
		consistency,
		peer,
		mentor,
		gates,
		effectiveLedgerEntries,
		preparationComebackQualified,
		asOfDate,
	});

	const rawSnapshot: DailyScoreSnapshotJson = {
		mastery: mastery.overallMastery,
		consistency: consistency.consistencyScore,
		practicePoints: scores.practicePointsUnrounded,
		peerParticipation: peer.participationScore,
		peerPerformance: peer.performanceScore,
		peerContribution: peer.contributionScore,
		peerPoints: peer.peerPoints,
		preMentorScore: scores.preMentorScoreUnrounded,
		mentorScore: scores.mentorScoreUnrounded,
		mentorPoints: scores.mentorPointsUnrounded,
		readinessScore: scores.readinessScoreUnrounded,
	};

	// Validate snapshot when standard weight ranges apply; keep exact values otherwise
	const parsedSnapshot = dailyScoreSnapshotJsonSchema.safeParse(rawSnapshot);
	const dailyScoreSnapshot = parsedSnapshot.success
		? parsedSnapshot.data
		: rawSnapshot;

	const activePaidPass = hasActivePaidPass(enrollment, asOfDate);
	const passExpired =
		isPassExpired(enrollment, asOfDate) || enrollment.status === "expired";

	const snapshot: ScoringCalculationSnapshot = {
		asOfDate: asOfDate.toISOString(),
		enrollmentId: enrollment.id,
		userId: enrollment.userId,
		careerTrackId: enrollment.careerTrackId,
		configs: {
			scoringWeights: {
				id: configs.scoringWeightsConfig.id,
				version: configs.scoringWeightsConfig.version,
				mode: scoringWeights.mode,
				practiceWeight: scoringWeights.practiceWeight,
				peerWeight: scoringWeights.peerWeight,
				mentorWeight: scoringWeights.mentorWeight,
			},
			unlockThresholds: {
				id: configs.unlockThresholdsConfig.id,
				version: configs.unlockThresholdsConfig.version,
			},
			freshnessRules: {
				id: configs.freshnessRulesConfig.id,
				version: configs.freshnessRulesConfig.version,
			},
			practiceCredits: {
				id: configs.practiceCreditsConfig.id,
				version: configs.practiceCreditsConfig.version,
			},
		},
		scores: {
			practicePointsUnrounded: scores.practicePointsUnrounded,
			practicePoints: scores.practicePoints,
			practiceMaxPoints: scores.practiceMaxPoints,
			peerPointsUnrounded: scores.peerPointsUnrounded,
			peerPoints: scores.peerPoints,
			peerMaxPoints: scores.peerMaxPoints,
			preMentorScoreUnrounded: scores.preMentorScoreUnrounded,
			preMentorScore: scores.preMentorScore,
			preMentorMaxPoints: scores.preMentorMaxPoints,
			mentorScoreUnrounded: scores.mentorScoreUnrounded,
			mentorScore: scores.mentorScore,
			mentorPointsUnrounded: scores.mentorPointsUnrounded,
			mentorPoints: scores.mentorPoints,
			mentorMaxPoints: scores.mentorMaxPoints,
			readinessScoreUnrounded: scores.readinessScoreUnrounded,
			readinessScore: scores.readinessScore,
			readinessMaxPoints: scores.readinessMaxPoints,
			isCompleteReadinessScore: scores.isCompleteReadinessScore,
		},
		mastery,
		consistency,
		peer,
		mentor,
		gates,
		achievements,
		dailyScoreSnapshot,
		passState: {
			accessTier: enrollment.accessTier,
			status: enrollment.status,
			hasActivePaidPass: activePaidPass,
			isPassExpired: passExpired,
			passStartedAt: enrollment.passStartedAt,
			passExpiresAt: enrollment.passExpiresAt,
			decaySuspended: mastery.decaySuspendedByPassExpiry,
		},
		xpAndEngagement: {
			xpTotal: enrollment.xpTotal,
			practiceCredits: enrollment.practiceCredits,
			currentStreak: enrollment.currentStreak,
			longestStreak: enrollment.longestStreak,
		},
	};

	return {
		enrollment,
		user,
		careerTrack,
		activePack,
		trackNodes,
		sprintDaysList,
		configs,
		snapshot,
	};
}

/**
 * Read-only Readiness Score breakdown + Daily Scores snapshot history (Doc §7.1–§7.17).
 */
export async function getEnrollmentReadiness(
	enrollment: Enrollment,
	query: GetReadinessQuery,
	asOfDate: Date = new Date(),
): Promise<ReadinessBreakdownResponse> {
	const context = await computeEnrollmentScoringContext(enrollment, asOfDate);

	const dailyHistory: DailyScoreHistoryEntry[] = context.sprintDaysList
		.filter((day) => day.dailyScoreSnapshot !== null)
		.sort((a, b) => b.calendarDate.localeCompare(a.calendarDate))
		.slice(0, query.historyLimit)
		.map((day) => ({
			calendarDate: day.calendarDate,
			scoreConfigId: day.scoreConfigId,
			snapshot: day.dailyScoreSnapshot as DailyScoreSnapshotJson,
		}));

	return {
		...context.snapshot,
		dailyHistory,
	};
}

/**
 * Read-only Progress, hierarchical Skill Map (with freshness & checkpoints),
 * strengths/weaknesses, and permanent Achievements view (Doc §4.10, §7.14, §7.16).
 */
export function deriveSkillMapWeaknesses(
	skills: ReadonlyArray<{
		skillNodeId: string;
		name: string;
		status: SkillMapStatus;
		isMustHave: boolean;
		effectiveMastery: number;
		freshnessFactor: number;
	}>,
): EnrollmentProgressResponse["skillMap"]["weaknesses"] {
	return skills
		.filter(
			(s) => s.status === "needs_improvement" || s.status === "developing",
		)
		.sort(
			(a, b) =>
				Number(b.isMustHave) - Number(a.isMustHave) ||
				a.effectiveMastery - b.effectiveMastery,
		)
		.map((s) => ({
			skillNodeId: s.skillNodeId,
			name: s.name,
			status: s.status,
			isMustHave: s.isMustHave,
			masteryScore: roundTo2(s.effectiveMastery),
			freshnessFactor: s.freshnessFactor,
		}));
}

export async function getEnrollmentProgress(
	enrollment: Enrollment,
	asOfDate: Date = new Date(),
): Promise<EnrollmentProgressResponse> {
	const context = await computeEnrollmentScoringContext(enrollment, asOfDate);
	const { careerTrack, activePack, trackNodes, snapshot } = context;

	const nodeById = new Map<string, SkillNode>(
		trackNodes.map((node) => [node.id, node]),
	);
	const conceptsByTopicId = new Map<string, SkillNode[]>();
	const topicsBySkillId = new Map<string, SkillNode[]>();

	for (const node of trackNodes) {
		if (node.nodeType === "concept" && node.parentId) {
			const bucket = conceptsByTopicId.get(node.parentId) ?? [];
			bucket.push(node);
			conceptsByTopicId.set(node.parentId, bucket);
		} else if (node.nodeType === "topic" && node.parentId) {
			const bucket = topicsBySkillId.get(node.parentId) ?? [];
			bucket.push(node);
			topicsBySkillId.set(node.parentId, bucket);
		}
	}

	const topicCheckpointById = new Map(
		snapshot.mastery.topicCheckpoints.map((t) => [t.topicNodeId, t]),
	);
	const skillMapRecord = snapshot.mastery.skillMap;

	const skills: SkillMapSkillProgress[] = snapshot.mastery.skills.map(
		(skill) => {
			const childTopics = topicsBySkillId.get(skill.skillNodeId) ?? [];
			const topics: SkillMapTopicProgress[] = childTopics.map((topic) => {
				const checkpointInfo = topicCheckpointById.get(topic.id);
				const childConcepts = conceptsByTopicId.get(topic.id) ?? [];
				const concepts: SkillMapConceptProgress[] = childConcepts.map(
					(concept) => ({
						conceptNodeId: concept.id,
						name: concept.name,
						slug: concept.slug,
						reviewQueue: skillMapRecord[concept.id]?.reviewQueue ?? null,
					}),
				);

				return {
					topicNodeId: topic.id,
					name: topic.name,
					slug: topic.slug,
					isCheckpointRequired: topic.isCheckpointRequired,
					checkpointPassed: checkpointInfo?.checkpointPassed ?? false,
					concepts,
				};
			});

			return {
				skillNodeId: skill.skillNodeId,
				name: skill.name,
				slug: skill.slug,
				weight: skill.weight,
				isMustHave: skill.isMustHave,
				status: skill.status,
				masteryScore: roundTo2(skill.effectiveMastery),
				baseMastery: roundTo2(skill.baseMastery),
				bestScore: roundTo2(skill.bestScore),
				freshnessFactor: skill.freshnessFactor,
				rawElapsedDays: skill.rawElapsedDays,
				pausedDays: skill.pausedDays,
				expiredSuspensionDays: skill.expiredSuspensionDays,
				effectiveInactiveDays: skill.effectiveInactiveDays,
				decayDays: skill.decayDays,
				decaySuspended: skill.decaySuspended,
				lastPracticedAt: skill.lastPracticedAt,
				assessmentsCount: skill.assessmentsCount,
				checkpointPassed: skill.checkpointPassed,
				requiredCheckpointTopicsCount: skill.requiredCheckpointTopicsCount,
				passedCheckpointTopicsCount: skill.passedCheckpointTopicsCount,
				reviewQueue: skillMapRecord[skill.skillNodeId]?.reviewQueue ?? null,
				topics,
			};
		},
	);

	const strengths = snapshot.mastery.skills
		.filter((s) => s.status === "mastered" || s.status === "proficient")
		.sort((a, b) => b.effectiveMastery - a.effectiveMastery)
		.map((s) => ({
			skillNodeId: s.skillNodeId,
			name: s.name,
			status: s.status,
			masteryScore: roundTo2(s.effectiveMastery),
			freshnessFactor: s.freshnessFactor,
		}));

	const weaknesses = deriveSkillMapWeaknesses(snapshot.mastery.skills);

	// Read authoritative `targeted_review_items` instead of relying on duplicated skill_map.reviewQueue (F-03)
	const activeReviewRows = await getDb()
		.select()
		.from(targetedReviewItems)
		.where(
			and(
				eq(targetedReviewItems.enrollmentId, enrollment.id),
				or(
					eq(targetedReviewItems.status, "due"),
					eq(targetedReviewItems.status, "upcoming"),
				),
			),
		);

	const reviewQueueItems: EnrollmentProgressResponse["skillMap"]["reviewQueueItems"] =
		activeReviewRows.length > 0
			? activeReviewRows.map((item) => {
					const nodeId = item.conceptNodeId ?? item.skillNodeId;
					const node = nodeById.get(nodeId);
					const source: "diagnostic" | "mission" | "checkpoint" | "interview" =
						item.source === "diagnostic"
							? "diagnostic"
							: item.source === "chapter_checkpoint"
								? "checkpoint"
								: item.source === "peer_interview" ||
										item.source === "mentor_interview"
									? "interview"
									: "mission";
					return {
						skillNodeId: nodeId,
						nodeName: node?.name ?? null,
						nodeType: node?.nodeType ?? null,
						dueAt: `${item.scheduledFor}T00:00:00+06:00`,
						intervalDays: item.intervalDays,
						consecutivePasses: item.consecutivePasses,
						source,
					};
				})
			: Object.entries(skillMapRecord)
					.filter(([, entry]) => Boolean(entry.reviewQueue))
					.map(([nodeId, entry]) => {
						const node = nodeById.get(nodeId);
						return {
							skillNodeId: nodeId,
							nodeName: node?.name ?? null,
							nodeType: node?.nodeType ?? null,
							dueAt: entry.reviewQueue?.dueAt ?? "",
							intervalDays: entry.reviewQueue?.intervalDays ?? 1,
							consecutivePasses: entry.reviewQueue?.consecutivePasses ?? 0,
							source: entry.reviewQueue?.source ?? "mission",
						};
					});
	reviewQueueItems.sort((a, b) => a.dueAt.localeCompare(b.dueAt));

	return {
		asOfDate: snapshot.asOfDate,
		enrollmentId: enrollment.id,
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			slug: careerTrack.slug,
			activePackId: activePack?.id ?? null,
			activePackVersion: activePack?.version ?? null,
		},
		overview: {
			overallMastery: roundTo2(snapshot.mastery.overallMastery),
			consistencyScore: roundTo2(snapshot.consistency.consistencyScore),
			preMentorScore: snapshot.scores.preMentorScore,
			preMentorMaxPoints: snapshot.scores.preMentorMaxPoints,
			mentorScore: snapshot.scores.mentorScore,
			mentorStatus: snapshot.mentor.status,
			mentorAssessmentLevel: snapshot.mentor.assessmentLevel,
			readinessScore: snapshot.scores.readinessScore,
			readinessMaxPoints: snapshot.scores.readinessMaxPoints,
			isCompleteReadinessScore: snapshot.scores.isCompleteReadinessScore,
			requiredCheckpointsPassed: snapshot.mastery.requiredCheckpointsPassed,
			requiredCheckpointsTotal: snapshot.mastery.requiredCheckpointsTotal,
			totalLifetimeActiveDays: snapshot.consistency.totalLifetimeActiveDays,
			xpTotal: enrollment.xpTotal,
			practiceCredits: enrollment.practiceCredits,
			currentStreak: enrollment.currentStreak,
			longestStreak: enrollment.longestStreak,
		},
		skillMap: {
			skills,
			strengths,
			weaknesses,
			mustHaveFlags: snapshot.mentor.mustHaveFlags,
			reviewQueueItems,
		},
		achievements: {
			earned: snapshot.achievements.earned,
			catalog: snapshot.achievements.catalog,
			currentEligibility: {
				mockInterviewUnlocked: snapshot.gates.mockInterviewUnlocked,
				verifiedJobsUnlocked: snapshot.gates.verifiedJobsUnlocked,
				verifiedJobsEverUnlocked: snapshot.gates.verifiedJobsEverUnlocked,
				readinessPassportEligibleForApproval:
					snapshot.gates.readinessPassportGate.eligibleForApproval,
			},
		},
	};
}

/**
 * Rebuilds and persists all derived scoring caches on `enrollments` from the append-only
 * `score_ledger`, `sprint_days`, `mock_interviews`, and `scorecards` (Doc §7.16).
 * Also called by Stage 16 scheduled daily jobs and Platform Admin recalculation triggers.
 */
export async function recalculateEnrollmentScoring(
	enrollmentId: string,
	options: RecalculateEnrollmentOptions = {},
): Promise<RecalculateEnrollmentResult> {
	const asOfDate = options.asOfDate ?? new Date();
	const recordFreshnessDecayEvents =
		options.recordFreshnessDecayEvents ?? false;
	const saveDailySnapshot = options.saveDailySnapshot ?? false;

	const execute = async (tx: DbOrTx): Promise<RecalculateEnrollmentResult> => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		const previousSkillMap = enrollment.skillMap ?? {};
		const previousGates = {
			mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
			verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
			verifiedJobsEverUnlocked: enrollment.verifiedJobsEverUnlocked,
		};

		const context = await computeEnrollmentScoringContext(
			enrollment,
			asOfDate,
			tx,
		);
		const { snapshot, configs, activePack } = context;

		let freshnessDecayEntriesCreated = 0;
		if (recordFreshnessDecayEvents) {
			freshnessDecayEntriesCreated = await recordFreshnessDecayEntries(
				{
					enrollment,
					masteryResult: snapshot.mastery,
					previousSkillMap,
					configId: configs.scoringWeightsConfig.id,
					packId: activePack?.id ?? null,
					packVersion: activePack?.version,
					asOfDate,
				},
				tx,
			);
		}

		await tx
			.update(enrollments)
			.set({
				preMentorScore: snapshot.scores.preMentorScore.toFixed(2),
				mentorScore:
					snapshot.scores.mentorScore !== null
						? snapshot.scores.mentorScore.toFixed(2)
						: null,
				readinessScore: snapshot.scores.readinessScore.toFixed(2),
				mockInterviewUnlocked: snapshot.gates.mockInterviewUnlocked,
				verifiedJobsUnlocked: snapshot.gates.verifiedJobsUnlocked,
				verifiedJobsEverUnlocked: snapshot.gates.verifiedJobsEverUnlocked,
				skillMap: snapshot.mastery.skillMap,
				achievements: snapshot.achievements.earned,
			})
			.where(eq(enrollments.id, enrollment.id));

		let dailySnapshotSaved = false;
		if (saveDailySnapshot) {
			const asOfDateStr = toDhakaDateString(asOfDate);
			const updatedSprintRows = await tx
				.update(sprintDays)
				.set({
					scoreConfigId: configs.scoringWeightsConfig.id,
					dailyScoreSnapshot: snapshot.dailyScoreSnapshot,
				})
				.where(
					and(
						eq(sprintDays.enrollmentId, enrollment.id),
						eq(sprintDays.calendarDate, asOfDateStr),
					),
				)
				.returning({ id: sprintDays.id });

			dailySnapshotSaved = updatedSprintRows.length > 0;
		}

		const gateChanges = {
			mockInterviewUnlocked: {
				before: previousGates.mockInterviewUnlocked,
				after: snapshot.gates.mockInterviewUnlocked,
			},
			verifiedJobsUnlocked: {
				before: previousGates.verifiedJobsUnlocked,
				after: snapshot.gates.verifiedJobsUnlocked,
			},
			verifiedJobsEverUnlocked: {
				before: previousGates.verifiedJobsEverUnlocked,
				after: snapshot.gates.verifiedJobsEverUnlocked,
			},
		};

		if (options.triggeredByUserId) {
			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId: options.triggeredByUserId,
					targetType: "enrollment",
					targetId: enrollment.id,
					action: "scoring.enrollment_recalculated",
					metadata: {
						careerTrackId: enrollment.careerTrackId,
						asOfDate: snapshot.asOfDate,
						scoringWeightsConfigId: configs.scoringWeightsConfig.id,
						scoringWeightsVersion: configs.scoringWeightsConfig.version,
						preMentorScore: snapshot.scores.preMentorScore,
						mentorScore: snapshot.scores.mentorScore,
						readinessScore: snapshot.scores.readinessScore,
						freshnessDecayEntriesCreated,
						dailySnapshotSaved,
						newlyEarnedAchievementsCount:
							snapshot.achievements.newlyEarned.length,
						gateChanges,
						reason: options.triggerReason ?? null,
					},
				},
				tx,
			);
		}

		return {
			snapshot,
			persisted: {
				freshnessDecayEntriesCreated,
				dailySnapshotSaved,
				newlyEarnedAchievements: snapshot.achievements.newlyEarned,
				gateChanges,
			},
		};
	};

	if (options.dbOrTx) {
		return execute(options.dbOrTx);
	}

	const db = getDb();
	return db.transaction(async (tx) => execute(tx));
}

export async function getEnrollmentLedgerHistory(
	enrollmentId: string,
	query: ListScoreLedgerQuery,
) {
	return listLedgerEntries(enrollmentId, query);
}

export const scoringService = {
	calculateReadinessScoresFromComponents,
	getEnrollmentReadiness,
	getEnrollmentProgress,
	getEnrollmentLedgerHistory,
	recalculateEnrollmentScoring,
};
