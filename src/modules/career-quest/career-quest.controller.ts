import type { Request, Response } from "express";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import type {
	AdminGenerateMissionBody,
	AdminListMissionsQuery,
	AdminReviewMissionBody,
	CheckSimplerPracticeBody,
	EvaluateChallengeBody,
	GenerateMissionBody,
	LaunchSkillProgressTopicBody,
	ListMissionsQuery,
	RecordAssistanceBody,
	ReviewQueueQuery,
	SaveDraftBody,
	SkillHistoryQuery,
	SkillMapQuery,
	StartAttemptBody,
	SubmitAttemptBody,
} from "./career-quest.validation.js";
import { careerQuestAdminService } from "./career-quest-admin.service.js";
import { careerQuestAiService } from "./career-quest-ai.service.js";
import { careerQuestAttemptService } from "./career-quest-attempt.service.js";
import { careerQuestCatalogService } from "./career-quest-catalog.service.js";
import { careerQuestDailyService } from "./career-quest-daily.service.js";
import { careerQuestReviewService } from "./career-quest-review.service.js";
import { skillProgressLaunchService } from "./skill-progress-launch.service.js";

function requireReqContext(req: Request) {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(
			404,
			"ENROLLMENT_NOT_FOUND",
			"Enrollment context missing.",
		);
	}
	return { user: req.user, enrollment: req.enrollment };
}

export async function getOverview(req: Request, res: Response): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const data = await careerQuestCatalogService.getCareerQuestOverview(
		enrollment,
		user.id,
		new Date(),
		{ callerRole: user.role },
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Career Quest overview fetched",
		data,
	});
}

export async function listMissions(req: Request, res: Response): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const query = res.locals.validatedQuery as ListMissionsQuery;
	const result = await careerQuestCatalogService.listCareerQuestMissions(
		enrollment,
		query,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Career Quest missions fetched",
		data: result.items,
		meta: result.meta,
	});
}

export async function getSkillDetail(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const skillRef = String(req.params.skillRef);
	const data = await careerQuestCatalogService.getSkillDetail(
		enrollment,
		skillRef,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Career Quest skill detail fetched",
		data,
	});
}

export async function getSkillHistory(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const skillRef = String(req.params.skillRef);
	const query = res.locals.validatedQuery as SkillHistoryQuery;
	const result = await careerQuestCatalogService.getSkillAssessmentHistory(
		enrollment,
		skillRef,
		query,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Skill assessment history fetched",
		data: {
			skill: result.skill,
			ledgerEvidence: result.ledgerEvidence,
			missionAttempts: result.missionAttempts,
		},
		meta: result.meta,
	});
}

export async function getChapterDetail(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const chapterId = String(req.params.chapterId);
	const data = await careerQuestCatalogService.getChapterDetail(
		enrollment,
		chapterId,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Chapter detail fetched",
		data,
	});
}

export async function getSkillMap(req: Request, res: Response): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const query = res.locals.validatedQuery as SkillMapQuery;
	const data = await careerQuestCatalogService.getEnrichedSkillMap(
		enrollment,
		query,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Skill Map fetched",
		data,
	});
}

export async function launchSkillProgressTopic(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const topicNodeId = String(req.params.topicNodeId);
	const body = req.body as LaunchSkillProgressTopicBody;
	const headerIdem =
		typeof req.headers["idempotency-key"] === "string"
			? req.headers["idempotency-key"].trim()
			: undefined;

	const result = await skillProgressLaunchService.launchSkillProgressTopic({
		enrollment,
		actorUserId: user.id,
		topicNodeId,
		body,
		headerIdempotencyKey: headerIdem,
	});
	sendResponse(res, {
		statusCode: result.statusCode,
		message:
			result.statusCode === 202
				? "Topic activity generation queued"
				: "Topic activity ready",
		data: result.data,
	});
}

export async function getCareerRoad(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const data =
		await careerQuestCatalogService.getCareerRoadAndAchievements(enrollment);
	sendResponse(res, {
		statusCode: 200,
		message: "Career Road and achievements fetched",
		data,
	});
}

export async function getDailyQuest(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const data = await careerQuestDailyService.getDailyQuestForEnrollment(
		enrollment,
		user.id,
		new Date(),
		{
			allowGeneration:
				user.role !== "platform_admin" && hasActivePaidPass(enrollment),
		},
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Daily Quest fetched",
		data,
	});
}

