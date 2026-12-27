import crypto from "node:crypto";
import {
	and,
	asc,
	count,
	desc,
	eq,
	ilike,
	inArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { type Batch, batches } from "../../db/schema/batch.js";
import {
	type CareerTrack,
	careerTracks,
} from "../../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../../db/schema/enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addCalendarMonthsInDhaka,
	diffCalendarDaysInDhaka,
	getDhakaDateString,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	subscriptionPlansPayloadSchema,
} from "../configuration/configuration.validation.js";
import type {
	CreateBatchInput,
	ListBatchesQuery,
	UpdateBatchInput,
} from "./batch.validation.js";

export const SQUAD_ROOM_AVAILABLE = true as const;

const DEFAULT_AUTO_BATCH_CAPACITY = 60;
const ACTIVE_BATCH_REUSE_STATUSES: ReadonlySet<Batch["status"]> = new Set([
	"open",
	"full",
	"active",
]);

const ALLOWED_BATCH_STATUS_TRANSITIONS: Record<
	Batch["status"],
	readonly Batch["status"][]
> = {
	open: ["full", "active", "completed", "archived"],
	full: ["open", "active", "completed", "archived"],
	active: ["open", "full", "completed", "archived"],
	completed: ["archived"],
	archived: [],
};

export interface BatchCareerTrackSummary {
	id: CareerTrack["id"];
	name: CareerTrack["name"];
	slug: CareerTrack["slug"];
	category: CareerTrack["category"];
	isActive: CareerTrack["isActive"];
}

export interface BatchListItem extends Batch {
	careerTrack: BatchCareerTrackSummary | null;
	enrolledCount: number;
	remainingCapacity: number;
	averageReadinessScore: number;
}

export interface ListBatchesResult {
	items: BatchListItem[];
	meta: PaginationMeta;
}

export interface BatchMemberItem {
	enrollmentId: Enrollment["id"];
	userId: Enrollment["userId"];
	fullName: string;
	email: string | null;
	accessTier: Enrollment["accessTier"];
	status: Enrollment["status"];
	passExpiresAt: Enrollment["passExpiresAt"];
	squadId: Enrollment["squadId"];
	preMentorScore: Enrollment["preMentorScore"];
	mentorScore: Enrollment["mentorScore"];
	readinessScore: Enrollment["readinessScore"];
	mockInterviewUnlocked: Enrollment["mockInterviewUnlocked"];
	verifiedJobsUnlocked: Enrollment["verifiedJobsUnlocked"];
	currentStreak: Enrollment["currentStreak"];
	xpTotal: Enrollment["xpTotal"];
	enrolledAt: Enrollment["createdAt"];
}

export interface BatchReadinessMetrics {
	enrolledCount: number;
	remainingCapacity: number;
	activePassCount: number;
	mockInterviewUnlockedCount: number;
	verifiedJobsUnlockedCount: number;
	averagePreMentorScore: number;
	averageReadinessScore: number;
}

export interface BatchDetailResult {
	batch: Batch;
	careerTrack: BatchCareerTrackSummary | null;
	metrics: BatchReadinessMetrics;
	members: BatchMemberItem[];
}

export interface PlaceEnrollmentInBatchInput {
	enrollmentId: string;
	careerTrackId?: string;
	actorUserId?: string | null;
}

export interface BatchPlacementResult {
	batch: Batch;
	enrollment: Enrollment;
	autoCreatedBatch: boolean;
	alreadyPlaced: boolean;
}

export interface AssignEnrollmentToBatchResult {
	batch: Batch;
	previousBatchId: string | null;
	enrollment: Enrollment;
}

