import { and, asc, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import {
	type CareerTrack,
	type RoleKnowledgePack,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import {
	type CvAssetJson,
	cvAssetJsonSchema,
	type Enrollment,
	enrollments,
	type OnboardingStateJson,
	onboardingStateJsonSchema,
} from "../../db/schema/enrollment.js";
import {
	type AttemptEvaluationJson,
	attemptEvaluationJsonSchema,
	type MissionAttempt,
	missionAttempts,
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import {
	type AllowedCvMimeType,
	cacheExtractedCvText,
	cvStorageService,
	DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
	deleteCachedCvText,
	extractRedactedCvText,
	getCachedCvText,
	isCvAssetExpired,
} from "../../lib/storage/index.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError, type ErrorDetail } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { DiagnosticSkillGapInput } from "../ai-gateway/prompts/registry.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../configuration/configuration.validation.js";
import { normalizeOnboardingState } from "../enrollment/enrollment.service.js";
import {
	type DiagnosticLifecycleStatus,
	type FreeDiagnosticEntitlement,
	loadEnrollmentDiagnosticContext,
} from "../enrollment/learner-journey.service.js";
import {
	clamp,
	getEnrollmentReadiness,
	parseNumeric,
	recalculateEnrollmentScoring,
	roundTo2,
	scoreLedgerService,
} from "../scoring/index.js";
import {
	buildLearnerDiagnosticAssessment,
	findLatestApprovedDiagnosticMissionForPack,
	type LearnerDiagnosticAssessment,
	resolveDiagnosticMissionConfig,
} from "./diagnose-config.service.js";
import type {
	GetCvQuery,
	SaveDiagnosticDraftBody,
	SubmitDiagnosticBody,
} from "./diagnose.validation.js";
import { runDiagnosticAnalysis } from "./diagnose-analysis.service.js";
import {
	mapPersistedDiagnosticReport,
	type MappedDiagnosticReport,
} from "./diagnose-report.mapper.js";

const INITIAL_ESTIMATE_DISCLAIMER =
	"This diagnostic result is an initial baseline estimate used to seed your Skill Map and Mastery starting point. It is not a professionally verified assessment or Readiness Passport.";

export interface LearnerDiagnosticChallenge {
	id: string;
	challengeType: QuestMission["content"]["challenges"][number]["challengeType"];
	prompt: string;
	options?: string[];
	maxPoints: number;
	skillNodeId: string | null;
	skillName: string | null;
}

export interface DiagnosticStatusResponse {
	enrollmentId: string;
	careerTrackId: string;
	accessTier: Enrollment["accessTier"];
	status: DiagnosticLifecycleStatus;
	analysisStatus: DiagnosticReport["analysisStatus"] | null;
	analysisStage: string | null;
	freeAttemptUsed: boolean;
	attemptId: string | null;
	currentStage: string | null;
	answeredCount: number;
	flaggedCount: number;
	totalQuestions: number;
	hasCvAttached: boolean;
	cvAsset: CvAssetJson | null;
	intakeProfileCompleted: boolean;
	onboardingCompleted: boolean;
	entitlement: FreeDiagnosticEntitlement;
	retryEligible: boolean;
	reportAvailable: boolean;
	startedAt: Date | null;
	submittedAt: Date | null;
}

export interface CvMetadataView {
	fileName: string;
	fileSize: number | null;
	mimeType: string | null;
	uploadedAt: string;
	expiresAt: string;
	accessMode: CvAssetJson["accessMode"] | null;
	isExpired?: boolean;
}

export interface UploadDiagnosticCvResponse {
	enrollmentId: string;
	cv: CvMetadataView;
	cvAsset: CvAssetJson;
	onboardingState: OnboardingStateJson;
	replacedPreviousCv: boolean;
	extractedPlainTextCached: boolean;
}

export interface GetDiagnosticCvResponse {
	enrollmentId: string;
	cv: CvMetadataView | null;
	downloadUrl?: string;
	downloadUrlExpiresAt?: string;
	onboardingState: OnboardingStateJson;
}

export interface DeleteDiagnosticCvResponse {
	enrollmentId: string;
	deleted: boolean;
	removedFileName: string;
	onboardingState: OnboardingStateJson;
}

export interface OnboardingCompletionStatus {
	onboardingState: OnboardingStateJson;
	careerTrackSelected: boolean;
	profileComplete: boolean;
	cvUploaded: boolean;
	cvExpired: boolean;
	onboardingCompleted: boolean;
	missingSteps: ErrorDetail[];
}

export interface LearnerDiagnosticAttemptSummary {
	id: string;
	enrollmentId: string;
	missionId: string;
	packId: string;
	attemptNumber: number;
	status: MissionAttempt["status"];
	currentStage: string;
	responses: Record<string, CanonicalDiagnosticResponse>;
	flaggedQuestionIds: string[];
	currentIndex: number;
	answeredCount: number;
	flaggedCount: number;
	totalQuestions: number;
	version: number;
	lastSavedAt: Date | null;
	startedAt: Date;
	submittedAt: Date | null;
}

export type CanonicalDiagnosticResponse =
	| {
			questionId: string;
			type: "text";
			text: string;
			updatedAt?: string;
	  }
	| {
			questionId: string;
			type: "single_choice";
			optionId: string;
			updatedAt?: string;
	  };

export interface DiagnosticSessionResponse {
	assessment: LearnerDiagnosticAssessment;
	attempt: LearnerDiagnosticAttemptSummary | null;
	onboardingCompleted: boolean;
	entitlement: FreeDiagnosticEntitlement;
}

export interface StartDiagnosticResponse {
	resumed: boolean;
	attempt: {
		id: string;
		enrollmentId: string;
		missionId: string;
		packId: string;
		attemptNumber: number;
		status: MissionAttempt["status"];
		currentStage: string;
		responses: Record<string, CanonicalDiagnosticResponse>;
		savedState: Record<string, unknown>;
		flaggedQuestionIds: string[];
		currentIndex: number;
		lastSavedAt: Date | null;
		version: number;
		startedAt: Date;
	};
	mission: {
		id: string;
		title: string;
		difficulty: QuestMission["difficulty"];
		contentVersion: string;
		missionBrief: string;
		totalChallenges: number;
		maxPoints: number;
		challenges: LearnerDiagnosticChallenge[];
	};
	hasCvAttached: boolean;
}

export interface SaveDiagnosticDraftResponse {
	attemptId: string;
	status: MissionAttempt["status"];
	currentStage: string;
	currentIndex: number;
	flaggedQuestionIds: string[];
	answeredCount: number;
	flaggedCount: number;
	totalChallenges: number;
	totalQuestions: number;
	responses: Record<string, CanonicalDiagnosticResponse>;
	lastSavedAt: Date;
	updatedAt: Date;
	version: number;
}

export interface DiagnosticReviewSummary {
	attemptId: string;
	status: MissionAttempt["status"];
	version: number;
	totalQuestions: number;
	answeredCount: number;
	unansweredCount: number;
	flaggedCount: number;
	unansweredQuestionNumbers: number[];
	flaggedQuestionNumbers: number[];
	canSubmit: true;
	warningMessage: string;
	questions: Array<{
		questionNumber: number;
		questionId: string;
		topic: string;
		areaId: string;
		answered: boolean;
		flagged: boolean;
		answerPreview: string | null;
	}>;
}

export interface ProcessingDiagnosticSubmission {
	status: "processing" | "completed";
	attemptId: string;
	reportId: string;
	analysisStatus: "processing" | "completed";
	analysisStage: "answers_received";
	answeredCount: number;
	totalQuestions: number;
	retryEligible: false;
	reportAvailable: false;
}

export interface DiagnosticSkillSeedItem {
	skillNodeId: string;
	name: string;
	slug: string;
	weight: number;
	isMustHave: boolean;
	seededScore: number;
	status: string;
}

export interface DiagnosticReportResponse {
	enrollmentId: string;
	attemptId: string;
	careerTrack: {
		id: string;
		name: string;
		slug: string;
		packId: string;
		packVersion: string;
	};
	isInitialEstimate: true;
	disclaimer: string;
	overallScore: number;
	submittedAt: Date | null;
	evaluation: {
		strength: string;
		improvementPoint: string;
		correctlyExplained: string[];
		missingOrIncorrect: string[];
		referenceExplanation: string;
		recommendedAction?: string;
	};
	skillGapReport: NonNullable<AttemptEvaluationJson["skillGapReport"]>;
	initialSkillMap: DiagnosticSkillSeedItem[];
	readinessBaseline: {
		overallMastery: number;
		preMentorScore: number;
		preMentorMaxPoints: number;
		readinessScore: number;
		mentorStatus: "pending" | "final";
	};
	recommendedJourney: {
		currentAccessTier: Enrollment["accessTier"];
		hasActivePaidPass: boolean;
		nextSteps: string[];
		prioritySkillIds: string[];
		requiredCheckpointsRemaining: number;
	};
	cvAsset: CvAssetJson | null;
	aiMetadata?: {
		provider: string;
		model: string;
		promptVersion: string;
		packId: string;
		packVersion: string;
	};
}

interface PgUniqueError {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function isPgUniqueViolation(err: unknown): boolean {
	if (typeof err !== "object" || err === null) {
		return false;
	}
	const pgErr = err as PgUniqueError;
	return (pgErr.code ?? pgErr.cause?.code) === "23505";
}

function resolveChallengeRootSkill(
	challengeId: string,
	missionSkillNodeId: string | null,
	rootSkills: readonly SkillNode[],
	explicitSkillNodeId?: string,
): SkillNode | null {
	if (explicitSkillNodeId) {
		const explicitMatch = rootSkills.find(
			(skill) => skill.id === explicitSkillNodeId,
		);
		if (explicitMatch) {
			return explicitMatch;
		}
	}

	const cleaned = challengeId.replace(/^diag:/i, "").toLowerCase();
	const exactMatch = rootSkills.find(
		(skill) => skill.slug.toLowerCase() === cleaned,
	);
	if (exactMatch) {
		return exactMatch;
	}

	const substringMatch = rootSkills.find((skill) =>
		cleaned.includes(skill.slug.toLowerCase()),
	);
	if (substringMatch) {
		return substringMatch;
	}

	if (missionSkillNodeId) {
		const byMissionSkill = rootSkills.find(
			(skill) => skill.id === missionSkillNodeId,
		);
		if (byMissionSkill) {
			return byMissionSkill;
		}
	}

	return null;
}

function sanitizeChallengesForLearner(
	mission: QuestMission,
	rootSkills: readonly SkillNode[],
): LearnerDiagnosticChallenge[] {
	return mission.content.challenges.map((challenge) => {
		const matchedSkill = resolveChallengeRootSkill(
			challenge.id,
			mission.skillNodeId,
			rootSkills,
			challenge.skillNodeId,
		);
		return {
			id: challenge.id,
			challengeType: challenge.challengeType,
			prompt: challenge.prompt,
			...(challenge.options ? { options: challenge.options } : {}),
			maxPoints: challenge.maxPoints,
			skillNodeId: matchedSkill?.id ?? null,
			skillName: matchedSkill?.name ?? null,
		};
	});
}

function extractStringResponses(
	raw: Record<string, unknown> | null | undefined,
): Record<string, string> {
	if (!raw || typeof raw !== "object") {
		return {};
	}
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "string") {
			result[key] = value;
		}
	}
	return result;
}

function normalizeCanonicalResponses(
	raw: Record<string, unknown> | null | undefined,
): Record<string, CanonicalDiagnosticResponse> {
	if (!raw || typeof raw !== "object") {
		return {};
	}

	const result: Record<string, CanonicalDiagnosticResponse> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "string") {
			const text = value.trim();
			if (text.length > 0) {
				result[key] = { questionId: key, type: "text", text };
			}
			continue;
		}
		if (!value || typeof value !== "object") {
			continue;
		}
		const candidate = value as Record<string, unknown>;
		if (candidate.type === "text" && typeof candidate.text === "string") {
			const text = candidate.text.trim();
			if (text.length > 0) {
				result[key] = {
					questionId: key,
					type: "text",
					text,
					...(typeof candidate.updatedAt === "string"
						? { updatedAt: candidate.updatedAt }
						: {}),
				};
			}
			continue;
		}
		if (
			candidate.type === "single_choice" &&
			typeof candidate.optionId === "string"
		) {
			const optionId = candidate.optionId.trim();
			if (optionId.length > 0) {
				result[key] = {
					questionId: key,
					type: "single_choice",
					optionId,
					...(typeof candidate.updatedAt === "string"
						? { updatedAt: candidate.updatedAt }
						: {}),
				};
			}
		}
	}
	return result;
}

