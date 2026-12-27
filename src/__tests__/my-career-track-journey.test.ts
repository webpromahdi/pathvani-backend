import "./helpers/test-env.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type {
	CareerTrack,
	RoleKnowledgePack,
	SkillNode,
} from "../db/schema/career-track.js";
import type { DiagnosticReport } from "../db/schema/diagnose.js";
import type { Enrollment } from "../db/schema/enrollment.js";
import type {
	MissionAttempt,
	QuestMission,
} from "../db/schema/quest-mission.js";
import { buildLearnerDiagnosticAssessment } from "../modules/diagnose/diagnose-config.service.js";
import { mapPersistedDiagnosticReport } from "../modules/diagnose/diagnose-report.mapper.js";
import {
	assertOnboardingCompleted,
	getOnboardingCompletionStatus,
} from "../modules/diagnose/diagnose.service.js";
import {
	buildDiagnosticSummaryFromReport,
	resolveNextPreparationAction,
} from "../modules/enrollment/diagnostic-summary.helper.js";
import {
	buildRecommendedAction,
	computeFreeDiagnosticEntitlementFromRecords,
	countAnsweredDiagnosticResponses,
	deriveLearnerStage,
} from "../modules/enrollment/learner-journey.service.js";
import { AppError } from "../utils/app-error.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;
	const { probeTestDatabase } = await import("./helpers/test-env.js");
	dbReady = await probeTestDatabase();
});

after(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
	const { closeDb } = await import("../db/index.js");
	await closeDb();
});