export interface LearnerBatchView {
	id: string;
	code: string;
	name: string;
	careerTrackId: string;
	careerTrackSlug: string;
	careerTrackName: string;
	status: Batch["status"];
	capacity: number;
	enrolledCount: number;
	remainingCapacity: number;
	startDate: string;
	endDate: string | null;
	joinedAt: Date | null;
	cycleDurationDays: number;
	squadRoomAvailable: boolean;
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

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

function roundTwoDecimals(value: number): number {
	return Math.round(value * 100) / 100;
}

function assertEnrollmentHasActivePaidPass(
	enrollment: Enrollment,
	now: Date = new Date(),
): void {
	if (enrollment.accessTier !== "paid_pass") {
		throw new AppError(
			403,
			"PAID_PASS_REQUIRED",
			"An active 3-Month Pass is required for Batch placement.",
		);
	}

	if (
		enrollment.status === "expired" ||
		!enrollment.passExpiresAt ||
		enrollment.passExpiresAt.getTime() <= now.getTime()
	) {
		throw new AppError(
			403,
			"PASS_EXPIRED",
			"This learner's 3-Month Pass has expired and cannot be placed in a Batch.",
		);
	}
}

async function resolveDefaultPassDurationMonths(
	careerTrackId: string,
	dbOrTx?: DbOrTx,
): Promise<number> {
	try {
		const config = await getActiveConfiguration(
			"subscription_plans",
			careerTrackId,
			dbOrTx,
		);
		return subscriptionPlansPayloadSchema.parse(config.payload).threeMonthPass
			.durationMonths;
	} catch {
		return (
			DEFAULT_CONFIGURATION_PAYLOADS.subscription_plans.threeMonthPass
				.durationMonths ?? 3
		);
	}
}

async function countBatchEnrollments(
	dbOrTx: DbOrTx,
	batchId: string,
): Promise<number> {
	const rows = await dbOrTx
		.select({ total: count() })
		.from(enrollments)
		.where(eq(enrollments.batchId, batchId));
	return rows[0]?.total ?? 0;
}

function buildAutoBatchCode(trackSlug: string, startDate: string): string {
	const prefix = trackSlug
		.replace(/[^a-z0-9]/gi, "")
		.toUpperCase()
		.slice(0, 12);
	const compactDate = startDate.replace(/-/g, "").slice(0, 6);
	const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
	return `AUTO-${prefix || "TRACK"}-${compactDate}-${suffix}`;
}

export async function listBatches(
	query: ListBatchesQuery,
): Promise<ListBatchesResult> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.careerTrackId) {
		conditions.push(eq(batches.careerTrackId, query.careerTrackId));
	}

	if (query.status) {
		conditions.push(eq(batches.status, query.status));
	}

	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCondition = or(
			ilike(batches.name, pattern),
			ilike(batches.code, pattern),
		);
		if (searchCondition) {
			conditions.push(searchCondition);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, batchRows] = await Promise.all([
		db.select({ total: count() }).from(batches).where(whereClause),
		db
			.select()
			.from(batches)
			.where(whereClause)
			.orderBy(desc(batches.startDate), desc(batches.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	if (batchRows.length === 0) {
		return {
			items: [],
			meta: { page: query.page, limit: query.limit, total },
		};
	}

	const batchIds = batchRows.map((batch) => batch.id);
	const trackIds = Array.from(
		new Set(batchRows.map((batch) => batch.careerTrackId)),
	);

	const [trackRows, aggregateRows] = await Promise.all([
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
		db
			.select({
				batchId: enrollments.batchId,
				enrolledCount: count(),
				averageReadinessScore: sql<string>`COALESCE(AVG(${enrollments.readinessScore}), 0)`,
			})
			.from(enrollments)
			.where(inArray(enrollments.batchId, batchIds))
			.groupBy(enrollments.batchId),
	]);

	const trackById = new Map<string, BatchCareerTrackSummary>(
		trackRows.map((track) => [track.id, track]),
	);

	const statsByBatchId = new Map<
		string,
		{ enrolledCount: number; averageReadinessScore: number }
	>();
	for (const row of aggregateRows) {
		if (!row.batchId) {
			continue;
		}
		statsByBatchId.set(row.batchId, {
			enrolledCount: row.enrolledCount,
			averageReadinessScore: roundTwoDecimals(
				Number(row.averageReadinessScore ?? 0),
			),
		});
	}

	const items: BatchListItem[] = batchRows.map((batch) => {
		const stats = statsByBatchId.get(batch.id) ?? {
			enrolledCount: 0,
			averageReadinessScore: 0,
		};
		return {
			...batch,
			careerTrack: trackById.get(batch.careerTrackId) ?? null,
			enrolledCount: stats.enrolledCount,
			remainingCapacity: Math.max(0, batch.capacity - stats.enrolledCount),
			averageReadinessScore: stats.averageReadinessScore,
		};
	});

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function getBatchById(id: string): Promise<BatchDetailResult> {
	const db = getDb();
	const batchRows = await db
		.select()
		.from(batches)
		.where(eq(batches.id, id))
		.limit(1);

	const batch = batchRows[0];
	if (!batch) {
		throw new AppError(404, "BATCH_NOT_FOUND", "Batch not found.");
	}

	const [trackRows, memberRows] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
				category: careerTracks.category,
				isActive: careerTracks.isActive,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, batch.careerTrackId))
			.limit(1),
		db
			.select({
				enrollmentId: enrollments.id,
				userId: enrollments.userId,
				fullName: users.fullName,
				email: users.email,
				accessTier: enrollments.accessTier,
				status: enrollments.status,
				passExpiresAt: enrollments.passExpiresAt,
				squadId: enrollments.squadId,
				preMentorScore: enrollments.preMentorScore,
				mentorScore: enrollments.mentorScore,
				readinessScore: enrollments.readinessScore,
				mockInterviewUnlocked: enrollments.mockInterviewUnlocked,
				verifiedJobsUnlocked: enrollments.verifiedJobsUnlocked,
				currentStreak: enrollments.currentStreak,
				xpTotal: enrollments.xpTotal,
				enrolledAt: enrollments.createdAt,
			})
			.from(enrollments)
			.innerJoin(users, eq(enrollments.userId, users.id))
			.where(eq(enrollments.batchId, batch.id))
			.orderBy(desc(enrollments.readinessScore), asc(enrollments.createdAt)),
	]);

	const nowMs = Date.now();
	let activePassCount = 0;
	let mockInterviewUnlockedCount = 0;
	let verifiedJobsUnlockedCount = 0;
	let preMentorSum = 0;
	let readinessSum = 0;

	for (const member of memberRows) {
		if (
			member.accessTier === "paid_pass" &&
			member.status !== "expired" &&
			member.passExpiresAt !== null &&
			member.passExpiresAt.getTime() > nowMs
		) {
			activePassCount += 1;
		}
		if (member.mockInterviewUnlocked) {
			mockInterviewUnlockedCount += 1;
		}
		if (member.verifiedJobsUnlocked) {
			verifiedJobsUnlockedCount += 1;
		}
		preMentorSum += Number(member.preMentorScore);
		readinessSum += Number(member.readinessScore);
	}

	const enrolledCount = memberRows.length;

	return {
		batch,
		careerTrack: trackRows[0] ?? null,
		metrics: {
			enrolledCount,
			remainingCapacity: Math.max(0, batch.capacity - enrolledCount),
			activePassCount,
			mockInterviewUnlockedCount,
			verifiedJobsUnlockedCount,
			averagePreMentorScore:
				enrolledCount > 0 ? roundTwoDecimals(preMentorSum / enrolledCount) : 0,
			averageReadinessScore:
				enrolledCount > 0 ? roundTwoDecimals(readinessSum / enrolledCount) : 0,
		},
		members: memberRows,
	};
}

