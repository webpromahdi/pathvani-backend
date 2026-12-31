import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { adminController } from "./admin.controller.js";
import {
	adminBatchIdParamsSchema,
	adminChapterParamsSchema,
	adminInterviewIdParamsSchema,
	adminIssueReportIdParamsSchema,
	adminMissionIdParamsSchema,
	adminNotificationIdParamsSchema,
	adminPackChunkParamsSchema,
	adminPackIdParamsSchema,
	adminPassportIdParamsSchema,
	adminReviewRequestIdParamsSchema,
	adminRoomIdParamsSchema,
	adminSquadIdParamsSchema,
	adminTrackIdParamsSchema,
	adminUserIdParamsSchema,
	assignCalibrationAssessmentSchema,
	assignReviewRequestSchema,
	bulkSchedulePeerRoomsSchema,
	createContentModerationSchema,
	createFraudInvestigationSchema,
	createMentorPayoutSchema,
	createQuestionBankItemSchema,
	createSquadAdminSchema,
	enrollmentTrendsQuerySchema,
	importRkpMarkdownSchema,
	issueTechnicalRedoBodySchema,
	listAdminMentorsQuerySchema,
	listAdminNotificationsQuerySchema,
	listAdminPassportsQuerySchema,
	listAdminPeerRoomsQuerySchema,
	listAdminProInterviewsQuerySchema,
	listAdminRefundsQuerySchema,
	listAdminSquadsQuerySchema,
	listAdminSubscriptionsQuerySchema,
	listAdminsQuerySchema,
	listBatchMembersQuerySchema,
	listCentralReviewsQuerySchema,
	listConfigVersionHistoryQuerySchema,
	listMentorPayoutsQuerySchema,
	listMissionGenerationsQuerySchema,
	listQuestionBankQuerySchema,
	listSupportLearnersQuerySchema,
	listTechnicalIssuesQuerySchema,
	mentorCapacityAnalyticsQuerySchema,
	peerParticipationAnalyticsQuerySchema,
	pendingReviewsOverviewQuerySchema,
	recordProInterviewNoShowSchema,
	resolveContentModerationSchema,
	resolveFraudInvestigationSchema,
	resolveTechnicalIssueSchema,
	revenueAnalyticsQuerySchema,
	revokePassportAdminSchema,
	revokeSessionsBodySchema,
	settingsScopeQuerySchema,
	subscriptionPricingQuerySchema,
	todaysInterviewsQuerySchema,
	updateChapterCheckpointSchema,
	updateMentorScreeningSchema,
	updatePackScoringGuideSchema,
	updatePeerRoomAdminSchema,
	updatePrepAndInterviewRulesSchema,
	updateQuestionBankItemSchema,
	updateScoringSettingsSchema,
	updateSquadAdminSchema,
	updateSubscriptionPricingSchema,
	updateThresholdSettingsSchema,
	validateRkpMarkdownSchema,
} from "./admin.validation.js";

const router = Router();

// Every route under /api/v1/admin strictly requires Platform Admin role
router.use(requireAuth("platform_admin"));

const inviteResendLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 30,
	message: "Too many invitation resend requests. Please try again later.",
});

// ============================================================================
// Screen 1: Overview
// ============================================================================
router.get("/overview/summary", adminController.getDashboardSummary);

router.get(
	"/overview/active-learners-by-track",
	adminController.getActiveLearnersByTrack,
);

router.get(
	"/overview/enrollment-trends",
	validateRequest({ query: enrollmentTrendsQuerySchema }),
	adminController.getEnrollmentTrends,
);

router.get(
	"/overview/todays-interviews",
	validateRequest({ query: todaysInterviewsQuerySchema }),
	adminController.getTodaysInterviews,
);

router.get(
	"/overview/pending-reviews",
	validateRequest({ query: pendingReviewsOverviewQuerySchema }),
	adminController.getPendingReviewsOverview,
);

router.get("/overview/attention-items", adminController.getAttentionItems);

// ============================================================================
// Screen 2: Users & Mentors
// ============================================================================
router.get(
	"/users/:userId",
	validateRequest({ params: adminUserIdParamsSchema }),
	adminController.getUserDetail,
);

router.get(
	"/users/:userId/learner-progress",
	validateRequest({ params: adminUserIdParamsSchema }),
	adminController.getLearnerProgress,
);

router.post(
	"/users/:userId/resend-invite",
	inviteResendLimiter,
	validateRequest({ params: adminUserIdParamsSchema }),
	adminController.resendUserInvite,
);