function makeEnrollment(overrides: Partial<Enrollment> = {}): Enrollment {
	const now = new Date("2026-12-20T10:00:00.000Z");
	return {
		id: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		batchId: null,
		batchJoinedAt: null,
		squadId: null,
		accessTier: "free",
		status: "active",
		passStartedAt: null,
		passExpiresAt: null,
		sprintSetupCompletedAt: null,
		pendingScheduleChange: null,
		intakeProfile: {
			weeklyStudyDays: 5,
			preferredPace: "standard",
			selfReportedSkills: ["TypeScript"],
		},
		intakeDraft: null,
		onboardingState: {
			careerTrackSelectedAt: now.toISOString(),
			profileCompletedAt: now.toISOString(),
			cvUploadedAt: now.toISOString(),
		},
		cvAsset: {
			cloudinaryPublicId: "pathvani/cvs/test_cv",
			url: "https://sandbox-storage.pathvani.local/test_cv",
			fileName: "resume.pdf",
			fileSize: 4096,
			mimeType: "application/pdf",
			accessMode: "sandbox",
			uploadedAt: now.toISOString(),
			expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
		},
		skillMap: {},
		achievements: [],
		practiceCredits: 100,
		currentStreak: 0,
		longestStreak: 0,
		xpTotal: 0,
		preMentorScore: "0.00",
		mentorScore: null,
		readinessScore: "0.00",
		mockInterviewUnlocked: false,
		verifiedJobsUnlocked: false,
		verifiedJobsEverUnlocked: false,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

test("health endpoint exposes the standard success envelope", async () => {
	const response = await fetch(`${baseUrl}/`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		success: true,
		message: "Pathvani backend is running",
	});
});

test("search-first career track discovery supports requireQuery empty state and slug detail", async (t) => {
	const emptyRes = await fetch(
		`${baseUrl}/api/v1/career-tracks?q=&requireQuery=true`,
	);
	assert.equal(emptyRes.status, 200);
	const emptyBody = (await emptyRes.json()) as {
		success: boolean;
		data: unknown[];
		meta: { total: number };
	};
	assert.equal(emptyBody.success, true);
	assert.deepEqual(emptyBody.data, []);
	assert.equal(emptyBody.meta.total, 0);

	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const searchRes = await fetch(
		`${baseUrl}/api/v1/career-tracks?q=backend&requireQuery=true&selectableOnly=true`,
	);
	assert.equal(searchRes.status, 200);
	const searchBody = (await searchRes.json()) as {
		success: boolean;
		data: Array<{
			slug: string;
			title: string;
			icon: string;
			assessmentHeadline: string;
		}>;
	};
	assert.equal(searchBody.success, true);
	assert.ok(
		searchBody.data.some((track) => track.slug === "backend-developer"),
	);

	const detailRes = await fetch(
		`${baseUrl}/api/v1/career-tracks/backend-developer`,
	);
	assert.equal(detailRes.status, 200);
	const detailBody = (await detailRes.json()) as {
		success: boolean;
		data: {
			title: string;
			assessmentHeadline: string;
			assessmentAreas: Array<{ id: string; title: string; icon: string }>;
			activePack: { version: string } | null;
		};
	};
	assert.equal(detailBody.success, true);
	assert.equal(detailBody.data.title, "Backend Developer");
	assert.equal(detailBody.data.assessmentAreas.length, 6);
	assert.ok(detailBody.data.activePack?.version);
});

test("learner journey stage derivation and CTA cover every onboarding, diagnostic, and paid state", () => {
	const now = new Date("2026-12-20T12:00:00.000Z");
	const fullOnboarding = {
		careerTrackSelectedAt: now.toISOString(),
		profileCompletedAt: now.toISOString(),
		cvUploadedAt: now.toISOString(),
		profileComplete: true,
		cvUploaded: true,
		cvExpired: false,
		onboardingCompleted: true,
	};
	const eligibleEntitlement = {
		totalFreeAttemptsAllowed: 1 as const,
		freeAttemptsUsed: 0 as const,
		remainingFreeAttempts: 1 as const,
		eligibleForFreeDiagnostic: true,
		usedOnEnrollmentId: null,
		reasonCode: "ELIGIBLE" as const,
	};

	assert.equal(
		deriveLearnerStage({
			enrollment: null,
			onboarding: {
				...fullOnboarding,
				profileComplete: false,
				cvUploaded: false,
				onboardingCompleted: false,
			},
			diagnostic: { status: "not_started", analysisStatus: null },
			now,
		}),
		"select_track",
	);

	const freeEnrollment = makeEnrollment();
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: {
				...fullOnboarding,
				profileComplete: false,
				onboardingCompleted: false,
			},
			diagnostic: { status: "not_started", analysisStatus: null },
			now,
		}),
		"profile",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: {
				...fullOnboarding,
				cvUploaded: false,
				onboardingCompleted: false,
			},
			diagnostic: { status: "not_started", analysisStatus: null },
			now,
		}),
		"cv",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "not_started", analysisStatus: null },
			now,
		}),
		"diagnostic_ready",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "in_progress", analysisStatus: null },
			now,
		}),
		"diagnostic_in_progress",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "processing", analysisStatus: "processing" },
			now,
		}),
		"diagnostic_processing",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "failed", analysisStatus: "failed" },
			now,
		}),
		"diagnostic_failed",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: freeEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "completed", analysisStatus: "completed" },
			now,
		}),
		"diagnosed",
	);

	const paidActiveEnrollment = makeEnrollment({
		accessTier: "paid_pass",
		passStartedAt: new Date("2026-12-01T00:00:00.000Z"),
		passExpiresAt: new Date("2027-03-01T00:00:00.000Z"),
	});
	assert.equal(
		deriveLearnerStage({
			enrollment: paidActiveEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "completed", analysisStatus: "completed" },
			sprintDaysCount: 0,
			now,
		}),
		"paid_new",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: paidActiveEnrollment,
			onboarding: fullOnboarding,
			diagnostic: { status: "completed", analysisStatus: "completed" },
			sprintDaysCount: 5,
			now,
		}),
		"paid_active",
	);
	assert.equal(
		deriveLearnerStage({
			enrollment: makeEnrollment({
				accessTier: "paid_pass",
				passStartedAt: new Date("2026-01-01T00:00:00.000Z"),
				passExpiresAt: new Date("2026-04-01T00:00:00.000Z"),
			}),
			onboarding: fullOnboarding,
			diagnostic: { status: "completed", analysisStatus: "completed" },
			now,
		}),
		"paid_expired",
	);

	const usedAction = buildRecommendedAction({
		stage: "diagnostic_ready",
		onboarding: fullOnboarding,
		entitlement: {
			totalFreeAttemptsAllowed: 1,
			freeAttemptsUsed: 1,
			remainingFreeAttempts: 0,
			eligibleForFreeDiagnostic: false,
			usedOnEnrollmentId: "e2000000-0000-4000-8000-000000000002",
			reasonCode: "FREE_QUOTA_USED_ON_OTHER_TRACK",
		},
	});
	assert.equal(usedAction.actionType, "free_quota_used");
	assert.equal(usedAction.enabled, false);

	const startAction = buildRecommendedAction({
		stage: "diagnostic_ready",
		onboarding: fullOnboarding,
		entitlement: eligibleEntitlement,
	});
	assert.equal(startAction.actionType, "start_skill_test");
	assert.equal(startAction.enabled, true);
});