export async function createBatch(
	actorUserId: string,
	input: CreateBatchInput,
): Promise<Batch> {
	const db = getDb();

	try {
		return await db.transaction(async (tx) => {
			const trackRows = await tx
				.select({ id: careerTracks.id, isActive: careerTracks.isActive })
				.from(careerTracks)
				.where(eq(careerTracks.id, input.careerTrackId))
				.limit(1);

			const track = trackRows[0];
			if (!track) {
				throw new AppError(
					404,
					"CAREER_TRACK_NOT_FOUND",
					"Career Track not found.",
				);
			}

			if (!track.isActive) {
				throw new AppError(
					409,
					"CAREER_TRACK_INACTIVE",
					"Cannot create a Batch for an inactive Career Track.",
				);
			}

			const inserted = await tx
				.insert(batches)
				.values({
					careerTrackId: input.careerTrackId,
					name: input.name,
					code: input.code,
					capacity: input.capacity,
					status: input.status,
					startDate: input.startDate,
					endDate: input.endDate ?? null,
					createdBy: actorUserId,
				})
				.returning();

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"BATCH_CREATE_FAILED",
					"Failed to create Batch.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "batch",
					targetId: created.id,
					action: "batch.created",
					metadata: {
						careerTrackId: created.careerTrackId,
						code: created.code,
						capacity: created.capacity,
						status: created.status,
						startDate: created.startDate,
						endDate: created.endDate,
					},
				},
				tx,
			);

			return created;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique && unique.constraint === "batches_code_unique") {
			throw new AppError(
				409,
				"BATCH_CODE_EXISTS",
				"A Batch with this code already exists.",
			);
		}
		throw error;
	}
}

