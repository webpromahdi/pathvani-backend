import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { scoringService } from "./scoring.service.js";
import type {
	GetReadinessQuery,
	ListScoreLedgerQuery,
	RecalculateScoringBody,
} from "./scoring.validation.js";

async function getReadinessBreakdown(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const query = res.locals.validatedQuery as GetReadinessQuery;
	const readiness = await scoringService.getEnrollmentReadiness(
		req.enrollment,
		query,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Readiness score breakdown fetched successfully.",
		data: readiness,
	});
}

async function listScoreLedger(req: Request, res: Response): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const query = res.locals.validatedQuery as ListScoreLedgerQuery;
	const result = await scoringService.getEnrollmentLedgerHistory(
		req.enrollment.id,
		query,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Score Ledger history fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function getProgressAndSkillMap(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const progress = await scoringService.getEnrollmentProgress(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Progress, Skill Map, and Achievements fetched successfully.",
		data: progress,
	});
}

async function triggerRecalculationAdmin(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const body = req.body as RecalculateScoringBody;
	const result = await scoringService.recalculateEnrollmentScoring(
		req.enrollment.id,
		{
			asOfDate: body.asOfDate ? new Date(body.asOfDate) : new Date(),
			recordFreshnessDecayEvents: body.recordFreshnessDecayEvents,
			saveDailySnapshot: body.saveDailySnapshot,
			triggeredByUserId: req.user.id,
			triggerReason: body.reason,
		},
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Enrollment scoring recalculated successfully.",
		data: result,
	});
}

export const scoringController = {
	getReadinessBreakdown,
	listScoreLedger,
	getProgressAndSkillMap,
	triggerRecalculationAdmin,
};
