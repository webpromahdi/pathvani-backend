import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	lte,
	ne,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { careerTracks } from "../../db/schema/career-track.js";
import {
	type MentorAvailabilitySlot,
	mentorAvailabilitySlots,
	mentorProfiles,
	mockInterviews,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	endOfDhakaDateUtc,
	enumerateDhakaDateKeys,
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import type {
	BulkCreateAvailabilitySlotsBody,
	CapacityQuery,
	CreateSingleAvailabilitySlotBody,
	DailyScheduleQuery,
	ListAvailabilitySlotsQuery,
	SlotGenerationSpec,
	UpdateAvailabilitySlotBody,
	WeeklyAvailabilityCalendarQuery,
} from "./mentor.validation.js";

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const SLOT_DURATION_MINUTES = 10;

export interface SlotCandidate {
	dateDhaka: string;
	dayOfWeek: number;
	slotStartAt: Date;
	slotEndAt: Date;
	weekStartDate: string;
}

export interface ValidatedSlotCandidate extends SlotCandidate {
	isValid: boolean;
	conflictReason:
		| "past_time"
		| "overlaps_existing_slot"
		| "overlaps_generated_slot"
		| "exceeds_weekly_capacity"
		| null;
}

function parseHhmmToMinutes(hhmm: string): number {
	const [hStr, mStr] = hhmm.split(":");
	return Number(hStr) * 60 + Number(mStr);
}

/**
 * Generates deterministic 10-minute slot candidates across Monday–Sunday in Asia/Dhaka.
 */
export function generateSlotCandidatesInDhaka(
	spec: Pick<
		SlotGenerationSpec,
		| "weekStartDate"
		| "daysOfWeek"
		| "startTimeDhaka"
		| "endTimeDhaka"
		| "slotDurationMinutes"
		| "intervalMinutes"
	>,
): SlotCandidate[] {
	const mondayKey = getMondayOfDhakaWeek(spec.weekStartDate);
	const uniqueDays = Array.from(new Set(spec.daysOfWeek)).sort((a, b) => a - b);
	const startMins = parseHhmmToMinutes(spec.startTimeDhaka);
	const endMins = parseHhmmToMinutes(spec.endTimeDhaka);
	const duration = spec.slotDurationMinutes || SLOT_DURATION_MINUTES;
	const step = Math.max(duration, spec.intervalMinutes);

	const candidates: SlotCandidate[] = [];
	for (const dow of uniqueDays) {
		const dateKey = addDaysToDateKey(mondayKey, dow - 1);
		const dayMidnightUtcMs = startOfDhakaDateUtc(dateKey).getTime();
		for (let cursor = startMins; cursor + duration <= endMins; cursor += step) {
			const slotStartAt = new Date(dayMidnightUtcMs + cursor * 60 * 1000);
			const slotEndAt = new Date(
				dayMidnightUtcMs + (cursor + duration) * 60 * 1000,
			);
			candidates.push({
				dateDhaka: dateKey,
				dayOfWeek: dow,
				slotStartAt,
				slotEndAt,
				weekStartDate: mondayKey,
			});
		}
	}

	return candidates;
}

function intervalsOverlap(
	aStart: Date,
	aEnd: Date,
	bStart: Date,
	bEnd: Date,
): boolean {
	return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

/**
 * Pure conflict & weekly capacity validator used by both preview and creation flows.
 */
export function validateSlotCandidates(input: {
	candidates: readonly SlotCandidate[];
	existingActiveSlots: ReadonlyArray<{
		slotStartAt: Date;
		slotEndAt: Date;
		weekStartDate: string;
	}>;
	weeklyCapacity: number;
	now?: Date;
}): {
	validated: ValidatedSlotCandidate[];
	validCount: number;
	conflictCount: number;
	existingActiveInWeekCount: number;
	remainingCapacityBefore: number;
} {
	const now = input.now ?? new Date();
	const countsByWeek = new Map<string, number>();
	for (const s of input.existingActiveSlots) {
		countsByWeek.set(
			s.weekStartDate,
			(countsByWeek.get(s.weekStartDate) ?? 0) + 1,
		);
	}

	const firstWeek = input.candidates[0]?.weekStartDate;
	const existingActiveInWeekCount = firstWeek
		? (countsByWeek.get(firstWeek) ?? 0)
		: 0;
	const remainingCapacityBefore = Math.max(
		0,
		input.weeklyCapacity - existingActiveInWeekCount,
	);

	const accepted: SlotCandidate[] = [];
	const validated: ValidatedSlotCandidate[] = [];

	for (const c of input.candidates) {
		if (c.slotStartAt.getTime() <= now.getTime()) {
			validated.push({ ...c, isValid: false, conflictReason: "past_time" });
			continue;
		}
		if (
			input.existingActiveSlots.some((s) =>
				intervalsOverlap(
					c.slotStartAt,
					c.slotEndAt,
					s.slotStartAt,
					s.slotEndAt,
				),
			)
		) {
			validated.push({
				...c,
				isValid: false,
				conflictReason: "overlaps_existing_slot",
			});
			continue;
		}
		if (
			accepted.some((a) =>
				intervalsOverlap(
					c.slotStartAt,
					c.slotEndAt,
					a.slotStartAt,
					a.slotEndAt,
				),
			)
		) {
			validated.push({
				...c,
				isValid: false,
				conflictReason: "overlaps_generated_slot",
			});
			continue;
		}
		const currentWeekCount = countsByWeek.get(c.weekStartDate) ?? 0;
		if (currentWeekCount >= input.weeklyCapacity) {
			validated.push({
				...c,
				isValid: false,
				conflictReason: "exceeds_weekly_capacity",
			});
			continue;
		}
		countsByWeek.set(c.weekStartDate, currentWeekCount + 1);
		accepted.push(c);
		validated.push({ ...c, isValid: true, conflictReason: null });
	}

	return {
		validated,
		validCount: accepted.length,
		conflictCount: validated.length - accepted.length,
		existingActiveInWeekCount,
		remainingCapacityBefore,
	};
}

async function requireActiveMentorProfile(
	mentorUserId: string,
	careerTrackId?: string,
) {
	const db = getDb();
	const [profile] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, mentorUserId))
		.limit(1);

	if (!profile?.isActive) {
		throw new AppError(
			403,
			"MENTOR_NOT_ACTIVE",
			"Your mentor profile must be active to manage availability slots.",
		);
	}
	if (careerTrackId && !profile.approvedTrackIds.includes(careerTrackId)) {
		throw new AppError(
			403,
			"TRACK_NOT_APPROVED_FOR_MENTOR",
			"You are not approved to host interviews for this Career Track.",
		);
	}
	return profile;
}