export async function updateBatch(
	actorUserId: string,
	id: string,
	input: UpdateBatchInput,
): Promise<Batch> {
	const db = getDb();

	try {
		return await db.transaction(async (tx) => {
			const existingRows = await tx
				.select()
				.from(batches)
				.where(eq(batches.id, id))
				.for("update")
				.limit(1);

			const existing = existingRows[0];
			if (!existing) {
				throw new AppError(404, "BATCH_NOT_FOUND", "Batch not found.");
			}

			const effectiveStartDate = input.startDate ?? existing.startDate;
			const effectiveEndDate =
				input.endDate === undefined ? existing.endDate : input.endDate;

			if (effectiveEndDate && effectiveEndDate < effectiveStartDate) {
				throw new AppError(
					422,
					"INVALID_BATCH_DATES",
					"endDate must be on or after startDate.",
				);
			}

			const enrolledCount = await countBatchEnrollments(tx, existing.id);
			const effectiveCapacity = input.capacity ?? existing.capacity;

			if (effectiveCapacity < enrolledCount) {
				throw new AppError(
					409,
					"BATCH_CAPACITY_BELOW_ENROLLED",
					`Batch capacity (${effectiveCapacity}) cannot be less than the current enrolled learner count (${enrolledCount}).`,
				);
			}

			let nextStatus = existing.status;
			if (input.status !== undefined && input.status !== existing.status) {
				const allowed = ALLOWED_BATCH_STATUS_TRANSITIONS[existing.status];
				if (!allowed.includes(input.status)) {
					throw new AppError(
						409,
						"INVALID_BATCH_STATUS_TRANSITION",
						`Cannot transition Batch status from "${existing.status}" to "${input.status}".`,
					);
				}
				if (input.status === "open" && enrolledCount >= effectiveCapacity) {
					throw new AppError(
						409,
						"BATCH_AT_CAPACITY",
						"Cannot reopen a Batch that is already at or above capacity.",
					);
				}
				nextStatus = input.status;
			} else if (input.capacity !== undefined) {
				if (existing.status === "open" && enrolledCount >= effectiveCapacity) {
					nextStatus = "full";
				} else if (
					existing.status === "full" &&
					enrolledCount < effectiveCapacity
				) {
					nextStatus = "open";
				}
			}

			const updateValues: Partial<typeof batches.$inferInsert> = {};
			if (input.name !== undefined) {
				updateValues.name = input.name;
			}
			if (input.code !== undefined) {
				updateValues.code = input.code;
			}
			if (input.capacity !== undefined) {
				updateValues.capacity = input.capacity;
			}
			if (input.startDate !== undefined) {
				updateValues.startDate = input.startDate;
			}
			if (input.endDate !== undefined) {
				updateValues.endDate = input.endDate;
			}
			if (nextStatus !== existing.status) {
				updateValues.status = nextStatus;
			}

			if (Object.keys(updateValues).length === 0) {
				return existing;
			}

			const updatedRows = await tx
				.update(batches)
				.set(updateValues)
				.where(eq(batches.id, existing.id))
				.returning();

			const updated = updatedRows[0];
			if (!updated) {
				throw new AppError(
					500,
					"BATCH_UPDATE_FAILED",
					"Failed to update Batch.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "batch",
					targetId: updated.id,
					action: "batch.updated",
					metadata: {
						updatedFields: Object.keys(updateValues),
						previousStatus: existing.status,
						newStatus: updated.status,
					},
				},
				tx,
			);

			return updated;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique && unique.constraint === "batches_code_unique") {
			throw new AppError(
				409,
				"BATCH_CODE_EXISTS",
				"A Batch with this code already exists.",
			);
		}
		throw error;
	}
}

async function runAutoPlacementInTx(
	tx: DbOrTx,
	input: PlaceEnrollmentInBatchInput,
): Promise<BatchPlacementResult> {
	const enrollmentRows = await tx
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, input.enrollmentId))
		.for("update")
		.limit(1);

	const enrollment = enrollmentRows[0];
	if (!enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	if (input.careerTrackId && enrollment.careerTrackId !== input.careerTrackId) {
		throw new AppError(
			422,
			"ENROLLMENT_TRACK_MISMATCH",
			"Enrollment does not belong to the specified Career Track.",
		);
	}

	const now = new Date();
	assertEnrollmentHasActivePaidPass(enrollment, now);

	// Idempotent check: if already assigned to an active/open/full batch for this track, keep it.
	if (enrollment.batchId) {
		const currentBatchRows = await tx
			.select()
			.from(batches)
			.where(eq(batches.id, enrollment.batchId))
			.limit(1);

		const currentBatch = currentBatchRows[0];
		if (
			currentBatch &&
			currentBatch.careerTrackId === enrollment.careerTrackId &&
			ACTIVE_BATCH_REUSE_STATUSES.has(currentBatch.status)
		) {
			return {
				batch: currentBatch,
				enrollment,
				autoCreatedBatch: false,
				alreadyPlaced: true,
			};
		}
	}

	// Serialize per-track automatic placement & overflow batch creation across concurrent transactions
	const lockKey = `batch_auto_place:${enrollment.careerTrackId}`;
	await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

	const trackRows = await tx
		.select({
			id: careerTracks.id,
			name: careerTracks.name,
			slug: careerTracks.slug,
		})
		.from(careerTracks)
		.where(eq(careerTracks.id, enrollment.careerTrackId))
		.limit(1);

	const track = trackRows[0];
	if (!track) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career Track not found.",
		);
	}

	const openBatchCandidates = await tx
		.select()
		.from(batches)
		.where(
			and(
				eq(batches.careerTrackId, enrollment.careerTrackId),
				eq(batches.status, "open"),
			),
		)
		.orderBy(asc(batches.startDate), asc(batches.createdAt))
		.for("update");

	let selectedBatch: Batch | null = null;
	let selectedBatchEnrolledCount = 0;

	for (const candidate of openBatchCandidates) {
		const enrolledCount = await countBatchEnrollments(tx, candidate.id);
		if (enrolledCount < candidate.capacity) {
			selectedBatch = candidate;
			selectedBatchEnrolledCount = enrolledCount;
			break;
		}
		// Self-heal stale "open" batch that already reached capacity.
		await tx
			.update(batches)
			.set({ status: "full" })
			.where(eq(batches.id, candidate.id));
	}

	let autoCreatedBatch = false;

	if (!selectedBatch) {
		const startDate = getDhakaDateString(now);
		const durationMonths = await resolveDefaultPassDurationMonths(track.id, tx);
		const endDate = getDhakaDateString(
			addCalendarMonthsInDhaka(now, durationMonths),
		);

		const existingTrackBatchCountRows = await tx
			.select({ total: count() })
			.from(batches)
			.where(eq(batches.careerTrackId, track.id));
		const nextSequence = (existingTrackBatchCountRows[0]?.total ?? 0) + 1;

		const autoCode = buildAutoBatchCode(track.slug, startDate);
		const autoName = `${track.name} — Batch ${nextSequence} (${startDate.slice(0, 7)})`;

		const insertedBatches = await tx
			.insert(batches)
			.values({
				careerTrackId: track.id,
				name: autoName.slice(0, 160),
				code: autoCode,
				capacity: DEFAULT_AUTO_BATCH_CAPACITY,
				status: "open",
				startDate,
				endDate,
				createdBy: null,
			})
			.returning();

		const createdBatch = insertedBatches[0];
		if (!createdBatch) {
			throw new AppError(
				500,
				"BATCH_AUTO_CREATE_FAILED",
				"Failed to auto-create a fallback Batch.",
			);
		}

		selectedBatch = createdBatch;
		selectedBatchEnrolledCount = 0;
		autoCreatedBatch = true;

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: input.actorUserId ?? null,
				targetType: "batch",
				targetId: createdBatch.id,
				action: "batch.auto_created",
				metadata: {
					careerTrackId: createdBatch.careerTrackId,
					code: createdBatch.code,
					capacity: createdBatch.capacity,
					startDate,
					endDate,
					triggeredByEnrollmentId: enrollment.id,
				},
			},
			tx,
		);
	}

	const updatedEnrollmentRows = await tx
		.update(enrollments)
		.set({
			batchId: selectedBatch.id,
			batchJoinedAt: now,
			squadId:
				enrollment.batchId && enrollment.batchId !== selectedBatch.id
					? null
					: enrollment.squadId,
		})
		.where(eq(enrollments.id, enrollment.id))
		.returning();

	const updatedEnrollment = updatedEnrollmentRows[0];
	if (!updatedEnrollment) {
		throw new AppError(
			500,
			"BATCH_PLACEMENT_FAILED",
			"Failed to assign learner to Batch.",
		);
	}

	const newEnrolledCount = selectedBatchEnrolledCount + 1;
	let finalBatch = selectedBatch;
	if (
		newEnrolledCount >= selectedBatch.capacity &&
		selectedBatch.status === "open"
	) {
		const updatedBatchRows = await tx
			.update(batches)
			.set({ status: "full" })
			.where(eq(batches.id, selectedBatch.id))
			.returning();
		if (updatedBatchRows[0]) {
			finalBatch = updatedBatchRows[0];
		}
	}

	await recordAuditLog(
		{
			category: "admin_action",
			actorUserId: input.actorUserId ?? null,
			targetType: "enrollment",
			targetId: updatedEnrollment.id,
			action: "batch.learner_placed",
			metadata: {
				batchId: finalBatch.id,
				batchCode: finalBatch.code,
				careerTrackId: updatedEnrollment.careerTrackId,
				autoCreatedBatch,
				batchMarkedFull: finalBatch.status === "full",
			},
		},
		tx,
	);

	return {
		batch: finalBatch,
		enrollment: updatedEnrollment,
		autoCreatedBatch,
		alreadyPlaced: false,
	};
}

