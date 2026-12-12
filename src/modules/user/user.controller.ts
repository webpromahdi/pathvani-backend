import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { userService } from "./user.service.js";
import type {
	ListUsersQuery,
	ProvisionUserInput,
	UpdateMyProfileInput,
	UpdateUserStatusInput,
	UserIdParams,
} from "./user.validation.js";

async function updateMyProfile(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const user = await userService.updateMyProfile(
		req.user.id,
		req.body as UpdateMyProfileInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Profile updated successfully.",
		data: { user },
	});
}

async function listUsers(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListUsersQuery;
	const result = await userService.listUsers(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Users fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function provisionUser(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const result = await userService.provisionUser(
		req.user.id,
		req.body as ProvisionUserInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: result.inviteEmailSent
			? "User account provisioned and invitation email sent."
			: "User account provisioned, but the invitation email could not be delivered.",
		data: result,
	});
}

async function updateUserStatus(req: Request, res: Response): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const { id } = req.params as UserIdParams;
	const user = await userService.updateUserStatus(
		req.user.id,
		id,
		req.body as UpdateUserStatusInput,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "User status updated successfully.",
		data: { user },
	});
}

export const userController = {
	updateMyProfile,
	listUsers,
	provisionUser,
	updateUserStatus,
};
