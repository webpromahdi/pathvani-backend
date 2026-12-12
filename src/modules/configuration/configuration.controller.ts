import type { Request, Response } from "express";
import { AppError } from "../../utils/app-error.js";
import { sendResponse } from "../../utils/send-response.js";
import { configurationService } from "./configuration.service.js";
import type {
	CreateConfigurationInput,
	GetActiveConfigurationsQuery,
	ListConfigurationsQuery,
} from "./configuration.validation.js";

async function getActiveConfigurations(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const query = res.locals.validatedQuery as GetActiveConfigurationsQuery;
	const configurations = await configurationService.getActiveConfigurations(
		query,
		req.user.role,
	);

	sendResponse(res, {
		statusCode: 200,
		message: "Active configurations fetched successfully.",
		data: { configurations },
	});
}

async function listConfigurations(_req: Request, res: Response): Promise<void> {
	const query = res.locals.validatedQuery as ListConfigurationsQuery;
	const result = await configurationService.listConfigurations(query);

	sendResponse(res, {
		statusCode: 200,
		message: "Configurations fetched successfully.",
		data: result.items,
		meta: result.meta,
	});
}

async function publishConfiguration(
	req: Request,
	res: Response,
): Promise<void> {
	if (!req.user) {
		throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
	}

	const configuration = await configurationService.publishConfigurationVersion(
		req.user.id,
		req.body as CreateConfigurationInput,
	);

	sendResponse(res, {
		statusCode: 201,
		message: "Configuration version published successfully.",
		data: { configuration },
	});
}

export const configurationController = {
	getActiveConfigurations,
	listConfigurations,
	publishConfiguration,
};
