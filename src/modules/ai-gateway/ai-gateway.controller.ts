import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { aiGatewayService } from "./ai-gateway.service.js";
import type {
	GetAiUsageQuery,
	RagPreviewBody,
} from "./ai-gateway.validation.js";

async function getMyUsage(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const query = res.locals.validatedQuery as GetAiUsageQuery;
	const snapshot = await aiGatewayService.getLearnerUsage(
		req.user.id,
		query.careerTrackId,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "AI usage quota fetched successfully.",
		data: snapshot,
	});
}

async function getStatus(_req: Request, res: Response): Promise<void> {
	const status = aiGatewayService.getGatewayStatus();

	sendResponse(res, {
		statusCode: 200,
		message: "AI Gateway status fetched successfully.",
		data: status,
	});
}

async function previewRagContext(req: Request, res: Response): Promise<void> {
	const result = await aiGatewayService.previewRagContext(
		req.body as RagPreviewBody,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Role Knowledge Pack RAG context retrieved successfully.",
		data: result,
	});
}

export const aiGatewayController = {
	getMyUsage,
	getStatus,
	previewRagContext,
};