/**
 * Places a paid-pass enrollment into an eligible open Batch for its Career Track.
 * Automatically creates a new open Batch if no compatible open Batch has capacity.
 * Accepts an optional Drizzle transaction so Stage 7 Payments can run it atomically.
 */
export async function placeEnrollmentInOpenBatch(
	input: PlaceEnrollmentInBatchInput,
	tx?: DbOrTx,
): Promise<BatchPlacementResult> {
	if (tx) {
		return runAutoPlacementInTx(tx, input);
	}
	const db = getDb();
	return db.transaction((transaction) =>
		runAutoPlacementInTx(transaction, input),
	);
}

export async function assignEnrollmentToBatch(
	actorUserId: string,
	enrollmentId: string,
	targetBatchId: string,
): Promise<AssignEnrollmentToBatchResult> {
	const db = getDb();

	return db.transaction(async (tx) => {
		const enrollmentRows = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, enrollmentId))
			.for("update")
			.limit(1);

		const enrollment = enrollmentRows[0];
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		assertEnrollmentHasActivePaidPass(enrollment);

		const targetBatchRows = await tx
			.select()
			.from(batches)
			.where(eq(batches.id, targetBatchId))
			.for("update")
			.limit(1);

		const targetBatch = targetBatchRows[0];
		if (!targetBatch) {
			throw new AppError(404, "BATCH_NOT_FOUND", "Target Batch not found.");
		}

		if (targetBatch.careerTrackId !== enrollment.careerTrackId) {
			throw new AppError(
				422,
				"BATCH_TRACK_MISMATCH",
				"Target Batch does not match the enrollment's Career Track.",
			);
		}

		if (enrollment.batchId === targetBatch.id) {
			return {
				batch: targetBatch,
				previousBatchId: enrollment.batchId,
				enrollment,
			};
		}

		if (targetBatch.status !== "open" && targetBatch.status !== "active") {
			throw new AppError(
				409,
				"BATCH_NOT_ACCEPTING_LEARNERS",
				`Target Batch with status "${targetBatch.status}" is not accepting new learners.`,
			);
		}

		const targetEnrolledCount = await countBatchEnrollments(tx, targetBatch.id);
		if (targetEnrolledCount >= targetBatch.capacity) {
			throw new AppError(
				409,
				"BATCH_AT_CAPACITY",
				"Target Batch has already reached its maximum capacity.",
			);
		}

		const previousBatchId = enrollment.batchId;
		let previousBatch: Batch | undefined;
		if (previousBatchId) {
			const prevRows = await tx
				.select()
				.from(batches)
				.where(eq(batches.id, previousBatchId))
				.for("update")
				.limit(1);
			previousBatch = prevRows[0];
		}

		const updatedEnrollmentRows = await tx
			.update(enrollments)
			.set({
				batchId: targetBatch.id,
				batchJoinedAt: new Date(),
				// Squads belong to a specific Batch, so moving Batches clears squad membership.
				squadId: null,
			})
			.where(eq(enrollments.id, enrollment.id))
			.returning();

		const updatedEnrollment = updatedEnrollmentRows[0];
		if (!updatedEnrollment) {
			throw new AppError(
				500,
				"BATCH_PLACEMENT_FAILED",
				"Failed to assign learner to Batch.",
			);
		}

		let finalTargetBatch = targetBatch;
		if (
			targetEnrolledCount + 1 >= targetBatch.capacity &&
			targetBatch.status === "open"
		) {
			const updatedTargetRows = await tx
				.update(batches)
				.set({ status: "full" })
				.where(eq(batches.id, targetBatch.id))
				.returning();
			if (updatedTargetRows[0]) {
				finalTargetBatch = updatedTargetRows[0];
			}
		}

		if (previousBatch && previousBatch.status === "full") {
			const prevRemainingCount = await countBatchEnrollments(
				tx,
				previousBatch.id,
			);
			if (prevRemainingCount < previousBatch.capacity) {
				await tx
					.update(batches)
					.set({ status: "open" })
					.where(eq(batches.id, previousBatch.id));
			}
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId,
				targetType: "enrollment",
				targetId: updatedEnrollment.id,
				action: "enrollment.batch_assigned",
				metadata: {
					previousBatchId,
					targetBatchId: finalTargetBatch.id,
					targetBatchCode: finalTargetBatch.code,
				},
			},
			tx,
		);

		return {
			batch: finalTargetBatch,
			previousBatchId,
			enrollment: updatedEnrollment,
		};
	});
}