function formatDhakaTime(date: Date): string {
	const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
	const hh = String(shifted.getUTCHours()).padStart(2, "0");
	const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
	return `${hh}:${mm}`;
}

export async function getWeeklyAvailabilityCalendar(
	mentorUserId: string,
	query: WeeklyAvailabilityCalendarQuery,
	now: Date = new Date(),
) {
	const db = getDb();
	const weekStartDate = getMondayOfDhakaWeek(
		query.weekStartDate ?? getDhakaDateString(now),
	);
	const weekEndDate = addDaysToDateKey(weekStartDate, 6);
	const dayKeys = enumerateDhakaDateKeys(weekStartDate, weekEndDate);

	const conditions: SQL[] = [
		eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
		eq(mentorAvailabilitySlots.weekStartDate, weekStartDate),
	];
	if (query.careerTrackId) {
		conditions.push(
			eq(mentorAvailabilitySlots.careerTrackId, query.careerTrackId),
		);
	}

	const [profileRows, slotRows] = await Promise.all([
		db
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentorUserId))
			.limit(1),
		db
			.select({
				slot: mentorAvailabilitySlots,
				trackName: careerTracks.name,
				interviewStatus: mockInterviews.status,
				candidateUserId: mockInterviews.candidateUserId,
				candidateName: users.fullName,
			})
			.from(mentorAvailabilitySlots)
			.innerJoin(
				careerTracks,
				eq(mentorAvailabilitySlots.careerTrackId, careerTracks.id),
			)
			.leftJoin(
				mockInterviews,
				eq(mentorAvailabilitySlots.bookedInterviewId, mockInterviews.id),
			)
			.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
			.where(and(...conditions))
			.orderBy(asc(mentorAvailabilitySlots.slotStartAt)),
	]);

	const profile = profileRows[0] ?? null;
	const weeklyCapacity = profile?.weeklyCapacity ?? 5;

	const slotsByDay = new Map<string, typeof slotRows>();
	for (const key of dayKeys) {
		slotsByDay.set(key, []);
	}
	for (const row of slotRows) {
		const dateKey = getDhakaDateString(row.slot.slotStartAt);
		const list = slotsByDay.get(dateKey);
		if (list) list.push(row);
	}

	const openCount = slotRows.filter((r) => r.slot.status === "open").length;
	const bookedCount = slotRows.filter((r) => r.slot.status === "booked").length;
	const cancelledCount = slotRows.filter(
		(r) => r.slot.status === "cancelled",
	).length;
	const activeCount = openCount + bookedCount;

	return {
		timezone: "Asia/Dhaka" as const,
		weekStartDate,
		weekEndDate,
		capacity: {
			weeklyCapacity,
			activeSlotsCount: activeCount,
			openSlotsCount: openCount,
			bookedSlotsCount: bookedCount,
			cancelledSlotsCount: cancelledCount,
			remainingCapacity: Math.max(0, weeklyCapacity - activeCount),
		},
		days: dayKeys.map((dateDhaka, idx) => {
			const daySlots = slotsByDay.get(dateDhaka) ?? [];
			return {
				dateDhaka,
				dayOfWeek: idx + 1,
				openCount: daySlots.filter((r) => r.slot.status === "open").length,
				bookedCount: daySlots.filter((r) => r.slot.status === "booked").length,
				slots: daySlots.map((r) => ({
					id: r.slot.id,
					careerTrackId: r.slot.careerTrackId,
					careerTrackName: r.trackName,
					slotStartAt: r.slot.slotStartAt.toISOString(),
					slotEndAt: r.slot.slotEndAt.toISOString(),
					startTimeDhaka: formatDhakaTime(r.slot.slotStartAt),
					endTimeDhaka: formatDhakaTime(r.slot.slotEndAt),
					status: r.slot.status,
					bookedInterviewId: r.slot.bookedInterviewId,
					interviewStatus: r.interviewStatus,
					candidate: r.candidateUserId
						? {
								userId: r.candidateUserId,
								fullName: r.candidateName ?? "Candidate",
							}
						: null,
				})),
			};
		}),
	};
}

