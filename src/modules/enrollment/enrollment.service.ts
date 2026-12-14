import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { type User, users } from "../../db/schema/auth.js";
import { type Batch, batches } from "../../db/schema/batch.js";
import {
	type CareerTrack,
	careerTracks,
} from "../../db/schema/career-track.js";
import {
	type Enrollment,
	enrollments,
	type IntakeProfileJson,
	intakeProfileJsonSchema,
} from "../../db/schema/enrollment.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import {
	assignEnrollmentToBatch,
	placeEnrollmentInOpenBatch,
} from "../batch/batch.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../configuration/configuration.validation.js";
import type {
	AssignEnrollmentBatchInput,
	CreateEnrollmentInput,
	ListEnrollmentsAdminQuery,
	ListMyEnrollmentsQuery,
	UpdateIntakeProfileInput,
} from "./enrollment.validation.js";

export interface EnrollmentCareerTrackSummary {
	id: CareerTrack["id"];
	name: CareerTrack["name"];
	slug: CareerTrack["slug"];
	category: CareerTrack["category"];
	isActive: CareerTrack["isActive"];
}

export interface EnrollmentBatchSummary {
	id: Batch["id"];
	name: Batch["name"];
	code: Batch["code"];
	status: Batch["status"];
	startDate: Batch["startDate"];
	endDate: Batch["endDate"];
}

export interface EnrollmentLearnerSummary {
	id: User["id"];
	fullName: User["fullName"];
	email: User["email"];
	status: User["status"];
}

export interface EnrollmentAccessState {
	accessTier: Enrollment["accessTier"];
	hasActivePaidPass: boolean;
	isPassExpired: boolean;
	passStartedAt: Enrollment["passStartedAt"];
	passExpiresAt: Enrollment["passExpiresAt"];
	mockInterviewUnlocked: Enrollment["mockInterviewUnlocked"];
	verifiedJobsUnlocked: Enrollment["verifiedJobsUnlocked"];
	verifiedJobsEverUnlocked: Enrollment["verifiedJobsEverUnlocked"];
}

export interface EnrichedEnrollment extends Enrollment {
	careerTrack: EnrollmentCareerTrackSummary | null;
	batch: EnrollmentBatchSummary | null;
	accessState: EnrollmentAccessState;
	learner?: EnrollmentLearnerSummary;
}

export interface ListEnrollmentsResult {
	items: EnrichedEnrollment[];
	meta: PaginationMeta;
}

export interface AssignBatchResponse {
	enrollment: EnrichedEnrollment;
	placement: {
		mode: "auto" | "manual";
		batchId: string;
		previousBatchId: string | null;
		autoCreatedBatch: boolean;
		alreadyPlaced: boolean;
	};
}

interface PgUniqueError {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function getUniqueConstraintError(err: unknown): {
	isUnique: boolean;
	constraint?: string;
} {
	if (typeof err !== "object" || err === null) {
		return { isUnique: false };
	}
	const pgErr = err as PgUniqueError;
	const code = pgErr.code ?? pgErr.cause?.code;
	const constraint = pgErr.constraint ?? pgErr.cause?.constraint;
	return { isUnique: code === "23505", constraint };
}

function deduplicateSkills(skills: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const skill of skills) {
		const normalizedKey = skill.toLowerCase();
		if (seen.has(normalizedKey)) {
			continue;
		}
		seen.add(normalizedKey);
		result.push(skill);
	}
	return result;
}

export function buildEnrollmentAccessState(
	enrollment: Enrollment,
	now: Date = new Date(),
): EnrollmentAccessState {
	return {
		accessTier: enrollment.accessTier,
		hasActivePaidPass: hasActivePaidPass(enrollment, now),
		isPassExpired: isPassExpired(enrollment, now),
		passStartedAt: enrollment.passStartedAt,
		passExpiresAt: enrollment.passExpiresAt,
		mockInterviewUnlocked: enrollment.mockInterviewUnlocked,
		verifiedJobsUnlocked: enrollment.verifiedJobsUnlocked,
		verifiedJobsEverUnlocked: enrollment.verifiedJobsEverUnlocked,
	};
}

async function resolveInitialPracticeCredits(
	careerTrackId: string,
): Promise<number> {
	try {
		const config = await getActiveConfiguration(
			"practice_credits",
			careerTrackId,
		);
		return config.payload.initialCredits;
	} catch {
		return DEFAULT_CONFIGURATION_PAYLOADS.practice_credits.initialCredits;
	}
}

