import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import {
	advanceInterviewerQuestion,
	completeActiveTurn,
	getLiveSessionState,
	getTurnPrivateAiGuide,
	handleDeliberateLeave,
	handleLiveKitWebhook,
	issueLiveSessionVideoToken,
	reportInterviewIssue,
	saveObserverNotes,
} from "./live-session.service.js";
import {
	cancelMentorSlot,
	createMentorSlot,
	listMentorAssignedInterviews,
	listMentorSlots,
	recordMentorCalibrationAdmin,
	upsertMentorProfileAdmin,
} from "./mentor-management.service.js";
import {
	admitLearnerToLiveRoom,
	createScheduledRoomsAdmin,
	getRoomLobbyState,
	joinScheduledRoom,
	leaveScheduledRoom,
	listScheduledRoomsForEnrollment,
	updateLobbyReadiness,
} from "./peer-room.service.js";
import {
	listPeerInterviewHistory,
	savePeerScorecardDraft,
	submitPeerScorecard,
} from "./peer-scorecard.service.js";
import {
	cancelPrivatePracticeMatch,
	requestPrivatePracticeMatch,
} from "./private-match.service.js";
import {
	bookProfessionalInterview,
	cancelProfessionalBooking,
	getProfessionalInterviewOverview,
	issueTechnicalFailureRedoAdmin,
	joinProfessionalInterview,
	listProfessionalInterviewHistory,
	submitMentorScorecard,
} from "./professional-interview.service.js";
import {
	resolveScorecardDisputeAdmin,
	submitScorecardDispute,
} from "./scorecard-dispute.service.js";

function requireUserId(req: Request): string {
	const userId = req.user?.id;
	if (!userId) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	return userId;
}

function getParam(req: Request, key: string): string {
	const val = req.params[key];
	if (typeof val !== "string" || val.length === 0) {
		throw new AppError(422, "INVALID_PARAM", `Missing route parameter: ${key}`);
	}
	return val;
}

