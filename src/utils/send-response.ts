import type { Response } from "express";

export interface PaginationMeta {
	page: number;
	limit: number;
	total: number;
}

export interface SendResponseOptions<T> {
	statusCode: number;
	message: string;
	data?: T;
	meta?: PaginationMeta;
}

export function sendResponse<T>(
	res: Response,
	{ statusCode, message, data, meta }: SendResponseOptions<T>,
): Response {
	const body: {
		success: true;
		message: string;
		data?: T;
		meta?: PaginationMeta;
	} = {
		success: true,
		message,
	};

	if (data !== undefined) {
		body.data = data;
	}

	if (meta !== undefined) {
		body.meta = meta;
	}

	return res.status(statusCode).json(body);
}
