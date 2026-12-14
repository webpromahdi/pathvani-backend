import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { sprintService } from "./sprint.service.js";
import type {
	DeclareSelfPauseBody,
	GenerateSprintBody,
	GetSprintDaysQuery,
	ListAdminExtendedPausesQuery,
	ListEnrollmentExtendedPausesQuery,
	LogPreparationActivityBody,
	RequestExtendedPauseBody,
	ReviewExtendedPauseBody,
	UpdateSprintScheduleBody,
} from "./sprint.validation.js";

async function generateWeeklySprint(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as GenerateSprintBody;
	const result = await sprintService.generateWeeklySprint(req.enrollment, body);
	const createdOrUpdated =
		(result.generationMeta?.createdDaysCount ?? 0) +
		(result.generationMeta?.updatedDaysCount ?? 0);

	sendResponse(res, {
		statusCode: createdOrUpdated > 0 ? 201 : 200,
		message:
			createdOrUpdated > 0
				? "Personalized weekly Sprint generated successfully."
				: "Weekly Sprint is already up to date.",
		data: result,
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
	const result = await sprintService.updateSprintSchedule(req.enrollment, body);

	sendResponse(res, {
		statusCode: 200,
		message:
			"Preparation pace and weekly schedule updated without bypassing mandatory assessments.",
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

export const sprintController = {
	generateWeeklySprint,
	getCurrentWeekSprint,
	getSprintWeekByNumber,
	getSprintDays,
	updateSprintSchedule,
	logPreparationActivity,
	getPauseSummary,
	declareSelfPause,
	cancelSelfPause,
	submitExtendedPauseRequest,
	listEnrollmentExtendedPauses,
	listAdminExtendedPauses,
	reviewExtendedPauseAdmin,
};
