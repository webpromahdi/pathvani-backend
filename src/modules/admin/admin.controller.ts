import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import type {
	AdminBatchIdParams,
	AdminChapterParams,
	AdminInterviewIdParams,
	AdminIssueReportIdParams,
	AdminMissionIdParams,
	AdminNotificationIdParams,
	AdminPackChunkParams,
	AdminPackIdParams,
	AdminPassportIdParams,
	AdminReviewRequestIdParams,
	AdminRoomIdParams,
	AdminSquadIdParams,
	AdminTrackIdParams,
	AdminUserIdParams,
	AssignCalibrationAssessmentInput,
	AssignReviewRequestInput,
	BulkSchedulePeerRoomsInput,
	CreateContentModerationInput,
	CreateFraudInvestigationInput,
	CreateMentorPayoutInput,
	CreateQuestionBankItemInput,
	CreateSquadAdminInput,
	EnrollmentTrendsQuery,
	ImportRkpMarkdownInput,
	IssueTechnicalRedoBody,
	ListAdminMentorsQuery,
	ListAdminNotificationsQuery,
	ListAdminPassportsQuery,
	ListAdminPeerRoomsQuery,
	ListAdminProInterviewsQuery,
	ListAdminRefundsQuery,
	ListAdminSquadsQuery,
	ListAdminSubscriptionsQuery,
	ListAdminsQuery,
	ListBatchMembersQuery,
	ListCentralReviewsQuery,
	ListConfigVersionHistoryQuery,
	ListMentorPayoutsQuery,
	ListMissionGenerationsQuery,
	ListQuestionBankQuery,
	ListSupportLearnersQuery,
	ListTechnicalIssuesQuery,
	MentorCapacityAnalyticsQuery,
	PeerParticipationAnalyticsQuery,
	PendingReviewsOverviewQuery,
	RecordProInterviewNoShowInput,
	ResolveContentModerationInput,
	ResolveFraudInvestigationInput,
	ResolveTechnicalIssueInput,
	RevenueAnalyticsQuery,
	RevokePassportAdminInput,
	RevokeSessionsBody,
	SettingsScopeQuery,
	SubscriptionPricingQuery,
	TodaysInterviewsQuery,
	UpdateChapterCheckpointInput,
	UpdateMentorScreeningInput,
	UpdatePackScoringGuideInput,
	UpdatePeerRoomAdminInput,
	UpdatePrepAndInterviewRulesInput,
	UpdateQuestionBankItemInput,
	UpdateScoringSettingsInput,
	UpdateSquadAdminInput,
	UpdateSubscriptionPricingInput,
	UpdateThresholdSettingsInput,
	ValidateRkpMarkdownInput,
} from "./admin.validation.js";
import { adminBatchesService } from "./admin-batches.service.js";
import { adminContentService } from "./admin-content.service.js";
import { adminInterviewsService } from "./admin-interviews.service.js";
import { adminOverviewService } from "./admin-overview.service.js";
import { adminPaymentsService } from "./admin-payments.service.js";
import { adminReviewsService } from "./admin-reviews.service.js";
import { adminSettingsService } from "./admin-settings.service.js";
import { adminUsersService } from "./admin-users.service.js";

function requireAdminId(req: Request): string {
	const id = req.user?.id;
	if (!id) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	return id;
}

