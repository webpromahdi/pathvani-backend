import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import {
	type PaginationMeta,
	sendResponse,
} from "../../utils/send-response.js";
import type {
	AiDraftAssessmentNoteBody,
	BulkCreateAvailabilitySlotsBody,
	CancelMentorInterviewBody,
	CapacityQuery,
	CompleteProInterviewBody,
	CreateSingleAvailabilitySlotBody,
	DailyScheduleQuery,
	GenerateProInterviewQuestionsBody,
	ListAvailabilitySlotsQuery,
	ListCalibrationAssessmentsQuery,
	ListEarningsInterviewsQuery,
	ListMentorDisputesQuery,
	ListMentorInterviewsQuery,
	ListMentorNotificationsQuery,
	ListMentorPaymentsQuery,
	MonthlyEarningsQuery,
	RecordCandidateNoShowBody,
	ReportProInterviewIssueBody,
	RespondToDisputeBody,
	SaveMentorScorecardDraftBody,
	SlotGenerationSpec,
	SubmitCalibrationAssessmentBody,
	SubmitCorrectionRequestBody,
	UpdateAvailabilitySlotBody,
	UpdateMentorPreferencesBody,
	UpdateMentorProfileBody,
	ValidateMentorScorecardBody,
	WeeklyAvailabilityCalendarQuery,
} from "./mentor.validation.js";
import { mentorAvailabilityService } from "./mentor-availability.service.js";
import { mentorEarningsService } from "./mentor-earnings.service.js";
import { mentorInterviewsService } from "./mentor-interviews.service.js";
import { mentorProfileCalibrationService } from "./mentor-profile-calibration.service.js";
import { mentorRoomService } from "./mentor-room.service.js";
import { mentorScorecardService } from "./mentor-scorecard.service.js";

function requireMentorId(req: Request): string {
	if (!req.user?.id) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
	}
	return req.user.id;
}

function sendOk<T>(
	res: Response,
	statusCode: number,
	message: string,
	data?: T,
	meta?: PaginationMeta,
): void {
	sendResponse(res, { statusCode, message, data, meta });
}