test("learner-level free diagnostic entitlement enforces 1-attempt quota across enrollments", () => {
	const enrollmentA = "e1000000-0000-4000-8000-000000000001";
	const enrollmentB = "e2000000-0000-4000-8000-000000000002";
	const completedAttempt = {
		attempt: {
			enrollmentId: enrollmentA,
			status: "evaluated",
		} as MissionAttempt,
		mission: { missionType: "diagnostic" } as QuestMission,
	};

	const onTrackB = computeFreeDiagnosticEntitlementFromRecords({
		attempts: [completedAttempt],
		reports: [],
		enrollmentId: enrollmentB,
		onboardingCompleted: true,
	});
	assert.equal(onTrackB.freeAttemptsUsed, 1);
	assert.equal(onTrackB.remainingFreeAttempts, 0);
	assert.equal(onTrackB.eligibleForFreeDiagnostic, false);
	assert.equal(onTrackB.usedOnEnrollmentId, enrollmentA);
	assert.equal(onTrackB.reasonCode, "FREE_QUOTA_USED_ON_OTHER_TRACK");
});

test("countAnsweredDiagnosticResponses counts text, single_choice optionId, and ignores blanks", () => {
	const valid = new Set(["q1", "q2", "q3", "q4"]);
	const count = countAnsweredDiagnosticResponses(
		{
			q1: "Legacy plain answer",
			q2: { questionId: "q2", type: "text", text: "Structured written answer" },
			q3: { questionId: "q3", type: "single_choice", optionId: "opt_a" },
			q4: { questionId: "q4", type: "text", text: "   " },
			unknown: "ignored",
		},
		valid,
	);
	assert.equal(count, 3);
});

test("onboarding completion blocks pre-start expired CV but allows post-start CV deletion on resume", () => {
	const now = new Date("2026-12-20T12:00:00.000Z");
	const expiredCvEnrollment = makeEnrollment({
		cvAsset: {
			cloudinaryPublicId: "pathvani/cvs/old",
			url: "https://sandbox-storage.pathvani.local/old",
			fileName: "old.pdf",
			uploadedAt: "2026-12-18T00:00:00.000Z",
			expiresAt: "2026-12-19T00:00:00.000Z",
		},
	});

	assert.throws(
		() => assertOnboardingCompleted(expiredCvEnrollment, { now }),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 403 &&
			err.code === "ONBOARDING_INCOMPLETE",
	);

	const deletedAfterStart = makeEnrollment({
		cvAsset: null,
		onboardingState: {
			careerTrackSelectedAt: "2026-12-20T10:00:00.000Z",
			profileCompletedAt: "2026-12-20T10:05:00.000Z",
			cvUploadedAt: "2026-12-20T10:06:00.000Z",
		},
	});
	const resumedStatus = getOnboardingCompletionStatus(deletedAfterStart, {
		hasDiagnosticStarted: true,
		now,
	});
	assert.equal(resumedStatus.onboardingCompleted, true);
});

