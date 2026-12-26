import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";
import { AppError, type ErrorDetail } from "../utils/app-error.js";

export interface ValidationSchemas {
	body?: z.ZodType;
	query?: z.ZodType;
	params?: z.ZodType;
}

function formatZodIssues(
	issues: z.core.$ZodIssue[],
	prefix?: string,
): ErrorDetail[] {
	return issues.map((issue) => {
		const fieldPath = issue.path.map(String).join(".");
		const path =
			prefix && fieldPath
				? `${prefix}.${fieldPath}`
				: fieldPath || prefix || "request";
		return {
			path,
			message: issue.message,
		};
	});
}

export function validateRequest(schemas: ValidationSchemas): RequestHandler {
	return (req: Request, res: Response, next: NextFunction): void => {
		const details: ErrorDetail[] = [];

		if (schemas.body) {
			const parsedBody = schemas.body.safeParse(req.body ?? {});
			if (!parsedBody.success) {
				details.push(...formatZodIssues(parsedBody.error.issues));
			} else {
				req.body = parsedBody.data;
			}
		}

		if (schemas.params) {
			const parsedParams = schemas.params.safeParse(req.params);
			if (!parsedParams.success) {
				details.push(...formatZodIssues(parsedParams.error.issues, "params"));
			} else if (
				typeof parsedParams.data === "object" &&
				parsedParams.data !== null
			) {
				Object.assign(req.params, parsedParams.data);
			}
		}

		if (schemas.query) {
			const parsedQuery = schemas.query.safeParse(req.query);
			if (!parsedQuery.success) {
				details.push(...formatZodIssues(parsedQuery.error.issues, "query"));
			} else {
				res.locals.validatedQuery = parsedQuery.data;
			}
		}

		if (details.length > 0) {
			const topMessage =
				details.length === 1 && details[0]?.message
					? details[0].message
					: "Please check the highlighted fields and try again.";
			next(new AppError(422, "VALIDATION_ERROR", topMessage, details));
			return;
		}

		next();
	};
}