export const mentorController = {
	// ========================================================================
	// Screen 1: My Interviews & Notifications
	// ========================================================================
	async getDashboardSummary(req: Request, res: Response) {
		const data = await mentorInterviewsService.getMentorDashboardSummary(
			requireMentorId(req),
		);
		sendOk(res, 200, "Mentor dashboard summary fetched", data);
	},

	async getNextScheduledInterview(req: Request, res: Response) {
		const data = await mentorInterviewsService.getNextScheduledInterview(
			requireMentorId(req),
		);
		sendOk(res, 200, "Next scheduled interview fetched", data);
	},

	async listInterviews(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListMentorInterviewsQuery;
		const result = await mentorInterviewsService.listMentorInterviews(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Mentor interviews fetched", result.items, result.meta);
	},

	async getActionRequired(req: Request, res: Response) {
		const data = await mentorInterviewsService.getMentorActionRequired(
			requireMentorId(req),
		);
		sendOk(res, 200, "Mentor action-required items fetched", data);
	},

	async getInterviewDetail(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorInterviewsService.getMentorInterviewDetail(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Interview details fetched", data);
	},

	async getAssignedCandidate(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data =
			await mentorInterviewsService.getAssignedCandidatePreparationSummary(
				requireMentorId(req),
				interviewId,
			);
		sendOk(res, 200, "Assigned candidate preparation summary fetched", data);
	},

	async getInterviewScoringGuide(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorInterviewsService.getInterviewApprovedScoringGuide(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Approved Scoring Guide fetched", data);
	},

	async cancelInterview(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as CancelMentorInterviewBody;
		const data = await mentorInterviewsService.cancelMentorInterview(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Interview cancelled", data);
	},

	async recordCandidateNoShow(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as RecordCandidateNoShowBody;
		const data = await mentorInterviewsService.recordCandidateNoShow(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Candidate no-show recorded", data);
	},

	async listDisputes(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListMentorDisputesQuery;
		const result = await mentorInterviewsService.listMentorDisputes(
			requireMentorId(req),
			query,
		);
		sendOk(
			res,
			200,
			"Mentor disputes and correction requests fetched",
			result.items,
			result.meta,
		);
	},

	async listNotifications(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListMentorNotificationsQuery;
		const result = await mentorInterviewsService.listMentorNotifications(
			requireMentorId(req),
			query,
		);
		sendOk(
			res,
			200,
			"Mentor notifications fetched",
			{ unreadCount: result.unreadCount, items: result.items },
			result.meta,
		);
	},

	async syncNotifications(req: Request, res: Response) {
		const data = await mentorInterviewsService.syncMentorNotifications(
			requireMentorId(req),
		);
		sendOk(res, 200, "Mentor notifications synchronized", data);
	},

	async markNotificationRead(req: Request, res: Response) {
		const { notificationId } = req.params as { notificationId: string };
		const data = await mentorInterviewsService.markMentorNotificationRead(
			requireMentorId(req),
			notificationId,
		);
		sendOk(res, 200, "Notification marked as read", data);
	},

	async markAllNotificationsRead(req: Request, res: Response) {
		const data = await mentorInterviewsService.markAllMentorNotificationsRead(
			requireMentorId(req),
		);
		sendOk(res, 200, "All notifications marked as read", data);
	},

	// ========================================================================
	// Screen 2: My Availability
	// ========================================================================
	async getWeeklyCalendar(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as WeeklyAvailabilityCalendarQuery;
		const data = await mentorAvailabilityService.getWeeklyAvailabilityCalendar(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Weekly availability calendar fetched", data);
	},

	async getDailySchedule(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as DailyScheduleQuery;
		const data = await mentorAvailabilityService.getDailySchedule(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Daily schedule fetched", data);
	},

	async listAvailabilitySlots(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListAvailabilitySlotsQuery;
		const result = await mentorAvailabilityService.listAvailabilitySlots(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Availability slots fetched", result.items, result.meta);
	},

	async getSlotDetail(req: Request, res: Response) {
		const { slotId } = req.params as { slotId: string };
		const data = await mentorAvailabilityService.getAvailabilitySlotDetail(
			requireMentorId(req),
			slotId,
		);
		sendOk(res, 200, "Availability slot details fetched", data);
	},

	async previewSlots(req: Request, res: Response) {
		const body = req.body as SlotGenerationSpec;
		const data = await mentorAvailabilityService.previewBulkAvailabilitySlots(
			requireMentorId(req),
			body,
		);
		sendOk(res, 200, "Slot generation preview computed", data);
	},

	async createSingleSlot(req: Request, res: Response) {
		const body = req.body as CreateSingleAvailabilitySlotBody;
		const data = await mentorAvailabilityService.createSingleAvailabilitySlot(
			requireMentorId(req),
			body,
		);
		sendOk(res, 201, "Availability slot created", data);
	},

	async bulkCreateSlots(req: Request, res: Response) {
		const body = req.body as BulkCreateAvailabilitySlotsBody;
		const data = await mentorAvailabilityService.bulkCreateAvailabilitySlots(
			requireMentorId(req),
			body,
		);
		sendOk(res, 201, "Availability slots created", data);
	},

	async updateSlot(req: Request, res: Response) {
		const { slotId } = req.params as { slotId: string };
		const body = req.body as UpdateAvailabilitySlotBody;
		const data = await mentorAvailabilityService.updateAvailabilitySlot(
			requireMentorId(req),
			slotId,
			body,
		);
		sendOk(res, 200, "Availability slot updated", data);
	},

	async deleteSlot(req: Request, res: Response) {
		const { slotId } = req.params as { slotId: string };
		const data = await mentorAvailabilityService.removeAvailabilitySlot(
			requireMentorId(req),
			slotId,
		);
		sendOk(res, 200, "Availability slot removed", data);
	},

	async getCapacityAndTracks(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ?? req.query) as CapacityQuery;
		const data = await mentorAvailabilityService.getMentorCapacityAndTracks(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Mentor weekly capacity and tracks fetched", data);
	},

	// ========================================================================
	// Screen 3: My Earnings
	// ========================================================================
	async getEarningsSummary(req: Request, res: Response) {
		const data = await mentorEarningsService.getMentorEarningsSummary(
			requireMentorId(req),
		);
		sendOk(res, 200, "Mentor earnings summary fetched", data);
	},

	async getMonthlyEarnings(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as MonthlyEarningsQuery;
		const data = await mentorEarningsService.getMentorMonthlyEarnings(
			requireMentorId(req),
			query,
		);
		sendOk(res, 200, "Monthly earnings fetched", data);
	},

	async listInterviewEarnings(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListEarningsInterviewsQuery;
		const result = await mentorEarningsService.listMentorInterviewEarnings(
			requireMentorId(req),
			query,
		);
		sendOk(
			res,
			200,
			"Interview earnings history fetched",
			result.items,
			result.meta,
		);
	},

	async listCompensationAdjustments(req: Request, res: Response) {
		const data = await mentorEarningsService.listMentorCompensationAdjustments(
			requireMentorId(req),
		);
		sendOk(res, 200, "Compensation adjustments fetched", data);
	},

	async listPayments(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListMentorPaymentsQuery;
		const result = await mentorEarningsService.listMentorPayments(
			requireMentorId(req),
			query,
		);
		sendOk(
			res,
			200,
			"Mentor payment history fetched",
			result.items,
			result.meta,
		);
	},

	async getPaymentDetail(req: Request, res: Response) {
		const { paymentId } = req.params as { paymentId: string };
		const data = await mentorEarningsService.getMentorPaymentDetail(
			requireMentorId(req),
			paymentId,
		);
		sendOk(res, 200, "Mentor payment details fetched", data);
	},

	// ========================================================================
	// Workflow 4: Professional Interview Room
	// ========================================================================
	async getRoomState(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorRoomService.getProInterviewRoomState(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Interview room state fetched", data);
	},

	async joinRoom(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorRoomService.joinOrReconnectProInterviewRoom(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Joined professional interview room", data);
	},

	async getRoomGuide(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorRoomService.getMentorInterviewGuide(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Mentor interview guide fetched", data);
	},

	async generateRoomQuestions(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as GenerateProInterviewQuestionsBody;
		const data = await mentorRoomService.generateProInterviewQuestions(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Role-specific interview questions generated", data);
	},

	async nextRoomQuestion(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorRoomService.advanceProInterviewQuestion(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Advanced to next interview question", data);
	},

	async completeRoom(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as CompleteProInterviewBody;
		const data = await mentorRoomService.completeProInterviewSession(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Professional interview completed", data);
	},

	async reportRoomIssue(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as ReportProInterviewIssueBody;
		const data = await mentorRoomService.reportProInterviewIssue(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 201, "Interview issue reported", data);
	},

	// ========================================================================
	// Workflow 5: Mentor Scorecard
	// ========================================================================
	async initScorecard(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const data = await mentorScorecardService.initOrRecoverMentorScorecard(
			requireMentorId(req),
			interviewId,
		);
		sendOk(res, 200, "Mentor scorecard workspace initialized", data);
	},

	async saveScorecardDraft(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as SaveMentorScorecardDraftBody;
		const data = await mentorScorecardService.saveMentorScorecardDraft(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Scorecard draft saved", data);
	},

	async generateAiNoteDraft(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as AiDraftAssessmentNoteBody;
		const data = await mentorScorecardService.generateAiAssessmentNoteDraft(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "AI-assisted assessment note draft generated", data);
	},

	async validateScorecard(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as ValidateMentorScorecardBody;
		const data = await mentorScorecardService.validateMentorScorecardDryRun(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 200, "Scorecard validation completed", data);
	},

	async submitScorecard(req: Request, res: Response) {
		const { interviewId } = req.params as { interviewId: string };
		const body = req.body as ValidateMentorScorecardBody;
		const data = await mentorScorecardService.submitFinalMentorScorecard(
			requireMentorId(req),
			interviewId,
			body,
		);
		sendOk(res, 201, "Mentor scorecard submitted", data);
	},

	async getSubmittedScorecard(req: Request, res: Response) {
		const { scorecardId } = req.params as { scorecardId: string };
		const data = await mentorScorecardService.getSubmittedScorecardDetail(
			requireMentorId(req),
			scorecardId,
		);
		sendOk(res, 200, "Submitted scorecard details fetched", data);
	},

	async requestScorecardCorrection(req: Request, res: Response) {
		const { scorecardId } = req.params as { scorecardId: string };
		const body = req.body as SubmitCorrectionRequestBody;
		const data = await mentorScorecardService.submitScorecardCorrectionRequest(
			requireMentorId(req),
			scorecardId,
			body,
		);
		sendOk(res, 201, "Scorecard correction request submitted", data);
	},

	async respondToDispute(req: Request, res: Response) {
		const { reviewRequestId } = req.params as { reviewRequestId: string };
		const body = req.body as RespondToDisputeBody;
		const data = await mentorScorecardService.respondToScorecardDispute(
			requireMentorId(req),
			reviewRequestId,
			body,
		);
		sendOk(res, 200, "Dispute response recorded", data);
	},

	// ========================================================================
	// Workflow 6: Profile, Verification & Calibration
	// ========================================================================
	async getProfile(req: Request, res: Response) {
		const data =
			await mentorProfileCalibrationService.getMentorProfileAndVerification(
				requireMentorId(req),
			);
		sendOk(res, 200, "Mentor profile and verification status fetched", data);
	},

	async updateProfile(req: Request, res: Response) {
		const body = req.body as UpdateMentorProfileBody;
		const data = await mentorProfileCalibrationService.updateMentorProfile(
			requireMentorId(req),
			body,
		);
		sendOk(res, 200, "Mentor profile updated", data);
	},

	async updatePreferences(req: Request, res: Response) {
		const body = req.body as UpdateMentorPreferencesBody;
		const data =
			await mentorProfileCalibrationService.updateMentorNotificationPreferences(
				requireMentorId(req),
				body,
			);
		sendOk(res, 200, "Mentor notification preferences updated", data);
	},

	async getCalibrationStatus(req: Request, res: Response) {
		const data =
			await mentorProfileCalibrationService.getMentorCalibrationStatusAndHistory(
				requireMentorId(req),
			);
		sendOk(res, 200, "Mentor calibration status and history fetched", data);
	},

	async listCalibrationAssessments(req: Request, res: Response) {
		const query = (res.locals.validatedQuery ??
			req.query) as ListCalibrationAssessmentsQuery;
		const result =
			await mentorProfileCalibrationService.listMentorCalibrationAssessments(
				requireMentorId(req),
				query,
			);
		sendOk(
			res,
			200,
			"Assigned calibration assessments fetched",
			result.items,
			result.meta,
		);
	},

	async getCalibrationAssessmentDetail(req: Request, res: Response) {
		const { assessmentId } = req.params as { assessmentId: string };
		const data =
			await mentorProfileCalibrationService.getMentorCalibrationAssessmentDetail(
				requireMentorId(req),
				assessmentId,
			);
		sendOk(res, 200, "Calibration assessment details fetched", data);
	},

	async submitCalibrationAssessment(req: Request, res: Response) {
		const { assessmentId } = req.params as { assessmentId: string };
		const body = req.body as SubmitCalibrationAssessmentBody;
		const data =
			await mentorProfileCalibrationService.submitMentorCalibrationAssessment(
				requireMentorId(req),
				assessmentId,
				body,
			);
		sendOk(res, 201, "Calibration scorecard submitted", data);
	},
};
