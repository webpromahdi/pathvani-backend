import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type MentorAvailabilitySlot,
	type MentorProfile,
	mentorAvailabilitySlots,
	mentorProfiles,
	mockInterviews,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import {
	addCalendarMonthsInDhaka,
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../../utils/dhaka-date.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";

export function isMentorCalibrationActive(
	profile: Pick<
		MentorProfile,
		"isActive" | "isCalibrated" | "calibrationExpiresAt"
	>,
	now: Date = new Date(),
): boolean {
	if (!profile.isActive || !profile.isCalibrated) {
		return false;
	}
	if (
		profile.calibrationExpiresAt &&
		profile.calibrationExpiresAt.getTime() <= now.getTime()
	) {
		return false;
	}
	return true;
}

export async function upsertMentorProfileAdmin(input: {
	userId: string;
	approvedTrackIds: string[];
	headline?: string;
	credentials?: string;
	title?: string;
	company?: string;
	avatarUrl?: string;
	bio?: string;
	focusCriteria?: string[];
	weeklyCapacity: number;
	isActive: boolean;
}): Promise<MentorProfile> {
	const db = getDb();
	const [existing] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, input.userId))
		.limit(1);

	if (existing) {
		const [updated] = await db
			.update(mentorProfiles)
			.set({
				approvedTrackIds: input.approvedTrackIds,
				headline: input.headline ?? existing.headline,
				credentials: input.credentials ?? existing.credentials,
				title: input.title ?? existing.title,
				company: input.company ?? existing.company,
				avatarUrl: input.avatarUrl ?? existing.avatarUrl,
				bio: input.bio ?? existing.bio,
				focusCriteria: input.focusCriteria ?? existing.focusCriteria,
				weeklyCapacity: input.weeklyCapacity,
				isActive: input.isActive,
			})
			.where(eq(mentorProfiles.id, existing.id))
			.returning();
		if (updated) return updated;
	}

	const [created] = await db
		.insert(mentorProfiles)
		.values({
			userId: input.userId,
			approvedTrackIds: input.approvedTrackIds,
			headline: input.headline ?? null,
			credentials: input.credentials ?? null,
			title: input.title ?? null,
			company: input.company ?? null,
			avatarUrl: input.avatarUrl ?? null,
			bio: input.bio ?? null,
			focusCriteria: input.focusCriteria ?? [],
			weeklyCapacity: input.weeklyCapacity,
			isActive: input.isActive,
			isCalibrated: false,
		})
		.returning();

	if (!created) {
		throw new AppError(
			500,
			"MENTOR_PROFILE_FAILED",
			"Failed to save mentor profile.",
		);
	}
	return created;
}

export async function recordMentorCalibrationAdmin(input: {
	actorAdminUserId: string;
	mentorUserId: string;
	careerTrackId: string;
	isCalibrated: boolean;
	validityMonths: number;
	criteriaScores: Array<{
		criterionKey: string;
		criterionName: string;
		level: 1 | 2 | 3 | 4;
		weight: number;
		skillNodeId?: string;
	}>;
	assessmentNote: string;
}) {
	const db = getDb();
	const now = new Date();
	const { activePack } = await getActiveTrackWithPack(input.careerTrackId);

	const normalizedCriteria: ScorecardCriteriaJson = input.criteriaScores.map(
		(c) => ({
			criterionKey: c.criterionKey,
			criterionName: c.criterionName,
			level: c.level,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[c.level],
			weight: c.weight,
			...(c.skillNodeId ? { skillNodeId: c.skillNodeId } : {}),
		}),
	);
	const overallNormalized =
		calculateScorecardOverallNormalized(normalizedCriteria);

	const calibrationExpiresAt = input.isCalibrated
		? addCalendarMonthsInDhaka(now, input.validityMonths)
		: null;

	return db.transaction(async (tx) => {
		const [scorecard] = await tx
			.insert(scorecards)
			.values({
				interviewId: null,
				scorecardType: "mentor_calibration",
				evaluatorUserId: input.actorAdminUserId,
				candidateUserId: input.mentorUserId,
				careerTrackId: input.careerTrackId,
				packId: activePack.id,
				criteriaScores: normalizedCriteria,
				overallNormalized: overallNormalized.toFixed(3),
				strength: "Calibration review completed.",
				improvementPoint: "Maintain rubric alignment across sessions.",
				assessmentNote: input.assessmentNote,
				submittedAt: now,
			})
			.returning();

		const [profile] = await tx
			.update(mentorProfiles)
			.set({
				isCalibrated: input.isCalibrated,
				calibratedAt: input.isCalibrated ? now : null,
				calibrationExpiresAt,
			})
			.where(eq(mentorProfiles.userId, input.mentorUserId))
			.returning();

		if (!profile) {
			throw new AppError(
				404,
				"MENTOR_PROFILE_NOT_FOUND",
				"Create the mentor profile before recording calibration.",
			);
		}
		return { profile, scorecard };
	});
}

