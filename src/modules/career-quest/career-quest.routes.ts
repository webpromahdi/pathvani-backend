import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { AppError } from "../../utils/app-error.js";
import { careerQuestController } from "./career-quest.controller.js";
import {
	adminGenerateMissionBodySchema,
	adminListMissionsQuerySchema,
	adminMissionIdParamsSchema,
	adminReviewMissionBodySchema,
	attemptChallengeParamsSchema,
	attemptIdParamsSchema,
	chapterIdParamsSchema,
	checkSimplerPracticeBodySchema,
	enrollmentIdParamsSchema,
	evaluateChallengeBodySchema,
	generateMissionBodySchema,
	generationIdParamsSchema,
	launchSkillProgressTopicBodySchema,
	listMissionsQuerySchema,
	missionIdParamsSchema,
	recordAssistanceBodySchema,
	reviewItemIdParamsSchema,
	reviewQueueQuerySchema,
	saveDraftBodySchema,
	skillHistoryQuerySchema,
	skillMapQuerySchema,
	skillRefParamsSchema,
	startAttemptBodySchema,
	submitAttemptBodySchema,
	topicNodeParamsSchema,
} from "./career-quest.validation.js";

const router = Router();

const questMutationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 120,
	message:
		"Too many Career Quest requests. Please wait briefly before trying again.",
});

const questGenerationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 25,
	message:
		"Too many AI mission generation requests. Please wait briefly before generating another mission.",
});

/**
 * Enforces Career Quest read access per Doc §5.1 & §7.17:
 * - Free tier (`accessTier === "free"`): blocked with `403 PAID_PASS_REQUIRED`.
 * - Paid pass (`accessTier === "paid_pass"`): allowed both while active AND after expiry
 *   (read-only historical preservation; writes remain blocked with `403 PASS_EXPIRED`).
 * - Platform Admin: allowed.
 */
