import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CareerTrack } from "../db/schema/career-track.js";
import type { DiagnosticReport } from "../db/schema/diagnose.js";
import type { Enrollment } from "../db/schema/enrollment.js";
import type { MissionAttempt } from "../db/schema/quest-mission.js";
import { mapPersistedDiagnosticReport } from "../modules/diagnose/diagnose-report.mapper.js";
import {
	buildCareerTrackSubscriptionSummary,
	buildDiagnosticSummaryFromReport,
	resolveNextPreparationAction,
} from "../modules/enrollment/diagnostic-summary.helper.js";

function makeReport(
	overrides: Partial<DiagnosticReport> = {},
): DiagnosticReport {
	const now = new Date("2026-12-20T10:00:00.000Z");
	return {
		id: "r1000000-0000-4000-8000-000000000001",
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000002",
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
		aiModel: "sandbox-v1",
		answeredCount: 8,
		totalQuestions: 9,
		skippedQuestionNumbers: [9],
		overallScore: "74.00",
		summary: "Solid HTTP fundamentals with room to grow in transactions.",
		findings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "HTTP and API design",
				detail: "Clear status code and idempotency reasoning.",
				questionNumbers: [1, 2],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "Database transactions",
				detail: "Clarify isolation levels and row locks.",
				questionNumbers: [5],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "Access control",
				detail: "Validate object-level ownership on every write.",
				questionNumbers: [6],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "Structured explanations",
				detail: "Organize trade-offs concisely.",
				questionNumbers: [1, 5],
			},
		},
		questionFeedback: [],
		skillAssessments: [],
		skillMapNodes: [
			{
				areaId: "rest-apis-and-express",
				skillNodeId: "10000000-0000-4000-8000-000000000001",
				title: "HTTP and API design",
				icon: "server",
				proficiency: "proficient",
				estimate: 88.5,
				questionNumbers: [1, 2],
				answeredQuestionNumbers: [1, 2],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "nodejs-and-typescript",
				skillNodeId: "10000000-0000-4000-8000-000000000002",
				title: "Node.js & TypeScript",
				icon: "code",
				proficiency: "developing",
				estimate: 68,
				questionNumbers: [3, 4],
				answeredQuestionNumbers: [3, 4],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "postgresql-and-sql",
				skillNodeId: "10000000-0000-4000-8000-000000000003",
				title: "PostgreSQL & SQL",
				icon: "database",
				proficiency: "needs_improvement",
				estimate: 42,
				questionNumbers: [5],
				answeredQuestionNumbers: [5],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "auth-and-security",
				skillNodeId: "10000000-0000-4000-8000-000000000004",
				title: "Auth & Security",
				icon: "shield",
				proficiency: "needs_improvement",
				estimate: 48,
				questionNumbers: [6],
				answeredQuestionNumbers: [6],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "testing-and-debugging",
				skillNodeId: "10000000-0000-4000-8000-000000000005",
				title: "Testing & Debugging",
				icon: "bug",
				proficiency: "developing",
				estimate: 65,
				questionNumbers: [7, 8],
				answeredQuestionNumbers: [7, 8],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "deployment-and-ops",
				skillNodeId: "10000000-0000-4000-8000-000000000006",
				title: "Deployment & Ops",
				icon: "cloud",
				proficiency: "not_assessed",
				estimate: null,
				questionNumbers: [9],
				answeredQuestionNumbers: [],
				unassessedQuestionNumbers: [9],
			},
		],
		unassessedAreas: [
			{
				areaId: "deployment-and-ops",
				areaTitle: "Deployment & Ops",
				skillNodeId: "10000000-0000-4000-8000-000000000006",
				questionNumbers: [9],
			},
		],
		unassessedReportNote: "Deployment & Ops was not assessed.",
		cvComparison: null,
		unassessedRankingNote:
			"Deployment & Ops was left out of this ranking because question 9 was unanswered.",
		priorities: [
			{
				id: "rec-5-1",
				rank: 1,
				skillNodeId: "10000000-0000-4000-8000-000000000003",
				areaId: "postgresql-and-sql",
				title: "Database transactions",
				whatToImprove: "Isolation levels",
				whyItMatters: "Prevents race conditions",
				practiceNext: "Practice transactional updates",
				questionNumbers: [5],
				isMustHave: true,
			},
			{
				id: "rec-6-2",
				rank: 2,
				skillNodeId: "10000000-0000-4000-8000-000000000004",
				areaId: "auth-and-security",
				title: "Access control",
				whatToImprove: "Object ownership checks",
				whyItMatters: "Prevents IDOR bugs",
				practiceNext: "Review authorization middleware",
				questionNumbers: [6],
				isMustHave: true,
			},
			{
				id: "rec-3-3",
				rank: 3,
				skillNodeId: "10000000-0000-4000-8000-000000000002",
				areaId: "nodejs-and-typescript",
				title: "Type narrowing",
				whatToImprove: "Strict type guards",
				whyItMatters: "Improves reliability",
				practiceNext: "Add runtime Zod parsing",
				questionNumbers: [3],
				isMustHave: false,
			},
		],
		legacySkillGapReport: null,
		ledgerSeededAt: now,
		analysisStartedAt: now,
		analysisCompletedAt: now,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

