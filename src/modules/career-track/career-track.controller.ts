import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { careerTrackService } from "./career-track.service.js";
import type {
	CareerTrackIdParams,
	CareerTrackTrackIdParams,
	CreateCareerTrackInput,
	CreateSkillNodeInput,
	ListCareerTracksQuery,
	UpdateCareerTrackInput,
} from "./career-track.validation.js";

async function listCareerTracks(req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListCareerTracksQuery;
	const isAdmin = req.user?.role === "platform_admin";
	const result = await careerTrackService.listCareerTracks(query, isAdmin);

	sendResponse(res, {
		statusCode: 200,
		message: "Career tracks fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function getCareerTrackById(req: Request, res: Response): Promise<void> {
	const { id } = req.params as CareerTrackIdParams;
	const isAdmin = req.user?.role === "platform_admin";
	const result = await careerTrackService.getCareerTrackById(id, isAdmin);

	sendResponse(res, {
		statusCode: 200,
		message: "Career track fetched successfully.",
		data: result,
	});
}

async function createCareerTrack(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const careerTrack = await careerTrackService.createCareerTrack(
		req.user.id,
		req.body as CreateCareerTrackInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Career track created successfully.",
		data: { careerTrack },
	});
}

async function updateCareerTrack(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { id } = req.params as CareerTrackIdParams;
	const careerTrack = await careerTrackService.updateCareerTrack(
		req.user.id,
		id,
		req.body as UpdateCareerTrackInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Career track updated successfully.",
		data: { careerTrack },
	});
}

async function createSkillNode(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { trackId } = req.params as CareerTrackTrackIdParams;
	const skillNode = await careerTrackService.createSkillNode(
		req.user.id,
		trackId,
		req.body as CreateSkillNodeInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Skill node created successfully.",
		data: { skillNode },
	});
}

export const careerTrackController = {
	listCareerTracks,
	getCareerTrackById,
	createCareerTrack,
	updateCareerTrack,
	createSkillNode,
};