async function enrichEnrollments(
	rows: Enrollment[],
	includeLearner: boolean,
): Promise<EnrichedEnrollment[]> {
	if (rows.length === 0) {
		return [];
	}

	const db = getDb();
	const trackIds = Array.from(new Set(rows.map((row) => row.careerTrackId)));
	const batchIds = Array.from(
		new Set(
			rows.map((row) => row.batchId).filter((id): id is string => id !== null),
		),
	);
	const userIds = includeLearner
		? Array.from(new Set(rows.map((row) => row.userId)))
		: [];

	const [trackRows, batchRows, learnerRows] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
				category: careerTracks.category,
				isActive: careerTracks.isActive,
			})
			.from(careerTracks)
			.where(inArray(careerTracks.id, trackIds)),
		batchIds.length > 0
			? db
					.select({
						id: batches.id,
						name: batches.name,
						code: batches.code,
						status: batches.status,
						startDate: batches.startDate,
						endDate: batches.endDate,
					})
					.from(batches)
					.where(inArray(batches.id, batchIds))
			: Promise.resolve([]),
		userIds.length > 0
			? db
					.select({
						id: users.id,
						fullName: users.fullName,
						email: users.email,
						status: users.status,
					})
					.from(users)
					.where(inArray(users.id, userIds))
			: Promise.resolve([]),
	]);

	const trackById = new Map<string, EnrollmentCareerTrackSummary>(
		trackRows.map((track) => [track.id, track]),
	);
	const batchById = new Map<string, EnrollmentBatchSummary>(
		batchRows.map((batch) => [batch.id, batch]),
	);
	const learnerById = new Map<string, EnrollmentLearnerSummary>(
		learnerRows.map((learner) => [learner.id, learner]),
	);

	const now = new Date();
	return rows.map((row) => {
		const enriched: EnrichedEnrollment = {
			...row,
			careerTrack: trackById.get(row.careerTrackId) ?? null,
			batch: row.batchId ? (batchById.get(row.batchId) ?? null) : null,
			accessState: buildEnrollmentAccessState(row, now),
		};

		if (includeLearner) {
			const learner = learnerById.get(row.userId);
			if (learner) {
				enriched.learner = learner;
			}
		}

		return enriched;
	});
}

export async function createEnrollment(
	userId: string,
	input: CreateEnrollmentInput,
): Promise<EnrichedEnrollment> {
	const { careerTrack } = await getActiveTrackWithPack(input.careerTrackId);
	const initialCredits = await resolveInitialPracticeCredits(careerTrack.id);

	const normalizedIntakeProfile: IntakeProfileJson =
		intakeProfileJsonSchema.parse({
			...(input.intakeProfile ?? {}),
			selfReportedSkills: deduplicateSkills(
				input.intakeProfile?.selfReportedSkills ?? [],
			),
		});

	const db = getDb();

	try {
		const inserted = await db
			.insert(enrollments)
			.values({
				userId,
				careerTrackId: careerTrack.id,
				accessTier: "free",
				status: "active",
				intakeProfile: normalizedIntakeProfile,
				practiceCredits: initialCredits,
			})
			.returning();

		const created = inserted[0];
		if (!created) {
			throw new AppError(
				500,
				"ENROLLMENT_CREATE_FAILED",
				"Failed to create enrollment.",
			);
		}

		return {
			...created,
			careerTrack: {
				id: careerTrack.id,
				name: careerTrack.name,
				slug: careerTrack.slug,
				category: careerTrack.category,
				isActive: careerTrack.isActive,
			},
			batch: null,
			accessState: buildEnrollmentAccessState(created),
		};
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (
			unique.isUnique &&
			unique.constraint === "enrollments_user_track_unique"
		) {
			throw new AppError(
				409,
				"ENROLLMENT_ALREADY_EXISTS",
				"You are already enrolled in this Career Track.",
			);
		}
		throw error;
	}
}