export async function getDailyQuestShareCard(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const data = await careerQuestDailyService.getDailyQuestShareCard(enrollment);
	sendResponse(res, {
		statusCode: 200,
		message: "Daily Quest share card fetched",
		data,
	});
}

export async function getReviewQueue(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const query = res.locals.validatedQuery as ReviewQueueQuery;
	const result = await careerQuestReviewService.getTargetedReviewQueue(
		enrollment,
		query,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Targeted Review Queue fetched",
		data: {
			summary: result.summary,
			items: result.items,
		},
		meta: result.meta,
	});
}

export async function getReviewItemHistory(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const reviewItemId = String(req.params.reviewItemId);
	const data = await careerQuestReviewService.getTargetedReviewItemHistory(
		enrollment,
		reviewItemId,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Review item history fetched",
		data,
	});
}

export async function startReviewMission(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const reviewItemId = String(req.params.reviewItemId);
	const data = await careerQuestAttemptService.startTargetedReviewMission(
		enrollment,
		user.id,
		reviewItemId,
	);
	sendResponse(res, {
		statusCode: data.resumed ? 200 : 201,
		message: data.resumed
			? "Targeted review mission resumed"
			: "Targeted review mission started",
		data,
	});
}

export async function generateMission(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const body = req.body as GenerateMissionBody;
	const headerIdem =
		typeof req.headers["idempotency-key"] === "string"
			? req.headers["idempotency-key"].trim()
			: undefined;

	const result = await careerQuestAiService.generateCareerQuestMission({
		actorUserId: user.id,
		careerTrackId: enrollment.careerTrackId,
		enrollment,
		skillNodeId: body.skillNodeId,
		chapterNodeId: body.chapterNodeId,
		conceptNodeId: body.conceptNodeId,
		missionType: body.missionType,
		difficulty: body.difficulty,
		challengeCount: body.challengeCount,
		idempotencyKey: body.idempotencyKey ?? headerIdem,
		forceNew: body.forceNew,
		async: body.async,
	});

	let safeMission = null;
	if (result.mission) {
		safeMission = await careerQuestAiService.serializeGeneratedMissionForTrack(
			enrollment.careerTrackId,
			result.mission,
		);
	}

	sendResponse(res, {
		statusCode:
			body.async && !result.mission ? 202 : result.reusedExisting ? 200 : 201,
		message:
			body.async && !result.mission
				? "Career Quest mission generation queued"
				: result.reusedExisting
					? "Existing approved Career Quest mission returned"
					: "Career Quest mission generated",
		data: {
			generation: {
				id: result.generation.id,
				status: result.generation.status,
				stage: result.generation.stage,
				targetMissionId: result.generation.targetMissionId,
				packId: result.generation.packId,
				packVersion: result.generation.packVersion,
				promptVersion: result.generation.promptVersion,
				generatorMode: result.generation.generatorMode,
				errorCode: result.generation.errorCode,
				errorMessage: result.generation.errorMessage,
				startedAt: result.generation.startedAt.toISOString(),
				completedAt: result.generation.completedAt
					? result.generation.completedAt.toISOString()
					: null,
			},
			mission: safeMission,
			reusedExisting: result.reusedExisting,
		},
	});
}

export async function getGenerationStatus(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const generationId = String(req.params.generationId);
	const result = await careerQuestAiService.getMissionGenerationById(
		generationId,
		enrollment.id,
	);

	let safeMission = null;
	if (result.mission) {
		safeMission = await careerQuestAiService.serializeGeneratedMissionForTrack(
			enrollment.careerTrackId,
			result.mission,
		);
	}

	sendResponse(res, {
		statusCode: 200,
		message: "Mission generation status fetched",
		data: {
			generation: {
				id: result.generation.id,
				status: result.generation.status,
				stage: result.generation.stage,
				targetMissionId: result.generation.targetMissionId,
				packId: result.generation.packId,
				packVersion: result.generation.packVersion,
				promptVersion: result.generation.promptVersion,
				generatorMode: result.generation.generatorMode,
				errorCode: result.generation.errorCode,
				errorMessage: result.generation.errorMessage,
				startedAt: result.generation.startedAt.toISOString(),
				completedAt: result.generation.completedAt
					? result.generation.completedAt.toISOString()
					: null,
			},
			mission: safeMission,
		},
	});
}