test("buildDiagnosticSummaryFromReport builds evidence-backed summaries consistent 1:1 with mapped report", () => {
	const report = makeReport();
	const summary = buildDiagnosticSummaryFromReport({
		report,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: report.answeredCount,
			totalQuestions: report.totalQuestions,
			retryEligible: false,
		},
		trackTitle: "Backend Developer",
		fallbackTotalAreasCount: 6,
	});

	assert.ok(summary);
	assert.equal(summary.reportAvailable, true);
	assert.equal(summary.reportId, report.id);
	assert.equal(summary.answeredCount, 8);
	assert.equal(summary.totalQuestions, 9);
	assert.equal(summary.canRetryAnalysis, false);
	assert.deepEqual(summary.strongestSkill, {
		areaId: "rest-apis-and-express",
		title: "HTTP and API design",
		estimate: 88.5,
	});
	assert.deepEqual(summary.skillMapCoverage, {
		assessedAreasCount: 5,
		totalAreasCount: 6,
		roleSubject: "backend",
	});
	assert.deepEqual(summary.topPriorities, [
		{
			rank: 1,
			title: "Database transactions",
			skillNodeId: "10000000-0000-4000-8000-000000000003",
			areaId: "postgresql-and-sql",
		},
		{
			rank: 2,
			title: "Access control",
			skillNodeId: "10000000-0000-4000-8000-000000000004",
			areaId: "auth-and-security",
		},
	]);
	assert.equal(
		summary.summaryLines.report,
		"Your strongest area is HTTP and API design.",
	);
	assert.equal(
		summary.summaryLines.skillMap,
		"See your skill levels across six backend areas (5 of 6 assessed).",
	);
	assert.equal(
		summary.summaryLines.priorities,
		"Start with database transactions, then review access control.",
	);

	// 1:1 consistency check against mapPersistedDiagnosticReport (GET .../report)
	const now = new Date("2026-12-20T10:00:00.000Z");
	const mapped = mapPersistedDiagnosticReport({
		report,
		attempt: {
			id: report.attemptId,
			submittedAt: now,
			aiEvaluation: null,
		} as unknown as MissionAttempt,
		enrollment: {
			id: report.enrollmentId,
			accessTier: "free",
		} as unknown as Enrollment,
		careerTrack: {
			id: report.careerTrackId,
			name: "Backend Developer",
			slug: "backend-developer",
			icon: "server",
		} as CareerTrack,
		activePack: null,
		rootSkills: [],
		cvAsset: null,
		initialSkillMap: [],
		readinessBaseline: {
			overallMastery: 62,
			preMentorScore: 25,
			preMentorMaxPoints: 60,
			readinessScore: 25,
			mentorStatus: "pending",
		},
		recommendedJourney: {
			currentAccessTier: "free",
			hasActivePaidPass: false,
			nextSteps: [],
			prioritySkillIds: [],
			requiredCheckpointsRemaining: 2,
		},
		disclaimer: "Initial estimate.",
	});

	assert.equal(summary.answeredCount, mapped.answeredCount);
	assert.equal(summary.totalQuestions, mapped.totalQuestions);
	assert.equal(
		summary.strongestSkill?.title,
		mapped.findings.strengths.headline,
	);
	assert.equal(
		summary.skillMapCoverage.totalAreasCount,
		mapped.skillMapNodes.length,
	);
	assert.equal(summary.topPriorities[0]?.title, mapped.priorities[0]?.title);
	assert.equal(summary.topPriorities[1]?.title, mapped.priorities[1]?.title);
});