function requireCareerQuestReadAccess(
	req: Request,
	_res: Response,
	next: NextFunction,
): void {
	if (req.user?.role === "platform_admin") {
		next();
		return;
	}
	if (!req.enrollment) {
		next(new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found."));
		return;
	}
	if (req.enrollment.accessTier !== "paid_pass") {
		next(
			new AppError(
				403,
				"PAID_PASS_REQUIRED",
				"An active 3-Month Pass is required to access Career Quest.",
			),
		);
		return;
	}
	next();
}

// ============================================================================
// Learner Read Endpoints (Overview, Catalog, Skills, Chapters, Review, Daily)
// ============================================================================

// Screen 1: Personalized Career Quest Overview
router.get(
	"/enrollments/:enrollmentId/overview",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getOverview,
);

// Searchable, filterable, paginated Career Quest Mission catalog
router.get(
	"/enrollments/:enrollmentId/missions",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: listMissionsQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.listMissions,
);

// Screen 2: Skill Detail (accepts UUID or slug)
router.get(
	"/enrollments/:enrollmentId/skills/:skillRef",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: skillRefParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getSkillDetail,
);

// Skill-specific assessment history (Score Ledger + Mission Attempts)
router.get(
	"/enrollments/:enrollmentId/skills/:skillRef/history",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: skillRefParamsSchema,
		query: skillHistoryQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getSkillHistory,
);

// Screen 3: Chapter Detail
router.get(
	"/enrollments/:enrollmentId/chapters/:chapterId",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: chapterIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getChapterDetail,
);

// Screen 7: Dynamic Skill Map (read-only Initial Skill Map preview allowed on Free tier per Doc §5.1)
router.get(
	"/enrollments/:enrollmentId/skill-map",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: skillMapQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	careerQuestController.getSkillMap,
);

// Screen 8: Career Road, XP Ledger, Streak & Permanent Achievements
router.get(
	"/enrollments/:enrollmentId/career-road",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	careerQuestController.getCareerRoad,
);

// Batch-scoped Daily Quest (Asia/Dhaka)
router.get(
	"/enrollments/:enrollmentId/daily-quest",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getDailyQuest,
);

// Answer-free shareable Daily Quest result card
router.get(
	"/enrollments/:enrollmentId/daily-quest/share-card",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getDailyQuestShareCard,
);

// Screen 4: Targeted Review Queue
router.get(
	"/enrollments/:enrollmentId/review-queue",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: reviewQueueQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getReviewQueue,
);

// Targeted Review item spaced-repetition history
router.get(
	"/enrollments/:enrollmentId/review-queue/:reviewItemId/history",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: reviewItemIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getReviewItemHistory,
);

// Poll AI mission generation lifecycle status
router.get(
	"/enrollments/:enrollmentId/generations/:generationId",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: generationIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getGenerationStatus,
);

// Unified Mission Player Session (Learner-safe Brief + Discover + answer-stripped Challenges)
router.get(
	"/enrollments/:enrollmentId/missions/:missionId",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: missionIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getMissionSession,
);

// Specific Attempt detail & expandable summary review
router.get(
	"/enrollments/:enrollmentId/attempts/:attemptId",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: attemptIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	requireCareerQuestReadAccess,
	careerQuestController.getAttemptDetail,
);

// ============================================================================
// Learner Write Endpoints (Active Non-Expired 3-Month Pass Strictly Enforced)
// ============================================================================

// Launch / resolve a topic activity from My Skill Progress (active non-expired pass required)
router.post(
	"/enrollments/:enrollmentId/skill-map/topics/:topicNodeId/launch",
	requireAuth("learner"),
	questGenerationLimiter,
	validateRequest({
		params: topicNodeParamsSchema,
		body: launchSkillProgressTopicBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.launchSkillProgressTopic,
);

// AI-powered RKP-grounded mission generation (sync or async)
router.post(
	"/enrollments/:enrollmentId/missions/generate",
	requireAuth("learner"),
	questGenerationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: generateMissionBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.generateMission,
);

// Start, resume, or launch an equivalent retry attempt
router.post(
	"/enrollments/:enrollmentId/missions/:missionId/attempts",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: missionIdParamsSchema,
		body: startAttemptBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.startOrResumeAttempt,
);

// Autosave / Save & Exit draft with optimistic version concurrency
router.patch(
	"/enrollments/:enrollmentId/attempts/:attemptId/draft",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: attemptIdParamsSchema,
		body: saveDraftBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.saveDraft,
);

// Need Help / Assistance actions (blocked for Chapter Checkpoints; marks attempt assisted)
router.post(
	"/enrollments/:enrollmentId/attempts/:attemptId/assistance",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: attemptIdParamsSchema,
		body: recordAssistanceBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.recordAssistance,
);

// Server-side check for Simpler Practice warm-up (keeps answer key server-only)
router.post(
	"/enrollments/:enrollmentId/attempts/:attemptId/simpler-practice/check",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: attemptIdParamsSchema,
		body: checkSimplerPracticeBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.checkSimplerPractice,
);

// Mid-mission single-challenge evaluation & Immediate Feedback
router.post(
	"/enrollments/:enrollmentId/attempts/:attemptId/challenges/:challengeId/evaluate",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: attemptChallengeParamsSchema,
		body: evaluateChallengeBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.evaluateChallenge,
);

// Finalize attempt -> Score Ledger + XP + Review Queue + Sprint + Readiness Summary
router.post(
	"/enrollments/:enrollmentId/attempts/:attemptId/submit",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({
		params: attemptIdParamsSchema,
		body: submitAttemptBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.submitAttempt,
);

// Start a Targeted Review mission from a Review Queue item
router.post(
	"/enrollments/:enrollmentId/review-queue/:reviewItemId/start",
	requireAuth("learner"),
	questMutationLimiter,
	validateRequest({ params: reviewItemIdParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	careerQuestController.startReviewMission,
);

// ============================================================================
// Platform Admin Content Review & Generation Endpoints
// ============================================================================

router.get(
	"/admin/missions",
	requireAuth("platform_admin"),
	validateRequest({ query: adminListMissionsQuerySchema }),
	careerQuestController.listAdminMissions,
);

router.post(
	"/admin/missions/generate",
	requireAuth("platform_admin"),
	validateRequest({ body: adminGenerateMissionBodySchema }),
	careerQuestController.generateAdminMission,
);

router.patch(
	"/admin/missions/:missionId/review",
	requireAuth("platform_admin"),
	validateRequest({
		params: adminMissionIdParamsSchema,
		body: adminReviewMissionBodySchema,
	}),
	careerQuestController.reviewAdminMission,
);

export const careerQuestRoutes = router;
