import type { Request, Response } from "express";
import { triggerWeeklyRollover } from "../../jobs/index.js";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { sprintService } from "./sprint.service.js";
import type {
	AdminRolloverBody,
	DeclareSelfPauseBody,
	GenerateSprintBody,
	GetSprintDaysQuery,
	ListAdminExtendedPausesQuery,
	ListEnrollmentExtendedPausesQuery,
	LogPreparationActivityBody,
	RequestExtendedPauseBody,
	ResumePauseBody,
	ReviewExtendedPauseBody,
	SprintPreferencesBody,
	UpdateSprintScheduleBody,
} from "./sprint.validation.js";

async function getSprintPreferences(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const preferences = await sprintService.getSprintPreferences(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Sprint preferences fetched successfully.",
		data: { preferences },
	});
}

async function upsertSprintPreferences(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as SprintPreferencesBody;
	const preferences = await sprintService.upsertSprintPreferences(
		req.enrollment,
		req.user.id,
		body,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Sprint preferences saved successfully.",
		data: { preferences },
	});
}

async function generateWeeklySprint(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as GenerateSprintBody;
	const result = await sprintService.generateWeeklySprint(
		req.enrollment,
		body,
		new Date(),
		{ actorUserId: req.user?.id },
	);
	const isIdempotentReplay = result.generationMeta?.replayedIdempotent === true;
	const createdOrUpdated =
		(result.generationMeta?.createdDaysCount ?? 0) +
		(result.generationMeta?.updatedDaysCount ?? 0);

	sendResponse(res, {
		statusCode: !isIdempotentReplay && createdOrUpdated > 0 ? 201 : 200,
		message: isIdempotentReplay
			? "Personalized weekly Sprint retrieved via idempotency key."
			: createdOrUpdated > 0
				? "Personalized weekly Sprint generated successfully."
				: "Weekly Sprint is already up to date.",
		data: result,
	});
}

async function getLatestSprintGeneration(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const generation = await sprintService.getLatestSprintGeneration(
		req.enrollment.id,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Latest Sprint generation fetched successfully.",
		data: { generation },
	});
}

async function getSprintGenerationById(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const generationId = req.params.generationId as string;
	const generation = await sprintService.getSprintGenerationById(
		req.enrollment.id,
		generationId,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Sprint generation fetched successfully.",
		data: { generation },
	});
}

async function getCurrentWeekSprint(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const sprint = await sprintService.getCurrentWeekSprint(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Current weekly Sprint fetched successfully.",
		data: sprint,
	});
}

async function getSprintWeekByNumber(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const weekNumber = Number(req.params.weekNumber);
	const sprint = await sprintService.getSprintWeekByNumber(
		req.enrollment,
		weekNumber,
	);

	sendResponse(res, {
		statusCode: 200,
		message: `Sprint week ${weekNumber} fetched successfully.`,
		data: sprint,
	});
}

async function getSprintDays(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const query = res.locals.validatedQuery as GetSprintDaysQuery;
	const result = await sprintService.getSprintDaysByQuery(
		req.enrollment,
		query,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Sprint schedule fetched successfully.",
		data: result,
	});
}

async function updateSprintSchedule(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as UpdateSprintScheduleBody;
	const result = await sprintService.updateSprintSchedule(
		req.enrollment,
		body,
		new Date(),
		req.user?.id,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			result.scopeApplied === "next_week"
				? "Next week's schedule saved. This week's Sprint remains unchanged."
				: "Preparation pace and weekly schedule updated without bypassing mandatory assessments.",
		data: result,
	});
}

async function logPreparationActivity(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as LogPreparationActivityBody;
	const result = await sprintService.logLearnerPreparationActivity(
		req.enrollment,
		req.user.id,
		body,
	);

	sendResponse(res, {
		statusCode: 200,
		message: result.newlyQualifiedActiveDay
			? "Preparation activity recorded and today qualified as an active day."
			: "Preparation activity recorded successfully.",
		data: result,
	});
}

async function getPauseSummary(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const summary = await sprintService.getEnrollmentPauseSummary(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Sprint pause limits and usage summary fetched successfully.",
		data: summary,
	});
}

async function declareSelfPause(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as DeclareSelfPauseBody;
	const result = await sprintService.declareSelfPause(
		req.enrollment.id,
		req.user.id,
		body,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			"Self-declared rest/pause recorded successfully. Pass expiry remains unchanged.",
		data: result,
	});
}

async function cancelSelfPause(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const calendarDate = req.params.calendarDate as string;
	const result = await sprintService.cancelSelfDeclaredPause(
		req.enrollment.id,
		req.user.id,
		calendarDate,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Self-declared pause cancelled and day restored to planned.",
		data: result,
	});
}

async function resumePreparation(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const pauseId =
		typeof req.params.pauseId === "string" ? req.params.pauseId : undefined;
	const body = (req.body ?? {}) as ResumePauseBody;
	const result = await sprintService.resumePreparation(
		req.user.id,
		req.enrollment,
		pauseId,
		body,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			result.pauseRecord.lifecycleState === "cancelled"
				? "Scheduled preparation pause cancelled and quota refunded."
				: "Preparation resumed early. Remaining schedule restored without modifying pass expiry.",
		data: result,
	});
}

async function submitExtendedPauseRequest(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as RequestExtendedPauseBody;
	const result = await sprintService.submitExtendedPauseRequest(
		req.enrollment.id,
		req.user.id,
		body,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Extended pause request submitted for Platform Admin approval.",
		data: result,
	});
}

async function listEnrollmentExtendedPauses(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const query = res.locals.validatedQuery as ListEnrollmentExtendedPausesQuery;
	const result = await sprintService.listEnrollmentExtendedPauseRequests(
		req.enrollment.id,
		query,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Extended pause requests fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function listAdminExtendedPauses(
	_req: Request,
	res: Response,
): Promise<void> {
	const query = res.locals.validatedQuery as ListAdminExtendedPausesQuery;
	const result = await sprintService.listAdminExtendedPauseRequests(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Admin extended pause review queue fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function reviewExtendedPauseAdmin(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const reviewRequestId = req.params.reviewRequestId as string;
	const body = req.body as ReviewExtendedPauseBody;
	const result = await sprintService.reviewExtendedPauseRequest(
		reviewRequestId,
		req.user.id,
		body,
	);

	sendResponse(res, {
		statusCode: 200,
		message:
			result.decision === "approved"
				? "Extended pause approved. Freshness decay is suspended and days are excluded from Consistency without extending pass expiry."
				: "Extended pause request rejected.",
		data: result,
	});
}

async function triggerAdminRollover(
	req: Request,
	res: Response,
): Promise<void> {
	const body = (req.body ?? {}) as AdminRolloverBody;
	const result = await triggerWeeklyRollover({
		targetMondayDate: body.targetMondayDate,
		enrollmentId: body.enrollmentId,
	});

	sendResponse(res, {
		statusCode: 200,
		message: "Weekly Sprint rollover executed successfully.",
		data: result,
	});
}

export const sprintController = {
	getSprintPreferences,
	upsertSprintPreferences,
	generateWeeklySprint,
	getLatestSprintGeneration,
	getSprintGenerationById,
	getCurrentWeekSprint,
	getSprintWeekByNumber,
	getSprintDays,
	updateSprintSchedule,
	logPreparationActivity,
	getPauseSummary,
	declareSelfPause,
	cancelSelfPause,
	resumePreparation,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauses,
	listAdminExtendedPauses,
	reviewExtendedPauseAdmin,
	triggerAdminRollover,
};
