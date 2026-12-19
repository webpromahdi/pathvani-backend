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
	type OnboardingStateJson,
	onboardingStateJsonSchema,
} from "../../db/schema/enrollment.js";
import { missionAttempts } from "../../db/schema/quest-mission.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	assignEnrollmentToBatch,
	placeEnrollmentInOpenBatch,
} from "../batch/batch.service.js";
import { getActiveTrackWithPackByIdOrSlug } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../configuration/configuration.validation.js";
import type {
	AssignEnrollmentBatchInput,
	CreateEnrollmentInput,
	ListEnrollmentsAdminQuery,
	ListMyEnrollmentsQuery,
	SwitchEnrollmentCareerTrackInput,
	UpdateIntakeProfileInput,
} from "./enrollment.validation.js";

export interface EnrollmentCareerTrackSummary {
	id: CareerTrack["id"];
	name: CareerTrack["name"];
	title: CareerTrack["name"];
	slug: CareerTrack["slug"];
	category: CareerTrack["category"];
	icon: CareerTrack["icon"];
	level: CareerTrack["level"];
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

function normalizeOnboardingState(enrollment: Enrollment): OnboardingStateJson {
	const parsed = onboardingStateJsonSchema.parse(
		enrollment.onboardingState ?? {},
	);
	return {
		careerTrackSelectedAt:
			parsed.careerTrackSelectedAt ?? enrollment.createdAt.toISOString(),
		profileCompletedAt: parsed.profileCompletedAt,
		cvUploadedAt: parsed.cvUploadedAt ?? enrollment.cvAsset?.uploadedAt ?? null,
	};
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
				icon: careerTracks.icon,
				level: careerTracks.level,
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
		trackRows.map((track) => [
			track.id,
			{
				...track,
				title: track.name,
			},
		]),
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
			intakeDraft: row.intakeDraft ?? null,
			onboardingState: normalizeOnboardingState(row),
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
	const { careerTrack } = await getActiveTrackWithPackByIdOrSlug({
		careerTrackId: input.careerTrackId,
		careerTrackSlug: input.careerTrackSlug,
	});
	const initialCredits = await resolveInitialPracticeCredits(careerTrack.id);

	const normalizedIntakeProfile: IntakeProfileJson =
		intakeProfileJsonSchema.parse({
			...(input.intakeProfile ?? {}),
			selfReportedSkills: deduplicateSkills(
				input.intakeProfile?.selfReportedSkills ?? [],
			),
		});

	const nowIso = new Date().toISOString();
	const initialOnboardingState: OnboardingStateJson = {
		careerTrackSelectedAt: nowIso,
		profileCompletedAt: null,
		cvUploadedAt: null,
	};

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
				onboardingState: initialOnboardingState,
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
			intakeDraft: created.intakeDraft ?? null,
			onboardingState: normalizeOnboardingState(created),
			careerTrack: {
				id: careerTrack.id,
				name: careerTrack.name,
				title: careerTrack.name,
				slug: careerTrack.slug,
				category: careerTrack.category,
				icon: careerTrack.icon,
				level: careerTrack.level,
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

export async function switchEnrollmentCareerTrack(
	enrollment: Enrollment,
	input: SwitchEnrollmentCareerTrackInput,
): Promise<EnrichedEnrollment> {
	const { careerTrack: targetTrack } = await getActiveTrackWithPackByIdOrSlug({
		careerTrackId: input.careerTrackId,
		careerTrackSlug: input.careerTrackSlug,
	});

	const db = getDb();

	try {
		const updatedRow = await db.transaction(async (tx) => {
			const lockedRows = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, enrollment.id))
				.for("update")
				.limit(1);

			const current = lockedRows[0];
			if (!current) {
				throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
			}

			if (current.accessTier === "paid_pass") {
				throw new AppError(
					409,
					"CAREER_TRACK_LOCKED",
					"Career Track cannot be changed after activating a paid pass.",
				);
			}

			const existingAttempts = await tx
				.select({ id: missionAttempts.id })
				.from(missionAttempts)
				.where(eq(missionAttempts.enrollmentId, current.id))
				.limit(1);

			if (existingAttempts[0]) {
				throw new AppError(
					409,
					"CAREER_TRACK_LOCKED",
					"Career Track is locked once the Skill Test has started.",
				);
			}

			if (current.careerTrackId === targetTrack.id) {
				return current;
			}

			const conflicting = await tx
				.select({ id: enrollments.id })
				.from(enrollments)
				.where(
					and(
						eq(enrollments.userId, current.userId),
						eq(enrollments.careerTrackId, targetTrack.id),
					),
				)
				.limit(1);

			if (conflicting[0]) {
				throw new AppError(
					409,
					"ENROLLMENT_ALREADY_EXISTS",
					"You are already enrolled in this Career Track.",
				);
			}

			const previousTrackRows = await tx
				.select({ name: careerTracks.name })
				.from(careerTracks)
				.where(eq(careerTracks.id, current.careerTrackId))
				.limit(1);

			const previousTrackName = previousTrackRows[0]?.name;
			const currentProfile = intakeProfileJsonSchema.parse(
				current.intakeProfile ?? {},
			);
			const nextIntakeProfile: IntakeProfileJson =
				previousTrackName &&
				currentProfile.targetRole &&
				currentProfile.targetRole.trim().toLowerCase() ===
					previousTrackName.trim().toLowerCase()
					? { ...currentProfile, targetRole: targetTrack.name }
					: currentProfile;

			const currentOnboarding = normalizeOnboardingState(current);
			const nextOnboardingState: OnboardingStateJson = {
				...currentOnboarding,
				careerTrackSelectedAt: new Date().toISOString(),
			};

			const updatedRows = await tx
				.update(enrollments)
				.set({
					careerTrackId: targetTrack.id,
					intakeProfile: nextIntakeProfile,
					onboardingState: nextOnboardingState,
				})
				.where(eq(enrollments.id, current.id))
				.returning();

			const updated = updatedRows[0];
			if (!updated) {
				throw new AppError(
					500,
					"ENROLLMENT_UPDATE_FAILED",
					"Failed to switch Career Track.",
				);
			}

			await recordAuditLog(
				{
					category: "security",
					actorUserId: current.userId,
					targetType: "enrollment",
					targetId: current.id,
					action: "enrollment.career_track_switched",
					metadata: {
						previousCareerTrackId: current.careerTrackId,
						nextCareerTrackId: targetTrack.id,
						nextCareerTrackSlug: targetTrack.slug,
					},
				},
				tx,
			);

			return updated;
		});

		return getEnrollmentDetail(updatedRow, false);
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
	switchEnrollmentCareerTrack,
	listMyEnrollments,
	listEnrollmentsAdmin,
	getEnrollmentDetail,
	updateIntakeProfile,
	assignBatchToEnrollment,
};