export async function listMentorSlots(
	mentorUserId: string,
): Promise<MentorAvailabilitySlot[]> {
	const db = getDb();
	return db
		.select()
		.from(mentorAvailabilitySlots)
		.where(eq(mentorAvailabilitySlots.mentorUserId, mentorUserId))
		.orderBy(asc(mentorAvailabilitySlots.slotStartAt));
}

export async function createMentorSlot(input: {
	mentorUserId: string;
	careerTrackId: string;
	slotStartAt: string;
	durationMinutes?: number;
}): Promise<MentorAvailabilitySlot> {
	const db = getDb();
	const [profile] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, input.mentorUserId))
		.limit(1);

	if (!profile?.isActive) {
		throw new AppError(
			403,
			"MENTOR_NOT_ACTIVE",
			"Your mentor profile is not active.",
		);
	}
	if (!profile.approvedTrackIds.includes(input.careerTrackId)) {
		throw new AppError(
			403,
			"TRACK_NOT_APPROVED_FOR_MENTOR",
			"You are not approved to host interviews for this Career Track.",
		);
	}

	const start = new Date(input.slotStartAt);
	const duration = input.durationMinutes ?? 10;
	const end = new Date(start.getTime() + duration * 60 * 1000);
	const weekStartDate = getMondayOfDhakaWeek(getDhakaDateString(start));

	try {
		const [slot] = await db
			.insert(mentorAvailabilitySlots)
			.values({
				mentorUserId: input.mentorUserId,
				careerTrackId: input.careerTrackId,
				slotStartAt: start,
				slotEndAt: end,
				weekStartDate,
				status: "open",
			})
			.returning();

		if (!slot) {
			throw new AppError(
				500,
				"SLOT_CREATE_FAILED",
				"Failed to create mentor availability slot.",
			);
		}
		return slot;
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
}

export async function cancelMentorSlot(
	mentorUserId: string,
	slotId: string,
): Promise<MentorAvailabilitySlot> {
	const db = getDb();
	const [updated] = await db
		.update(mentorAvailabilitySlots)
		.set({ status: "cancelled" })
		.where(
			and(
				eq(mentorAvailabilitySlots.id, slotId),
				eq(mentorAvailabilitySlots.mentorUserId, mentorUserId),
				eq(mentorAvailabilitySlots.status, "open"),
			),
		)
		.returning();

	if (!updated) {
		throw new AppError(
			404,
			"SLOT_NOT_CANCELLABLE",
			"Open slot not found for this mentor.",
		);
	}
	return updated;
}

export async function listMentorAssignedInterviews(mentorUserId: string) {
	const db = getDb();
	return db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.interviewType, "professional"),
				eq(mockInterviews.interviewerUserId, mentorUserId),
				inArray(mockInterviews.status, [
					"scheduled",
					"in_progress",
					"completed",
					"tech_failure_redo",
				]),
			),
		)
		.orderBy(desc(mockInterviews.scheduledStartAt));
}
