import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { enrollmentService } from "./enrollment.service.js";
import type {
	AssignEnrollmentBatchInput,
	CompleteIntakeProfileInput,
	CreateEnrollmentInput,
	EnrollmentIdParams,
	LearnerJourneyQuery,
	ListEnrollmentsAdminQuery,
	ListMyEnrollmentsQuery,
	SaveIntakeDraftInput,
	SwitchEnrollmentCareerTrackInput,
	UpdateIntakeProfileInput,
} from "./enrollment.validation.js";
import { learnerJourneyService } from "./learner-journey.service.js";

async function createEnrollment(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const enrollment = await enrollmentService.createEnrollment(
		req.user.id,
		req.body as CreateEnrollmentInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Enrollment created successfully.",
		data: { enrollment },
	});
}

async function listMyEnrollments(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const query = res.locals.validatedQuery as ListMyEnrollmentsQuery;
	const result = await enrollmentService.listMyEnrollments(req.user.id, query);

	sendResponse(res, {
		statusCode: 200,
		message: "Enrollments fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function listEnrollmentsAdmin(
	_req: Request,
	res: Response,
): Promise<void> {
	const query = res.locals.validatedQuery as ListEnrollmentsAdminQuery;
	const result = await enrollmentService.listEnrollmentsAdmin(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Enrollments fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function getEnrollmentById(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const includeLearner = req.user.role === "platform_admin";
	const enrollment = await enrollmentService.getEnrollmentDetail(
		req.enrollment,
		includeLearner,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Enrollment fetched successfully.",
		data: { enrollment },
	});
}

async function switchCareerTrack(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const enrollment = await enrollmentService.switchEnrollmentCareerTrack(
		req.enrollment,
		req.body as SwitchEnrollmentCareerTrackInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Career Track updated successfully.",
		data: { enrollment },
	});
}

async function saveIntakeDraft(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const enrollment = await enrollmentService.saveIntakeDraft(
		req.enrollment,
		req.body as SaveIntakeDraftInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Candidate profile draft saved successfully.",
		data: { enrollment },
	});
}

async function completeIntakeProfile(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const enrollment = await enrollmentService.completeIntakeProfile(
		req.enrollment,
		req.body as CompleteIntakeProfileInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Candidate profile saved successfully.",
		data: { enrollment },
	});
}

async function updateIntakeProfile(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const enrollment = await enrollmentService.updateIntakeProfile(
		req.enrollment,
		req.body as UpdateIntakeProfileInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Intake profile updated successfully.",
		data: { enrollment },
	});
}

async function assignBatch(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { id } = req.params as EnrollmentIdParams;
	const result = await enrollmentService.assignBatchToEnrollment(
		req.user.id,
		id,
		req.body as AssignEnrollmentBatchInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: result.placement.autoCreatedBatch
			? "Learner auto-placed into a newly created Batch."
			: "Enrollment Batch placement updated successfully.",
		data: result,
	});
}

async function getCareerTrackOverview(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const overview = await learnerJourneyService.getCareerTrackOverview(
		req.enrollment,
		{
			includeInactiveTrack: true,
		},
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Career Track overview fetched successfully.",
		data: overview,
	});
}

async function getLearnerJourney(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const query =
		(res.locals.validatedQuery as LearnerJourneyQuery | undefined) ?? {};
	const journey = await learnerJourneyService.getLearnerJourney(
		req.user.id,
		query.enrollmentId,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Learner journey fetched successfully.",
		data: journey,
	});
}

export const enrollmentController = {
	createEnrollment,
	switchCareerTrack,
	saveIntakeDraft,
	completeIntakeProfile,
	listMyEnrollments,
	listEnrollmentsAdmin,
	getEnrollmentById,
	getCareerTrackOverview,
	getLearnerJourney,
	updateIntakeProfile,
	assignBatch,
};