export async function getMissionSession(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const missionId = String(req.params.missionId);
	const data = await careerQuestAttemptService.getMissionSession(
		enrollment,
		missionId,
		user.role === "platform_admin",
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission session fetched",
		data,
	});
}

export async function startOrResumeAttempt(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const missionId = String(req.params.missionId);
	const body = req.body as StartAttemptBody;
	const data = await careerQuestAttemptService.startOrResumeAttempt(
		enrollment,
		user.id,
		missionId,
		body,
	);
	sendResponse(res, {
		statusCode: data.resumed ? 200 : 201,
		message: data.resumed
			? "Mission attempt resumed"
			: "Mission attempt started",
		data,
	});
}

export async function getAttemptDetail(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const data = await careerQuestAttemptService.getAttemptDetail(
		enrollment,
		attemptId,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission attempt fetched",
		data,
	});
}

export async function saveDraft(req: Request, res: Response): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const body = req.body as SaveDraftBody;
	const data = await careerQuestAttemptService.saveAttemptDraft(
		enrollment,
		attemptId,
		body,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission draft saved",
		data,
	});
}

export async function recordAssistance(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const body = req.body as RecordAssistanceBody;
	const data = await careerQuestAttemptService.recordAttemptAssistance(
		enrollment,
		attemptId,
		body,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission assistance recorded",
		data,
	});
}

export async function checkSimplerPractice(
	req: Request,
	res: Response,
): Promise<void> {
	const { enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const body = req.body as CheckSimplerPracticeBody;
	const data = await careerQuestAttemptService.checkSimplerPracticeAnswer(
		enrollment,
		attemptId,
		body,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Simpler practice checked",
		data,
	});
}

export async function evaluateChallenge(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const challengeId = String(req.params.challengeId);
	const body = req.body as EvaluateChallengeBody;
	const data = await careerQuestAttemptService.evaluateAttemptChallenge(
		enrollment,
		user.id,
		attemptId,
		challengeId,
		body,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Challenge evaluated",
		data,
	});
}

export async function submitAttempt(
	req: Request,
	res: Response,
): Promise<void> {
	const { user, enrollment } = requireReqContext(req);
	const attemptId = String(req.params.attemptId);
	const body = req.body as SubmitAttemptBody;
	const headerIdem =
		typeof req.headers["idempotency-key"] === "string"
			? req.headers["idempotency-key"].trim()
			: undefined;

	const data = await careerQuestAttemptService.submitMissionAttempt(
		enrollment,
		user.id,
		attemptId,
		body,
		headerIdem,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission attempt submitted",
		data,
	});
}

// ============================================================================
// Platform Admin Content Review & Generation Controllers
// ============================================================================

export async function listAdminMissions(
	_req: Request,
	res: Response,
): Promise<void> {
	const query = res.locals.validatedQuery as AdminListMissionsQuery;
	const result = await careerQuestAdminService.listAdminMissions(query);
	sendResponse(res, {
		statusCode: 200,
		message: "Admin Career Quest missions fetched",
		data: result.items,
		meta: result.meta,
	});
}

export async function reviewAdminMission(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	const missionId = String(req.params.missionId);
	const body = req.body as AdminReviewMissionBody;
	const data = await careerQuestAdminService.reviewAdminMission(
		req.user.id,
		missionId,
		body,
	);
	sendResponse(res, {
		statusCode: 200,
		message: "Mission review status updated",
		data,
	});
}

export async function generateAdminMission(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	const body = req.body as AdminGenerateMissionBody;
	const data = await careerQuestAdminService.generateAdminMission(
		req.user.id,
		body,
	);
	sendResponse(res, {
		statusCode: 201,
		message: "Admin Career Quest mission generated",
		data,
	});
}

export const careerQuestController = {
	getOverview,
	listMissions,
	getSkillDetail,
	getSkillHistory,
	getChapterDetail,
	getSkillMap,
	launchSkillProgressTopic,
	getCareerRoad,
	getDailyQuest,
	getDailyQuestShareCard,
	getReviewQueue,
	getReviewItemHistory,
	startReviewMission,
	generateMission,
	getGenerationStatus,
	getMissionSession,
	startOrResumeAttempt,
	getAttemptDetail,
	saveDraft,
	recordAssistance,
	checkSimplerPractice,
	evaluateChallenge,
	submitAttempt,
	listAdminMissions,
	reviewAdminMission,
	generateAdminMission,
};
