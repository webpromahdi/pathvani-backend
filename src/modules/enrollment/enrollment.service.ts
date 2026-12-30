import {
	and,
	count,
	desc,
	eq,
	ilike,
	inArray,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type User,
	userProfileJsonSchema,
	users,
} from "../../db/schema/auth.js";
import { type Batch, batches } from "../../db/schema/batch.js";
import {
	type CareerTrack,
	careerTracks,
} from "../../db/schema/career-track.js";
import {
	type Enrollment,
	enrollments,
	type IntakeDraftJson,
	intakeDraftJsonSchema,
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
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	assignEnrollmentToBatch,
	placeEnrollmentInOpenBatch,
} from "../batch/batch.service.js";
import { getActiveTrackWithPackByIdOrSlug } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../configuration/configuration.validation.js";
import type {
	AssignEnrollmentBatchInput,
	CompleteIntakeProfileInput,
	CreateEnrollmentInput,
	ListEnrollmentsAdminQuery,
	ListMyEnrollmentsQuery,
	SaveIntakeDraftInput,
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
	profileCompleted: boolean;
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
	for (const rawSkill of skills) {
		const skill = rawSkill.trim();
		if (skill.length === 0) {
			continue;
		}
		const normalizedKey = skill.toLowerCase();
		if (seen.has(normalizedKey)) {
			continue;
		}
		seen.add(normalizedKey);
		result.push(skill);
	}
	return result;
}

function normalizeStudyDays(days: readonly number[]): number[] {
	return Array.from(new Set(days)).sort((a, b) => a - b);
}

function deriveScheduleFromWeeklyHours(weeklyHours?: string): {
	weeklyStudyDays: number;
	preferredPace: IntakeProfileJson["preferredPace"];
} | null {
	switch (weeklyHours) {
		case "under_5":
			return { weeklyStudyDays: 3, preferredPace: "relaxed" };
		case "5_10":
			return { weeklyStudyDays: 4, preferredPace: "standard" };
		case "10_15":
			return { weeklyStudyDays: 5, preferredPace: "standard" };
		case "15_plus":
			return { weeklyStudyDays: 6, preferredPace: "intensive" };
		default:
			return null;
	}
}

function hasCompletedCandidateProfileFields(
	profile: IntakeProfileJson,
): boolean {
	return Boolean(
		profile.educationalBackground &&
			profile.educationalBackground.trim().length >= 2 &&
			profile.technicalSkills &&
			profile.technicalSkills.length >= 1,
	);
}

function assignOptionalStringField(
	target: Record<string, unknown>,
	key: string,
	value: string | null | undefined,
): void {
	if (value === undefined) {
		return;
	}
	if (value === null || value.trim().length === 0) {
		delete target[key];
		return;
	}
	target[key] = value.trim();
}

export function normalizeOnboardingState(
	enrollment: Enrollment,
): OnboardingStateJson {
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

export function isEnrollmentProfileCompleted(enrollment: Enrollment): boolean {
	return Boolean(normalizeOnboardingState(enrollment).profileCompletedAt);
}

/**
 * Merges enrollment intake fields into global `users.profile`.
 * For multi-track learners, only fills empty global fields so Enrollment B
 * never silently overwrites Enrollment A's global profile (F-03).
 */
export function buildUserProfileSyncPatch(params: {
	existingUserProfile: Record<string, unknown>;
	incomingProfile: IntakeProfileJson;
	clearedFields: ReadonlySet<string>;
	hasMultipleEnrollments: boolean;
}): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...params.existingUserProfile };
	const canWrite = (key: string): boolean => {
		if (!params.hasMultipleEnrollments) {
			return true;
		}
		const current = merged[key];
		if (current === undefined || current === null || current === "") {
			return true;
		}
		if (Array.isArray(current) && current.length === 0) {
			return true;
		}
		return false;
	};

	const setOrClear = (
		globalKey: string,
		incomingValue: unknown,
		clearedKey: string,
		isNonEmpty: boolean = incomingValue !== undefined,
	) => {
		if (isNonEmpty) {
			if (canWrite(globalKey)) {
				merged[globalKey] = incomingValue;
			}
		} else if (
			!params.hasMultipleEnrollments &&
			params.clearedFields.has(clearedKey)
		) {
			delete merged[globalKey];
		}
	};

	setOrClear(
		"education",
		params.incomingProfile.educationalBackground,
		"educationalBackground",
	);
	setOrClear(
		"existingSkills",
		params.incomingProfile.technicalSkills,
		"technicalSkills",
		Boolean(
			params.incomingProfile.technicalSkills &&
				params.incomingProfile.technicalSkills.length > 0,
		),
	);
	setOrClear(
		"previousTraining",
		params.incomingProfile.previousTraining,
		"previousTraining",
	);
	setOrClear(
		"experienceSummary",
		params.incomingProfile.experience,
		"experience",
	);
	setOrClear(
		"educationLevel",
		params.incomingProfile.educationLevel,
		"educationLevel",
	);
	setOrClear("institution", params.incomingProfile.institution, "institution");
	setOrClear(
		"fieldOfStudy",
		params.incomingProfile.fieldOfStudy,
		"fieldOfStudy",
	);
	setOrClear(
		"currentStatus",
		params.incomingProfile.currentStatus,
		"currentStatus",
	);

	return merged;
}