export const interviewController = {
	// ---- Peer Rooms & Lobby ----
	listPeerRooms: async (req: Request, res: Response): Promise<void> => {
		const data = await listScheduledRoomsForEnrollment(
			getParam(req, "enrollmentId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Scheduled peer interview rooms retrieved.",
			data,
		});
	},

	joinPeerRoom: async (req: Request, res: Response): Promise<void> => {
		const data = await joinScheduledRoom({
			enrollmentId: getParam(req, "enrollmentId"),
			roomId: getParam(req, "roomId"),
			userId: requireUserId(req),
			consentedToShared: Boolean(req.body?.consentedToShared),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Joined scheduled peer interview room.",
			data,
		});
	},

	leavePeerRoom: async (req: Request, res: Response): Promise<void> => {
		const data = await leaveScheduledRoom({
			roomId: getParam(req, "roomId"),
			userId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Left peer interview lobby.",
			data,
		});
	},

	getPeerLobby: async (req: Request, res: Response): Promise<void> => {
		const data = await getRoomLobbyState(
			getParam(req, "roomId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview lobby retrieved.",
			data,
		});
	},

	updatePeerReadiness: async (req: Request, res: Response): Promise<void> => {
		const data = await updateLobbyReadiness({
			roomId: getParam(req, "roomId"),
			userId: requireUserId(req),
			status: req.body.status,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Lobby readiness updated.",
			data,
		});
	},

	enterPeerRoom: async (req: Request, res: Response): Promise<void> => {
		const data = await admitLearnerToLiveRoom({
			roomId: getParam(req, "roomId"),
			userId: requireUserId(req),
			consentedToUnscored: Boolean(req.body?.consentedToUnscored),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Admitted to live interview room.",
			data,
		});
	},

	// ---- Private 1-on-1 Matchmaking ----
	requestPrivateMatch: async (req: Request, res: Response): Promise<void> => {
		const data = await requestPrivatePracticeMatch({
			enrollmentId: getParam(req, "enrollmentId"),
			userId: requireUserId(req),
			topicSkillNodeId: req.body.topicSkillNodeId,
			difficulty: req.body.difficulty,
			format: req.body.format,
			preferredStartAt: req.body.preferredStartAt,
		});
		sendResponse(res, {
			statusCode: data.matchedRoom ? 201 : 202,
			message: data.matchedRoom
				? "Matched for private 1-on-1 practice."
				: "Private 1-on-1 practice request queued.",
			data,
		});
	},

	cancelPrivateMatch: async (req: Request, res: Response): Promise<void> => {
		const data = await cancelPrivatePracticeMatch({
			enrollmentId: getParam(req, "enrollmentId"),
			requestId: getParam(req, "requestId"),
			userId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Private practice request cancelled.",
			data,
		});
	},

	// ---- Live Session Control ----
	getSessionState: async (req: Request, res: Response): Promise<void> => {
		const data = await getLiveSessionState(
			getParam(req, "roomId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Live interview state retrieved.",
			data,
		});
	},

	issueSessionToken: async (req: Request, res: Response): Promise<void> => {
		const data = await issueLiveSessionVideoToken(
			getParam(req, "roomId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Live video token issued.",
			data,
		});
	},

	getTurnGuide: async (req: Request, res: Response): Promise<void> => {
		const data = await getTurnPrivateAiGuide(
			getParam(req, "roomId"),
			getParam(req, "turnId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Private AI interview guide retrieved.",
			data,
		});
	},

	nextTurnQuestion: async (req: Request, res: Response): Promise<void> => {
		const data = await advanceInterviewerQuestion(
			getParam(req, "roomId"),
			getParam(req, "turnId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Advanced to next interview question.",
			data,
		});
	},

	completeTurn: async (req: Request, res: Response): Promise<void> => {
		const data = await completeActiveTurn({
			roomId: getParam(req, "roomId"),
			turnId: getParam(req, "turnId"),
			actorUserId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Interview turn completed.",
			data,
		});
	},

	leaveLiveSession: async (req: Request, res: Response): Promise<void> => {
		const data = await handleDeliberateLeave(
			getParam(req, "roomId"),
			requireUserId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Left live interview session.",
			data,
		});
	},

	saveObserverNotes: async (req: Request, res: Response): Promise<void> => {
		const data = await saveObserverNotes(
			getParam(req, "roomId"),
			requireUserId(req),
			req.body.notes,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Private observer notes saved.",
			data,
		});
	},

	savePeerDraft: async (req: Request, res: Response): Promise<void> => {
		const data = await savePeerScorecardDraft({
			roomId: getParam(req, "roomId"),
			turnId: getParam(req, "turnId"),
			evaluatorUserId: requireUserId(req),
			payload: req.body,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Peer scorecard draft saved.",
			data,
		});
	},

	submitPeerScorecard: async (req: Request, res: Response): Promise<void> => {
		const data = await submitPeerScorecard({
			roomId: getParam(req, "roomId"),
			turnId: getParam(req, "turnId"),
			evaluatorUserId: requireUserId(req),
			overallLevel: req.body.overallLevel,
			technicalAccuracy: req.body.technicalAccuracy,
			conceptualUnderstanding: req.body.conceptualUnderstanding,
			logicalReasoning: req.body.logicalReasoning,
			communicationClarity: req.body.communicationClarity,
			strength: req.body.strength,
			improvement: req.body.improvement,
			note: req.body.note,
			recommendedConcepts: req.body.recommendedConcepts,
			recommendedTopicIds: req.body.recommendedTopicIds,
			...(req.body.idempotencyKey
				? { idempotencyKey: req.body.idempotencyKey }
				: {}),
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Peer scorecard submitted.",
			data,
		});
	},

	reportIssue: async (req: Request, res: Response): Promise<void> => {
		const data = await reportInterviewIssue({
			reporterUserId: requireUserId(req),
			peerRoomId: getParam(req, "roomId"),
			category: req.body.category,
			description: req.body.description,
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Interview issue reported.",
			data,
		});
	},

	listPeerHistory: async (req: Request, res: Response): Promise<void> => {
		const page = Number(req.query.page ?? 1);
		const limit = Number(req.query.limit ?? 20);
		const result = await listPeerInterviewHistory({
			enrollmentId: getParam(req, "enrollmentId"),
			userId: requireUserId(req),
			page,
			limit,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview history retrieved.",
			data: result.items,
			meta: result.meta,
		});
	},

	// ---- Professional Mock Interviews ----
	getProfessionalOverview: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await getProfessionalInterviewOverview(
			getParam(req, "enrollmentId"),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Professional mock interview overview retrieved.",
			data,
		});
	},

	bookProfessional: async (req: Request, res: Response): Promise<void> => {
		const data = await bookProfessionalInterview({
			enrollmentId: getParam(req, "enrollmentId"),
			userId: requireUserId(req),
			slotId: req.body.slotId,
			...(req.body.focusCriteria
				? { focusCriteria: req.body.focusCriteria }
				: {}),
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Professional mock interview booked.",
			data,
		});
	},

	cancelProfessional: async (req: Request, res: Response): Promise<void> => {
		const data = await cancelProfessionalBooking({
			enrollmentId: getParam(req, "enrollmentId"),
			interviewId: getParam(req, "interviewId"),
			userId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Professional mock interview cancelled.",
			data,
		});
	},

	joinProfessional: async (req: Request, res: Response): Promise<void> => {
		const data = await joinProfessionalInterview({
			interviewId: getParam(req, "interviewId"),
			userId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Joined professional mock interview.",
			data,
		});
	},

	listProfessionalHistory: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await listProfessionalInterviewHistory({
			enrollmentId: getParam(req, "enrollmentId"),
			userId: requireUserId(req),
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Professional interview history retrieved.",
			data,
		});
	},

	// ---- Mentor Endpoints ----
	listMentorSlots: async (req: Request, res: Response): Promise<void> => {
		const data = await listMentorSlots(requireUserId(req));
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor availability slots retrieved.",
			data,
		});
	},

	createMentorSlot: async (req: Request, res: Response): Promise<void> => {
		const data = await createMentorSlot({
			mentorUserId: requireUserId(req),
			careerTrackId: req.body.careerTrackId,
			slotStartAt: req.body.slotStartAt,
			...(req.body.durationMinutes
				? { durationMinutes: req.body.durationMinutes }
				: {}),
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Mentor availability slot created.",
			data,
		});
	},

	deleteMentorSlot: async (req: Request, res: Response): Promise<void> => {
		const data = await cancelMentorSlot(
			requireUserId(req),
			getParam(req, "slotId"),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor availability slot cancelled.",
			data,
		});
	},

	listMentorInterviews: async (req: Request, res: Response): Promise<void> => {
		const data = await listMentorAssignedInterviews(requireUserId(req));
		sendResponse(res, {
			statusCode: 200,
			message: "Assigned mentor interviews retrieved.",
			data,
		});
	},

	submitMentorScorecard: async (req: Request, res: Response): Promise<void> => {
		const data = await submitMentorScorecard({
			interviewId: getParam(req, "interviewId"),
			mentorUserId: requireUserId(req),
			criteriaScores: req.body.criteriaScores,
			strength: req.body.strength,
			improvementPoint: req.body.improvementPoint,
			assessmentNote: req.body.assessmentNote,
			mustHaveFlags: req.body.mustHaveFlags,
			recommendedTopicIds: req.body.recommendedTopicIds,
			...(req.body.privateDeliveryFeedback
				? { privateDeliveryFeedback: req.body.privateDeliveryFeedback }
				: {}),
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Mentor scorecard submitted.",
			data,
		});
	},

	// ---- Disputes ----
	submitDispute: async (req: Request, res: Response): Promise<void> => {
		const data = await submitScorecardDispute({
			scorecardId: getParam(req, "scorecardId"),
			candidateUserId: requireUserId(req),
			reason: req.body.reason,
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Scorecard dispute submitted.",
			data,
		});
	},

	// ---- Admin Endpoints ----
	createAdminRooms: async (req: Request, res: Response): Promise<void> => {
		const data = await createScheduledRoomsAdmin({
			actorUserId: requireUserId(req),
			careerTrackId: req.body.careerTrackId,
			batchId: req.body.batchId,
			squadId: req.body.squadId,
			topicSkillNodeId: req.body.topicSkillNodeId,
			difficulty: req.body.difficulty,
			rooms: req.body.rooms,
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Scheduled peer rooms created.",
			data,
		});
	},

	upsertMentorProfile: async (req: Request, res: Response): Promise<void> => {
		const data = await upsertMentorProfileAdmin({
			userId: getParam(req, "userId"),
			approvedTrackIds: req.body.approvedTrackIds,
			headline: req.body.headline,
			credentials: req.body.credentials,
			title: req.body.title,
			company: req.body.company,
			avatarUrl: req.body.avatarUrl,
			bio: req.body.bio,
			focusCriteria: req.body.focusCriteria,
			weeklyCapacity: req.body.weeklyCapacity,
			isActive: req.body.isActive,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor profile saved.",
			data,
		});
	},

	recordMentorCalibration: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await recordMentorCalibrationAdmin({
			actorAdminUserId: requireUserId(req),
			mentorUserId: getParam(req, "userId"),
			careerTrackId: req.body.careerTrackId,
			isCalibrated: req.body.isCalibrated,
			validityMonths: req.body.validityMonths,
			criteriaScores: req.body.criteriaScores,
			assessmentNote: req.body.assessmentNote,
		});
		sendResponse(res, {
			statusCode: 201,
			message: "Mentor calibration recorded.",
			data,
		});
	},

	issueAdminRedo: async (req: Request, res: Response): Promise<void> => {
		const data = await issueTechnicalFailureRedoAdmin({
			interviewId: getParam(req, "interviewId"),
			adminUserId: requireUserId(req),
			reason: req.body.reason,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Technical failure redo issued.",
			data,
		});
	},

	resolveDispute: async (req: Request, res: Response): Promise<void> => {
		const data = await resolveScorecardDisputeAdmin({
			reviewRequestId: getParam(req, "reviewRequestId"),
			adminUserId: requireUserId(req),
			decision: req.body.decision,
			resolutionNote: req.body.resolutionNote,
			correctedCriteriaScores: req.body.correctedCriteriaScores,
			correctedStrength: req.body.correctedStrength,
			correctedImprovementPoint: req.body.correctedImprovementPoint,
			correctedAssessmentNote: req.body.correctedAssessmentNote,
		});
		sendResponse(res, {
			statusCode: 200,
			message: "Scorecard dispute resolved.",
			data,
		});
	},

	// ---- LiveKit Webhook ----
	livekitWebhook: async (req: Request, res: Response): Promise<void> => {
		const rawBody =
			(req as Request & { rawBody?: string }).rawBody ??
			(Buffer.isBuffer(req.body)
				? req.body.toString("utf8")
				: JSON.stringify(req.body ?? {}));
		const authHeader = req.headers.authorization;
		const data = await handleLiveKitWebhook(rawBody, authHeader);
		sendResponse(res, {
			statusCode: 200,
			message: "Webhook processed.",
			data,
		});
	},
};