export const adminController = {
	// =========================================================================
	// Screen 1: Overview
	// =========================================================================
	getDashboardSummary: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminOverviewService.getDashboardSummary();
		sendResponse(res, {
			statusCode: 200,
			message: "Admin dashboard summary fetched successfully.",
			data,
		});
	},

	getActiveLearnersByTrack: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminOverviewService.getActiveLearnersByCareerTrack();
		sendResponse(res, {
			statusCode: 200,
			message: "Active learners by Career Track fetched successfully.",
			data,
		});
	},

	getEnrollmentTrends: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as EnrollmentTrendsQuery;
		const data = await adminOverviewService.getEnrollmentTrends(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Enrollment trends fetched successfully.",
			data,
		});
	},

	getTodaysInterviews: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as TodaysInterviewsQuery;
		const data = await adminOverviewService.getTodaysInterviews(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Today's interviews fetched successfully.",
			data,
		});
	},

	getPendingReviewsOverview: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as PendingReviewsOverviewQuery;
		const data = await adminOverviewService.getPendingReviewsOverview(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Pending reviews overview fetched successfully.",
			data,
		});
	},

	getAttentionItems: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminOverviewService.getAdministrativeAttentionItems();
		sendResponse(res, {
			statusCode: 200,
			message: "Administrative attention items fetched successfully.",
			data,
		});
	},

	// =========================================================================
	// Screen 2: Users & Mentors
	// =========================================================================
	getUserDetail: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.getUserDetailAdmin(userId);
		sendResponse(res, {
			statusCode: 200,
			message: "User details fetched successfully.",
			data,
		});
	},

	getLearnerProgress: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data =
			await adminUsersService.getLearnerDetailsAndProgressAdmin(userId);
		sendResponse(res, {
			statusCode: 200,
			message: "Learner details and progress fetched successfully.",
			data,
		});
	},

	listMentors: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminMentorsQuery;
		const result = await adminUsersService.listMentorsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentors fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	getMentorDetail: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.getMentorDetailAdmin(userId);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor details fetched successfully.",
			data,
		});
	},

	listMentorCalibrations: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.listMentorCalibrationsAdmin(userId);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor calibration history fetched successfully.",
			data,
		});
	},

	updateMentorScreening: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.updateMentorScreeningAdmin(
			requireAdminId(req),
			userId,
			req.body as UpdateMentorScreeningInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor screening status updated successfully.",
			data,
		});
	},

	assignMentorCalibrationAssessment: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.assignMentorCalibrationAssessmentAdmin(
			requireAdminId(req),
			userId,
			req.body as AssignCalibrationAssessmentInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Calibration assessment assigned to mentor.",
			data,
		});
	},

	resendUserInvite: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.resendUserInviteAdmin(
			requireAdminId(req),
			userId,
		);
		sendResponse(res, {
			statusCode: 200,
			message: data.inviteEmailSent
				? "Invitation link regenerated and sent."
				: "Invitation link regenerated, but the email could not be delivered.",
			data,
		});
	},

	listPlatformAdmins: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminsQuery;
		const result = await adminUsersService.listPlatformAdmins(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Platform Admin accounts fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	revokeUserSessions: async (req: Request, res: Response): Promise<void> => {
		const { userId } = req.params as AdminUserIdParams;
		const data = await adminUsersService.revokeUserSessionsAdmin(
			requireAdminId(req),
			userId,
			req.body as RevokeSessionsBody,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "User sessions revoked successfully.",
			data,
		});
	},

	// =========================================================================
	// Screen 3: Batches Analytics
	// =========================================================================
	getBatchMembers: async (req: Request, res: Response): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const query = res.locals.validatedQuery as ListBatchMembersQuery;
		const result = await adminBatchesService.getBatchMembersAndCapacity(
			batchId,
			query,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch membership and capacity fetched successfully.",
			data: { batch: result.batch, members: result.items },
			meta: result.meta,
		});
	},

	getBatchProgressAnalytics: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const data = await adminBatchesService.getBatchProgressAnalytics(batchId);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch progress analytics fetched successfully.",
			data,
		});
	},

	getBatchSkillGapHeatmap: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const data = await adminBatchesService.getBatchSkillGapHeatmap(batchId);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch skill-gap heatmap fetched successfully.",
			data,
		});
	},

	getBatchCareerQuestProgress: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const data = await adminBatchesService.getBatchCareerQuestProgress(batchId);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch Career Quest progress fetched successfully.",
			data,
		});
	},

	getBatchReadinessDistribution: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const data =
			await adminBatchesService.getBatchReadinessDistribution(batchId);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch readiness distribution fetched successfully.",
			data,
		});
	},

	getBatchLearnersRequiringSupport: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { batchId } = req.params as AdminBatchIdParams;
		const query = res.locals.validatedQuery as ListSupportLearnersQuery;
		const result = await adminBatchesService.getBatchLearnersRequiringSupport(
			batchId,
			query,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Batch learners requiring support fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	// =========================================================================
	// Screen 4: Interviews & Squads
	// =========================================================================
	listSquads: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminSquadsQuery;
		const result = await adminInterviewsService.listSquadsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Squad rooms fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	createSquad: async (req: Request, res: Response): Promise<void> => {
		const data = await adminInterviewsService.createSquadAdmin(
			requireAdminId(req),
			req.body as CreateSquadAdminInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Squad room created successfully.",
			data,
		});
	},

	getSquadDetail: async (req: Request, res: Response): Promise<void> => {
		const { squadId } = req.params as AdminSquadIdParams;
		const data = await adminInterviewsService.getSquadDetailAdmin(squadId);
		sendResponse(res, {
			statusCode: 200,
			message: "Squad room details fetched successfully.",
			data,
		});
	},

	updateSquad: async (req: Request, res: Response): Promise<void> => {
		const { squadId } = req.params as AdminSquadIdParams;
		const data = await adminInterviewsService.updateSquadAdmin(
			requireAdminId(req),
			squadId,
			req.body as UpdateSquadAdminInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Squad room updated successfully.",
			data,
		});
	},

	listPeerRooms: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminPeerRoomsQuery;
		const result = await adminInterviewsService.listPeerRoomsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Scheduled peer interview rooms fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	bulkSchedulePeerRooms: async (req: Request, res: Response): Promise<void> => {
		const data = await adminInterviewsService.bulkSchedulePeerRoomsAdmin(
			requireAdminId(req),
			req.body as BulkSchedulePeerRoomsInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Peer interview rooms bulk scheduled successfully.",
			data,
		});
	},

	updatePeerRoom: async (req: Request, res: Response): Promise<void> => {
		const { roomId } = req.params as AdminRoomIdParams;
		const data = await adminInterviewsService.updatePeerRoomAdmin(
			requireAdminId(req),
			roomId,
			req.body as UpdatePeerRoomAdminInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview room updated successfully.",
			data,
		});
	},

	getPeerRoomParticipants: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { roomId } = req.params as AdminRoomIdParams;
		const data =
			await adminInterviewsService.getPeerRoomParticipantsAdmin(roomId);
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview room participants fetched successfully.",
			data,
		});
	},

	getPeerRoomTurns: async (req: Request, res: Response): Promise<void> => {
		const { roomId } = req.params as AdminRoomIdParams;
		const data = await adminInterviewsService.getPeerRoomTurnsAdmin(roomId);
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview turn schedule fetched successfully.",
			data,
		});
	},

	getPeerMonitoring: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminInterviewsService.getPeerInterviewMonitoringAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Peer interview monitoring snapshot fetched successfully.",
			data,
		});
	},

	listProfessionalInterviews: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminProInterviewsQuery;
		const result =
			await adminInterviewsService.listProfessionalInterviewsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Professional interviews fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	getProfessionalInterviewDetail: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { interviewId } = req.params as AdminInterviewIdParams;
		const data =
			await adminInterviewsService.getProfessionalInterviewDetailAdmin(
				interviewId,
			);
		sendResponse(res, {
			statusCode: 200,
			message: "Professional interview details fetched successfully.",
			data,
		});
	},

	recordProfessionalInterviewNoShow: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { interviewId } = req.params as AdminInterviewIdParams;
		const data =
			await adminInterviewsService.recordProfessionalInterviewNoShowAdmin(
				requireAdminId(req),
				interviewId,
				req.body as RecordProInterviewNoShowInput,
			);
		sendResponse(res, {
			statusCode: 200,
			message: "Professional interview no-show recorded successfully.",
			data,
		});
	},

	issueTechnicalFailureRedoFromIssue: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { issueReportId } = req.params as AdminIssueReportIdParams;
		const data =
			await adminInterviewsService.issueTechnicalFailureRedoFromIssueAdmin(
				requireAdminId(req),
				issueReportId,
				req.body as IssueTechnicalRedoBody,
			);
		sendResponse(res, {
			statusCode: 200,
			message: "Technical failure redo/makeup issued successfully.",
			data,
		});
	},

	getPeerParticipationAnalytics: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as PeerParticipationAnalyticsQuery;
		const data =
			await adminInterviewsService.getPeerParticipationAnalyticsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Peer participation analytics fetched successfully.",
			data,
		});
	},

	getMentorCapacityAnalytics: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as MentorCapacityAnalyticsQuery;
		const data =
			await adminInterviewsService.getMentorCapacityAndUtilizationAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message:
				"Mentor capacity and utilization analytics fetched successfully.",
			data,
		});
	},

	// =========================================================================
	// Screen 5: Tracks, RKP, Question Bank & Scoring Guides
	// =========================================================================
	listTrackChapters: async (req: Request, res: Response): Promise<void> => {
		const { trackId } = req.params as AdminTrackIdParams;
		const data = await adminContentService.listTrackChaptersAdmin(trackId);
		sendResponse(res, {
			statusCode: 200,
			message: "Career Track chapters and checkpoints fetched successfully.",
			data,
		});
	},

	updateChapterCheckpoint: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { trackId, topicNodeId } = req.params as AdminChapterParams;
		const data = await adminContentService.updateChapterCheckpointAdmin(
			requireAdminId(req),
			trackId,
			topicNodeId,
			req.body as UpdateChapterCheckpointInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Chapter checkpoint settings updated successfully.",
			data,
		});
	},

	getPackDetail: async (req: Request, res: Response): Promise<void> => {
		const { packId } = req.params as AdminPackIdParams;
		const data =
			await adminContentService.getRoleKnowledgePackDetailAdmin(packId);
		sendResponse(res, {
			statusCode: 200,
			message: "Role Knowledge Pack details fetched successfully.",
			data,
		});
	},

	validateRkpMarkdown: async (req: Request, res: Response): Promise<void> => {
		const { markdown } = req.body as ValidateRkpMarkdownInput;
		const data =
			await adminContentService.validateRoleKnowledgePackMarkdownAdmin(
				markdown,
			);
		sendResponse(res, {
			statusCode: 200,
			message: data.valid
				? "Role Knowledge Pack Markdown validated successfully."
				: "Role Knowledge Pack Markdown validation found issues.",
			data,
		});
	},

	importRkpMarkdown: async (req: Request, res: Response): Promise<void> => {
		const data = await adminContentService.importRoleKnowledgePackMarkdownAdmin(
			requireAdminId(req),
			req.body as ImportRkpMarkdownInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Role Knowledge Pack imported successfully.",
			data,
		});
	},

	listQuestionBank: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListQuestionBankQuery;
		const result = await adminContentService.listQuestionBankAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Question bank items fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	createQuestionBankItem: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { packId } = req.params as AdminPackIdParams;
		const data = await adminContentService.createQuestionBankItemAdmin(
			requireAdminId(req),
			packId,
			req.body as CreateQuestionBankItemInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Question bank item created successfully.",
			data,
		});
	},

	updateQuestionBankItem: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { packId, chunkId } = req.params as AdminPackChunkParams;
		const data = await adminContentService.updateQuestionBankItemAdmin(
			requireAdminId(req),
			packId,
			chunkId,
			req.body as UpdateQuestionBankItemInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Question bank item updated successfully.",
			data,
		});
	},

	getTrackScoringGuide: async (req: Request, res: Response): Promise<void> => {
		const { trackId } = req.params as AdminTrackIdParams;
		const data = await adminContentService.getTrackScoringGuideAdmin(trackId);
		sendResponse(res, {
			statusCode: 200,
			message: "Scoring Guide fetched successfully.",
			data,
		});
	},

	updatePackScoringGuide: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { packId } = req.params as AdminPackIdParams;
		const data = await adminContentService.updatePackScoringGuideAdmin(
			requireAdminId(req),
			packId,
			req.body as UpdatePackScoringGuideInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Scoring Guide updated successfully.",
			data,
		});
	},

	getMissionDetail: async (req: Request, res: Response): Promise<void> => {
		const { missionId } = req.params as AdminMissionIdParams;
		const data = await adminContentService.getMissionDetailAdmin(missionId);
		sendResponse(res, {
			statusCode: 200,
			message: "Quest mission details fetched successfully.",
			data,
		});
	},

	listMissionGenerations: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as ListMissionGenerationsQuery;
		const result = await adminContentService.listMissionGenerationsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "AI mission generations fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	// =========================================================================
	// Screen 6: Reviews, Moderation, Fraud & Passports
	// =========================================================================
	listCentralReviews: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListCentralReviewsQuery;
		const result = await adminReviewsService.listCentralReviewsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Centralized review queue fetched successfully.",
			data: { summary: result.summary, items: result.items },
			meta: result.meta,
		});
	},

	assignReviewRequest: async (req: Request, res: Response): Promise<void> => {
		const { reviewRequestId } = req.params as AdminReviewRequestIdParams;
		const data = await adminReviewsService.assignReviewRequestAdmin(
			requireAdminId(req),
			reviewRequestId,
			req.body as AssignReviewRequestInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Review request assigned successfully.",
			data,
		});
	},

	getReviewEvidenceAndHistory: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { reviewRequestId } = req.params as AdminReviewRequestIdParams;
		const data =
			await adminReviewsService.getReviewEvidenceAndHistoryAdmin(
				reviewRequestId,
			);
		sendResponse(res, {
			statusCode: 200,
			message: "Review evidence and decision history fetched successfully.",
			data,
		});
	},

	listTechnicalIssues: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListTechnicalIssuesQuery;
		const result = await adminReviewsService.listTechnicalIssuesAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Technical issue reports fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	resolveTechnicalIssue: async (req: Request, res: Response): Promise<void> => {
		const { issueReportId } = req.params as AdminIssueReportIdParams;
		const data = await adminReviewsService.resolveTechnicalIssueAdmin(
			requireAdminId(req),
			issueReportId,
			req.body as ResolveTechnicalIssueInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Technical issue resolved successfully.",
			data,
		});
	},

	createContentModerationTicket: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminReviewsService.createContentModerationTicketAdmin(
			requireAdminId(req),
			req.body as CreateContentModerationInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Content moderation ticket created successfully.",
			data,
		});
	},

	resolveContentModeration: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { reviewRequestId } = req.params as AdminReviewRequestIdParams;
		const data = await adminReviewsService.resolveContentModerationAdmin(
			requireAdminId(req),
			reviewRequestId,
			req.body as ResolveContentModerationInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Content moderation ticket resolved successfully.",
			data,
		});
	},

	getFraudAlerts: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminReviewsService.getFraudAlertsAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Fraud alerts and anti-collusion signals fetched successfully.",
			data,
		});
	},

	createFraudInvestigation: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminReviewsService.createFraudInvestigationAdmin(
			requireAdminId(req),
			req.body as CreateFraudInvestigationInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Fraud investigation opened successfully.",
			data,
		});
	},

	resolveFraudInvestigation: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { reviewRequestId } = req.params as AdminReviewRequestIdParams;
		const data = await adminReviewsService.resolveFraudInvestigationAdmin(
			requireAdminId(req),
			reviewRequestId,
			req.body as ResolveFraudInvestigationInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Fraud investigation resolved successfully.",
			data,
		});
	},

	listPassports: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminPassportsQuery;
		const result = await adminReviewsService.listPassportsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Readiness Passports fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	revokePassport: async (req: Request, res: Response): Promise<void> => {
		const { passportId } = req.params as AdminPassportIdParams;
		const data = await adminReviewsService.revokeReadinessPassportAdmin(
			requireAdminId(req),
			passportId,
			req.body as RevokePassportAdminInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Readiness Passport revoked successfully.",
			data,
		});
	},

	// =========================================================================
	// Screen 7: Payments, Revenue, Subscriptions & Mentor Payouts
	// =========================================================================
	getFinancialSummary: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminPaymentsService.getFinancialSummaryAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Financial summary fetched successfully.",
			data,
		});
	},

	getRevenueAnalytics: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as RevenueAnalyticsQuery;
		const data = await adminPaymentsService.getRevenueAnalyticsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Revenue analytics fetched successfully.",
			data,
		});
	},

	listSubscriptions: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminSubscriptionsQuery;
		const result = await adminPaymentsService.listSubscriptionsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Subscriptions and passes fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	listRefundRequests: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminRefundsQuery;
		const result = await adminPaymentsService.listRefundRequestsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Refund requests fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	getSubscriptionPricing: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as SubscriptionPricingQuery;
		const data = await adminPaymentsService.getSubscriptionPricingAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Subscription pricing fetched successfully.",
			data,
		});
	},

	updateSubscriptionPricing: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminPaymentsService.updateSubscriptionPricingAdmin(
			requireAdminId(req),
			req.body as UpdateSubscriptionPricingInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Subscription pricing version published successfully.",
			data,
		});
	},

	getMentorPayoutSummary: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminPaymentsService.getMentorPayoutSummaryAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor compensation summary fetched successfully.",
			data,
		});
	},

	listMentorPayouts: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as ListMentorPayoutsQuery;
		const result = await adminPaymentsService.listMentorPayoutsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Mentor payouts fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	createMentorPayout: async (req: Request, res: Response): Promise<void> => {
		const data = await adminPaymentsService.createMentorPayoutAdmin(
			requireAdminId(req),
			req.body as CreateMentorPayoutInput,
		);
		sendResponse(res, {
			statusCode: 201,
			message: "Mentor payout recorded successfully.",
			data,
		});
	},

	// =========================================================================
	// Screen 8: Settings, Rules, Version History & Admin Notifications
	// =========================================================================
	getScoringSettings: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as SettingsScopeQuery;
		const data = await adminSettingsService.getScoringSettingsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Scoring configuration fetched successfully.",
			data,
		});
	},

	updateScoringSettings: async (req: Request, res: Response): Promise<void> => {
		const data = await adminSettingsService.updateScoringSettingsAdmin(
			requireAdminId(req),
			req.body as UpdateScoringSettingsInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Scoring configuration version published successfully.",
			data,
		});
	},

	getThresholdSettings: async (_req: Request, res: Response): Promise<void> => {
		const query = res.locals.validatedQuery as SettingsScopeQuery;
		const data = await adminSettingsService.getThresholdSettingsAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Eligibility and unlock thresholds fetched successfully.",
			data,
		});
	},

	updateThresholdSettings: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminSettingsService.updateThresholdSettingsAdmin(
			requireAdminId(req),
			req.body as UpdateThresholdSettingsInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Eligibility thresholds version published successfully.",
			data,
		});
	},

	getPrepAndInterviewRules: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as SettingsScopeQuery;
		const data =
			await adminSettingsService.getPrepAndInterviewRulesAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Preparation and interview rules fetched successfully.",
			data,
		});
	},

	updatePrepAndInterviewRules: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminSettingsService.updatePrepAndInterviewRulesAdmin(
			requireAdminId(req),
			req.body as UpdatePrepAndInterviewRulesInput,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Preparation and interview rules published successfully.",
			data,
		});
	},

	listConfigVersionHistory: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as ListConfigVersionHistoryQuery;
		const result =
			await adminSettingsService.listConfigVersionHistoryAdmin(query);
		sendResponse(res, {
			statusCode: 200,
			message: "Configuration version history fetched successfully.",
			data: result.items,
			meta: result.meta,
		});
	},

	getRolesAndPermissions: async (
		_req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminSettingsService.getRolesAndPermissionsAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Roles and permissions matrix fetched successfully.",
			data,
		});
	},

	getAuditLogsSummary: async (_req: Request, res: Response): Promise<void> => {
		const data = await adminSettingsService.getAuditLogsSummaryAdmin();
		sendResponse(res, {
			statusCode: 200,
			message: "Audit logs summary fetched successfully.",
			data,
		});
	},

	listAdminNotifications: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const query = res.locals.validatedQuery as ListAdminNotificationsQuery;
		const result = await adminSettingsService.listAdminNotificationsAdmin(
			requireAdminId(req),
			query,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Administrative notifications fetched successfully.",
			data: { unreadCount: result.unreadCount, items: result.items },
			meta: result.meta,
		});
	},

	syncAdminNotifications: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data =
			await adminSettingsService.syncAdminNotificationsFromAttentionAdmin(
				requireAdminId(req),
			);
		sendResponse(res, {
			statusCode: 200,
			message: "Administrative notifications synchronized successfully.",
			data,
		});
	},

	markAdminNotificationRead: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const { notificationId } = req.params as AdminNotificationIdParams;
		const data = await adminSettingsService.markAdminNotificationReadAdmin(
			requireAdminId(req),
			notificationId,
		);
		sendResponse(res, {
			statusCode: 200,
			message: "Notification marked as read.",
			data,
		});
	},

	markAllAdminNotificationsRead: async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const data = await adminSettingsService.markAllAdminNotificationsReadAdmin(
			requireAdminId(req),
		);
		sendResponse(res, {
			statusCode: 200,
			message: "All administrative notifications marked as read.",
			data,
		});
	},
};