router.post(
	"/users/:userId/revoke-sessions",
	validateRequest({
		params: adminUserIdParamsSchema,
		body: revokeSessionsBodySchema,
	}),
	adminController.revokeUserSessions,
);

router.get(
	"/mentors",
	validateRequest({ query: listAdminMentorsQuerySchema }),
	adminController.listMentors,
);

router.get(
	"/mentors/:userId",
	validateRequest({ params: adminUserIdParamsSchema }),
	adminController.getMentorDetail,
);

router.get(
	"/mentors/:userId/calibrations",
	validateRequest({ params: adminUserIdParamsSchema }),
	adminController.listMentorCalibrations,
);

router.patch(
	"/mentors/:userId/screening",
	validateRequest({
		params: adminUserIdParamsSchema,
		body: updateMentorScreeningSchema,
	}),
	adminController.updateMentorScreening,
);

router.post(
	"/mentors/:userId/calibration-assessments",
	validateRequest({
		params: adminUserIdParamsSchema,
		body: assignCalibrationAssessmentSchema,
	}),
	adminController.assignMentorCalibrationAssessment,
);

router.get(
	"/admins",
	validateRequest({ query: listAdminsQuerySchema }),
	adminController.listPlatformAdmins,
);

// ============================================================================
// Screen 3: Batches Analytics
// ============================================================================
router.get(
	"/batches/:batchId/members",
	validateRequest({
		params: adminBatchIdParamsSchema,
		query: listBatchMembersQuerySchema,
	}),
	adminController.getBatchMembers,
);

router.get(
	"/batches/:batchId/analytics/progress",
	validateRequest({ params: adminBatchIdParamsSchema }),
	adminController.getBatchProgressAnalytics,
);

router.get(
	"/batches/:batchId/analytics/skill-gap-heatmap",
	validateRequest({ params: adminBatchIdParamsSchema }),
	adminController.getBatchSkillGapHeatmap,
);

router.get(
	"/batches/:batchId/analytics/career-quest",
	validateRequest({ params: adminBatchIdParamsSchema }),
	adminController.getBatchCareerQuestProgress,
);

router.get(
	"/batches/:batchId/analytics/readiness-distribution",
	validateRequest({ params: adminBatchIdParamsSchema }),
	adminController.getBatchReadinessDistribution,
);

router.get(
	"/batches/:batchId/learners-requiring-support",
	validateRequest({
		params: adminBatchIdParamsSchema,
		query: listSupportLearnersQuerySchema,
	}),
	adminController.getBatchLearnersRequiringSupport,
);

// ============================================================================
// Screen 4: Interviews & Squads
// ============================================================================
router.get(
	"/interviews/squads",
	validateRequest({ query: listAdminSquadsQuerySchema }),
	adminController.listSquads,
);

router.post(
	"/interviews/squads",
	validateRequest({ body: createSquadAdminSchema }),
	adminController.createSquad,
);

router.get(
	"/interviews/squads/:squadId",
	validateRequest({ params: adminSquadIdParamsSchema }),
	adminController.getSquadDetail,
);

router.patch(
	"/interviews/squads/:squadId",
	validateRequest({
		params: adminSquadIdParamsSchema,
		body: updateSquadAdminSchema,
	}),
	adminController.updateSquad,
);

router.get(
	"/interviews/peer-rooms",
	validateRequest({ query: listAdminPeerRoomsQuerySchema }),
	adminController.listPeerRooms,
);

router.post(
	"/interviews/peer-rooms/bulk-schedule",
	validateRequest({ body: bulkSchedulePeerRoomsSchema }),
	adminController.bulkSchedulePeerRooms,
);

router.patch(
	"/interviews/peer-rooms/:roomId",
	validateRequest({
		params: adminRoomIdParamsSchema,
		body: updatePeerRoomAdminSchema,
	}),
	adminController.updatePeerRoom,
);

router.get(
	"/interviews/peer-rooms/:roomId/participants",
	validateRequest({ params: adminRoomIdParamsSchema }),
	adminController.getPeerRoomParticipants,
);

router.get(
	"/interviews/peer-rooms/:roomId/turns",
	validateRequest({ params: adminRoomIdParamsSchema }),
	adminController.getPeerRoomTurns,
);

router.get("/interviews/peer-monitoring", adminController.getPeerMonitoring);

router.get(
	"/interviews/professional",
	validateRequest({ query: listAdminProInterviewsQuerySchema }),
	adminController.listProfessionalInterviews,
);

router.get(
	"/interviews/professional/:interviewId",
	validateRequest({ params: adminInterviewIdParamsSchema }),
	adminController.getProfessionalInterviewDetail,
);