export async function listMyEnrollments(
	userId: string,
	query: ListMyEnrollmentsQuery,
): Promise<ListEnrollmentsResult> {
	const db = getDb();
	const conditions: SQL[] = [eq(enrollments.userId, userId)];

	if (query.status) {
		conditions.push(eq(enrollments.status, query.status));
	}
	if (query.accessTier) {
		conditions.push(eq(enrollments.accessTier, query.accessTier));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(enrollments).where(whereClause),
		db
			.select()
			.from(enrollments)
			.where(whereClause)
			.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const items = await enrichEnrollments(rows, false);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function listEnrollmentsAdmin(
	query: ListEnrollmentsAdminQuery,
): Promise<ListEnrollmentsResult> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.userId) {
		conditions.push(eq(enrollments.userId, query.userId));
	}
	if (query.careerTrackId) {
		conditions.push(eq(enrollments.careerTrackId, query.careerTrackId));
	}
	if (query.batchId) {
		conditions.push(eq(enrollments.batchId, query.batchId));
	}
	if (query.status) {
		conditions.push(eq(enrollments.status, query.status));
	}
	if (query.accessTier) {
		conditions.push(eq(enrollments.accessTier, query.accessTier));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(enrollments).where(whereClause),
		db
			.select()
			.from(enrollments)
			.where(whereClause)
			.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const items = await enrichEnrollments(rows, true);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function getEnrollmentDetail(
	enrollment: Enrollment,
	includeLearner: boolean,
): Promise<EnrichedEnrollment> {
	const enriched = await enrichEnrollments([enrollment], includeLearner);
	const item = enriched[0];
	if (!item) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}
	return item;
}

export async function updateIntakeProfile(
	enrollment: Enrollment,
	input: UpdateIntakeProfileInput,
): Promise<EnrichedEnrollment> {
	const existingProfile = enrollment.intakeProfile ?? {};
	const mergedRaw: Record<string, unknown> = {
		...existingProfile,
	};

	if (input.targetRole !== undefined) {
		if (input.targetRole === null) {
			delete mergedRaw.targetRole;
		} else {
			mergedRaw.targetRole = input.targetRole;
		}
	}

	if (input.weeklyStudyDays !== undefined) {
		mergedRaw.weeklyStudyDays = input.weeklyStudyDays;
	}

	if (input.preferredPace !== undefined) {
		mergedRaw.preferredPace = input.preferredPace;
	}

	if (input.selfReportedSkills !== undefined) {
		mergedRaw.selfReportedSkills = deduplicateSkills(input.selfReportedSkills);
	}

	if (input.goals !== undefined) {
		if (input.goals === null) {
			delete mergedRaw.goals;
		} else {
			mergedRaw.goals = input.goals;
		}
	}

	const nextProfile: IntakeProfileJson =
		intakeProfileJsonSchema.parse(mergedRaw);

	const db = getDb();
	const updatedRows = await db
		.update(enrollments)
		.set({ intakeProfile: nextProfile })
		.where(eq(enrollments.id, enrollment.id))
		.returning();

	const updated = updatedRows[0];
	if (!updated) {
		throw new AppError(
			500,
			"ENROLLMENT_UPDATE_FAILED",
			"Failed to update intake profile.",
		);
	}

	return getEnrollmentDetail(updated, false);
}

export async function assignBatchToEnrollment(
	actorUserId: string,
	enrollmentId: string,
	input: AssignEnrollmentBatchInput,
): Promise<AssignBatchResponse> {
	if (input.autoPlace) {
		const result = await placeEnrollmentInOpenBatch({
			enrollmentId,
			actorUserId,
		});
		const enriched = await getEnrollmentDetail(result.enrollment, true);
		return {
			enrollment: enriched,
			placement: {
				mode: "auto",
				batchId: result.batch.id,
				previousBatchId: result.alreadyPlaced ? result.batch.id : null,
				autoCreatedBatch: result.autoCreatedBatch,
				alreadyPlaced: result.alreadyPlaced,
			},
		};
	}

	if (!input.batchId) {
		throw new AppError(
			422,
			"VALIDATION_ERROR",
			"Provide either batchId or autoPlace: true.",
		);
	}

	const result = await assignEnrollmentToBatch(
		actorUserId,
		enrollmentId,
		input.batchId,
	);
	const enriched = await getEnrollmentDetail(result.enrollment, true);

	return {
		enrollment: enriched,
		placement: {
			mode: "manual",
			batchId: result.batch.id,
			previousBatchId: result.previousBatchId,
			autoCreatedBatch: false,
			alreadyPlaced: result.previousBatchId === result.batch.id,
		},
	};
}

export const enrollmentService = {
	buildEnrollmentAccessState,
	createEnrollment,
	listMyEnrollments,
	listEnrollmentsAdmin,
	getEnrollmentDetail,
	updateIntakeProfile,
	assignBatchToEnrollment,
};
