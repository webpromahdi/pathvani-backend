import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { batchService } from "./batch.service.js";
import type {
	BatchIdParams,
	CreateBatchInput,
	ListBatchesQuery,
	UpdateBatchInput,
} from "./batch.validation.js";

async function listBatches(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListBatchesQuery;
	const result = await batchService.listBatches(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Batches fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function getBatchById(req: Request, res: Response): Promise<void> {
	const { id } = req.params as BatchIdParams;
	const result = await batchService.getBatchById(id);

	sendResponse(res, {
		statusCode: 200,
		message: "Batch fetched successfully.",
		data: result,
	});
}

async function createBatch(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const batch = await batchService.createBatch(
		req.user.id,
		req.body as CreateBatchInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Batch created successfully.",
		data: { batch },
	});
}

async function updateBatch(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { id } = req.params as BatchIdParams;
	const batch = await batchService.updateBatch(
		req.user.id,
		id,
		req.body as UpdateBatchInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Batch updated successfully.",
		data: { batch },
	});
}

async function getMyBatch(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const batch = await batchService.getLearnerActiveBatch(req.user.id);

	sendResponse(res, {
		statusCode: 200,
		message: "Learner Batch fetched successfully.",
		data: { batch },
	});
}

async function getLearnerBatchForEnrollment(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const batch = await batchService.getLearnerBatchForEnrollment(req.enrollment);

	sendResponse(res, {
		statusCode: 200,
		message: "Learner Batch fetched successfully.",
		data: { batch },
	});
}

export const batchController = {
	listBatches,
	getBatchById,
	createBatch,
	updateBatch,
	getMyBatch,
	getLearnerBatchForEnrollment,
};
