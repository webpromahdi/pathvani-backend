import { eq } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { getDb } from "../db/index.js";
import { type Enrollment, enrollments } from "../db/schema/enrollment.js";
import { AppError } from "../utils/app-error.js";

declare global {
	namespace Express {
		interface Request {
			enrollment?: Enrollment;
		}
	}
}

export type EnrollmentIdSource = "params" | "body" | "query";
export type RequiredAccessTier = "free" | "paid_pass";
export type RequiredEligibilityGate = "mock_interview" | "verified_jobs";

export interface RequireEnrollmentOptions {
	source?: EnrollmentIdSource;
	paramName?: string;
	requiredTier?: RequiredAccessTier;
	allowAdmin?: boolean;
	allowExpiredEnrollment?: boolean;
	requiredGate?: RequiredEligibilityGate;
}

const uuidSchema = z.uuid("Invalid enrollment ID");

export function hasActivePaidPass(
	enrollment: Pick<Enrollment, "accessTier" | "status" | "passExpiresAt">,
	now: Date = new Date(),
): boolean {
	return (
		enrollment.accessTier === "paid_pass" &&
		enrollment.status !== "expired" &&
		enrollment.passExpiresAt !== null &&
		enrollment.passExpiresAt.getTime() > now.getTime()
	);
}

export function isPassExpired(
	enrollment: Pick<Enrollment, "accessTier" | "status" | "passExpiresAt">,
	now: Date = new Date(),
): boolean {
	if (enrollment.accessTier !== "paid_pass") {
		return false;
	}
	return (
		enrollment.status === "expired" ||
		enrollment.passExpiresAt === null ||
		enrollment.passExpiresAt.getTime() <= now.getTime()
	);
}

function extractRawEnrollmentId(
	req: Request,
	source: EnrollmentIdSource,
	paramName: string,
): unknown {
	if (source === "body") {
		const body = req.body as Record<string, unknown> | undefined;
		return body?.[paramName];
	}
	if (source === "query") {
		return req.query[paramName];
	}
	return req.params[paramName];
}

/**
 * Enforces user-level enrollment ownership isolation (Doc §12.1) and
 * server-side access-tier / eligibility gating (Doc §5.1).
 * Attaches the loaded enrollment to `req.enrollment`.
 */
export function requireEnrollment(
	options: RequireEnrollmentOptions = {},
): RequestHandler {
	const {
		source = "params",
		paramName = "enrollmentId",
		requiredTier = "free",
		allowAdmin = false,
		allowExpiredEnrollment = true,
		requiredGate,
	} = options;

	return async (
		req: Request,
		_res: Response,
		next: NextFunction,
	): Promise<void> => {
		try {
			if (!req.user) {
				next(
					new AppError(
						401,
						"UNAUTHENTICATED",
						"Authentication required. Please log in to access this resource.",
					),
				);
				return;
			}

			const rawId = extractRawEnrollmentId(req, source, paramName);
			const parsedId = uuidSchema.safeParse(rawId);
			if (!parsedId.success) {
				next(
					new AppError(422, "VALIDATION_ERROR", "Validation failed", [
						{
							path: `${source}.${paramName}`,
							message: "Invalid enrollment ID",
						},
					]),
				);
				return;
			}

			const db = getDb();
			const rows = await db
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, parsedId.data))
				.limit(1);

			const enrollment = rows[0];
			if (!enrollment) {
				next(
					new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found."),
				);
				return;
			}

			const isAdminBypass = allowAdmin && req.user.role === "platform_admin";
			if (!isAdminBypass && enrollment.userId !== req.user.id) {
				next(
					new AppError(
						403,
						"ENROLLMENT_ACCESS_DENIED",
						"You do not have permission to access this enrollment.",
					),
				);
				return;
			}

			if (!isAdminBypass) {
				if (!allowExpiredEnrollment && enrollment.status === "expired") {
					next(
						new AppError(
							403,
							"ENROLLMENT_EXPIRED",
							"This enrollment has expired.",
						),
					);
					return;
				}

				if (requiredTier === "paid_pass") {
					if (enrollment.accessTier !== "paid_pass") {
						next(
							new AppError(
								403,
								"PAID_PASS_REQUIRED",
								"An active 3-Month Pass is required to access this feature.",
							),
						);
						return;
					}

					if (!hasActivePaidPass(enrollment)) {
						next(
							new AppError(
								403,
								"PASS_EXPIRED",
								"Your 3-Month Pass has expired. Purchase a new pass to resume paid preparation.",
							),
						);
						return;
					}
				}

				if (
					requiredGate === "mock_interview" &&
					!enrollment.mockInterviewUnlocked
				) {
					next(
						new AppError(
							403,
							"ELIGIBILITY_GATE_NOT_MET",
							"You have not yet met the Readiness Score and Chapter Checkpoint requirements to unlock professional Mock Interviews.",
						),
					);
					return;
				}

				if (
					requiredGate === "verified_jobs" &&
					!enrollment.verifiedJobsUnlocked
				) {
					next(
						new AppError(
							403,
							"ELIGIBILITY_GATE_NOT_MET",
							"You have not yet met the Readiness Score and professional verification requirements to unlock Verified Jobs.",
						),
					);
					return;
				}
			}

			req.enrollment = enrollment;
			next();
		} catch (error) {
			next(error);
		}
	};
}
