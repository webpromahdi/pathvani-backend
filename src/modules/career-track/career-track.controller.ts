import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { careerTrackService } from "./career-track.service.js";
import type {
	CareerTrackIdOrSlugParams,
	CareerTrackIdParams,
	CareerTrackTrackIdParams,
	CreateCareerTrackInput,
	CreatePackInput,
	CreateSkillNodeInput,
	ListCareerTracksQuery,
	ListPacksQuery,
	PackParams,
	SkillNodeParams,
	UpdateCareerTrackInput,
	UpdatePackInput,
	UpdateSkillNodeInput,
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
	const { id } = req.params as CareerTrackIdOrSlugParams;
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

async function updateSkillNode(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { trackId, nodeId } = req.params as SkillNodeParams;
	const skillNode = await careerTrackService.updateSkillNode(
		req.user.id,
		trackId,
		nodeId,
		req.body as UpdateSkillNodeInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Skill node updated successfully.",
		data: { skillNode },
	});
}

async function deleteSkillNode(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { trackId, nodeId } = req.params as SkillNodeParams;
	await careerTrackService.deleteSkillNode(req.user.id, trackId, nodeId);

	sendResponse(res, {
		statusCode: 200,
		message: "Skill node deleted successfully.",
	});
}

async function listPacks(req: Request, res: Response): Promise<void> {
	const { trackId } = req.params as CareerTrackTrackIdParams;
	const query = res.locals.validatedQuery as ListPacksQuery;
	const result = await careerTrackService.listPacks(trackId, query);

	sendResponse(res, {
		statusCode: 200,
		message: "Role Knowledge Packs fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function createPack(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { trackId } = req.params as CareerTrackTrackIdParams;
	const pack = await careerTrackService.createPack(
		req.user.id,
		trackId,
		req.body as CreatePackInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Role Knowledge Pack created successfully.",
		data: { pack },
	});
}

async function updatePack(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { trackId, packId } = req.params as PackParams;
	const result = await careerTrackService.updatePack(
		req.user.id,
		trackId,
		packId,
		req.body as UpdatePackInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: result.isActiveOnTrack
			? "Role Knowledge Pack updated and active on Career Track."
			: "Role Knowledge Pack updated successfully.",
		data: result,
	});
}

export const careerTrackController = {
	listCareerTracks,
	getCareerTrackById,
	createCareerTrack,
	updateCareerTrack,
	createSkillNode,
	updateSkillNode,
	deleteSkillNode,
	listPacks,
	createPack,
	updatePack,
};