test("buildLearnerDiagnosticAssessment strictly strips reference answers, concepts, and rubrics", () => {
	const now = new Date();
	const track = {
		id: "c1000000-0000-4000-8000-000000000001",
		slug: "backend-developer",
		name: "Backend Developer",
		category: "Software Engineering",
		description: "Backend track",
		icon: "server",
		level: "Entry level",
		metadata: {},
		isActive: true,
		activePackId: "p1000000-0000-4000-8000-000000000001",
		createdAt: now,
		updatedAt: now,
	} as CareerTrack;
	const pack = {
		id: "p1000000-0000-4000-8000-000000000001",
		careerTrackId: track.id,
		version: "1.0.0",
		status: "approved",
		scoringGuide: {
			levels: [],
		},
		skillWeights: {},
		mustHaveSkillIds: [],
		ragIndexRef: null,
		approvedBy: null,
		publishedAt: now,
		createdAt: now,
		updatedAt: now,
	} as unknown as RoleKnowledgePack;
	const mission = {
		id: "m1000000-0000-4000-8000-000000000001",
		careerTrackId: track.id,
		packId: pack.id,
		skillNodeId: null,
		batchId: null,
		missionType: "diagnostic",
		difficulty: "intermediate",
		title: "Backend Developer Skill Test",
		questDate: null,
		contentVersion: "2.0.0",
		reviewStatus: "approved",
		maxPoints: "100.00",
		maxXp: 0,
		content: {
			missionBrief: "Baseline written assessment",
			estimatedMinutes: 25,
			timeLimitMinutes: null,
			instructions: ["Work on your own."],
			challenges: [
				{
					id: "be-q1",
					challengeType: "conceptual",
					format: "short_explanation",
					areaId: "nodejs-and-typescript",
					topic: "Input validation",
					prompt: "Why validate inputs at runtime?",
					referenceAnswer: "SECRET_REFERENCE_ANSWER",
					requiredConcepts: ["SECRET_CONCEPT"],
					commonMisconceptions: ["SECRET_MISCONCEPTION"],
					hint: "SECRET_HINT",
					workedExample: "SECRET_WORKED_EXAMPLE",
					retryVariantPrompt: "SECRET_RETRY_VARIANT",
					followUpQuestions: ["SECRET_FOLLOW_UP"],
					maxPoints: 100,
				},
			],
		},
		createdAt: now,
		updatedAt: now,
	} as unknown as QuestMission;

	const firstChallenge = mission.content.challenges[0];
	assert.ok(firstChallenge);

	const assessment = buildLearnerDiagnosticAssessment({
		careerTrack: track,
		pack,
		mission,
		rootSkills: [] as SkillNode[],
		assessmentAreas: [
			{
				id: "nodejs-and-typescript",
				skillNodeId: null,
				title: "Programming & Node.js",
				description: "Runtime and TypeScript",
				icon: "code",
			},
		],
		challengeMappings: [
			{
				challenge: firstChallenge,
				questionNumber: 1,
				skillNodeId: null,
				skillName: null,
				areaId: "nodejs-and-typescript",
				topic: "Input validation",
				format: "short_explanation",
				response: { type: "text", minWords: 20, maxLength: 2000 },
			},
		],
		pinnedToAttempt: false,
	});

	const serialized = JSON.stringify(assessment);
	for (const forbidden of [
		"SECRET_REFERENCE_ANSWER",
		"SECRET_CONCEPT",
		"SECRET_MISCONCEPTION",
		"SECRET_HINT",
		"SECRET_WORKED_EXAMPLE",
		"SECRET_RETRY_VARIANT",
		"SECRET_FOLLOW_UP",
		"referenceAnswer",
		"requiredConcepts",
		"commonMisconceptions",
		"workedExample",
		"scoringGuide",
	]) {
		assert.equal(
			serialized.includes(forbidden),
			false,
			`Sanitized assessment leaked forbidden token: ${forbidden}`,
		);
	}
});