router.post(
	"/interviews/professional/:interviewId/no-show",
	validateRequest({
		params: adminInterviewIdParamsSchema,
		body: recordProInterviewNoShowSchema,
	}),
	adminController.recordProfessionalInterviewNoShow,
);

router.post(
	"/interviews/technical-issues/:issueReportId/redo",
	validateRequest({
		params: adminIssueReportIdParamsSchema,
		body: issueTechnicalRedoBodySchema,
	}),
	adminController.issueTechnicalFailureRedoFromIssue,
);

router.get(
	"/interviews/analytics/peer-participation",
	validateRequest({ query: peerParticipationAnalyticsQuerySchema }),
	adminController.getPeerParticipationAnalytics,
);

router.get(
	"/interviews/analytics/mentor-capacity",
	validateRequest({ query: mentorCapacityAnalyticsQuerySchema }),
	adminController.getMentorCapacityAnalytics,
);

// ============================================================================
// Screen 5: Tracks, RKP, Question Bank & Scoring Guides
// ============================================================================
router.get(
	"/content/tracks/:trackId/chapters",
	validateRequest({ params: adminTrackIdParamsSchema }),
	adminController.listTrackChapters,
);

router.patch(
	"/content/tracks/:trackId/chapters/:topicNodeId/checkpoint",
	validateRequest({
		params: adminChapterParamsSchema,
		body: updateChapterCheckpointSchema,
	}),
	adminController.updateChapterCheckpoint,
);

router.post(
	"/content/packs/validate",
	validateRequest({ body: validateRkpMarkdownSchema }),
	adminController.validateRkpMarkdown,
);

router.post(
	"/content/packs/import",
	validateRequest({ body: importRkpMarkdownSchema }),
	adminController.importRkpMarkdown,
);

router.get(
	"/content/packs/:packId",
	validateRequest({ params: adminPackIdParamsSchema }),
	adminController.getPackDetail,
);

router.get(
	"/content/questions",
	validateRequest({ query: listQuestionBankQuerySchema }),
	adminController.listQuestionBank,
);

router.post(
	"/content/packs/:packId/questions",
	validateRequest({
		params: adminPackIdParamsSchema,
		body: createQuestionBankItemSchema,
	}),
	adminController.createQuestionBankItem,
);

router.patch(
	"/content/packs/:packId/questions/:chunkId",
	validateRequest({
		params: adminPackChunkParamsSchema,
		body: updateQuestionBankItemSchema,
	}),
	adminController.updateQuestionBankItem,
);

router.get(
	"/content/tracks/:trackId/scoring-guide",
	validateRequest({ params: adminTrackIdParamsSchema }),
	adminController.getTrackScoringGuide,
);

router.put(
	"/content/packs/:packId/scoring-guide",
	validateRequest({
		params: adminPackIdParamsSchema,
		body: updatePackScoringGuideSchema,
	}),
	adminController.updatePackScoringGuide,
);

router.get(
	"/content/missions/:missionId",
	validateRequest({ params: adminMissionIdParamsSchema }),
	adminController.getMissionDetail,
);

router.get(
	"/content/mission-generations",
	validateRequest({ query: listMissionGenerationsQuerySchema }),
	adminController.listMissionGenerations,
);

// ============================================================================
// Screen 6: Reviews, Moderation, Fraud & Credential Revocation
// (Static /reviews/* subpaths mounted BEFORE /reviews/:reviewRequestId!)
// ============================================================================
router.get(
	"/reviews",
	validateRequest({ query: listCentralReviewsQuerySchema }),
	adminController.listCentralReviews,
);

router.get(
	"/reviews/technical-issues",
	validateRequest({ query: listTechnicalIssuesQuerySchema }),
	adminController.listTechnicalIssues,
);

router.post(
	"/reviews/technical-issues/:issueReportId/resolve",
	validateRequest({
		params: adminIssueReportIdParamsSchema,
		body: resolveTechnicalIssueSchema,
	}),
	adminController.resolveTechnicalIssue,
);

router.post(
	"/reviews/content-moderation",
	validateRequest({ body: createContentModerationSchema }),
	adminController.createContentModerationTicket,
);

router.post(
	"/reviews/content-moderation/:reviewRequestId/resolve",
	validateRequest({
		params: adminReviewRequestIdParamsSchema,
		body: resolveContentModerationSchema,
	}),
	adminController.resolveContentModeration,
);

router.get("/reviews/fraud-alerts", adminController.getFraudAlerts);