async function findDiagnosticAttemptForEnrollment(
	enrollmentId: string,
): Promise<{
	attempt: MissionAttempt;
	mission: QuestMission;
} | null> {
	const db = getDb();
	const rows = await db
		.select({
			attempt: missionAttempts,
			mission: questMissions,
		})
		.from(missionAttempts)
		.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
		.where(
			and(
				eq(missionAttempts.enrollmentId, enrollmentId),
				eq(questMissions.missionType, "diagnostic"),
			),
		)
		.orderBy(desc(missionAttempts.createdAt))
		.limit(1);

	return rows[0] ?? null;
}

async function loadTrackRootSkills(
	careerTrackId: string,
): Promise<SkillNode[]> {
	const db = getDb();
	return db
		.select()
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, careerTrackId),
				eq(skillNodes.nodeType, "skill"),
				isNull(skillNodes.parentId),
			),
		)
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));
}

export function isProfileCompleted(enrollment: Enrollment): boolean {
	const onboarding = onboardingStateJsonSchema.parse(
		enrollment.onboardingState ?? {},
	);
	return Boolean(onboarding.profileCompletedAt);
}

function toSafeCvMetadata(
	cvAsset: CvAssetJson,
	options?: { includeIsExpired?: boolean; now?: Date },
): CvMetadataView {
	const metadata: CvMetadataView = {
		fileName: cvAsset.fileName,
		fileSize: cvAsset.fileSize ?? null,
		mimeType: cvAsset.mimeType ?? null,
		uploadedAt: cvAsset.uploadedAt,
		expiresAt: cvAsset.expiresAt,
		accessMode: cvAsset.accessMode ?? null,
	};

	if (options?.includeIsExpired) {
		metadata.isExpired = isCvAssetExpired(cvAsset, options.now);
	}

	return metadata;
}

/**
 * Computes authoritative onboarding completion state from PostgreSQL fields
 * (`careerTrackSelectedAt`, `profileCompletedAt`, `cvUploadedAt`, and non-expired CV
 * when the diagnostic has not started yet).
 */
export function getOnboardingCompletionStatus(
	enrollment: Enrollment,
	options?: { hasDiagnosticStarted?: boolean; now?: Date },
): OnboardingCompletionStatus {
	const now = options?.now ?? new Date();
	const hasDiagnosticStarted = options?.hasDiagnosticStarted ?? false;
	const onboardingState = normalizeOnboardingState(enrollment);

	const careerTrackSelected = Boolean(
		enrollment.careerTrackId && onboardingState.careerTrackSelectedAt,
	);
	const profileComplete = Boolean(onboardingState.profileCompletedAt);
	const cvExpired = enrollment.cvAsset
		? isCvAssetExpired(enrollment.cvAsset, now)
		: false;

	const cvUploaded = hasDiagnosticStarted
		? Boolean(onboardingState.cvUploadedAt)
		: Boolean(onboardingState.cvUploadedAt && enrollment.cvAsset && !cvExpired);

	const missingSteps: ErrorDetail[] = [];
	if (!careerTrackSelected) {
		missingSteps.push({
			path: "careerTrack",
			message: "Select a Career Track before starting the Skill Test.",
		});
	}
	if (!profileComplete) {
		missingSteps.push({
			path: "profile",
			message: "Complete your learner profile before starting the Skill Test.",
		});
	}
	if (!cvUploaded) {
		missingSteps.push({
			path: "cv",
			message: cvExpired
				? "Your uploaded CV has expired. Please upload a new PDF or DOCX CV before starting."
				: "Upload your CV (PDF or DOCX) before starting the Skill Test.",
		});
	}

	return {
		onboardingState,
		careerTrackSelected,
		profileComplete,
		cvUploaded,
		cvExpired,
		onboardingCompleted: missingSteps.length === 0,
		missingSteps,
	};
}

/**
 * Reusable domain guard verifying that Career Track selection, Profile completion,
 * and valid (non-expired) CV upload are all complete prior to Skill Test access.
 */
export function assertOnboardingCompleted(
	enrollment: Enrollment,
	options?: { hasDiagnosticStarted?: boolean; now?: Date },
): OnboardingCompletionStatus {
	const status = getOnboardingCompletionStatus(enrollment, options);
	if (!status.onboardingCompleted) {
		throw new AppError(
			403,
			"ONBOARDING_INCOMPLETE",
			"Complete your Career Track, learner profile, and CV upload before starting the Skill Test.",
			status.missingSteps,
		);
	}
	return status;
}

function buildIntakeSummaryText(
	enrollment: Enrollment,
	userProfile: {
		headline?: string;
		education?: string;
		experienceSummary?: string;
		existingSkills?: string[];
		previousTraining?: string;
	},
): string | undefined {
	const parts: string[] = [];
	const intake = enrollment.intakeProfile;

	if (intake?.targetRole) {
		parts.push(`Target Role: ${intake.targetRole}`);
	}
	if (intake?.weeklyStudyDays) {
		parts.push(
			`Weekly Study Schedule: ${intake.weeklyStudyDays} days/week (${intake.preferredPace ?? "standard"} pace)`,
		);
	}
	const skills =
		intake?.technicalSkills && intake.technicalSkills.length > 0
			? intake.technicalSkills
			: (intake?.selfReportedSkills ?? []);
	if (skills.length > 0) {
		parts.push(`Self-Reported Skills: ${skills.join(", ")}`);
	}
	if (intake?.goals) {
		parts.push(`Goals: ${intake.goals}`);
	}
	const education = intake?.educationalBackground ?? userProfile.education;
	if (education) {
		parts.push(`Education: ${education}`);
	}
	const experience = intake?.experience ?? userProfile.experienceSummary;
	if (experience) {
		parts.push(`Experience: ${experience}`);
	}
	const previousTraining =
		intake?.previousTraining ?? userProfile.previousTraining;
	if (previousTraining) {
		parts.push(`Previous Training: ${previousTraining}`);
	}
	if (
		userProfile.existingSkills &&
		userProfile.existingSkills.length > 0 &&
		skills.length === 0
	) {
		parts.push(`Profile Skills: ${userProfile.existingSkills.join(", ")}`);
	}
	if (enrollment.cvAsset) {
		parts.push(`Attached CV File: ${enrollment.cvAsset.fileName}`);
	}

	return parts.length > 0 ? parts.join("\n") : undefined;
}

