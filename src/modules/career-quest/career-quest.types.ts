import type {
	AchievementsJson,
	Enrollment,
} from "../../db/schema/enrollment.js";
import type {
	AttemptAssistanceEventJson,
	AttemptEvaluationJson,
	ChallengeEvaluationDetailJson,
	QuestChallengeJson,
	QuestMission,
	QuestMissionContentJson,
	ReviewHistoryEntryJson,
} from "../../db/schema/quest-mission.js";
import type { SkillMapStatus } from "../scoring/scoring.types.js";
import type {
	EffectiveFreshnessStatus,
	SkillProgressRecommendedNext,
	SkillProgressSummaryCounts,
	SkillTopicActionType,
} from "./skill-progress.helper.js";

export type {
	EffectiveFreshnessStatus,
	SkillProgressRecommendedNext,
	SkillProgressSummaryCounts,
	SkillTopicActionType,
};

export type CareerQuestResponseMode =
	| "single_choice"
	| "multiple_choice"
	| "text"
	| "code_response";

export type MissionPlayerStage =
	| "brief"
	| "discover"
	| "challenge"
	| "feedback"
	| "summary";

export type MissionDisplayStatus =
	| "locked"
	| "available"
	| "in_progress"
	| "completed"
	| "passed"
	| "failed";

export interface CareerQuestAccessState {
	accessTier: Enrollment["accessTier"];
	enrollmentStatus: Enrollment["status"];
	hasActivePaidPass: boolean;
	isPassExpired: boolean;
	canStartOrEdit: boolean;
	readOnlyReason: string | null;
	passExpiresAt: string | null;
}

export interface LearnerSafeChallengeOption {
	id: string;
	label: string;
}

export interface LearnerSafeSimplerPractice {
	prompt: string;
	options: LearnerSafeChallengeOption[];
}

export interface LearnerSafeChallenge {
	id: string;
	shortTitle: string;
	challengeType: QuestChallengeJson["challengeType"];
	responseMode: CareerQuestResponseMode;
	prompt: string;
	scenario: string | null;
	code: { language: string; content: string } | null;
	codeStarter: string | null;
	codeLanguage: string | null;
	options: LearnerSafeChallengeOption[];
	placeholder: string | null;
	minWords: number | null;
	maxLength: number | null;
	maxPoints: number;
	hasHint: boolean;
	hasWorkedExample: boolean;
	hasSimplerPractice: boolean;
	revealedHint: string | null;
	revealedWorkedExample: string | null;
	revealedSimplerPractice: LearnerSafeSimplerPractice | null;
	isRetryVariant: boolean;
	isEvaluated: boolean;
	evaluation: ChallengeEvaluationDetailJson | null;
	followUpQuestions: string[];
}

export interface LearnerSafeDiscoverStage {
	definition: string;
	conceptCards: Array<{
		title: string;
		summary: string;
		formulaOrSyntax?: string;
	}>;
	workedExample: {
		scenario: string;
		highlights?: string[];
		note?: string;
	} | null;
	keyPrinciples: string[];
	terminology: Array<{ term: string; meaning: string }>;
	example: string | null;
	codeExample: { language: string; content: string } | null;
	commonMisconceptions: string[];
	whenUsed: string | null;
	interviewAngle: string | null;
	recommendedResources: Array<{ title: string; url: string }>;
}

export interface LearnerSafeMission {
	id: string;
	careerTrackId: string;
	packId: string;
	packVersion: string | null;
	contentVersion: string;
	scoringGuideRef: string | null;
	skillNodeId: string | null;
	skillName: string | null;
	skillSlug: string | null;
	chapterNodeId: string | null;
	chapterName: string | null;
	conceptNodeId: string | null;
	conceptName: string | null;
	missionType: QuestMission["missionType"];
	difficulty: QuestMission["difficulty"];
	title: string;
	briefHeadline: string;
	missionBrief: string;
	workplaceContext: string | null;
	expectedOutcome: string | null;
	learningOutcomes: string[];
	estimatedMinutes: number;
	passThreshold: number;
	maxPoints: number;
	maxXp: number;
	challengeCount: number;
	restrictsAssistanceDuringAttempt: boolean;
	isScoringEligibleMission: boolean;
	reviewStatus: QuestMission["reviewStatus"];
	validationStatus: string;
	questDate: string | null;
	sortOrder: number;
	discoverStage: LearnerSafeDiscoverStage | null;
	challenges: LearnerSafeChallenge[];
}