async function syncCandidateProfileToUser(
	dbOrTx: DbOrTx,
	userId: string,
	profile: IntakeProfileJson,
	clearedFields: ReadonlySet<string> = new Set(),
): Promise<void> {
	const userRows = await dbOrTx
		.select({ id: users.id, profile: users.profile })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const user = userRows[0];
	if (!user) {
		return;
	}

	const enrollmentRows = await dbOrTx
		.select({ id: enrollments.id })
		.from(enrollments)
		.where(eq(enrollments.userId, userId))
		.limit(2);
	const hasMultipleEnrollments = enrollmentRows.length > 1;

	const mergedUserProfile = buildUserProfileSyncPatch({
		existingUserProfile: (user.profile ?? {}) as Record<string, unknown>,
		incomingProfile: profile,
		clearedFields,
		hasMultipleEnrollments,
	});

	const validatedUserProfile = userProfileJsonSchema.parse(mergedUserProfile);

	await dbOrTx
		.update(users)
		.set({ profile: validatedUserProfile })
		.where(eq(users.id, userId));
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
		const onboardingState = normalizeOnboardingState(row);
		const enriched: EnrichedEnrollment = {
			...row,
			intakeDraft: row.intakeDraft ?? null,
			onboardingState,
			profileCompleted: Boolean(onboardingState.profileCompletedAt),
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

		const onboardingState = normalizeOnboardingState(created);
		return {
			...created,
			intakeDraft: created.intakeDraft ?? null,
			onboardingState,
			profileCompleted: Boolean(onboardingState.profileCompletedAt),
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
				throw new AppError(
					404,
					"ENROLLMENT_NOT_FOUND",
					"Enrollment not found.",
				);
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
	const now = new Date();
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
	if (query.passState === "free_tier") {
		conditions.push(eq(enrollments.accessTier, "free"));
	} else if (query.passState === "active_pass") {
		conditions.push(
			and(
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				sql`${enrollments.passExpiresAt} > ${now}`,
				eq(users.status, "active"),
			) as SQL,
		);
	} else if (query.passState === "expiring_soon") {
		const in14Days = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
		conditions.push(
			and(
				eq(enrollments.accessTier, "paid_pass"),
				eq(enrollments.status, "active"),
				sql`${enrollments.passExpiresAt} > ${now}`,
				lte(enrollments.passExpiresAt, in14Days),
			) as SQL,
		);
	} else if (query.passState === "expired") {
		conditions.push(
			and(
				eq(enrollments.accessTier, "paid_pass"),
				or(
					eq(enrollments.status, "expired"),
					sql`${enrollments.passExpiresAt} <= ${now}`,
				),
			) as SQL,
		);
	} else if (query.passState === "suspended") {
		conditions.push(eq(users.status, "suspended"));
	}
	if (query.search) {
		const pattern = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
		const searchCond = or(
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) {
			conditions.push(searchCond);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, joinedRows] = await Promise.all([
		db
			.select({ total: count() })
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(whereClause),
		db
			.select({ enrollment: enrollments })
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(whereClause)
			.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const rows = joinedRows.map((r) => r.enrollment);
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

export async function saveIntakeDraft(
	enrollment: Enrollment,
	input: SaveIntakeDraftInput,
): Promise<EnrichedEnrollment> {
	const existingDraft = enrollment.intakeDraft ?? {};
	const mergedDraftRaw: Record<string, unknown> = {
		...existingDraft,
		...input,
	};

	if (input.technicalSkills !== undefined) {
		mergedDraftRaw.technicalSkills = deduplicateSkills(input.technicalSkills);
	}
	if (input.selfReportedSkills !== undefined) {
		mergedDraftRaw.selfReportedSkills = deduplicateSkills(
			input.selfReportedSkills,
		);
	}
	if (input.preferredStudyDays !== undefined) {
		mergedDraftRaw.preferredStudyDays = normalizeStudyDays(
			input.preferredStudyDays,
		);
	}
	if (input.preparationPreferences !== undefined) {
		mergedDraftRaw.preparationPreferences = deduplicateSkills(
			input.preparationPreferences,
		);
	}

	const nextDraft: IntakeDraftJson =
		intakeDraftJsonSchema.parse(mergedDraftRaw);

	const db = getDb();
	const updatedRows = await db
		.update(enrollments)
		.set({ intakeDraft: nextDraft })
		.where(eq(enrollments.id, enrollment.id))
		.returning();

	const updated = updatedRows[0];
	if (!updated) {
		throw new AppError(
			500,
			"ENROLLMENT_UPDATE_FAILED",
			"Failed to save intake profile draft.",
		);
	}

	return getEnrollmentDetail(updated, false);
}

export async function completeIntakeProfile(
	enrollment: Enrollment,
	input: CompleteIntakeProfileInput,
): Promise<EnrichedEnrollment> {
	const db = getDb();

	const updatedRow = await db.transaction(async (tx) => {
		const existingProfile = enrollment.intakeProfile ?? {};
		const mergedRaw: Record<string, unknown> = {
			...existingProfile,
		};
		const clearedFields = new Set<string>();

		const dedupedTechnicalSkills = deduplicateSkills(input.technicalSkills);
		if (dedupedTechnicalSkills.length === 0) {
			throw new AppError(
				422,
				"VALIDATION_ERROR",
				"Add at least one technical skill.",
				[
					{
						path: "technicalSkills",
						message: "Add at least one technical skill",
					},
				],
			);
		}

		mergedRaw.educationalBackground = input.educationalBackground.trim();
		mergedRaw.technicalSkills = dedupedTechnicalSkills;
		mergedRaw.selfReportedSkills = dedupedTechnicalSkills;

		const optionalStringInputs: Array<[string, string | null | undefined]> = [
			["previousTraining", input.previousTraining],
			["experience", input.experience],
			["educationLevel", input.educationLevel],
			["institution", input.institution],
			["fieldOfStudy", input.fieldOfStudy],
			["currentStatus", input.currentStatus],
			["weeklyHours", input.weeklyHours],
			["preferredSchedule", input.preferredSchedule],
			["targetRole", input.targetRole],
			["goals", input.goals],
		];

		for (const [key, value] of optionalStringInputs) {
			if (
				value === null ||
				(typeof value === "string" && value.trim().length === 0)
			) {
				clearedFields.add(key);
			}
			assignOptionalStringField(mergedRaw, key, value);
		}

		const derivedSchedule = deriveScheduleFromWeeklyHours(
			typeof mergedRaw.weeklyHours === "string"
				? mergedRaw.weeklyHours
				: undefined,
		);

		if (input.weeklyStudyDays !== undefined) {
			mergedRaw.weeklyStudyDays = input.weeklyStudyDays;
		} else if (derivedSchedule) {
			mergedRaw.weeklyStudyDays = derivedSchedule.weeklyStudyDays;
		}

		if (input.preferredPace !== undefined) {
			mergedRaw.preferredPace = input.preferredPace;
		} else if (derivedSchedule) {
			mergedRaw.preferredPace = derivedSchedule.preferredPace;
		}

		if (input.preferredStudyDays !== undefined) {
			mergedRaw.preferredStudyDays = normalizeStudyDays(
				input.preferredStudyDays,
			);
		}

		if (input.preparationPreferences !== undefined) {
			mergedRaw.preparationPreferences = deduplicateSkills(
				input.preparationPreferences,
			);
		}

		if (!mergedRaw.targetRole && input.targetRole === undefined) {
			const trackRows = await tx
				.select({ name: careerTracks.name })
				.from(careerTracks)
				.where(eq(careerTracks.id, enrollment.careerTrackId))
				.limit(1);
			if (trackRows[0]?.name) {
				mergedRaw.targetRole = trackRows[0].name;
			}
		}

		const nextProfile: IntakeProfileJson =
			intakeProfileJsonSchema.parse(mergedRaw);

		const currentOnboarding = normalizeOnboardingState(enrollment);
		const nextOnboardingState: OnboardingStateJson = {
			...currentOnboarding,
			profileCompletedAt:
				currentOnboarding.profileCompletedAt ?? new Date().toISOString(),
		};

		const updatedRows = await tx
			.update(enrollments)
			.set({
				intakeProfile: nextProfile,
				intakeDraft: null,
				onboardingState: nextOnboardingState,
			})
			.where(eq(enrollments.id, enrollment.id))
			.returning();

		const updated = updatedRows[0];
		if (!updated) {
			throw new AppError(
				500,
				"ENROLLMENT_UPDATE_FAILED",
				"Failed to save candidate profile.",
			);
		}

		await syncCandidateProfileToUser(
			tx,
			enrollment.userId,
			nextProfile,
			clearedFields,
		);

		return updated;
	});

	return getEnrollmentDetail(updatedRow, false);
}

export async function updateIntakeProfile(
	enrollment: Enrollment,
	input: UpdateIntakeProfileInput,
): Promise<EnrichedEnrollment> {
	const db = getDb();

	const updatedRow = await db.transaction(async (tx) => {
		const existingProfile = enrollment.intakeProfile ?? {};
		const mergedRaw: Record<string, unknown> = {
			...existingProfile,
		};
		const clearedFields = new Set<string>();

		const optionalStringInputs: Array<[string, string | null | undefined]> = [
			["targetRole", input.targetRole],
			["goals", input.goals],
			["educationalBackground", input.educationalBackground],
			["previousTraining", input.previousTraining],
			["experience", input.experience],
			["educationLevel", input.educationLevel],
			["institution", input.institution],
			["fieldOfStudy", input.fieldOfStudy],
			["currentStatus", input.currentStatus],
			["weeklyHours", input.weeklyHours],
			["preferredSchedule", input.preferredSchedule],
		];

		for (const [key, value] of optionalStringInputs) {
			if (
				value === null ||
				(typeof value === "string" && value.trim().length === 0)
			) {
				clearedFields.add(key);
			}
			assignOptionalStringField(mergedRaw, key, value);
		}

		if (input.technicalSkills !== undefined) {
			const deduped = deduplicateSkills(input.technicalSkills);
			mergedRaw.technicalSkills = deduped;
			mergedRaw.selfReportedSkills = deduped;
		} else if (input.selfReportedSkills !== undefined) {
			mergedRaw.selfReportedSkills = deduplicateSkills(
				input.selfReportedSkills,
			);
		}

		const derivedSchedule =
			input.weeklyHours !== undefined
				? deriveScheduleFromWeeklyHours(
						typeof mergedRaw.weeklyHours === "string"
							? mergedRaw.weeklyHours
							: undefined,
					)
				: null;

		if (input.weeklyStudyDays !== undefined) {
			mergedRaw.weeklyStudyDays = input.weeklyStudyDays;
		} else if (derivedSchedule) {
			mergedRaw.weeklyStudyDays = derivedSchedule.weeklyStudyDays;
		}

		if (input.preferredPace !== undefined) {
			mergedRaw.preferredPace = input.preferredPace;
		} else if (derivedSchedule) {
			mergedRaw.preferredPace = derivedSchedule.preferredPace;
		}

		if (input.preferredStudyDays !== undefined) {
			mergedRaw.preferredStudyDays = normalizeStudyDays(
				input.preferredStudyDays,
			);
		}

		if (input.preparationPreferences !== undefined) {
			mergedRaw.preparationPreferences = deduplicateSkills(
				input.preparationPreferences,
			);
		}

		const nextProfile: IntakeProfileJson =
			intakeProfileJsonSchema.parse(mergedRaw);

		const currentOnboarding = normalizeOnboardingState(enrollment);
		const profileNowComplete = hasCompletedCandidateProfileFields(nextProfile);
		const nextOnboardingState: OnboardingStateJson =
			profileNowComplete && !currentOnboarding.profileCompletedAt
				? {
						...currentOnboarding,
						profileCompletedAt: new Date().toISOString(),
					}
				: currentOnboarding;

		const shouldClearDraft =
			profileNowComplete && !currentOnboarding.profileCompletedAt;

		const updatedRows = await tx
			.update(enrollments)
			.set({
				intakeProfile: nextProfile,
				onboardingState: nextOnboardingState,
				...(shouldClearDraft ? { intakeDraft: null } : {}),
			})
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

		const touchedUserProfileFields =
			input.educationalBackground !== undefined ||
			input.technicalSkills !== undefined ||
			input.previousTraining !== undefined ||
			input.experience !== undefined ||
			input.educationLevel !== undefined ||
			input.institution !== undefined ||
			input.fieldOfStudy !== undefined ||
			input.currentStatus !== undefined;

		if (touchedUserProfileFields) {
			await syncCandidateProfileToUser(
				tx,
				enrollment.userId,
				nextProfile,
				clearedFields,
			);
		}

		return updated;
	});

	return getEnrollmentDetail(updatedRow, false);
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
	normalizeOnboardingState,
	isEnrollmentProfileCompleted,
	createEnrollment,
	switchEnrollmentCareerTrack,
	saveIntakeDraft,
	completeIntakeProfile,
	listMyEnrollments,
	listEnrollmentsAdmin,
	getEnrollmentDetail,
	updateIntakeProfile,
	assignBatchToEnrollment,
};