export async function getDailySchedule(
	mentorUserId: string,
	query: DailyScheduleQuery,
	now: Date = new Date(),
) {
	const db = getDb();
	const dateDhaka = query.date ?? getDhakaDateString(now);
	const startUtc = startOfDhakaDateUtc(dateDhaka);
	const endUtc = endOfDhakaDateUtc(dateDhaka);

	const [slotRows, interviewRows] = await Promise.all([
		db
			.select({
				slot: mentorAvailabilitySlots,
				trackName: careerTracks.name,
			})
			.from(mentorAvailabilitySlots)
			.innerJoin(
				careerTracks,
				eq(mentorAvailabilitySlots.careerTrackId, careerTracks.id),
			)
			.where(
				and(
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
					gte(mentorAvailabilitySlots.slotStartAt, startUtc),
					lte(mentorAvailabilitySlots.slotStartAt, endUtc),
				),
			)
			.orderBy(asc(mentorAvailabilitySlots.slotStartAt)),
		db
			.select({
				interview: mockInterviews,
				trackName: careerTracks.name,
				candidateName: users.fullName,
			})
			.from(mockInterviews)
			.innerJoin(
				careerTracks,
				eq(mockInterviews.careerTrackId, careerTracks.id),
			)
			.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
			.where(
				and(
					eq(mockInterviews.interviewType, "professional"),
					eq(mockInterviews.interviewerUserId, mentorUserId),
					gte(mockInterviews.scheduledStartAt, startUtc),
					lte(mockInterviews.scheduledStartAt, endUtc),
				),
			)
			.orderBy(asc(mockInterviews.scheduledStartAt)),
	]);

	return {
		timezone: "Asia/Dhaka" as const,
		dateDhaka,
		slots: slotRows.map((r) => ({
			id: r.slot.id,
			careerTrackId: r.slot.careerTrackId,
			careerTrackName: r.trackName,
			slotStartAt: r.slot.slotStartAt.toISOString(),
			slotEndAt: r.slot.slotEndAt.toISOString(),
			startTimeDhaka: formatDhakaTime(r.slot.slotStartAt),
			endTimeDhaka: formatDhakaTime(r.slot.slotEndAt),
			status: r.slot.status,
			bookedInterviewId: r.slot.bookedInterviewId,
		})),
		interviews: interviewRows.map((r) => ({
			interviewId: r.interview.id,
			careerTrackId: r.interview.careerTrackId,
			careerTrackName: r.trackName,
			status: r.interview.status,
			scheduledStartAt: r.interview.scheduledStartAt.toISOString(),
			scheduledEndAt: r.interview.scheduledEndAt.toISOString(),
			startTimeDhaka: formatDhakaTime(r.interview.scheduledStartAt),
			endTimeDhaka: formatDhakaTime(r.interview.scheduledEndAt),
			candidate: r.interview.candidateUserId
				? {
						userId: r.interview.candidateUserId,
						fullName: r.candidateName ?? "Candidate",
					}
				: null,
		})),
	};
}