async function buildLearnerBatchViewForEnrollmentRow(
	enrollment: Enrollment,
): Promise<LearnerBatchView | null> {
	if (!enrollment.batchId) {
		return null;
	}

	const db = getDb();
	const [batchRows, trackRows, enrolledCount] = await Promise.all([
		db
			.select()
			.from(batches)
			.where(eq(batches.id, enrollment.batchId))
			.limit(1),
		db
			.select({
				id: careerTracks.id,
				slug: careerTracks.slug,
				name: careerTracks.name,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, enrollment.careerTrackId))
			.limit(1),
		countBatchEnrollments(db, enrollment.batchId),
	]);

	const batch = batchRows[0];
	if (!batch) {
		return null;
	}

	const track = trackRows[0];
	const cycleDurationDays = batch.endDate
		? Math.max(1, diffCalendarDaysInDhaka(batch.startDate, batch.endDate))
		: 90;

	return {
		id: batch.id,
		code: batch.code,
		name: batch.name,
		careerTrackId: batch.careerTrackId,
		careerTrackSlug: track?.slug ?? "",
		careerTrackName: track?.name ?? "",
		status: batch.status,
		capacity: batch.capacity,
		enrolledCount,
		remainingCapacity: Math.max(0, batch.capacity - enrolledCount),
		startDate: batch.startDate,
		endDate: batch.endDate,
		joinedAt:
			enrollment.batchJoinedAt ??
			enrollment.passStartedAt ??
			enrollment.updatedAt,
		cycleDurationDays,
		squadRoomAvailable: SQUAD_ROOM_AVAILABLE,
	};
}