test("buildDiagnosticSummaryFromReport guards zero-answer and placeholder headlines without inventing strengths", () => {
	const zeroAnswerReport = makeReport({
		answeredCount: 0,
		totalQuestions: 9,
		overallScore: null,
		findings: {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "No assessed strengths yet",
				detail: "No questions were answered.",
				questionNumbers: [],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "No weakness ranking",
				detail: "Unanswered questions are unassessed.",
				questionNumbers: [],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "No missing concepts inferred",
				detail: "No submitted responses.",
				questionNumbers: [],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "No communication review",
				detail: "No written answers submitted.",
				questionNumbers: [],
			},
		},
		skillMapNodes: [
			{
				areaId: "rest-apis-and-express",
				skillNodeId: null,
				title: "HTTP and API design",
				icon: "server",
				proficiency: "not_assessed",
				estimate: null,
				questionNumbers: [1],
				answeredQuestionNumbers: [],
				unassessedQuestionNumbers: [1],
			},
		],
		priorities: [],
	});

	const summary = buildDiagnosticSummaryFromReport({
		report: zeroAnswerReport,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: 0,
			totalQuestions: 9,
			retryEligible: false,
		},
		trackTitle: "Backend Developer",
		fallbackTotalAreasCount: 6,
	});

	assert.ok(summary);
	assert.equal(summary.reportAvailable, true);
	assert.equal(summary.strongestSkill, null);
	assert.equal(summary.skillMapCoverage.assessedAreasCount, 0);
	assert.deepEqual(summary.topPriorities, []);
	assert.equal(
		summary.summaryLines.report.toLowerCase().includes("strongest area is"),
		false,
	);
	assert.equal(
		summary.summaryLines.priorities
			.toLowerCase()
			.includes("no questions were answered"),
		true,
	);

	// Sparse answered report where AI still emitted a placeholder strength headline
	const firstPriority = makeReport().priorities[0];
	assert.ok(zeroAnswerReport.findings);
	assert.ok(firstPriority);
	const sparsePlaceholder = makeReport({
		answeredCount: 1,
		findings: {
			...zeroAnswerReport.findings,
		},
		priorities: [firstPriority],
	});
	const sparseSummary = buildDiagnosticSummaryFromReport({
		report: sparsePlaceholder,
		diagnostic: {
			status: "completed",
			analysisStatus: "completed",
			answeredCount: 1,
			totalQuestions: 9,
			retryEligible: false,
		},
		trackTitle: "Backend Developer",
	});
	assert.ok(sparseSummary);
	assert.equal(sparseSummary.strongestSkill, null);
	assert.equal(
		sparseSummary.summaryLines.priorities,
		"Start with database transactions.",
	);
});

test("buildDiagnosticSummaryFromReport handles processing, failed, and pre-start diagnostic states cleanly", () => {
	const notStarted = buildDiagnosticSummaryFromReport({
		report: null,
		diagnostic: {
			status: "not_started",
			analysisStatus: null,
			answeredCount: 0,
			totalQuestions: 9,
			retryEligible: false,
		},
		trackTitle: "Frontend Developer",
	});
	assert.equal(notStarted, null);

	const processingReport = makeReport({ analysisStatus: "processing" });
	const processing = buildDiagnosticSummaryFromReport({
		report: processingReport,
		diagnostic: {
			status: "processing",
			analysisStatus: "processing",
			answeredCount: 6,
			totalQuestions: 9,
			retryEligible: false,
		},
		trackTitle: "Frontend Developer",
		fallbackTotalAreasCount: 6,
	});
	assert.ok(processing);
	assert.equal(processing.reportAvailable, false);
	assert.equal(processing.canRetryAnalysis, false);
	assert.equal(processing.strongestSkill, null);

	const failedReport = makeReport({ analysisStatus: "failed" });
	const failed = buildDiagnosticSummaryFromReport({
		report: failedReport,
		diagnostic: {
			status: "failed",
			analysisStatus: "failed",
			answeredCount: 6,
			totalQuestions: 9,
			retryEligible: true,
		},
		trackTitle: "Frontend Developer",
		fallbackTotalAreasCount: 6,
	});
	assert.ok(failed);
	assert.equal(failed.reportAvailable, false);
	assert.equal(failed.canRetryAnalysis, true);
	assert.equal(failed.strongestSkill, null);
});