export async function listAvailabilitySlots(
	mentorUserId: string,
	query: ListAvailabilitySlotsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
	];
	if (query.status) {
		conditions.push(eq(mentorAvailabilitySlots.status, query.status));
	}
	if (query.careerTrackId) {
		conditions.push(
			eq(mentorAvailabilitySlots.careerTrackId, query.careerTrackId),
		);
	}
	if (query.weekStartDate) {
		conditions.push(
			eq(
				mentorAvailabilitySlots.weekStartDate,
				getMondayOfDhakaWeek(query.weekStartDate),
			),
		);
	}
	if (query.dateFrom) {
		conditions.push(
			gte(
				mentorAvailabilitySlots.slotStartAt,
				startOfDhakaDateUtc(query.dateFrom),
			),
		);
	}
	if (query.dateTo) {
		conditions.push(
			lte(mentorAvailabilitySlots.slotStartAt, endOfDhakaDateUtc(query.dateTo)),
		);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(mentorAvailabilitySlots)
			.where(whereClause),
		db
			.select({
				slot: mentorAvailabilitySlots,
				trackName: careerTracks.name,
			})
			.from(mentorAvailabilitySlots)
			.innerJoin(
				careerTracks,
				eq(mentorAvailabilitySlots.careerTrackId, careerTracks.id),
			)
			.where(whereClause)
			.orderBy(asc(mentorAvailabilitySlots.slotStartAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r.slot,
			careerTrackName: r.trackName,
			dateDhaka: getDhakaDateString(r.slot.slotStartAt),
			startTimeDhaka: formatDhakaTime(r.slot.slotStartAt),
			endTimeDhaka: formatDhakaTime(r.slot.slotEndAt),
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function getAvailabilitySlotDetail(
	mentorUserId: string,
	slotId: string,
) {
	const db = getDb();
	const [row] = await db
		.select({
			slot: mentorAvailabilitySlots,
			trackName: careerTracks.name,
			interview: mockInterviews,
			candidateName: users.fullName,
		})
		.from(mentorAvailabilitySlots)
		.innerJoin(
			careerTracks,
			eq(mentorAvailabilitySlots.careerTrackId, careerTracks.id),
		)
		.leftJoin(
			mockInterviews,
			eq(mentorAvailabilitySlots.bookedInterviewId, mockInterviews.id),
		)
		.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
		.where(
			and(
				eq(mentorAvailabilitySlots.id, slotId),
				eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
			),
		)
		.limit(1);

	if (!row) {
		throw new AppError(404, "SLOT_NOT_FOUND", "Availability slot not found.");
	}

	return {
		slot: {
			...row.slot,
			careerTrackName: row.trackName,
			dateDhaka: getDhakaDateString(row.slot.slotStartAt),
			startTimeDhaka: formatDhakaTime(row.slot.slotStartAt),
			endTimeDhaka: formatDhakaTime(row.slot.slotEndAt),
		},
		bookedInterview: row.interview
			? {
					interviewId: row.interview.id,
					status: row.interview.status,
					scheduledStartAt: row.interview.scheduledStartAt.toISOString(),
					scheduledEndAt: row.interview.scheduledEndAt.toISOString(),
					candidate: row.interview.candidateUserId
						? {
								userId: row.interview.candidateUserId,
								fullName: row.candidateName ?? "Candidate",
							}
						: null,
				}
			: null,
	};
}

export async function previewBulkAvailabilitySlots(
	mentorUserId: string,
	input: SlotGenerationSpec,
	now: Date = new Date(),
) {
	const profile = await requireActiveMentorProfile(
		mentorUserId,
		input.careerTrackId,
	);
	const db = getDb();
	const candidates = generateSlotCandidatesInDhaka(input);
	const weekStartDate = getMondayOfDhakaWeek(input.weekStartDate);

	const existingActiveSlots = await db
		.select({
			slotStartAt: mentorAvailabilitySlots.slotStartAt,
			slotEndAt: mentorAvailabilitySlots.slotEndAt,
			weekStartDate: mentorAvailabilitySlots.weekStartDate,
		})
		.from(mentorAvailabilitySlots)
		.where(
			and(
				eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
				eq(mentorAvailabilitySlots.weekStartDate, weekStartDate),
				inArray(mentorAvailabilitySlots.status, ["open", "booked"]),
			),
		);

	const validation = validateSlotCandidates({
		candidates,
		existingActiveSlots,
		weeklyCapacity: profile.weeklyCapacity,
		now,
	});

	return {
		timezone: "Asia/Dhaka" as const,
		weekStartDate,
		careerTrackId: input.careerTrackId,
		weeklyCapacity: profile.weeklyCapacity,
		existingActiveInWeekCount: validation.existingActiveInWeekCount,
		remainingCapacityBefore: validation.remainingCapacityBefore,
		totalCandidates: candidates.length,
		validCount: validation.validCount,
		conflictCount: validation.conflictCount,
		candidates: validation.validated.map((c) => ({
			dateDhaka: c.dateDhaka,
			dayOfWeek: c.dayOfWeek,
			slotStartAt: c.slotStartAt.toISOString(),
			slotEndAt: c.slotEndAt.toISOString(),
			startTimeDhaka: formatDhakaTime(c.slotStartAt),
			endTimeDhaka: formatDhakaTime(c.slotEndAt),
			isValid: c.isValid,
			conflictReason: c.conflictReason,
		})),
	};
}

export async function createSingleAvailabilitySlot(
	mentorUserId: string,
	input: CreateSingleAvailabilitySlotBody,
	now: Date = new Date(),
): Promise<MentorAvailabilitySlot> {
	const profile = await requireActiveMentorProfile(
		mentorUserId,
		input.careerTrackId,
	);
	const db = getDb();
	const start = new Date(input.slotStartAt);
	const end = new Date(start.getTime() + SLOT_DURATION_MINUTES * 60 * 1000);
	const weekStartDate = getMondayOfDhakaWeek(getDhakaDateString(start));

	if (start.getTime() <= now.getTime()) {
		throw new AppError(
			422,
			"SLOT_IN_PAST",
			"Availability slots must be scheduled in the future.",
		);
	}

	return db.transaction(async (tx) => {
		await tx.execute(
			sql`SELECT pg_advisory_xact_lock(hashtext(${`mentor_slot:${mentorUserId}:${weekStartDate}`}))`,
		);

		const existingActive = await tx
			.select({
				slotStartAt: mentorAvailabilitySlots.slotStartAt,
				slotEndAt: mentorAvailabilitySlots.slotEndAt,
				weekStartDate: mentorAvailabilitySlots.weekStartDate,
			})
			.from(mentorAvailabilitySlots)
			.where(
				and(
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
					eq(mentorAvailabilitySlots.weekStartDate, weekStartDate),
					inArray(mentorAvailabilitySlots.status, ["open", "booked"]),
				),
			);

		if (existingActive.length >= profile.weeklyCapacity) {
			throw new AppError(
				409,
				"WEEKLY_CAPACITY_EXCEEDED",
				`Adding this slot would exceed your weekly capacity of ${profile.weeklyCapacity} slots.`,
			);
		}
		if (
			existingActive.some((s) =>
				intervalsOverlap(start, end, s.slotStartAt, s.slotEndAt),
			)
		) {
			throw new AppError(
				409,
				"SLOT_OVERLAP",
				"This availability slot overlaps with an existing active slot.",
			);
		}

		try {
			const [created] = await tx
				.insert(mentorAvailabilitySlots)
				.values({
					mentorUserId,
					careerTrackId: input.careerTrackId,
					slotStartAt: start,
					slotEndAt: end,
					weekStartDate,
					status: "open",
				})
				.returning();

			if (!created) {
				throw new AppError(
					500,
					"SLOT_CREATE_FAILED",
					"Failed to create mentor availability slot.",
				);
			}
			return created;
		} catch (err) {
			const pgCode =
				err && typeof err === "object" && "code" in err ? String(err.code) : "";
			if (pgCode === "23P01" || pgCode === "23505") {
				throw new AppError(
					409,
					"SLOT_OVERLAP",
					"This availability slot overlaps with an existing active slot.",
				);
			}
			throw err;
		}
	});
}

export async function bulkCreateAvailabilitySlots(
	mentorUserId: string,
	input: BulkCreateAvailabilitySlotsBody,
	now: Date = new Date(),
) {
	const profile = await requireActiveMentorProfile(
		mentorUserId,
		input.careerTrackId,
	);
	const db = getDb();
	const candidates = generateSlotCandidatesInDhaka(input);
	if (candidates.length === 0) {
		throw new AppError(
			422,
			"NO_SLOTS_GENERATED",
			"No valid 10-minute slots fit within the selected time window.",
		);
	}
	const weekStartDate = getMondayOfDhakaWeek(input.weekStartDate);

	return db.transaction(async (tx) => {
		await tx.execute(
			sql`SELECT pg_advisory_xact_lock(hashtext(${`mentor_slot:${mentorUserId}:${weekStartDate}`}))`,
		);

		const existingActiveSlots = await tx
			.select({
				slotStartAt: mentorAvailabilitySlots.slotStartAt,
				slotEndAt: mentorAvailabilitySlots.slotEndAt,
				weekStartDate: mentorAvailabilitySlots.weekStartDate,
			})
			.from(mentorAvailabilitySlots)
			.where(
				and(
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
					eq(mentorAvailabilitySlots.weekStartDate, weekStartDate),
					inArray(mentorAvailabilitySlots.status, ["open", "booked"]),
				),
			);

		const validation = validateSlotCandidates({
			candidates,
			existingActiveSlots,
			weeklyCapacity: profile.weeklyCapacity,
			now,
		});

		if (!input.skipConflicts && validation.conflictCount > 0) {
			const firstConflict = validation.validated.find((c) => !c.isValid);
			const code =
				firstConflict?.conflictReason === "exceeds_weekly_capacity"
					? "WEEKLY_CAPACITY_EXCEEDED"
					: firstConflict?.conflictReason === "past_time"
						? "SLOT_IN_PAST"
						: "SLOT_OVERLAP";
			throw new AppError(
				409,
				code,
				`${validation.conflictCount} slot(s) conflict with existing availability, past time, or weekly capacity. Preview slots or enable skipConflicts.`,
			);
		}

		const toInsert = validation.validated.filter((c) => c.isValid);
		if (toInsert.length === 0) {
			return {
				createdCount: 0,
				skippedCount: validation.conflictCount,
				createdSlots: [] as MentorAvailabilitySlot[],
			};
		}

		try {
			const createdSlots = await tx
				.insert(mentorAvailabilitySlots)
				.values(
					toInsert.map((c) => ({
						mentorUserId,
						careerTrackId: input.careerTrackId,
						slotStartAt: c.slotStartAt,
						slotEndAt: c.slotEndAt,
						weekStartDate: c.weekStartDate,
						status: "open" as const,
					})),
				)
				.returning();

			await recordAuditLog(
				{
					category: "learner_activity",
					actorUserId: mentorUserId,
					targetType: "mentor_availability",
					targetId: profile.id,
					action: "mentor_slots_bulk_created",
					metadata: {
						weekStartDate,
						careerTrackId: input.careerTrackId,
						createdCount: createdSlots.length,
						skippedCount: validation.conflictCount,
					},
				},
				tx,
			);

			return {
				createdCount: createdSlots.length,
				skippedCount: validation.conflictCount,
				createdSlots,
			};
		} catch (err) {
			const pgCode =
				err && typeof err === "object" && "code" in err ? String(err.code) : "";
			if (pgCode === "23P01" || pgCode === "23505") {
				throw new AppError(
					409,
					"SLOT_OVERLAP",
					"One or more slots overlap with existing active availability.",
				);
			}
			throw err;
		}
	});
}

export async function updateAvailabilitySlot(
	mentorUserId: string,
	slotId: string,
	input: UpdateAvailabilitySlotBody,
	now: Date = new Date(),
): Promise<MentorAvailabilitySlot> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [slot] = await tx
			.select()
			.from(mentorAvailabilitySlots)
			.where(
				and(
					eq(mentorAvailabilitySlots.id, slotId),
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
				),
			)
			.for("update");

		if (!slot) {
			throw new AppError(404, "SLOT_NOT_FOUND", "Availability slot not found.");
		}
		if (slot.status === "booked") {
			throw new AppError(
				409,
				"SLOT_BOOKED_CANNOT_MODIFY",
				"Booked slots cannot be modified directly. Cancel the scheduled interview if necessary.",
			);
		}
		if (slot.status !== "open") {
			throw new AppError(
				409,
				"SLOT_NOT_EDITABLE",
				"Only open availability slots can be updated.",
			);
		}

		const nextTrackId = input.careerTrackId ?? slot.careerTrackId;
		await requireActiveMentorProfile(mentorUserId, nextTrackId);

		const nextStart = input.slotStartAt
			? new Date(input.slotStartAt)
			: slot.slotStartAt;
		const nextEnd = new Date(
			nextStart.getTime() + SLOT_DURATION_MINUTES * 60 * 1000,
		);
		if (nextStart.getTime() <= now.getTime()) {
			throw new AppError(
				422,
				"SLOT_IN_PAST",
				"Updated slot time must be in the future.",
			);
		}
		const nextWeekStart = getMondayOfDhakaWeek(getDhakaDateString(nextStart));

		const overlapping = await tx
			.select({ id: mentorAvailabilitySlots.id })
			.from(mentorAvailabilitySlots)
			.where(
				and(
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
					ne(mentorAvailabilitySlots.id, slot.id),
					inArray(mentorAvailabilitySlots.status, ["open", "booked"]),
					sql`${mentorAvailabilitySlots.slotStartAt} < ${nextEnd} AND ${nextStart} < ${mentorAvailabilitySlots.slotEndAt}`,
				),
			)
			.limit(1);

		if (overlapping.length > 0) {
			throw new AppError(
				409,
				"SLOT_OVERLAP",
				"Updated slot overlaps with another active availability slot.",
			);
		}

		try {
			const [updated] = await tx
				.update(mentorAvailabilitySlots)
				.set({
					careerTrackId: nextTrackId,
					slotStartAt: nextStart,
					slotEndAt: nextEnd,
					weekStartDate: nextWeekStart,
				})
				.where(eq(mentorAvailabilitySlots.id, slot.id))
				.returning();

			if (!updated) {
				throw new AppError(
					500,
					"SLOT_UPDATE_FAILED",
					"Failed to update availability slot.",
				);
			}
			return updated;
		} catch (err) {
			const pgCode =
				err && typeof err === "object" && "code" in err ? String(err.code) : "";
			if (pgCode === "23P01" || pgCode === "23505") {
				throw new AppError(
					409,
					"SLOT_OVERLAP",
					"Updated slot overlaps with another active availability slot.",
				);
			}
			throw err;
		}
	});
}

