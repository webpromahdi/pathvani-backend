import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { diagnoseService } from "./diagnose.service.js";
import {
	getDiagnosticAnalysisStatus,
	retryDiagnosticAnalysis,
} from "./diagnose-analysis.service.js";
import { buildDiagnosticSkillMap } from "./diagnose-skill-map.service.js";
import { getDiagnosticPriorities } from "./diagnose-priorities.service.js";
import type {
	GetCvQuery,
	SaveDiagnosticDraftBody,
	SubmitDiagnosticBody,
} from "./diagnose.validation.js";

async function getStatus(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const status = await diagnoseService.getDiagnosticStatus(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic status fetched successfully.",
		data: status,
	});
}

async function uploadCv(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const result = await diagnoseService.uploadDiagnosticCv(
		req.enrollment,
		req.file,
	);

	sendResponse(res, {
		statusCode: 200,
		message: result.replacedPreviousCv
			? "CV replaced and attached to enrollment successfully."
			: "CV uploaded and attached to enrollment successfully.",
		data: result,
	});
}

async function getCv(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const query = (res.locals.validatedQuery as GetCvQuery | undefined) ?? {
		includeDownloadUrl: false,
	};

	const result = await diagnoseService.getDiagnosticCv(req.enrollment, query);

	sendResponse(res, {
		statusCode: 200,
		message: "CV metadata fetched successfully.",
		data: result,
	});
}

async function deleteCv(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const result = await diagnoseService.deleteDiagnosticCv(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "CV removed from enrollment successfully.",
		data: result,
	});
}

async function getSession(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const result = await diagnoseService.getDiagnosticSession(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic session fetched successfully.",
		data: result,
	});
}

async function startOrResume(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const result = await diagnoseService.startOrResumeDiagnostic(req.enrollment);

	sendResponse(res, {
		statusCode: result.resumed ? 200 : 201,
		message: result.resumed
			? "In-progress diagnostic assessment resumed."
			: "Diagnostic assessment started successfully.",
		data: result,
	});
}

async function saveDraft(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const result = await diagnoseService.saveDiagnosticDraft(
		req.enrollment,
		req.body as SaveDiagnosticDraftBody,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic draft saved successfully.",
		data: result,
	});
}

async function getReview(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	const result = await diagnoseService.getDiagnosticReviewSummary(
		req.enrollment,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic review summary fetched successfully.",
		data: result,
	});
}

async function getAnalysisStatus(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	const result = await getDiagnosticAnalysisStatus(req.enrollment);
	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic analysis status fetched successfully.",
		data: result,
	});
}

async function retryAnalysis(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	const result = await retryDiagnosticAnalysis(req.enrollment);
	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic analysis retry completed successfully.",
		data: result,
	});
}

async function getSkillMap(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	const result = await buildDiagnosticSkillMap({
		enrollment: req.enrollment,
	});
	sendResponse(res, {
		statusCode: 200,
		message: "Initial Skill Map fetched successfully.",
		data: result,
	});
}

async function getPriorities(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	const result = await getDiagnosticPriorities(req.enrollment);
	sendResponse(res, {
		statusCode: 200,
		message: "Recommended preparation priorities fetched successfully.",
		data: result,
	});
}

async function submit(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const submission = await diagnoseService.submitDiagnosticAssessment(
		req.enrollment,
		req.body as SubmitDiagnosticBody,
	);

	sendResponse(res, {
		statusCode: submission.status === "processing" ? 202 : 200,
		message:
			submission.status === "processing"
				? "Diagnostic assessment submitted and analysis is processing."
				: "Diagnostic assessment evaluated and initial Skill Map seeded successfully.",
		data: submission,
	});
}

async function getReport(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const report = await diagnoseService.getDiagnosticReport(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Diagnostic Skill-Gap Report fetched successfully.",
		data: report,
	});
}

export const diagnoseController = {
	getStatus,
	uploadCv,
	getCv,
	deleteCv,
	getSession,
	startOrResume,
	saveDraft,
	getReview,
	getAnalysisStatus,
	retryAnalysis,
	getSkillMap,
	getPriorities,
	submit,
	getReport,
};