test("resolveNextPreparationAction resolves all 6 post-diagnostic states deterministically", () => {
	const now = new Date("2026-12-20T12:00:00.000Z");
	const completedDiag = {
		status: "completed" as const,
		analysisStatus: "completed" as const,
	};

	// 1. diagnostic_failed_retry (highest priority)
	const retryAction = resolveNextPreparationAction({
		enrollment: {
			accessTier: "free",
			status: "active",
			passStartedAt: null,
			passExpiresAt: null,
		},
		diagnostic: { status: "failed", analysisStatus: "failed" },
		pendingPayment: null,
		sprintSummary: { setupCompleted: false },
		now,
	});
	assert.equal(retryAction?.state, "diagnostic_failed_retry");
	assert.equal(retryAction?.ctaHref, "/learner/diagnose/report");

	// 2. pending_payment
	const pendingAction = resolveNextPreparationAction({
		enrollment: {
			accessTier: "free",
			status: "active",
			passStartedAt: null,
			passExpiresAt: null,
		},
		diagnostic: completedDiag,
		pendingPayment: {
			id: "p1000000-0000-4000-8000-000000000001",
			providerRef: "PVN-TEST-1",
			amountPoisha: 299900,
			currency: "BDT",
			status: "pending",
			riskReviewRequired: false,
			gatewayUrl: "https://sandbox.sslcommerz.com/pay",
			createdAt: now,
		},
		sprintSummary: { setupCompleted: false },
		now,
	});
	assert.equal(pendingAction?.state, "pending_payment");
	assert.equal(pendingAction?.ctaLabel, "Check Payment Status");
	assert.equal(pendingAction?.ctaHref, "/learner/subscription");

	// 3. expired_subscription (even when status is still 'active' before hourly job runs)
	const expiredAction = resolveNextPreparationAction({
		enrollment: {
			accessTier: "paid_pass",
			status: "active",
			passStartedAt: new Date("2026-09-01T00:00:00.000Z"),
			passExpiresAt: new Date("2026-12-01T00:00:00.000Z"),
		},
		diagnostic: completedDiag,
		pendingPayment: null,
		sprintSummary: { setupCompleted: true },
		now,
	});
	assert.equal(expiredAction?.state, "expired_subscription");
	assert.equal(expiredAction?.ctaLabel, "Renew 3-Month Pass");
	assert.equal(expiredAction?.ctaHref, "/learner/subscription");

	// 4. free_learner
	const freeAction = resolveNextPreparationAction({
		enrollment: {
			accessTier: "free",
			status: "active",
			passStartedAt: null,
			passExpiresAt: null,
		},
		diagnostic: completedDiag,
		pendingPayment: null,
		sprintSummary: { setupCompleted: false },
		now,
	});
	assert.equal(freeAction?.state, "free_learner");
	assert.equal(freeAction?.ctaLabel, "Unlock 3-Month Pass");
	assert.equal(freeAction?.ctaHref, "/learner/subscription");

	// 5. active_subscription_setup_sprint
	const paidEnrollment = {
		accessTier: "paid_pass" as const,
		status: "active" as const,
		passStartedAt: new Date("2026-12-10T00:00:00.000Z"),
		passExpiresAt: new Date("2027-03-10T00:00:00.000Z"),
	};
	const setupSprintAction = resolveNextPreparationAction({
		enrollment: paidEnrollment,
		diagnostic: completedDiag,
		pendingPayment: null,
		sprintSummary: { setupCompleted: false },
		now,
	});
	assert.equal(setupSprintAction?.state, "active_subscription_setup_sprint");
	assert.equal(setupSprintAction?.ctaLabel, "Set Up Your Sprint");
	assert.equal(setupSprintAction?.ctaHref, "/learner/sprint");

	// 6. active_subscription_open_sprint
	const openSprintAction = resolveNextPreparationAction({
		enrollment: paidEnrollment,
		diagnostic: completedDiag,
		pendingPayment: null,
		sprintSummary: { setupCompleted: true },
		now,
	});
	assert.equal(openSprintAction?.state, "active_subscription_open_sprint");
	assert.equal(openSprintAction?.ctaLabel, "Open My Weekly Sprint");
	assert.equal(openSprintAction?.ctaHref, "/learner/sprint");

	// Pre-completion or no enrollment -> null
	assert.equal(
		resolveNextPreparationAction({
			enrollment: null,
			diagnostic: completedDiag,
			pendingPayment: null,
			sprintSummary: null,
			now,
		}),
		null,
	);
	assert.equal(
		resolveNextPreparationAction({
			enrollment: paidEnrollment,
			diagnostic: { status: "in_progress", analysisStatus: null },
			pendingPayment: null,
			sprintSummary: null,
			now,
		}),
		null,
	);

	// Subscription summary reflects real-time expiry accurately
	const expiredSubSummary = buildCareerTrackSubscriptionSummary({
		enrollment: {
			id: "e1000000-0000-4000-8000-000000000001",
			accessTier: "paid_pass",
			status: "active",
			passStartedAt: new Date("2026-09-01T00:00:00.000Z"),
			passExpiresAt: new Date("2026-12-01T00:00:00.000Z"),
		},
		pendingPayment: null,
		now,
	});
	assert.equal(expiredSubSummary.subscriptionState, "expired_paid_pass");
	assert.equal(expiredSubSummary.isPassExpired, true);
	assert.equal(expiredSubSummary.hasActivePaidPass, false);
	assert.equal(expiredSubSummary.daysRemaining, 0);
	assert.equal(expiredSubSummary.canRepurchasePass, true);
});