function buildRecommendedJourney(params: {
	enrollment: Enrollment;
	careerTrack: CareerTrack;
	initialSkillMap: readonly DiagnosticSkillSeedItem[];
	requiredCheckpointsRemaining: number;
	aiPriorities: readonly string[];
}): DiagnosticReportResponse["recommendedJourney"] {
	const {
		enrollment,
		careerTrack,
		initialSkillMap,
		requiredCheckpointsRemaining,
		aiPriorities,
	} = params;

	const activePaidPass = hasActivePaidPass(enrollment);
	const prioritySkills = [...initialSkillMap]
		.sort(
			(a, b) =>
				Number(b.isMustHave) - Number(a.isMustHave) ||
				a.seededScore - b.seededScore,
		)
		.slice(0, 3);

	const nextSteps: string[] = [];

	if (!activePaidPass) {
		nextSteps.push(
			`Activate a 3-Month Pass to unlock your personalized weekly Sprint, Career Quest missions, Batch placement, Peer Mock Interviews, and AI Coach for ${careerTrack.name}.`,
		);
	} else {
		nextSteps.push(
			`Start your personalized weekly Sprint focusing on your top priority skills: ${prioritySkills.map((s) => s.name).join(", ") || careerTrack.name}.`,
		);
	}

	if (prioritySkills.length > 0) {
		nextSteps.push(
			`Prioritize weak or must-have areas first: ${prioritySkills.map((s) => `${s.name} (${s.seededScore}%)`).join(", ")}.`,
		);
	}

	if (requiredCheckpointsRemaining > 0) {
		nextSteps.push(
			`Complete all ${requiredCheckpointsRemaining} required Chapter Checkpoints and reach the Pre-Mentor Score threshold to unlock weekly Professional Mock Interviews.`,
		);
	}

	if (aiPriorities.length > 0 && aiPriorities[0]) {
		nextSteps.push(aiPriorities[0]);
	}

	return {
		currentAccessTier: enrollment.accessTier,
		hasActivePaidPass: activePaidPass,
		nextSteps,
		prioritySkillIds: prioritySkills.map((s) => s.skillNodeId),
		requiredCheckpointsRemaining,
	};
}

/**
 * Returns the learner's current Diagnose onboarding, assessment progress,
 * analysis lifecycle, and learner-level free diagnostic entitlement status.
 */
export async function getDiagnosticStatus(
	enrollment: Enrollment,
): Promise<DiagnosticStatusResponse> {
	const { onboarding, diagnostic, entitlement } =
		await loadEnrollmentDiagnosticContext(enrollment);

	return {
		enrollmentId: enrollment.id,
		careerTrackId: enrollment.careerTrackId,
		accessTier: enrollment.accessTier,
		status: diagnostic.status,
		analysisStatus: diagnostic.analysisStatus,
		analysisStage: diagnostic.analysisStage,
		freeAttemptUsed: entitlement.freeAttemptsUsed > 0,
		attemptId: diagnostic.attemptId,
		currentStage: diagnostic.currentStage,
		answeredCount: diagnostic.answeredCount,
		flaggedCount: diagnostic.flaggedCount,
		totalQuestions: diagnostic.totalQuestions,
		hasCvAttached: enrollment.cvAsset !== null && !onboarding.cvExpired,
		cvAsset: enrollment.cvAsset ?? null,
		intakeProfileCompleted: onboarding.profileComplete,
		onboardingCompleted: onboarding.onboardingCompleted,
		entitlement,
		retryEligible: diagnostic.retryEligible,
		reportAvailable: diagnostic.status === "completed",
		startedAt: diagnostic.startedAt,
		submittedAt: diagnostic.submittedAt,
	};
}

/**
 * Uploads a temporary CV with mandatory expiry, attaches it to `enrollments.cvAsset`,
 * updates `onboardingState.cvUploadedAt`, extracts/caches redacted compact text in Redis,
 * and records a sanitized audit log entry (Doc §5.1, Feature 2 Step 2, §12.1–§12.2, §12.7).
 */
export async function uploadDiagnosticCv(
	enrollment: Enrollment,
	file: Express.Multer.File | undefined,
): Promise<UploadDiagnosticCvResponse> {
	if (!file) {
		throw new AppError(
			422,
			"CV_FILE_REQUIRED",
			"Please upload a CV file (PDF or DOCX) under the 'cv' form field.",
		);
	}

	const uploadedAsset = await cvStorageService.uploadTemporaryCv({
		buffer: file.buffer,
		originalName: file.originalname,
		mimeType: file.mimetype,
		userId: enrollment.userId,
		enrollmentId: enrollment.id,
		careerTrackId: enrollment.careerTrackId,
		purpose: "diagnostic_temp",
	});

	// Best-effort extraction + PII redaction stored only ephemerally in Redis with matching CV TTL
	let extractedPlainTextCached = false;
	let finalCvAsset: CvAssetJson = uploadedAsset;
	const validatedMime = uploadedAsset.mimeType as AllowedCvMimeType | undefined;

	if (validatedMime) {
		const redactedText = await extractRedactedCvText(
			file.buffer,
			validatedMime,
		);
		if (redactedText) {
			const cacheResult = await cacheExtractedCvText(
				enrollment.id,
				redactedText,
				new Date(uploadedAsset.expiresAt),
			);
			extractedPlainTextCached = cacheResult.cached;
			if (cacheResult.cached) {
				finalCvAsset = cvAssetJsonSchema.parse({
					...uploadedAsset,
					extractedTextCacheKey: cacheResult.cacheKey,
					extractedTextDigest: cacheResult.digest,
				});
			}
		} else {
			await deleteCachedCvText(
				enrollment.id,
				enrollment.cvAsset?.extractedTextCacheKey,
			);
		}
	}

	const previousPublicId = enrollment.cvAsset?.cloudinaryPublicId ?? null;
	const replacedPreviousCv = Boolean(
		previousPublicId && previousPublicId !== finalCvAsset.cloudinaryPublicId,
	);

	const currentOnboarding = normalizeOnboardingState(enrollment);
	const nextOnboardingState: OnboardingStateJson = {
		...currentOnboarding,
		cvUploadedAt: finalCvAsset.uploadedAt,
	};

	const db = getDb();
	await db.transaction(async (tx) => {
		await tx
			.update(enrollments)
			.set({
				cvAsset: finalCvAsset,
				onboardingState: nextOnboardingState,
			})
			.where(eq(enrollments.id, enrollment.id));

		await recordAuditLog(
			{
				category: "security",
				actorUserId: enrollment.userId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: replacedPreviousCv ? "cv.replaced" : "cv.uploaded",
				metadata: {
					fileName: finalCvAsset.fileName,
					fileSize: finalCvAsset.fileSize ?? file.buffer.byteLength,
					mimeType: finalCvAsset.mimeType ?? null,
					accessMode: finalCvAsset.accessMode ?? null,
					expiresAt: finalCvAsset.expiresAt,
					replacedPreviousCv,
					extractedPlainTextCached,
				},
			},
			tx,
		);
	});

	// Best-effort cleanup of replaced temporary CV asset from object storage
	if (replacedPreviousCv && previousPublicId) {
		try {
			await cvStorageService.deleteTemporaryCv(previousPublicId);
		} catch (error) {
			console.warn(
				`[Diagnose] Could not delete previous CV asset "${previousPublicId}":`,
				error instanceof Error ? error.message : "Unknown error",
			);
		}
	}

	return {
		enrollmentId: enrollment.id,
		cv: toSafeCvMetadata(finalCvAsset),
		cvAsset: finalCvAsset,
		onboardingState: nextOnboardingState,
		replacedPreviousCv,
		extractedPlainTextCached,
	};
}

/**
 * Retrieves safe temporary CV metadata for an enrollment and optionally generates
 * a short-lived private signed download URL (`?includeDownloadUrl=true`).
 */
export async function getDiagnosticCv(
	enrollment: Enrollment,
	query: GetCvQuery,
): Promise<GetDiagnosticCvResponse> {
	const onboardingState = normalizeOnboardingState(enrollment);
	const cvAsset = enrollment.cvAsset;

	if (!cvAsset) {
		if (query.includeDownloadUrl) {
			throw new AppError(
				404,
				"CV_NOT_FOUND",
				"No CV file is attached to this enrollment.",
			);
		}
		return {
			enrollmentId: enrollment.id,
			cv: null,
			onboardingState,
		};
	}

	const now = new Date();
	const expired = isCvAssetExpired(cvAsset, now);
	if (query.includeDownloadUrl && expired) {
		throw new AppError(
			404,
			"CV_NOT_FOUND",
			"The attached CV file has expired. Please upload a new CV.",
		);
	}

	const cv = toSafeCvMetadata(cvAsset, { includeIsExpired: true, now });

	if (query.includeDownloadUrl) {
		const signed = await cvStorageService.getSignedCvDownloadUrl(
			cvAsset.cloudinaryPublicId,
			DEFAULT_CV_SIGNED_URL_TTL_SECONDS,
			{
				fileName: cvAsset.fileName,
				accessMode: cvAsset.accessMode,
			},
		);

		return {
			enrollmentId: enrollment.id,
			cv,
			downloadUrl: signed.url,
			downloadUrlExpiresAt: signed.expiresAt,
			onboardingState,
		};
	}

	return {
		enrollmentId: enrollment.id,
		cv,
		onboardingState,
	};
}