export async function removeAvailabilitySlot(
	mentorUserId: string,
	slotId: string,
): Promise<MentorAvailabilitySlot> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [slot] = await tx
			.select()
			.from(mentorAvailabilitySlots)
			.where(
				and(
					eq(mentorAvailabilitySlots.id, slotId),
					eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
				),
			)
			.for("update");

		if (!slot) {
			throw new AppError(404, "SLOT_NOT_FOUND", "Availability slot not found.");
		}
		if (slot.status === "booked") {
			throw new AppError(
				409,
				"SLOT_BOOKED_CANNOT_REMOVE",
				"Booked slots cannot be deleted directly. Use the interview cancellation workflow instead.",
			);
		}
		if (slot.status !== "open") {
			throw new AppError(
				409,
				"SLOT_NOT_CANCELLABLE",
				"Slot is already cancelled.",
			);
		}

		const [cancelled] = await tx
			.update(mentorAvailabilitySlots)
			.set({ status: "cancelled" })
			.where(eq(mentorAvailabilitySlots.id, slot.id))
			.returning();

		return cancelled ?? slot;
	});
}

export async function getMentorCapacityAndTracks(
	mentorUserId: string,
	query: CapacityQuery,
	now: Date = new Date(),
) {
	const db = getDb();
	const weekStartDate = getMondayOfDhakaWeek(
		query.weekStartDate ?? getDhakaDateString(now),
	);
	const weekEndDate = addDaysToDateKey(weekStartDate, 6);

	const [profile] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, mentorUserId))
		.limit(1);

	const approvedTrackIds = profile?.approvedTrackIds ?? [];
	const weeklyCapacity = profile?.weeklyCapacity ?? 5;

	const [approvedTracks, slotCounts, completedThisWeekRows] = await Promise.all(
		[
			approvedTrackIds.length > 0
				? db
						.select({
							id: careerTracks.id,
							slug: careerTracks.slug,
							name: careerTracks.name,
							category: careerTracks.category,
							isActive: careerTracks.isActive,
						})
						.from(careerTracks)
						.where(inArray(careerTracks.id, approvedTrackIds))
				: Promise.resolve([]),
			db
				.select({
					status: mentorAvailabilitySlots.status,
					total: count(),
				})
				.from(mentorAvailabilitySlots)
				.where(
					and(
						eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
						eq(mentorAvailabilitySlots.weekStartDate, weekStartDate),
					),
				)
				.groupBy(mentorAvailabilitySlots.status),
			db
				.select({ total: count() })
				.from(mockInterviews)
				.where(
					and(
						eq(mockInterviews.interviewType, "professional"),
						eq(mockInterviews.interviewerUserId, mentorUserId),
						eq(mockInterviews.weekStartDate, weekStartDate),
						eq(mockInterviews.status, "completed"),
					),
				),
		],
	);

	const openSlots = Number(
		slotCounts.find((s) => s.status === "open")?.total ?? 0,
	);
	const bookedSlots = Number(
		slotCounts.find((s) => s.status === "booked")?.total ?? 0,
	);
	const activeSlots = openSlots + bookedSlots;
	const completedInterviews = Number(completedThisWeekRows[0]?.total ?? 0);

	return {
		weekStartDate,
		weekEndDate,
		timezone: "Asia/Dhaka" as const,
		slotDurationMinutes: SLOT_DURATION_MINUTES,
		weeklyCapacity,
		openSlotsCount: openSlots,
		bookedSlotsCount: bookedSlots,
		activeSlotsCount: activeSlots,
		completedInterviewsCount: completedInterviews,
		remainingCapacity: Math.max(0, weeklyCapacity - activeSlots),
		utilizationPercent:
			weeklyCapacity > 0
				? Math.round((bookedSlots / weeklyCapacity) * 10000) / 100
				: 0,
		approvedCareerTracks: approvedTracks,
	};
}

export const mentorAvailabilityService = {
	generateSlotCandidatesInDhaka,
	validateSlotCandidates,
	getWeeklyAvailabilityCalendar,
	getDailySchedule,
	listAvailabilitySlots,
	getAvailabilitySlotDetail,
	previewBulkAvailabilitySlots,
	createSingleAvailabilitySlot,
	bulkCreateAvailabilitySlots,
	updateAvailabilitySlot,
	removeAvailabilitySlot,
	getMentorCapacityAndTracks,
};