/**
 * Privacy-preserving learner Batch view for a specific enrollment.
 * Never exposes peer lists, names, emails, scores, or rankings.
 */
export async function getLearnerBatchForEnrollment(
	enrollment: Enrollment,
): Promise<LearnerBatchView | null> {
	return buildLearnerBatchViewForEnrollmentRow(enrollment);
}

/**
 * Privacy-preserving learner Batch view resolving the signed-in learner's active enrollment.
 */
export async function getLearnerActiveBatch(
	userId: string,
): Promise<LearnerBatchView | null> {
	const db = getDb();
	const activeRows = await db
		.select()
		.from(enrollments)
		.where(
			and(eq(enrollments.userId, userId), eq(enrollments.status, "active")),
		)
		.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
		.limit(1);

	let selected = activeRows[0] ?? null;
	if (!selected) {
		const fallbackRows = await db
			.select()
			.from(enrollments)
			.where(eq(enrollments.userId, userId))
			.orderBy(desc(enrollments.updatedAt), desc(enrollments.createdAt))
			.limit(1);
		selected = fallbackRows[0] ?? null;
	}

	if (!selected) {
		return null;
	}

	return buildLearnerBatchViewForEnrollmentRow(selected);
}

export const batchService = {
	listBatches,
	getBatchById,
	createBatch,
	updateBatch,
	placeEnrollmentInOpenBatch,
	assignEnrollmentToBatch,
	getLearnerBatchForEnrollment,
	getLearnerActiveBatch,
};