/**
 * Deletes the enrollment's temporary CV from storage and Redis cache.
 * Resets `onboardingState.cvUploadedAt` to `null` ONLY if no diagnostic attempt
 * has started yet so completed onboarding never regresses after test start.
 */
export async function deleteDiagnosticCv(
	enrollment: Enrollment,
): Promise<DeleteDiagnosticCvResponse> {
	const removedCv = enrollment.cvAsset;
	if (!removedCv) {
		throw new AppError(
			404,
			"CV_NOT_FOUND",
			"No CV file is attached to this enrollment.",
		);
	}

	const existingAttempt = await findDiagnosticAttemptForEnrollment(
		enrollment.id,
	);

	await cvStorageService.deleteTemporaryCv(removedCv.cloudinaryPublicId);
	await deleteCachedCvText(enrollment.id, removedCv.extractedTextCacheKey);

	const currentOnboarding = normalizeOnboardingState(enrollment);
	const hasDiagnosticAttempt = Boolean(existingAttempt);
	const nextOnboardingState: OnboardingStateJson = hasDiagnosticAttempt
		? {
				...currentOnboarding,
				cvUploadedAt: currentOnboarding.cvUploadedAt ?? removedCv.uploadedAt,
			}
		: {
				...currentOnboarding,
				cvUploadedAt: null,
			};

	const db = getDb();
	await db.transaction(async (tx) => {
		await tx
			.update(enrollments)
			.set({
				cvAsset: null,
				onboardingState: nextOnboardingState,
			})
			.where(eq(enrollments.id, enrollment.id));

		await recordAuditLog(
			{
				category: "security",
				actorUserId: enrollment.userId,
				targetType: "enrollment",
				targetId: enrollment.id,
				action: "cv.deleted",
				metadata: {
					fileName: removedCv.fileName,
					fileSize: removedCv.fileSize ?? null,
					mimeType: removedCv.mimeType ?? null,
					accessMode: removedCv.accessMode ?? null,
					diagnosticAttemptExists: hasDiagnosticAttempt,
					onboardingCvReset: !hasDiagnosticAttempt,
				},
			},
			tx,
		);
	});

	return {
		enrollmentId: enrollment.id,
		deleted: true,
		removedFileName: removedCv.fileName,
		onboardingState: nextOnboardingState,
	};
}

/**
 * Fetches the sanitized Skill Test session configuration, instructions, questions,
 * existing attempt snapshot (if any), and free entitlement status without creating
 * a premature attempt. Enforces `assertOnboardingCompleted` before exposing questions
 * and pins to the attempt's original `missionId` and `packId` once started.
 */
export async function getDiagnosticSession(
	enrollment: Enrollment,
): Promise<DiagnosticSessionResponse> {
	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);

	assertOnboardingCompleted(enrollment, {
		hasDiagnosticStarted: Boolean(existing),
	});

	const [resolvedConfig, diagContext] = await Promise.all([
		resolveDiagnosticMissionConfig(enrollment, existing?.attempt ?? null),
		loadEnrollmentDiagnosticContext(enrollment),
	]);

	const assessment = buildLearnerDiagnosticAssessment(resolvedConfig);

	const attempt: LearnerDiagnosticAttemptSummary | null = existing
		? {
				id: existing.attempt.id,
				enrollmentId: existing.attempt.enrollmentId,
				missionId: existing.attempt.missionId,
				packId: existing.attempt.packId,
				attemptNumber: existing.attempt.attemptNumber,
				status: existing.attempt.status,
				currentStage: existing.attempt.currentStage,
				responses: normalizeCanonicalResponses(existing.attempt.responses),
				flaggedQuestionIds: existing.attempt.flaggedQuestionIds ?? [],
				currentIndex: existing.attempt.currentQuestionIndex ?? 0,
				answeredCount: diagContext.diagnostic.answeredCount,
				flaggedCount: diagContext.diagnostic.flaggedCount,
				totalQuestions: assessment.questionCount,
				version: existing.attempt.version ?? 1,
				lastSavedAt: existing.attempt.lastSavedAt ?? null,
				startedAt: existing.attempt.startedAt,
				submittedAt: existing.attempt.submittedAt ?? null,
			}
		: null;

	return {
		assessment,
		attempt,
		onboardingCompleted: true,
		entitlement: diagContext.entitlement,
	};
}

/**
 * Starts or resumes the enrollment's single free Diagnostic Assessment (Doc §5.1 & Feature 2 Step 3).
 * Enforces the 1-free-attempt limit server-side (`409 DIAGNOSTIC_ALREADY_COMPLETED`).
 */