test("mapPersistedDiagnosticReport preserves 4-quadrant findings, unassessed notices, and legacy fields", () => {
	const now = new Date("2026-12-20T12:00:00.000Z");
	const enrollment = makeEnrollment();
	const report: DiagnosticReport = {
		id: "r1000000-0000-4000-8000-000000000001",
		enrollmentId: enrollment.id,
		userId: enrollment.userId,
		careerTrackId: enrollment.careerTrackId,
		attemptId: "a1000000-0000-4000-8000-000000000001",
		packId: "p1000000-0000-4000-8000-000000000001",
		packVersion: "1.0.0",
		scoringGuideRef: "rkp:backend-developer:v1.0.0",
		promptVersion: "2.0.0",
		analysisStatus: "completed",
		analysisStage: "completed",
		analysisAttempts: 1,
		lastErrorCode: null,
		lastErrorMessage: null,
		generatorMode: "dev_deterministic_adapter",
		aiProvider: "sandbox",
		aiModel: "sandbox-reasoning-v1",
		answeredCount: 7,
		totalQuestions: 9,
		skippedQuestionNumbers: [4, 7],
		overallScore: "68.50",
		summary: "Solid API design baseline.",
		findings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "REST API design",
				detail: "Clear HTTP semantics in Q2.",
				questionNumbers: [2],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "Authorization checks",
				detail: "Add resource ownership validation in Q6.",
				questionNumbers: [6],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "Worker offloading",
				detail: "Cover worker threads in Q3.",
				questionNumbers: [3],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "Concise trade-offs",
				detail: "Structure trade-offs step-by-step.",
				questionNumbers: [2, 3],
			},
		},
		questionFeedback: [],
		skillAssessments: [],
		skillMapNodes: [],
		unassessedAreas: [
			{
				areaId: "postgresql-and-sql",
				areaTitle: "PostgreSQL & SQL",
				skillNodeId: null,
				questionNumbers: [4, 7],
			},
		],
		unassessedReportNote:
			"PostgreSQL & SQL was not assessed because questions 4 and 7 were skipped.",
		unassessedRankingNote:
			"PostgreSQL & SQL was left out of this ranking because questions 4 and 7 were unanswered.",
		priorities: [],
		legacySkillGapReport: {
			strengths: ["REST API design"],
			weakConcepts: ["Authorization checks"],
			missingKnowledge: ["Worker offloading"],
			communicationNotes: ["Structure trade-offs step-by-step."],
			recommendedPriorities: ["Strengthen object-level authorization"],
			skillSeedScores: {},
		},
		ledgerSeededAt: now,
		cvComparison: null,
		analysisStartedAt: now,
		analysisCompletedAt: now,
		createdAt: now,
		updatedAt: now,
	};

	const mapped = mapPersistedDiagnosticReport({
		report,
		attempt: {
			id: report.attemptId,
			submittedAt: now,
			aiEvaluation: null,
		} as unknown as MissionAttempt,
		enrollment,
		careerTrack: {
			id: enrollment.careerTrackId,
			name: "Backend Developer",
			slug: "backend-developer",
			icon: "server",
		} as CareerTrack,
		activePack: null,
		rootSkills: [],
		cvAsset: enrollment.cvAsset,
		initialSkillMap: [],
		readinessBaseline: {
			overallMastery: 54.17,
			preMentorScore: 22.5,
			preMentorMaxPoints: 60,
			readinessScore: 22.5,
			mentorStatus: "pending",
		},
		recommendedJourney: {
			currentAccessTier: "free",
			hasActivePaidPass: false,
			nextSteps: ["Review authorization checks"],
			prioritySkillIds: [],
			requiredCheckpointsRemaining: 3,
		},
		disclaimer: "Initial estimate disclaimer.",
	});

	assert.equal(mapped.isInitialEstimate, true);
	assert.equal(mapped.status, "initial_estimate");
	assert.equal(mapped.overallScore, 68.5);
	assert.equal(mapped.findings.strengths.headline, "REST API design");
	assert.equal(mapped.unassessedAreas.length, 1);
	assert.deepEqual(mapped.skillGapReport.strengths, ["REST API design"]);
	assert.equal(mapped.generatorMode, "dev_deterministic_adapter");

	// Phase 01: verify buildDiagnosticSummaryFromReport stays 1:1 with mapped diagnostic report
	// On a report without assessed skillMapNodes, strongestSkill stays null (no hallucination)
	const summaryEmptyNodes = buildDiagnosticSummaryFromReport({
		report,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: report.answeredCount,
			totalQuestions: report.totalQuestions,
			retryEligible: false,
		},
		trackTitle: "Backend Developer",
	});
	assert.ok(summaryEmptyNodes);
	assert.equal(summaryEmptyNodes.reportAvailable, true);
	assert.equal(summaryEmptyNodes.answeredCount, mapped.answeredCount);
	assert.equal(summaryEmptyNodes.totalQuestions, mapped.totalQuestions);
	assert.equal(summaryEmptyNodes.strongestSkill, null);

	// With assessed skillMapNodes + priorities, strongestSkill & topPriorities match 1:1
	const summaryPopulated = buildDiagnosticSummaryFromReport({
		report: {
			...report,
			skillMapNodes: [
				{
					areaId: "api-design",
					skillNodeId: "s1000000-0000-4000-8000-000000000001",
					title: "REST API Design",
					icon: "server",
					proficiency: "proficient",
					estimate: 84,
					questionNumbers: [1, 2],
					answeredQuestionNumbers: [1, 2],
					unassessedQuestionNumbers: [],
				},
			],
			priorities: [
				{
					id: "prio-1",
					rank: 1,
					skillNodeId: "s1000000-0000-4000-8000-000000000002",
					areaId: "auth-security",
					title: "Auth & Security",
					whatToImprove: "Enforce ownership checks",
					whyItMatters: "Prevents IDOR",
					practiceNext: "Review RBAC middleware",
					questionNumbers: [6],
					isMustHave: true,
				},
			],
		},
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: report.answeredCount,
			totalQuestions: report.totalQuestions,
			retryEligible: false,
		},
		trackTitle: "Backend Developer",
	});
	assert.ok(summaryPopulated);
	assert.equal(summaryPopulated.strongestSkill?.title, "REST API design");
	assert.equal(summaryPopulated.topPriorities[0]?.title, "Auth & Security");
	assert.ok(summaryPopulated.summaryLines.report.includes("REST API design"));

	const freeAction = resolveNextPreparationAction({
		enrollment,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
		},
		pendingPayment: null,
		sprintSummary: { setupCompleted: false },
	});
	assert.ok(freeAction);
	assert.equal(freeAction.state, "free_learner");
	assert.equal(freeAction.ctaHref, "/learner/subscription");
});
