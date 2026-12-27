import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireEnrollment } from "../../middleware/require-enrollment.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { interviewController } from "./interview.controller.js";
import {
	adminDisputeParamsSchema,
	adminUserIdParamsSchema,
	bookProfessionalInterviewBodySchema,
	createAdminPeerRoomsBodySchema,
	createMentorSlotBodySchema,
	createPrivateMatchBodySchema,
	enrollmentBookingParamsSchema,
	enrollmentIdParamsSchema,
	enrollmentRequestParamsSchema,
	enrollmentRoomParamsSchema,
	enterPeerRoomBodySchema,
	issueRedoBodySchema,
	joinPeerRoomBodySchema,
	leaveLiveSessionBodySchema,
	mentorInterviewParamsSchema,
	mentorSlotParamsSchema,
	paginationQuerySchema,
	peerScorecardDraftBodySchema,
	recordMentorCalibrationBodySchema,
	reportInterviewIssueBodySchema,
	resolveDisputeBodySchema,
	roomIdParamsSchema,
	roomTurnParamsSchema,
	saveObserverNotesBodySchema,
	scorecardIdParamsSchema,
	submitMentorScorecardBodySchema,
	submitPeerScorecardBodySchema,
	submitScorecardDisputeBodySchema,
	updateLobbyReadinessBodySchema,
	upsertMentorProfileAdminBodySchema,
} from "./interview.validation.js";

const router = Router();

const interviewMutationLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 120,
	message: "Too many interview requests. Please wait briefly and try again.",
});

// ============================================================================
// LiveKit Webhook (Unauthenticated — verified strictly via raw-body HMAC/JWT)
// ============================================================================
router.post("/webhooks/livekit", interviewController.livekitWebhook);

// ============================================================================
// Peer Mock Interviews — Scheduled 6-Seat Rooms & Lobby
// ============================================================================
router.get(
	"/peer/enrollments/:enrollmentId/rooms",
	requireAuth("learner"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.listPeerRooms,
);

router.post(
	"/peer/enrollments/:enrollmentId/rooms/:roomId/join",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: enrollmentRoomParamsSchema,
		body: joinPeerRoomBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.joinPeerRoom,
);

router.delete(
	"/peer/enrollments/:enrollmentId/rooms/:roomId/leave",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({ params: enrollmentRoomParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.leavePeerRoom,
);

router.get(
	"/peer/enrollments/:enrollmentId/rooms/:roomId/lobby",
	requireAuth("learner"),
	validateRequest({ params: enrollmentRoomParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.getPeerLobby,
);

router.patch(
	"/peer/enrollments/:enrollmentId/rooms/:roomId/readiness",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: enrollmentRoomParamsSchema,
		body: updateLobbyReadinessBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.updatePeerReadiness,
);

router.post(
	"/peer/enrollments/:enrollmentId/rooms/:roomId/enter",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: enrollmentRoomParamsSchema,
		body: enterPeerRoomBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.enterPeerRoom,
);

router.post(
	"/peer/enrollments/:enrollmentId/private-matches",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: createPrivateMatchBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.requestPrivateMatch,
);

router.delete(
	"/peer/enrollments/:enrollmentId/private-matches/:requestId",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({ params: enrollmentRequestParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.cancelPrivateMatch,
);

// Peer History (read-only allowed even after pass expiry)
router.get(
	"/peer/enrollments/:enrollmentId/history",
	requireAuth("learner", "platform_admin"),
	validateRequest({
		params: enrollmentIdParamsSchema,
		query: paginationQuerySchema,
	}),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	interviewController.listPeerHistory,
);

// ============================================================================
// Live Interview Room Control
// ============================================================================
router.get(
	"/sessions/:roomId/state",
	requireAuth("learner", "mentor", "platform_admin"),
	validateRequest({ params: roomIdParamsSchema }),
	interviewController.getSessionState,
);

router.post(
	"/sessions/:roomId/token",
	requireAuth("learner", "mentor"),
	interviewMutationLimiter,
	validateRequest({ params: roomIdParamsSchema }),
	interviewController.issueSessionToken,
);

router.get(
	"/sessions/:roomId/turns/:turnId/guide",
	requireAuth("learner"),
	validateRequest({ params: roomTurnParamsSchema }),
	interviewController.getTurnGuide,
);

router.post(
	"/sessions/:roomId/turns/:turnId/next-question",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({ params: roomTurnParamsSchema }),
	interviewController.nextTurnQuestion,
);

router.post(
	"/sessions/:roomId/turns/:turnId/complete",
	requireAuth("learner", "mentor"),
	interviewMutationLimiter,
	validateRequest({ params: roomTurnParamsSchema }),
	interviewController.completeTurn,
);

router.post(
	"/sessions/:roomId/leave",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: roomIdParamsSchema,
		body: leaveLiveSessionBodySchema,
	}),
	interviewController.leaveLiveSession,
);

router.put(
	"/sessions/:roomId/observer-notes",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: roomIdParamsSchema,
		body: saveObserverNotesBodySchema,
	}),
	interviewController.saveObserverNotes,
);

router.put(
	"/sessions/:roomId/turns/:turnId/scorecard-draft",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: roomTurnParamsSchema,
		body: peerScorecardDraftBodySchema,
	}),
	interviewController.savePeerDraft,
);

router.post(
	"/sessions/:roomId/turns/:turnId/scorecard",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: roomTurnParamsSchema,
		body: submitPeerScorecardBodySchema,
	}),
	interviewController.submitPeerScorecard,
);