export async function startOrResumeDiagnostic(
	enrollment: Enrollment,
): Promise<StartDiagnosticResponse> {
	assertOnboardingCompleted(enrollment);
	const rootSkills = await loadTrackRootSkills(enrollment.careerTrackId);
	const db = getDb();

	return db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${enrollment.userId}))`,
		);

		const existingRows = await tx
			.select({
				attempt: missionAttempts,
				mission: questMissions,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(
				and(
					eq(missionAttempts.enrollmentId, enrollment.id),
					eq(questMissions.missionType, "diagnostic"),
				),
			)
			.orderBy(desc(missionAttempts.createdAt))
			.limit(1)
			.for("update");
		const existing = existingRows[0] ?? null;

		if (existing) {
			if (existing.attempt.status !== "in_progress") {
				throw new AppError(
					409,
					"DIAGNOSTIC_ALREADY_COMPLETED",
					"You have already completed the diagnostic assessment for this enrollment. View your Skill-Gap Report instead.",
				);
			}

			return {
				resumed: true,
				attempt: {
					id: existing.attempt.id,
					enrollmentId: existing.attempt.enrollmentId,
					missionId: existing.attempt.missionId,
					packId: existing.attempt.packId,
					attemptNumber: existing.attempt.attemptNumber,
					status: existing.attempt.status,
					currentStage: existing.attempt.currentStage,
					responses: normalizeCanonicalResponses(existing.attempt.responses),
					savedState: existing.attempt.savedState ?? {},
					flaggedQuestionIds: existing.attempt.flaggedQuestionIds ?? [],
					currentIndex: existing.attempt.currentQuestionIndex ?? 0,
					lastSavedAt: existing.attempt.lastSavedAt ?? null,
					version: existing.attempt.version ?? 1,
					startedAt: existing.attempt.startedAt,
				},
				mission: {
					id: existing.mission.id,
					title: existing.mission.title,
					difficulty: existing.mission.difficulty,
					contentVersion: existing.mission.contentVersion,
					missionBrief: existing.mission.content.missionBrief,
					totalChallenges: existing.mission.content.challenges.length,
					maxPoints: parseNumeric(existing.mission.maxPoints),
					challenges: sanitizeChallengesForLearner(existing.mission, rootSkills),
				},
				hasCvAttached: enrollment.cvAsset !== null,
			};
		}

		if (enrollment.accessTier === "free") {
			const quotaRows = await tx
				.select({ id: missionAttempts.id })
				.from(missionAttempts)
				.where(
					and(
						eq(missionAttempts.userId, enrollment.userId),
						ne(missionAttempts.enrollmentId, enrollment.id),
						or(
							eq(missionAttempts.status, "submitted"),
							eq(missionAttempts.status, "evaluated"),
						),
					),
				)
				.limit(1);
			if (quotaRows.length > 0) {
				throw new AppError(
					403,
					"FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED",
					"This learner has already used the one free diagnostic attempt.",
				);
			}
		}

		const { activePack } = await getActiveTrackWithPack(
			enrollment.careerTrackId,
		);
		const mission = await findLatestApprovedDiagnosticMissionForPack(
			enrollment.careerTrackId,
			activePack.id,
		);
		const now = new Date();

		try {
			const inserted = await tx
				.insert(missionAttempts)
				.values({
					enrollmentId: enrollment.id,
					userId: enrollment.userId,
					missionId: mission.id,
					packId: activePack.id,
					attemptNumber: 1,
					status: "in_progress",
					currentStage: "challenge",
					savedState: {},
					responses: {},
					flaggedQuestionIds: [],
					currentQuestionIndex: 0,
					lastSavedAt: now,
					version: 1,
					usedHint: false,
					usedWorkedExample: false,
					usedReview: false,
					isIndependent: true,
					isScoringEligible: true,
					passed: false,
					xpAwarded: 0,
				})
				.returning();
			const createdAttempt = inserted[0];
			if (!createdAttempt) {
				throw new AppError(
					500,
					"DIAGNOSTIC_START_FAILED",
					"Failed to start diagnostic assessment.",
				);
			}

			return {
				resumed: false,
				attempt: {
					id: createdAttempt.id,
					enrollmentId: createdAttempt.enrollmentId,
					missionId: createdAttempt.missionId,
					packId: createdAttempt.packId,
					attemptNumber: createdAttempt.attemptNumber,
					status: createdAttempt.status,
					currentStage: createdAttempt.currentStage,
					responses: {},
					savedState: {},
					flaggedQuestionIds: [],
					currentIndex: 0,
					lastSavedAt: now,
					version: 1,
					startedAt: createdAttempt.startedAt,
				},
				mission: {
					id: mission.id,
					title: mission.title,
					difficulty: mission.difficulty,
					contentVersion: mission.contentVersion,
					missionBrief: mission.content.missionBrief,
					totalChallenges: mission.content.challenges.length,
					maxPoints: parseNumeric(mission.maxPoints),
					challenges: sanitizeChallengesForLearner(mission, rootSkills),
				},
				hasCvAttached: enrollment.cvAsset !== null,
			};
		} catch (error) {
			if (isPgUniqueViolation(error)) {
				throw new AppError(
					409,
					"DIAGNOSTIC_ALREADY_COMPLETED",
					"A diagnostic attempt already exists for this enrollment.",
				);
			}
			throw error;
		}
	});
}

/**
 * Saves partial responses for an in-progress diagnostic assessment.
 */
export async function saveDiagnosticDraft(
	enrollment: Enrollment,
	input: SaveDiagnosticDraftBody,
): Promise<SaveDiagnosticDraftResponse> {
	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);
	if (!existing) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_STARTED",
			"No diagnostic assessment in progress. Start the diagnostic assessment first.",
		);
	}
	if (existing.attempt.status !== "in_progress") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"This diagnostic assessment has already been submitted and can no longer be edited.",
		);
	}

	const validChallengeIds = new Set(
		existing.mission.content.challenges.map((c) => c.id),
	);
	if (
		input.currentIndex !== undefined &&
		input.currentIndex >= existing.mission.content.challenges.length
	) {
		throw new AppError(
			422,
			"VALIDATION_ERROR",
			"currentIndex is outside the diagnostic question range.",
			[
				{
					path: "currentIndex",
					message: `currentIndex must be between 0 and ${existing.mission.content.challenges.length - 1}.`,
				},
			],
		);
	}

	const invalidKeys = Object.keys(input.responses ?? {}).filter(
		(key) => !validChallengeIds.has(key),
	);
	if (invalidKeys.length > 0) {
		throw new AppError(
			422,
			"INVALID_CHALLENGE_ID",
			"One or more response keys do not match challenges in this diagnostic assessment.",
			invalidKeys.map((key) => ({
				path: `responses.${key}`,
				message: `Unknown diagnostic challenge ID "${key}".`,
			})),
		);
	}

	for (const [key, value] of Object.entries(input.responses ?? {})) {
		if (typeof value === "object" && value !== null) {
			if (value.questionId !== key) {
				throw new AppError(
					422,
					"INVALID_CHALLENGE_ID",
					"Structured response questionId must match its response map key.",
					[
						{
							path: `responses.${key}.questionId`,
							message: `questionId must equal "${key}".`,
						},
					],
				);
			}
		}
	}

	const mergedResponses = normalizeCanonicalResponses(existing.attempt.responses);
	for (const [key, value] of Object.entries(input.responses ?? {})) {
		if (typeof value === "string") {
			if (value.trim().length === 0) {
				delete mergedResponses[key];
			} else {
				mergedResponses[key] = {
					questionId: key,
					type: "text",
					text: value.trim(),
				};
			}
			continue;
		}
		if (value.type === "text") {
			if (value.text.trim().length === 0) {
				delete mergedResponses[key];
			} else {
				mergedResponses[key] = {
					questionId: key,
					type: "text",
					text: value.text.trim(),
					...(value.updatedAt ? { updatedAt: value.updatedAt } : {}),
				};
			}
			continue;
		}
		if (value.optionId.trim().length > 0) {
			mergedResponses[key] = {
				questionId: key,
				type: "single_choice",
				optionId: value.optionId.trim(),
				...(value.updatedAt ? { updatedAt: value.updatedAt } : {}),
			};
		}
	}

	const invalidFlagIds = (input.flaggedQuestionIds ?? []).filter(
		(id) => !validChallengeIds.has(id),
	);
	if (invalidFlagIds.length > 0) {
		throw new AppError(
			422,
			"INVALID_CHALLENGE_ID",
			"One or more flagged question IDs do not match this diagnostic assessment.",
			invalidFlagIds.map((id) => ({
				path: "flaggedQuestionIds",
				message: `Unknown diagnostic challenge ID "${id}".`,
			})),
		);
	}
	const flaggedQuestionIds = Array.from(
		new Set(input.flaggedQuestionIds ?? existing.attempt.flaggedQuestionIds ?? []),
	);

	const lastSavedAt = new Date();
	const mergedSavedState: Record<string, unknown> = {
		...(existing.attempt.savedState ?? {}),
		...(input.savedState ?? {}),
	};

	const db = getDb();
	const updatedRows = await db
		.update(missionAttempts)
		.set({
			responses: mergedResponses,
			savedState: mergedSavedState,
			flaggedQuestionIds,
			currentQuestionIndex:
				input.currentIndex ?? existing.attempt.currentQuestionIndex ?? 0,
			...(input.currentStage ? { currentStage: input.currentStage } : {}),
			lastSavedAt,
			version: sql`${missionAttempts.version} + 1`,
		})
		.where(
			and(
				eq(missionAttempts.id, existing.attempt.id),
				eq(missionAttempts.status, "in_progress"),
				input.expectedVersion !== undefined
					? eq(missionAttempts.version, input.expectedVersion)
					: sql`true`,
			),
		)
		.returning();

	const updated = updatedRows[0];
	if (!updated) {
		if (
			input.expectedVersion !== undefined &&
			input.expectedVersion !== (existing.attempt.version ?? 1)
		) {
			throw new AppError(
				409,
				"DRAFT_VERSION_CONFLICT",
				"Diagnostic draft changed in another tab. Reload the latest session state.",
				[
					{
						path: "expectedVersion",
						message: `Latest server version is ${existing.attempt.version ?? 1}.`,
					},
				],
			);
		}
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"This diagnostic assessment was already submitted.",
		);
	}

	const answeredCount = existing.mission.content.challenges.filter(
		(c) => mergedResponses[c.id] !== undefined,
	).length;
	const totalQuestions = existing.mission.content.challenges.length;
	const currentIndex =
		input.currentIndex ?? existing.attempt.currentQuestionIndex ?? 0;

	return {
		attemptId: updated.id,
		status: updated.status,
		currentStage: updated.currentStage,
		currentIndex,
		flaggedQuestionIds,
		answeredCount,
		flaggedCount: flaggedQuestionIds.length,
		totalChallenges: totalQuestions,
		totalQuestions,
		responses: mergedResponses,
		lastSavedAt,
		updatedAt: updated.updatedAt,
		version: updated.version,
	};
}

export async function getDiagnosticReviewSummary(
	enrollment: Enrollment,
): Promise<DiagnosticReviewSummary> {
	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);
	if (!existing) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_STARTED",
			"No diagnostic assessment in progress.",
		);
	}
	if (existing.attempt.status !== "in_progress") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"This diagnostic assessment has already been submitted.",
		);
	}

	const responses = normalizeCanonicalResponses(existing.attempt.responses);
	const flaggedIds = new Set(existing.attempt.flaggedQuestionIds ?? []);
	const questions = existing.mission.content.challenges.map(
		(challenge, index) => {
			const answer = responses[challenge.id];
			let answerPreview: string | null = null;
			if (answer) {
				const rawText =
					answer.type === "text" ? answer.text : answer.optionId;
				answerPreview =
					rawText.length > 120 ? `${rawText.slice(0, 117)}...` : rawText;
			}
			return {
				questionNumber: index + 1,
				questionId: challenge.id,
				topic: challenge.topic ?? challenge.prompt,
				areaId: challenge.areaId ?? "general",
				answered: answer !== undefined,
				flagged: flaggedIds.has(challenge.id),
				answerPreview,
			};
		},
	);
	const answeredCount = questions.filter((question) => question.answered).length;
	const flaggedCount = questions.filter((question) => question.flagged).length;

	return {
		attemptId: existing.attempt.id,
		status: existing.attempt.status,
		version: existing.attempt.version ?? 1,
		totalQuestions: questions.length,
		answeredCount,
		unansweredCount: questions.length - answeredCount,
		flaggedCount,
		unansweredQuestionNumbers: questions
			.filter((question) => !question.answered)
			.map((question) => question.questionNumber),
		flaggedQuestionNumbers: questions
			.filter((question) => question.flagged)
			.map((question) => question.questionNumber),
		canSubmit: true,
		warningMessage:
			"This is your one free diagnostic attempt. Submitting prevents answer edits and retakes.",
		questions,
	};
}

/**
 * Locks the diagnostic attempt and creates the immutable submitted/report-processing
 * boundary. Analysis orchestration is completed in Phase 09.
 */
export async function submitDiagnosticAssessment(
	enrollment: Enrollment,
	input: SubmitDiagnosticBody,
): Promise<ProcessingDiagnosticSubmission> {
	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);
	if (!existing) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_STARTED",
			"No diagnostic assessment in progress.",
		);
	}

	if (existing.attempt.status === "evaluated") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"This diagnostic assessment has already been submitted.",
			[{ path: "report", message: "A completed diagnostic report is available." }],
		);
	}
	if (existing.attempt.status === "submitted") {
		const report = await getDb()
			.select()
			.from(diagnosticReports)
			.where(eq(diagnosticReports.attemptId, existing.attempt.id))
			.limit(1);
		if (report[0]?.analysisStatus === "failed") {
			throw new AppError(
				409,
				"ANALYSIS_FAILED_USE_RETRY",
				"Diagnostic analysis failed. Use the retry-analysis endpoint.",
			);
		}
		if (report[0]) {
			return {
				status: "processing",
				attemptId: existing.attempt.id,
				reportId: report[0].id,
				analysisStatus: "processing",
				analysisStage: "answers_received",
				answeredCount: report[0].answeredCount,
				totalQuestions: report[0].totalQuestions,
				retryEligible: false,
				reportAvailable: false,
			};
		}
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"This diagnostic assessment is already submitted.",
		);
	}

	const validChallengeIds = new Set(
		existing.mission.content.challenges.map((challenge) => challenge.id),
	);
	const invalidResponseIds = Object.keys(input.responses ?? {}).filter(
		(id) => !validChallengeIds.has(id),
	);
	if (invalidResponseIds.length > 0) {
		throw new AppError(
			422,
			"INVALID_CHALLENGE_ID",
			"One or more submitted response IDs are invalid.",
			invalidResponseIds.map((id) => ({
				path: `responses.${id}`,
				message: `Unknown diagnostic challenge ID "${id}".`,
			})),
		);
	}
	const invalidFlagIds = (input.flaggedQuestionIds ?? []).filter(
		(id) => !validChallengeIds.has(id),
	);
	if (invalidFlagIds.length > 0) {
		throw new AppError(
			422,
			"INVALID_CHALLENGE_ID",
			"One or more flagged question IDs are invalid.",
			invalidFlagIds.map((id) => ({
				path: "flaggedQuestionIds",
				message: `Unknown diagnostic challenge ID "${id}".`,
			})),
		);
	}

	const finalResponses = normalizeCanonicalResponses(existing.attempt.responses);
	for (const [id, value] of Object.entries(input.responses ?? {})) {
		if (typeof value === "string") {
			if (value.trim()) {
				finalResponses[id] = {
					questionId: id,
					type: "text",
					text: value.trim(),
				};
			} else {
				delete finalResponses[id];
			}
		} else if (value.type === "text") {
			if (value.text.trim()) {
				finalResponses[id] = {
					questionId: id,
					type: "text",
					text: value.text.trim(),
					...(value.updatedAt ? { updatedAt: value.updatedAt } : {}),
				};
			} else {
				delete finalResponses[id];
			}
		} else if (value.optionId.trim()) {
			finalResponses[id] = {
				questionId: id,
				type: "single_choice",
				optionId: value.optionId.trim(),
				...(value.updatedAt ? { updatedAt: value.updatedAt } : {}),
			};
		}
	}

	const flaggedQuestionIds = Array.from(
		new Set(input.flaggedQuestionIds ?? existing.attempt.flaggedQuestionIds ?? []),
	);
	const answeredCount = existing.mission.content.challenges.filter(
		(challenge) => finalResponses[challenge.id] !== undefined,
	).length;
	const totalQuestions = existing.mission.content.challenges.length;
	const skippedQuestionNumbers = existing.mission.content.challenges
		.map((challenge, index) =>
			finalResponses[challenge.id] === undefined ? index + 1 : null,
		)
		.filter((number): number is number => number !== null);

	const db = getDb();
	const { activePack } = await getActiveTrackWithPack(
		enrollment.careerTrackId,
	);

	const submitted = await db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${enrollment.userId}))`,
		);

		const quotaRows = await tx
			.select({ id: missionAttempts.id })
			.from(missionAttempts)
			.where(
				and(
					eq(missionAttempts.userId, enrollment.userId),
					ne(missionAttempts.enrollmentId, enrollment.id),
					or(
						eq(missionAttempts.status, "submitted"),
						eq(missionAttempts.status, "evaluated"),
					),
				),
			)
			.limit(1);
		if (quotaRows.length > 0) {
			throw new AppError(
				403,
				"FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED",
				"This learner has already used the one free diagnostic attempt.",
			);
		}

		const now = new Date();
		const updatedRows = await tx
			.update(missionAttempts)
			.set({
				status: "submitted",
				currentStage: "submitted",
				responses: finalResponses,
				flaggedQuestionIds,
				submittedAt: now,
				lastSavedAt: now,
				version: sql`${missionAttempts.version} + 1`,
			})
			.where(
				and(
					eq(missionAttempts.id, existing.attempt.id),
					eq(missionAttempts.status, "in_progress"),
				),
			)
			.returning({ id: missionAttempts.id });
		if (!updatedRows[0]) {
			throw new AppError(
				409,
				"DIAGNOSTIC_ALREADY_COMPLETED",
				"This diagnostic assessment was already submitted.",
			);
		}

		const reportRows = await tx
			.insert(diagnosticReports)
			.values({
				enrollmentId: enrollment.id,
				userId: enrollment.userId,
				careerTrackId: enrollment.careerTrackId,
				attemptId: existing.attempt.id,
				packId: existing.attempt.packId,
				packVersion: activePack.version,
				scoringGuideRef: existing.mission.content.scoringGuideRef ?? null,
				promptVersion: "1.0.0",
				analysisStatus: "processing",
				analysisStage: "answers_received",
				analysisAttempts: 1,
				answeredCount,
				totalQuestions,
				skippedQuestionNumbers,
			})
			.returning({
				id: diagnosticReports.id,
			});

		return reportRows[0];
	});

	if (!submitted) {
		throw new AppError(
			500,
			"DIAGNOSTIC_SUBMISSION_FAILED",
			"Failed to create the diagnostic report.",
		);
	}

	const analyzed = await runDiagnosticAnalysis({
		enrollment,
		attemptId: existing.attempt.id,
		reportId: submitted.id,
	});

	return {
		status: analyzed.analysisStatus === "completed" ? "completed" : "processing",
		attemptId: existing.attempt.id,
		reportId: submitted.id,
		analysisStatus:
			analyzed.analysisStatus === "completed" ? "completed" : "processing",
		analysisStage: "answers_received",
		answeredCount,
		totalQuestions,
		retryEligible: false,
		reportAvailable: false,
	};
}

