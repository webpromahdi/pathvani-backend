export interface ErrorDetail {
	path: string;
	message: string;
}

export class AppError extends Error {
	readonly statusCode: number;
	readonly code: string;
	readonly details?: ErrorDetail[];
	readonly isOperational = true;

	constructor(
		statusCode: number,
		code: string,
		message: string,
		details?: ErrorDetail[],
	) {
		super(message);
		this.name = "AppError";
		this.statusCode = statusCode;
		this.code = code;
		if (details && details.length > 0) {
			this.details = details;
		}
		Error.captureStackTrace(this, this.constructor);
	}
}