export interface MissionCatalogItem {
	id: string;
	title: string;
	briefHeadline: string;
	missionType: QuestMission["missionType"];
	difficulty: QuestMission["difficulty"];
	skillNodeId: string | null;
	skillName: string | null;
	skillSlug: string | null;
	chapterNodeId: string | null;
	chapterName: string | null;
	conceptNodeId: string | null;
	conceptName: string | null;
	estimatedMinutes: number;
	challengeCount: number;
	maxXp: number;
	passThreshold: number;
	restrictsAssistanceDuringAttempt: boolean;
	status: MissionDisplayStatus;
	lockedReason: string | null;
	bestScore: number | null;
	latestScore: number | null;
	attemptsCount: number;
	activeAttemptId: string | null;
	lastAttemptedAt: string | null;
	packVersion: string | null;
	sortOrder: number;
}

export interface AttemptSummaryView {
	id: string;
	missionId: string;
	attemptNumber: number;
	status: "in_progress" | "submitted" | "evaluated";
	currentStage: MissionPlayerStage;
	currentQuestionIndex: number;
	version: number;
	isIndependent: boolean;
	isScoringEligible: boolean;
	isEquivalentRetry: boolean;
	parentAttemptId: string | null;
	usedHint: boolean;
	usedWorkedExample: boolean;
	usedReview: boolean;
	usedSimplerPractice: boolean;
	assistanceEvents: AttemptAssistanceEventJson[];
	responses: Record<string, unknown>;
	evaluatedChallengeIds: string[];
	score: number | null;
	passed: boolean;
	xpAwarded: number;
	xpCapNote: string | null;
	packId: string;
	packVersion: string | null;
	contentVersion: string | null;
	startedAt: string;
	submittedAt: string | null;
	lastSavedAt: string | null;
	evaluation: AttemptEvaluationJson | null;
}

export interface CheckpointAttemptQuotaInfo {
	maxAttemptsPerWeek: number;
	attemptsUsedThisWeek: number;
	attemptsRemainingThisWeek: number;
	weekStartDate: string;
	canAttemptNow: boolean;
	blockedReason: string | null;
}

export interface MissionSessionResponse {
	accessState: CareerQuestAccessState;
	mission: LearnerSafeMission;
	lockState: {
		isLocked: boolean;
		reason: string | null;
		prerequisiteChapterId: string | null;
		prerequisiteChapterName: string | null;
	};
	checkpointQuota: CheckpointAttemptQuotaInfo | null;
	activeAttempt: AttemptSummaryView | null;
	latestCompletedAttempt: AttemptSummaryView | null;
	attemptHistory: Array<{
		id: string;
		attemptNumber: number;
		status: string;
		score: number | null;
		passed: boolean;
		isIndependent: boolean;
		isScoringEligible: boolean;
		isEquivalentRetry: boolean;
		xpAwarded: number;
		startedAt: string;
		submittedAt: string | null;
	}>;
	nextRecommendedMission: MissionCatalogItem | null;
}

export interface ChallengeEvaluationResponse {
	attemptId: string;
	missionId: string;
	challengeId: string;
	version: number;
	currentStage: MissionPlayerStage;
	allChallengesEvaluated: boolean;
	evaluation: ChallengeEvaluationDetailJson;
	assessmentEligibility: {
		isIndependent: boolean;
		willCountTowardMastery: boolean;
		reason: string;
	};
	recommendedNextAction: string;
}

export interface MissionCompletionSummaryResponse {
	attempt: AttemptSummaryView;
	mission: {
		id: string;
		title: string;
		missionType: QuestMission["missionType"];
		skillNodeId: string | null;
		chapterNodeId: string | null;
		passThreshold: number;
	};
	scoring: {
		recordedToScoreLedger: boolean;
		scoreLedgerEntryId: string | null;
		freshnessRestored: boolean;
		masteryDelta: {
			skillNodeId: string | null;
			skillName: string | null;
			before: number | null;
			after: number | null;
			overallBefore: number;
			overallAfter: number;
		};
		readinessDelta: {
			before: number;
			after: number;
			preMentorBefore: number;
			preMentorAfter: number;
			mockInterviewUnlocked: boolean;
			newlyUnlockedMockInterview: boolean;
		};
	};
	xp: {
		awarded: number;
		baseXp: number;
		capApplied: boolean;
		capReason: string | null;
		xpTotal: number;
		dailyXpEarned: number;
		dailyXpCap: number;
		levelBefore: number;
		levelAfter: number;
	};
	achievements: {
		newlyEarned: AchievementsJson;
		totalEarned: number;
	};
	chapterProgress: {
		chapterNodeId: string | null;
		chapterName: string | null;
		completedMissions: number;
		totalMissions: number;
		checkpointAvailable: boolean;
		checkpointPassed: boolean;
		chapterCompleted: boolean;
	} | null;
	sprintSync: {
		synced: boolean;
		calendarDate: string;
		isActiveDay: boolean;
		newlyQualifiedActiveDay: boolean;
		currentStreak: number;
		longestStreak: number;
	};
	reviewUpdates: Array<{
		reviewItemId: string;
		conceptName: string;
		action: "scheduled" | "advanced" | "mastered" | "retained_assisted";
		nextReviewDate: string;
		intervalDays: number;
	}>;
	nextRecommendedMission: MissionCatalogItem | null;
}