/**
 * Submits the learner's diagnostic assessment, generates the AI Skill-Gap Report via
 * the AI Gateway (Zod-validated + grounded in the active Role Knowledge Pack), appends
 * per-skill `diagnostic` Score Ledger entries, and seeds the initial Skill Map & Mastery
 * via Stage 5's `recalculateEnrollmentScoring` (Doc §5.1, Feature 2 Steps 3–5).
 */
export async function submitDiagnosticAssessmentLegacy(
	enrollment: Enrollment,
	input: SubmitDiagnosticBody,
): Promise<DiagnosticReportResponse> {
	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);
	if (!existing) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_STARTED",
			"No diagnostic assessment in progress. Start the diagnostic assessment first.",
		);
	}
	if (existing.attempt.status !== "in_progress") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ALREADY_COMPLETED",
			"You have already completed the diagnostic assessment for this enrollment. View your Skill-Gap Report instead.",
		);
	}

	const { attempt, mission } = existing;
	const validChallengeIds = new Set(
		mission.content.challenges.map((c) => c.id),
	);

	if (input.responses) {
		const invalidKeys = Object.keys(input.responses).filter(
			(key) => !validChallengeIds.has(key),
		);
		if (invalidKeys.length > 0) {
			throw new AppError(
				422,
				"INVALID_CHALLENGE_ID",
				"One or more response keys do not match challenges in this diagnostic assessment.",
				invalidKeys.map((key) => ({
					path: `responses.${key}`,
					message: `Unknown diagnostic challenge ID "${key}".`,
				})),
			);
		}
	}

	const canonicalResponses = normalizeCanonicalResponses(attempt.responses);
	for (const [id, value] of Object.entries(input.responses ?? {})) {
		if (typeof value === "string") {
			if (value.trim()) {
				canonicalResponses[id] = {
					questionId: id,
					type: "text",
					text: value.trim(),
				};
			} else {
				delete canonicalResponses[id];
			}
		} else if (value.type === "text") {
			if (value.text.trim()) {
				canonicalResponses[id] = {
					questionId: id,
					type: "text",
					text: value.text.trim(),
				};
			} else {
				delete canonicalResponses[id];
			}
		} else if (value.optionId.trim()) {
			canonicalResponses[id] = {
				questionId: id,
				type: "single_choice",
				optionId: value.optionId.trim(),
			};
		}
	}
	const finalResponses: Record<string, string> = {};
	for (const [id, response] of Object.entries(canonicalResponses)) {
		finalResponses[id] =
			response.type === "text" ? response.text : response.optionId;
	}

	const missingDetails: ErrorDetail[] = [];
	for (const challenge of mission.content.challenges) {
		const answer = finalResponses[challenge.id];
		if (!answer || answer.trim().length === 0) {
			missingDetails.push({
				path: `responses.${challenge.id}`,
				message: `An answer is required for challenge "${challenge.id}".`,
			});
		}
	}

	if (missingDetails.length > 0) {
		throw new AppError(
			422,
			"INCOMPLETE_DIAGNOSTIC_RESPONSES",
			"Please answer all diagnostic assessment questions before submitting.",
			missingDetails,
		);
	}

	const db = getDb();
	const [{ careerTrack, activePack }, rootSkills, userRows] = await Promise.all(
		[
			getActiveTrackWithPack(enrollment.careerTrackId),
			loadTrackRootSkills(enrollment.careerTrackId),
			db
				.select({ profile: users.profile })
				.from(users)
				.where(eq(users.id, enrollment.userId))
				.limit(1),
		],
	);

	const rootSkillById = new Map<string, SkillNode>(
		rootSkills.map((skill) => [skill.id, skill]),
	);
	const assessedRootSkillIds = new Set<string>();

	const answeredQuestions: DiagnosticSkillGapInput["answeredQuestions"] =
		mission.content.challenges.flatMap((challenge, index) => {
			const matchedSkill = resolveChallengeRootSkill(
				challenge.id,
				mission.skillNodeId,
				rootSkills,
				challenge.skillNodeId,
			);
			if (matchedSkill) {
				assessedRootSkillIds.add(matchedSkill.id);
			}
			const learnerAnswer = finalResponses[challenge.id];
			if (!matchedSkill || !learnerAnswer?.trim()) return [];
			return [{
				questionId: challenge.id,
				questionNumber: index + 1,
				skillNodeId: matchedSkill.id,
				areaId: challenge.areaId ?? "general",
				topic: challenge.topic ?? challenge.prompt,
				prompt: challenge.prompt,
				learnerAnswer,
				referenceAnswer: challenge.referenceAnswer,
				requiredConcepts: challenge.requiredConcepts,
				commonMisconceptions: challenge.commonMisconceptions,
			}];
		});

	const redisCachedCvText = await getCachedCvText(
		enrollment.id,
		enrollment.cvAsset?.extractedTextCacheKey,
	);
	const legacyCachedCvText =
		typeof attempt.savedState?.extractedCvText === "string"
			? attempt.savedState.extractedCvText
			: undefined;
	const cachedCvText = redisCachedCvText ?? legacyCachedCvText;

	const aiInput: DiagnosticSkillGapInput = {
		careerTrackTitle: careerTrack.name,
		intakeSummary: buildIntakeSummaryText(
			enrollment,
			userRows[0]?.profile ?? {},
		),
		cvText: input.cvText ?? cachedCvText,
		assessmentAreas:
			mission.content.assessmentAreas?.map((area) => ({
				id: area.id,
				skillNodeId: area.skillNodeId ?? null,
				title: area.title,
				description: area.description,
			})) ?? [],
		answeredQuestions,
		unansweredQuestions: mission.content.challenges
			.map((challenge, index) =>
				answeredQuestions.some((question) => question.questionId === challenge.id)
					? null
					: {
							questionId: challenge.id,
							questionNumber: index + 1,
							skillNodeId: challenge.skillNodeId ?? null,
							areaId: challenge.areaId ?? "general",
							topic: challenge.topic ?? challenge.prompt,
						},
			)
			.filter((question) => question !== null),
	};

	const aiResult = await aiGatewayService.executeWorkflow({
		workflow: "diagnostic_skill_gap",
		actorUserId: enrollment.userId,
		careerTrackId: enrollment.careerTrackId,
		enrollmentId: enrollment.id,
		input: aiInput,
		ragOptions: {
			skillNodeIds: rootSkills.map((s) => s.id),
			maxSkillNodes: 50,
			maxMissions: 3,
		},
	});

	// Mandatory server-side validation before writing any Score Ledger rows (AGENTS.md §1)
	const legacyV1Shape = {
		score: aiResult.data.overallScore ?? 0,
		correctlyExplained:
			aiResult.data.correctlyExplained ??
			aiResult.data.questionEvaluations.flatMap((item) =>
				item.correctlyExplained,
			),
		missingOrIncorrect:
			aiResult.data.missingOrIncorrect ??
			aiResult.data.questionEvaluations.flatMap((item) =>
				item.missingOrIncorrect,
			),
		strength:
			aiResult.data.strength ?? aiResult.data.findings.strengths.detail,
		improvementPoint:
			aiResult.data.improvementPoint ??
			aiResult.data.findings.needsImprovement.detail,
		referenceExplanation:
			aiResult.data.referenceExplanation ??
			aiResult.data.findings.missingConcept.detail,
		recommendedAction: aiResult.data.priorities[0]?.practiceNext,
		skillGapReport: {
			strengths:
				aiResult.data.strengths ?? [aiResult.data.findings.strengths.detail],
			weakConcepts:
				aiResult.data.weakConcepts ??
				[aiResult.data.findings.needsImprovement.detail],
			missingKnowledge:
				aiResult.data.missingKnowledge ??
				[aiResult.data.findings.missingConcept.detail],
			communicationNotes:
				aiResult.data.communicationNotes ??
				[aiResult.data.findings.communication.detail],
			recommendedPriorities:
				aiResult.data.recommendedPriorities ??
				aiResult.data.priorities.map((priority) => priority.title),
			skillSeedScores: aiResult.data.skillSeedScores,
		},
	};
	const parsedEvaluation = attemptEvaluationJsonSchema.safeParse(legacyV1Shape);
	if (!parsedEvaluation.success || !parsedEvaluation.data.skillGapReport) {
		throw new AppError(
			502,
			"AI_OUTPUT_VALIDATION_FAILED",
			"Diagnostic AI evaluation failed server-side validation.",
		);
	}

	const overallScore = roundTo2(clamp(parsedEvaluation.data.score, 0, 100));
	const sanitizedSeedScores: Record<string, number> = {};

	for (const [skillId, rawScore] of Object.entries(
		parsedEvaluation.data.skillGapReport.skillSeedScores,
	)) {
		if (!rootSkillById.has(skillId)) {
			continue;
		}
		sanitizedSeedScores[skillId] = roundTo2(clamp(rawScore, 0, 100));
	}

	// Ensure every root skill assessed in the diagnostic mission receives a valid baseline seed score
	const targetSkillIdsToEnsure =
		assessedRootSkillIds.size > 0
			? Array.from(assessedRootSkillIds)
			: rootSkills.map((s) => s.id);

	for (const skillId of targetSkillIdsToEnsure) {
		if (sanitizedSeedScores[skillId] === undefined) {
			sanitizedSeedScores[skillId] = overallScore;
		}
	}

	const validatedSkillGapReport = {
		...parsedEvaluation.data.skillGapReport,
		skillSeedScores: sanitizedSeedScores,
	};

	const validatedEvaluation: AttemptEvaluationJson = {
		...parsedEvaluation.data,
		score: overallScore,
		skillGapReport: validatedSkillGapReport,
	};

	const [scoringWeightsConfig, freshnessRulesConfig] = await Promise.all([
		getActiveConfiguration("scoring_weights", enrollment.careerTrackId),
		getActiveConfiguration("freshness_rules", enrollment.careerTrackId).catch(
			() => null,
		),
	]);

	const passMin =
		freshnessRulesConfig?.payload.restoreOnPassScoreMin ??
		DEFAULT_CONFIGURATION_PAYLOADS.freshness_rules.restoreOnPassScoreMin;

	const submittedAt = new Date();

	// Atomic transaction: finalize attempt, write append-only diagnostic Score Ledger entries,
	// and recalculate Enrollment Skill Map & Readiness caches sequentially on tx.
	const recalcResult = await db.transaction(async (tx) => {
		const finalizedRows = await tx
			.update(missionAttempts)
			.set({
				status: "evaluated",
				currentStage: "completed",
				packId: aiResult.metadata.packId,
				responses: finalResponses,
				isIndependent: true,
				isScoringEligible: true,
				score: overallScore.toFixed(2),
				passed: overallScore >= passMin,
				xpAwarded: 0,
				aiEvaluation: validatedEvaluation,
				submittedAt,
			})
			.where(
				and(
					eq(missionAttempts.id, attempt.id),
					eq(missionAttempts.status, "in_progress"),
				),
			)
			.returning({ id: missionAttempts.id });

		if (!finalizedRows[0]) {
			throw new AppError(
				409,
				"DIAGNOSTIC_ALREADY_COMPLETED",
				"This diagnostic assessment has already been submitted.",
			);
		}

		for (const [skillNodeId, seedScore] of Object.entries(
			sanitizedSeedScores,
		)) {
			const skillName = rootSkillById.get(skillNodeId)?.name ?? "Track Skill";
			await scoreLedgerService.appendLedgerEntry(
				{
					enrollmentId: enrollment.id,
					userId: enrollment.userId,
					careerTrackId: enrollment.careerTrackId,
					configId: scoringWeightsConfig.id,
					packId: aiResult.metadata.packId,
					skillNodeId,
					eventType: "diagnostic",
					missionAttemptId: attempt.id,
					normalizedScore: seedScore,
					pointsDelta: 0,
					evidence: {
						summary: `Initial diagnostic baseline estimate for ${skillName} (${seedScore}%).`,
						packVersion: aiResult.metadata.packVersion,
						calculationInputs: {
							source: "diagnose",
							isInitialEstimate: true,
							overallDiagnosticScore: overallScore,
							promptVersion: aiResult.metadata.promptVersion,
							provider: aiResult.metadata.provider,
						},
					},
				},
				tx,
			);
		}

		return recalculateEnrollmentScoring(enrollment.id, {
			asOfDate: submittedAt,
			dbOrTx: tx,
		});
	});

	const initialSkillMap = buildInitialSkillMapItems(
		rootSkills,
		activePack,
		sanitizedSeedScores,
		recalcResult.snapshot.mastery.skills,
	);

	const requiredCheckpointsRemaining =
		recalcResult.snapshot.mastery.missingCheckpointTopicIds.length;

	return {
		enrollmentId: enrollment.id,
		attemptId: attempt.id,
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			slug: careerTrack.slug,
			packId: aiResult.metadata.packId,
			packVersion: aiResult.metadata.packVersion,
		},
		isInitialEstimate: true,
		disclaimer: INITIAL_ESTIMATE_DISCLAIMER,
		overallScore,
		submittedAt,
		evaluation: {
			strength: validatedEvaluation.strength,
			improvementPoint: validatedEvaluation.improvementPoint,
			correctlyExplained: validatedEvaluation.correctlyExplained,
			missingOrIncorrect: validatedEvaluation.missingOrIncorrect,
			referenceExplanation: validatedEvaluation.referenceExplanation,
			recommendedAction: validatedEvaluation.recommendedAction,
		},
		skillGapReport: validatedSkillGapReport,
		initialSkillMap,
		readinessBaseline: {
			overallMastery: roundTo2(recalcResult.snapshot.mastery.overallMastery),
			preMentorScore: recalcResult.snapshot.scores.preMentorScore,
			preMentorMaxPoints: recalcResult.snapshot.scores.preMentorMaxPoints,
			readinessScore: recalcResult.snapshot.scores.readinessScore,
			mentorStatus: recalcResult.snapshot.mentor.status,
		},
		recommendedJourney: buildRecommendedJourney({
			enrollment,
			careerTrack,
			initialSkillMap,
			requiredCheckpointsRemaining,
			aiPriorities: validatedSkillGapReport.recommendedPriorities,
		}),
		cvAsset: enrollment.cvAsset ?? null,
		aiMetadata: {
			provider: aiResult.metadata.provider,
			model: aiResult.metadata.model,
			promptVersion: aiResult.metadata.promptVersion,
			packId: aiResult.metadata.packId,
			packVersion: aiResult.metadata.packVersion,
		},
	};
}