router.post(
	"/sessions/:roomId/report-issue",
	requireAuth("learner", "mentor"),
	interviewMutationLimiter,
	validateRequest({
		params: roomIdParamsSchema,
		body: reportInterviewIssueBodySchema,
	}),
	interviewController.reportIssue,
);

// ============================================================================
// Professional Mock Interviews (Learner)
// ============================================================================
router.get(
	"/professional/enrollments/:enrollmentId/overview",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	interviewController.getProfessionalOverview,
);

router.post(
	"/professional/enrollments/:enrollmentId/bookings",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: enrollmentIdParamsSchema,
		body: bookProfessionalInterviewBodySchema,
	}),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.bookProfessional,
);

router.delete(
	"/professional/enrollments/:enrollmentId/bookings/:interviewId",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({ params: enrollmentBookingParamsSchema }),
	requireEnrollment({
		paramName: "enrollmentId",
		requiredTier: "paid_pass",
		allowExpiredEnrollment: false,
	}),
	interviewController.cancelProfessional,
);

router.post(
	"/professional/enrollments/:enrollmentId/bookings/:interviewId/join",
	requireAuth("learner", "mentor"),
	interviewMutationLimiter,
	validateRequest({ params: enrollmentBookingParamsSchema }),
	interviewController.joinProfessional,
);

router.get(
	"/professional/enrollments/:enrollmentId/history",
	requireAuth("learner", "platform_admin"),
	validateRequest({ params: enrollmentIdParamsSchema }),
	requireEnrollment({ paramName: "enrollmentId", allowAdmin: true }),
	interviewController.listProfessionalHistory,
);

// ============================================================================
// Mentor Endpoints
// ============================================================================
router.get(
	"/mentor/slots",
	requireAuth("mentor"),
	interviewController.listMentorSlots,
);

router.post(
	"/mentor/slots",
	requireAuth("mentor"),
	interviewMutationLimiter,
	validateRequest({ body: createMentorSlotBodySchema }),
	interviewController.createMentorSlot,
);

router.delete(
	"/mentor/slots/:slotId",
	requireAuth("mentor"),
	interviewMutationLimiter,
	validateRequest({ params: mentorSlotParamsSchema }),
	interviewController.deleteMentorSlot,
);

router.get(
	"/mentor/interviews",
	requireAuth("mentor"),
	interviewController.listMentorInterviews,
);

router.post(
	"/mentor/interviews/:interviewId/scorecard",
	requireAuth("mentor"),
	interviewMutationLimiter,
	validateRequest({
		params: mentorInterviewParamsSchema,
		body: submitMentorScorecardBodySchema,
	}),
	interviewController.submitMentorScorecard,
);

// ============================================================================
// Scorecard Disputes
// ============================================================================
router.post(
	"/scorecards/:scorecardId/disputes",
	requireAuth("learner"),
	interviewMutationLimiter,
	validateRequest({
		params: scorecardIdParamsSchema,
		body: submitScorecardDisputeBodySchema,
	}),
	interviewController.submitDispute,
);

// ============================================================================
// Platform Admin Endpoints
// ============================================================================
router.post(
	"/admin/rooms",
	requireAuth("platform_admin"),
	validateRequest({ body: createAdminPeerRoomsBodySchema }),
	interviewController.createAdminRooms,
);

router.put(
	"/admin/mentors/:userId/profile",
	requireAuth("platform_admin"),
	validateRequest({
		params: adminUserIdParamsSchema,
		body: upsertMentorProfileAdminBodySchema,
	}),
	interviewController.upsertMentorProfile,
);

router.post(
	"/admin/mentors/:userId/calibration",
	requireAuth("platform_admin"),
	validateRequest({
		params: adminUserIdParamsSchema,
		body: recordMentorCalibrationBodySchema,
	}),
	interviewController.recordMentorCalibration,
);

router.post(
	"/admin/interviews/:interviewId/issue-redo",
	requireAuth("platform_admin"),
	validateRequest({
		params: mentorInterviewParamsSchema,
		body: issueRedoBodySchema,
	}),
	interviewController.issueAdminRedo,
);

router.post(
	"/admin/disputes/:reviewRequestId/resolve",
	requireAuth("platform_admin"),
	validateRequest({
		params: adminDisputeParamsSchema,
		body: resolveDisputeBodySchema,
	}),
	interviewController.resolveDispute,
);

export const interviewRoutes = router;