export interface CareerRoadMilestoneView {
	id: string;
	level: number;
	title: string;
	xpRequired: number;
	rewardLabel: string;
	rewardDetail: string;
	reached: boolean;
	isCurrent: boolean;
}

export interface CareerRoadSummaryView {
	xpTotal: number;
	dailyXpEarned: number;
	dailyXpCap: number;
	dailyXpRemaining: number;
	currentLevel: number;
	currentLevelTitle: string;
	nextLevel: number | null;
	nextLevelTitle: string | null;
	nextLevelXpRequired: number | null;
	xpToNextLevel: number;
	progressPercentInLevel: number;
	milestones: CareerRoadMilestoneView[];
}

export interface TargetedReviewItemView {
	id: string;
	skillNodeId: string;
	skillName: string;
	skillSlug: string;
	chapterNodeId: string | null;
	chapterName: string | null;
	conceptNodeId: string | null;
	conceptName: string;
	missionId: string | null;
	source:
		| "diagnostic"
		| "quest_mission"
		| "chapter_checkpoint"
		| "skill_freshness"
		| "peer_interview"
		| "mentor_interview";
	priority: number;
	reason: string;
	status: "due" | "upcoming" | "completed";
	scheduledFor: string;
	intervalDays: number;
	consecutivePasses: number;
	masteryTargetPasses: number;
	lastReviewedAt: string | null;
	historyCount: number;
	latestHistory: ReviewHistoryEntryJson | null;
}

export interface DailyQuestView {
	dateDhaka: string;
	batchId: string | null;
	mission: MissionCatalogItem | null;
	completedToday: boolean;
	passedToday: boolean;
	xpAwardedToday: number;
	dailyQuestXpPotential: number;
	activeAttemptId: string | null;
	latestAttemptId: string | null;
	shareCardAvailable: boolean;
}

export interface DailyQuestShareCardView {
	dateDhaka: string;
	careerTrackName: string;
	skillName: string | null;
	chapterName: string | null;
	missionTitle: string;
	scoreBand: "Mastery" | "Proficient" | "Developing" | "Completed";
	score: number;
	passed: boolean;
	isIndependent: boolean;
	currentStreak: number;
	xpAwarded: number;
	completedAt: string;
}

export interface SkillMapChapterEnrichedView {
	chapterNodeId: string;
	name: string;
	slug: string;
	isCheckpointRequired: boolean;
	checkpointPassed: boolean;
	conceptCount: number;
	completedMissions: number;
	totalMissions: number;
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

export interface SkillMapNodeEnrichedView {
	skillNodeId: string;
	name: string;
	slug: string;
	weight: number;
	isMustHave: boolean;
	status: SkillMapStatus;
	masteryScore: number;
	masteryPercent: number | null;
	baseMastery: number;
	bestScore: number;
	freshnessFactor: number;
	freshnessStatus: "fresh" | "cooling" | "decayed" | "suspended";
	effectiveFreshnessStatus: EffectiveFreshnessStatus;
	decayDays: number;
	lastPracticedAt: string | null;
	assessmentsCount: number;
	checkpointPassed: boolean;
	requiredCheckpointTopicsCount: number;
	passedCheckpointTopicsCount: number;
	completedMissions: number;
	totalMissions: number;
	weakConcepts: Array<{
		conceptNodeId: string | null;
		name: string;
		reason: string;
		reviewItemId: string | null;
		dueDate: string | null;
	}>;
	unassessedConcepts: Array<{
		conceptNodeId: string;
		name: string;
		chapterNodeId: string;
		chapterName: string;
	}>;
	recommendedMission: MissionCatalogItem | null;
	dueReviewsCount: number;
	chapters: SkillMapChapterEnrichedView[];
}

export interface NormalizedMissionContent extends QuestMissionContentJson {
	challenges: QuestChallengeJson[];
}