function buildInitialSkillMapItems(
	rootSkills: readonly SkillNode[],
	activePack: RoleKnowledgePack | null,
	seedScores: Readonly<Record<string, number>>,
	masterySkills: ReadonlyArray<{
		skillNodeId: string;
		status: string;
		effectiveMastery: number;
	}>,
): DiagnosticSkillSeedItem[] {
	const masteryById = new Map(masterySkills.map((s) => [s.skillNodeId, s]));

	return rootSkills.map((skill) => {
		const seeded = seedScores[skill.id];
		const masteryEntry = masteryById.get(skill.id);
		const packWeight = activePack?.skillWeights?.[skill.id];
		const weight =
			typeof packWeight === "number" && Number.isFinite(packWeight)
				? packWeight
				: parseNumeric(skill.weight);

		return {
			skillNodeId: skill.id,
			name: skill.name,
			slug: skill.slug,
			weight,
			isMustHave:
				skill.isMustHave ||
				(activePack?.mustHaveSkillIds?.includes(skill.id) ?? false),
			seededScore: seeded ?? roundTo2(masteryEntry?.effectiveMastery ?? 0),
			status: masteryEntry?.status ?? "not_assessed",
		};
	});
}

/**
 * Retrieves the completed Diagnostic Skill-Gap Report, initial Skill Map, and
 * recommended preparation journey for an enrollment (Doc §5.1 & Feature 2 Steps 4–5).
 */