router.post(
	"/reviews/fraud-investigations",
	validateRequest({ body: createFraudInvestigationSchema }),
	adminController.createFraudInvestigation,
);

router.post(
	"/reviews/fraud-investigations/:reviewRequestId/resolve",
	validateRequest({
		params: adminReviewRequestIdParamsSchema,
		body: resolveFraudInvestigationSchema,
	}),
	adminController.resolveFraudInvestigation,
);

router.get(
	"/reviews/:reviewRequestId",
	validateRequest({ params: adminReviewRequestIdParamsSchema }),
	adminController.getReviewEvidenceAndHistory,
);

router.patch(
	"/reviews/:reviewRequestId/assign",
	validateRequest({
		params: adminReviewRequestIdParamsSchema,
		body: assignReviewRequestSchema,
	}),
	adminController.assignReviewRequest,
);

router.get(
	"/passports",
	validateRequest({ query: listAdminPassportsQuerySchema }),
	adminController.listPassports,
);

router.post(
	"/passports/:passportId/revoke",
	validateRequest({
		params: adminPassportIdParamsSchema,
		body: revokePassportAdminSchema,
	}),
	adminController.revokePassport,
);

// ============================================================================
// Screen 7: Payments, Revenue, Subscriptions & Mentor Payouts
// ============================================================================
router.get("/payments/financial-summary", adminController.getFinancialSummary);

router.get(
	"/payments/revenue-analytics",
	validateRequest({ query: revenueAnalyticsQuerySchema }),
	adminController.getRevenueAnalytics,
);

router.get(
	"/payments/subscriptions",
	validateRequest({ query: listAdminSubscriptionsQuerySchema }),
	adminController.listSubscriptions,
);

router.get(
	"/payments/refunds",
	validateRequest({ query: listAdminRefundsQuerySchema }),
	adminController.listRefundRequests,
);

router.get(
	"/payments/subscription-pricing",
	validateRequest({ query: subscriptionPricingQuerySchema }),
	adminController.getSubscriptionPricing,
);

router.put(
	"/payments/subscription-pricing",
	validateRequest({ body: updateSubscriptionPricingSchema }),
	adminController.updateSubscriptionPricing,
);

router.get(
	"/payments/mentor-payouts/summary",
	adminController.getMentorPayoutSummary,
);

router.get(
	"/payments/mentor-payouts",
	validateRequest({ query: listMentorPayoutsQuerySchema }),
	adminController.listMentorPayouts,
);

router.post(
	"/payments/mentor-payouts",
	validateRequest({ body: createMentorPayoutSchema }),
	adminController.createMentorPayout,
);

// ============================================================================
// Screen 8: Settings, Rules, Version History & Admin Notifications
// ============================================================================
router.get(
	"/settings/scoring",
	validateRequest({ query: settingsScopeQuerySchema }),
	adminController.getScoringSettings,
);

router.put(
	"/settings/scoring",
	validateRequest({ body: updateScoringSettingsSchema }),
	adminController.updateScoringSettings,
);

router.get(
	"/settings/thresholds",
	validateRequest({ query: settingsScopeQuerySchema }),
	adminController.getThresholdSettings,
);

router.put(
	"/settings/thresholds",
	validateRequest({ body: updateThresholdSettingsSchema }),
	adminController.updateThresholdSettings,
);

router.get(
	"/settings/rules",
	validateRequest({ query: settingsScopeQuerySchema }),
	adminController.getPrepAndInterviewRules,
);

router.put(
	"/settings/rules",
	validateRequest({ body: updatePrepAndInterviewRulesSchema }),
	adminController.updatePrepAndInterviewRules,
);

router.get(
	"/settings/version-history",
	validateRequest({ query: listConfigVersionHistoryQuerySchema }),
	adminController.listConfigVersionHistory,
);

router.get(
	"/settings/roles-permissions",
	adminController.getRolesAndPermissions,
);

router.get("/settings/audit-logs/summary", adminController.getAuditLogsSummary);

router.get(
	"/settings/notifications",
	validateRequest({ query: listAdminNotificationsQuerySchema }),
	adminController.listAdminNotifications,
);

router.post(
	"/settings/notifications/sync",
	adminController.syncAdminNotifications,
);

router.post(
	"/settings/notifications/read-all",
	adminController.markAllAdminNotificationsRead,
);

router.patch(
	"/settings/notifications/:notificationId/read",
	validateRequest({ params: adminNotificationIdParamsSchema }),
	adminController.markAdminNotificationRead,
);

export const adminRoutes = router;