export async function getDiagnosticReport(
	enrollment: Enrollment,
): Promise<DiagnosticReportResponse | MappedDiagnosticReport> {
	const persistedRows = await getDb()
		.select()
		.from(diagnosticReports)
		.where(eq(diagnosticReports.enrollmentId, enrollment.id))
		.limit(1);
	const persisted = persistedRows[0];
	if (persisted) {
		if (persisted.analysisStatus === "processing") {
			throw new AppError(
				409,
				"DIAGNOSTIC_ANALYSIS_IN_PROGRESS",
				"Diagnostic analysis is still processing. Poll the analysis-status endpoint.",
			);
		}
		if (persisted.analysisStatus === "failed") {
			throw new AppError(
				409,
				"DIAGNOSTIC_ANALYSIS_FAILED",
				"Diagnostic analysis failed. Use retry-analysis to try again.",
				[{ path: "retryEligible", message: "true" }],
			);
		}
	}

	const existing = await findDiagnosticAttemptForEnrollment(enrollment.id);
	if (existing?.attempt.status !== "evaluated") {
		if (persisted?.analysisStatus === "completed") {
			// Continue below: persisted completion is authoritative even if attempt status is stale.
		} else {
		throw new AppError(
			404,
			"DIAGNOSTIC_REPORT_NOT_FOUND",
			existing?.attempt.status === "in_progress"
				? "Your diagnostic assessment is still in progress. Submit it to generate your Skill-Gap Report."
				: "No completed diagnostic report found for this enrollment.",
		);
		}
	}

	const attemptRows = persisted
		? await getDb()
				.select()
				.from(missionAttempts)
				.where(eq(missionAttempts.id, persisted.attemptId))
				.limit(1)
		: [];
	const attempt =
		existing?.attempt ??
		attemptRows[0];
	if (!attempt) {
		throw new AppError(
			404,
			"DIAGNOSTIC_REPORT_NOT_FOUND",
			"No completed diagnostic report attempt was found.",
		);
	}
	const [{ careerTrack, activePack }, rootSkills, readiness] =
		await Promise.all([
			getActiveTrackWithPack(enrollment.careerTrackId),
			loadTrackRootSkills(enrollment.careerTrackId),
			getEnrollmentReadiness(enrollment, { historyLimit: 1 }),
		]);
	const initialSkillMap = persisted
		? buildInitialSkillMapItems(
				rootSkills,
				activePack,
				persisted.legacySkillGapReport?.skillSeedScores ??
					persisted.skillAssessments.reduce<Record<string, number>>(
						(scores, skill) => {
							if (skill.seededScore !== null) {
								scores[skill.skillNodeId] = skill.seededScore;
							}
							return scores;
						},
						{},
					),
				readiness.mastery.skills,
			)
		: buildInitialSkillMapItems(
				rootSkills,
				activePack,
				existing?.attempt.aiEvaluation?.skillGapReport?.skillSeedScores ?? {},
				readiness.mastery.skills,
			);
	const requiredCheckpointsRemaining =
		readiness.mastery.missingCheckpointTopicIds.length;
	const recommendedJourney = buildRecommendedJourney({
		enrollment,
		careerTrack,
		initialSkillMap,
		requiredCheckpointsRemaining,
		aiPriorities:
			persisted?.priorities.map((priority) => priority.title) ??
			existing?.attempt.aiEvaluation?.skillGapReport?.recommendedPriorities ??
			[],
	});
	const readinessBaseline = {
		overallMastery: roundTo2(readiness.mastery.overallMastery),
		preMentorScore: readiness.scores.preMentorScore,
		preMentorMaxPoints: readiness.scores.preMentorMaxPoints,
		readinessScore: readiness.scores.readinessScore,
		mentorStatus: readiness.mentor.status,
	};

	if (persisted?.analysisStatus === "completed") {
		return mapPersistedDiagnosticReport({
			report: persisted,
			attempt,
			enrollment,
			careerTrack,
			activePack,
			rootSkills,
			cvAsset: enrollment.cvAsset ?? null,
			initialSkillMap,
			readinessBaseline,
			recommendedJourney,
			disclaimer: INITIAL_ESTIMATE_DISCLAIMER,
		});
	}

	const evaluation = attempt.aiEvaluation;
	const skillGapReport = evaluation?.skillGapReport;
	if (!evaluation || !skillGapReport) {
		throw new AppError(
			404,
			"DIAGNOSTIC_REPORT_NOT_FOUND",
			"Diagnostic Skill-Gap Report data is unavailable for this attempt.",
		);
	}

	return {
		enrollmentId: enrollment.id,
		attemptId: attempt.id,
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			slug: careerTrack.slug,
			packId: attempt.packId,
			packVersion: activePack.version,
		},
		isInitialEstimate: true,
		disclaimer: INITIAL_ESTIMATE_DISCLAIMER,
		overallScore: parseNumeric(attempt.score),
		submittedAt: attempt.submittedAt,
		evaluation: {
			strength: evaluation.strength,
			improvementPoint: evaluation.improvementPoint,
			correctlyExplained: evaluation.correctlyExplained,
			missingOrIncorrect: evaluation.missingOrIncorrect,
			referenceExplanation: evaluation.referenceExplanation,
			recommendedAction: evaluation.recommendedAction,
		},
		skillGapReport,
		initialSkillMap,
		readinessBaseline: {
			overallMastery: roundTo2(readiness.mastery.overallMastery),
			preMentorScore: readiness.scores.preMentorScore,
			preMentorMaxPoints: readiness.scores.preMentorMaxPoints,
			readinessScore: readiness.scores.readinessScore,
			mentorStatus: readiness.mentor.status,
		},
		recommendedJourney: buildRecommendedJourney({
			enrollment,
			careerTrack,
			initialSkillMap,
			requiredCheckpointsRemaining:
				readiness.mastery.missingCheckpointTopicIds.length,
			aiPriorities: skillGapReport.recommendedPriorities,
		}),
		cvAsset: enrollment.cvAsset ?? null,
	};
}

export const diagnoseService = {
	getDiagnosticStatus,
	getOnboardingCompletionStatus,
	assertOnboardingCompleted,
	uploadDiagnosticCv,
	getDiagnosticCv,
	deleteDiagnosticCv,
	getDiagnosticSession,
	startOrResumeDiagnostic,
	saveDiagnosticDraft,
	getDiagnosticReviewSummary,
	submitDiagnosticAssessment,
	getDiagnosticReport,
};
