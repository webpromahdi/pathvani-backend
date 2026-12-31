import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	type MockInterview,
	type MustHaveFlagsJson,
	mentorAvailabilitySlots,
	mentorProfiles,
	mentorScorecardDrafts,
	mockInterviews,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { emitToSession } from "../../lib/realtime/socket-server.js";
import { getVideoProvider } from "../../lib/video/index.js";
import { hasActivePaidPass } from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../../utils/dhaka-date.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { syncTargetedReviewItems } from "../career-quest/career-quest-review.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	subscriptionPlansPayloadSchema,
	unlockThresholdsPayloadSchema,
} from "../configuration/configuration.validation.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import { appendLedgerEntry } from "../scoring/score-ledger.service.js";
import { recalculateEnrollmentScoring } from "../scoring/scoring.service.js";
import { recordCompletedActivityInternal } from "../sprint/sprint-activity.service.js";
import type {
	LiveKitJoinInfo,
	ProfessionalOverviewResponse,
} from "./interview.types.js";
import { isMentorCalibrationActive } from "./mentor-management.service.js";

export function computeDhakaWeekWindow(now: Date = new Date()): {
	currentWeekStart: string;
	currentWeekEnd: string;
	nextMondayDate: string;
} {
	const currentWeekStart = getMondayOfDhakaWeek(getDhakaDateString(now));
	return {
		currentWeekStart,
		currentWeekEnd: addDaysToDateKey(currentWeekStart, 6),
		nextMondayDate: addDaysToDateKey(currentWeekStart, 7),
	};
}

/**
 * Pure booking eligibility & quota gate evaluated strictly on unrounded floats
 * (Review Focus #5: e.g. `50.96 < 51` MUST reject with `ELIGIBILITY_GATE_NOT_MET`).
 */
export function assertProfessionalBookingAllowed(params: {
	preMentorScoreUnrounded: number;
	unlockThreshold: number;
	allCheckpointsPassed: boolean;
	passActive: boolean;
	hasActiveBookingThisWeek: boolean;
	completedBookingThisWeek: boolean;
	completedInPassCount: number;
	maxProInterviewsTotal: number;
}): void {
	if (
		!params.passActive ||
		!params.allCheckpointsPassed ||
		params.preMentorScoreUnrounded < params.unlockThreshold
	) {
		throw new AppError(
			403,
			"ELIGIBILITY_GATE_NOT_MET",
			`Complete eligibility requirements (${params.unlockThreshold}/60 Pre-Mentor Score, required checkpoints, and active 3-Month Pass) to book a professional mentor.`,
		);
	}
	if (params.hasActiveBookingThisWeek || params.completedBookingThisWeek) {
		throw new AppError(
			409,
			"WEEKLY_MENTOR_LIMIT_REACHED",
			"You may book at most one professional mentor interview per Monday–Sunday Asia/Dhaka week.",
		);
	}
	if (params.completedInPassCount >= params.maxProInterviewsTotal) {
		throw new AppError(
			409,
			"PASS_INTERVIEW_QUOTA_EXHAUSTED",
			"You have used all professional mentor interviews included in this 3-Month Pass.",
		);
	}
}

export function sanitizeScorecardForViewer<
	T extends {
		candidateUserId: string | null;
		privateDeliveryFeedback: string | null;
	},
>(card: T, viewerUserId: string): T {
	if (card.candidateUserId === viewerUserId) {
		return card;
	}
	return { ...card, privateDeliveryFeedback: null };
}

async function loadProfessionalConfigs() {
	let unlockThresholds = DEFAULT_CONFIGURATION_PAYLOADS.unlock_thresholds;
	let passPlan =
		DEFAULT_CONFIGURATION_PAYLOADS.subscription_plans.threeMonthPass;

	try {
		const [utCfg, subCfg] = await Promise.all([
			getActiveConfiguration("unlock_thresholds", null),
			getActiveConfiguration("subscription_plans", null),
		]);
		const utParsed = unlockThresholdsPayloadSchema.safeParse(utCfg.payload);
		if (utParsed.success) unlockThresholds = utParsed.data;
		const subParsed = subscriptionPlansPayloadSchema.safeParse(subCfg.payload);
		if (subParsed.success) passPlan = subParsed.data.threeMonthPass;
	} catch {
		// Use versioned defaults if config rows are absent in isolated dev DB.
	}
	return { unlockThresholds, passPlan };
}

export async function getProfessionalInterviewOverview(
	enrollmentId: string,
): Promise<ProfessionalOverviewResponse> {
	const db = getDb();
	const now = new Date();
	const weekWindow = computeDhakaWeekWindow(now);
	const { unlockThresholds, passPlan } = await loadProfessionalConfigs();

	const [enrollment] = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, enrollmentId))
		.limit(1);
	if (!enrollment) {
		throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
	}

	const preMentorScoreUnrounded = Number(enrollment.preMentorScore ?? 0);
	const passActive = hasActivePaidPass(enrollment, now);

	const myProInterviews = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.candidateEnrollmentId, enrollmentId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.orderBy(desc(mockInterviews.scheduledStartAt));

	const activeBookingThisWeek =
		myProInterviews.find(
			(i) =>
				i.weekStartDate === weekWindow.currentWeekStart &&
				(i.status === "scheduled" || i.status === "in_progress"),
		) ?? null;
	const completedBookingThisWeek =
		myProInterviews.find(
			(i) =>
				i.weekStartDate === weekWindow.currentWeekStart &&
				i.status === "completed",
		) ?? null;
	const completedInPassCount = myProInterviews.filter(
		(i) => i.status === "completed",
	).length;

	const checkpointsPassed = enrollment.mockInterviewUnlocked ? 1 : 0;
	const checkpointsRequired =
		unlockThresholds.mockInterviewRequireAllCheckpoints ? 1 : 0;

	const missingRequirements: string[] = [];
	if (
		preMentorScoreUnrounded < unlockThresholds.mockInterviewMinPreMentorScore
	) {
		missingRequirements.push(
			`Reach at least ${unlockThresholds.mockInterviewMinPreMentorScore}/60 Pre-Mentor Score.`,
		);
	}
	if (!enrollment.mockInterviewUnlocked && checkpointsRequired > 0) {
		missingRequirements.push("Pass all required Chapter Checkpoints.");
	}
	if (!passActive) {
		missingRequirements.push("Active 3-Month Pass required.");
	}

	const unlocked =
		enrollment.mockInterviewUnlocked &&
		passActive &&
		preMentorScoreUnrounded >= unlockThresholds.mockInterviewMinPreMentorScore;
	const permissionLost = !unlocked && completedInPassCount > 0;

	const mentorRows = await db
		.select({
			profile: mentorProfiles,
			fullName: users.fullName,
		})
		.from(mentorProfiles)
		.innerJoin(users, eq(users.id, mentorProfiles.userId))
		.where(
			and(
				eq(mentorProfiles.isActive, true),
				eq(mentorProfiles.isCalibrated, true),
				sql`${enrollment.careerTrackId} = ANY(${mentorProfiles.approvedTrackIds})`,
			),
		);

	const activeMentors = mentorRows.filter((row) =>
		isMentorCalibrationActive(row.profile, now),
	);
	const mentorUserIds = activeMentors.map((m) => m.profile.userId);

	const openSlots =
		mentorUserIds.length > 0
			? await db
					.select()
					.from(mentorAvailabilitySlots)
					.where(
						and(
							inArray(mentorAvailabilitySlots.mentorUserId, mentorUserIds),
							eq(
								mentorAvailabilitySlots.careerTrackId,
								enrollment.careerTrackId,
							),
							eq(mentorAvailabilitySlots.status, "open"),
							eq(
								mentorAvailabilitySlots.weekStartDate,
								weekWindow.currentWeekStart,
							),
						),
					)
					.orderBy(asc(mentorAvailabilitySlots.slotStartAt))
			: [];

	const slotsByMentor = new Map<string, typeof openSlots>();
	for (const slot of openSlots) {
		if (slot.slotStartAt.getTime() <= now.getTime()) continue;
		const bucket = slotsByMentor.get(slot.mentorUserId) ?? [];
		bucket.push(slot);
		slotsByMentor.set(slot.mentorUserId, bucket);
	}

	return {
		eligibility: {
			unlocked,
			preMentorScoreUnrounded,
			unlockThreshold: unlockThresholds.mockInterviewMinPreMentorScore,
			checkpointsPassed,
			checkpointsRequired,
			passActive,
			permissionLost,
			missingRequirements,
		},
		weeklyAllowance: {
			currentWeekStart: weekWindow.currentWeekStart,
			currentWeekEnd: weekWindow.currentWeekEnd,
			nextMondayDate: weekWindow.nextMondayDate,
			activeBookingThisWeek,
			completedBookingThisWeek,
			canBookThisWeek:
				unlocked &&
				!activeBookingThisWeek &&
				!completedBookingThisWeek &&
				completedInPassCount < passPlan.maxProInterviewsTotal,
			completedInPassCount,
			maxProInterviewsTotal: passPlan.maxProInterviewsTotal,
			maxProInterviewsPerWeek: passPlan.maxProInterviewsPerWeek,
			interviewDurationMinutes: passPlan.interviewDurationMinutes,
		},
		availableMentors: activeMentors.map((m) => ({
			userId: m.profile.userId,
			fullName: m.fullName,
			title: m.profile.title,
			company: m.profile.company,
			avatarUrl: m.profile.avatarUrl,
			headline: m.profile.headline,
			bio: m.profile.bio,
			focusCriteria: m.profile.focusCriteria,
			isCalibrated: m.profile.isCalibrated,
			weeklyCapacity: m.profile.weeklyCapacity,
			openSlots: (slotsByMentor.get(m.profile.userId) ?? []).map((s) => ({
				id: s.id,
				mentorUserId: s.mentorUserId,
				careerTrackId: s.careerTrackId,
				slotStartAt: s.slotStartAt.toISOString(),
				slotEndAt: s.slotEndAt.toISOString(),
				weekStartDate: s.weekStartDate,
				status: s.status,
			})),
		})),
	};
}

export async function bookProfessionalInterview(input: {
	enrollmentId: string;
	userId: string;
	slotId: string;
	focusCriteria?: string[];
}): Promise<MockInterview> {
	const db = getDb();
	const now = new Date();
	const { unlockThresholds, passPlan } = await loadProfessionalConfigs();

	return db.transaction(async (tx) => {
		const [enrollment] = await tx
			.select()
			.from(enrollments)
			.where(eq(enrollments.id, input.enrollmentId))
			.for("update");
		if (!enrollment) {
			throw new AppError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found.");
		}

		const [slot] = await tx
			.select()
			.from(mentorAvailabilitySlots)
			.where(eq(mentorAvailabilitySlots.id, input.slotId))
			.for("update");
		if (!slot) {
			throw new AppError(404, "SLOT_NOT_FOUND", "Mentor slot not found.");
		}
		if (slot.status !== "open") {
			throw new AppError(
				409,
				"SLOT_ALREADY_BOOKED",
				"This mentor availability slot is no longer available.",
			);
		}
		if (slot.careerTrackId !== enrollment.careerTrackId) {
			throw new AppError(
				404,
				"SLOT_TRACK_MISMATCH",
				"Selected slot does not belong to your active Career Track.",
			);
		}

		const [mentorProfile] = await tx
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, slot.mentorUserId))
			.limit(1);
		if (!mentorProfile || !isMentorCalibrationActive(mentorProfile, now)) {
			throw new AppError(
				403,
				"MENTOR_NOT_CALIBRATED",
				"Selected mentor does not currently hold an active calibration.",
			);
		}

		const myProInterviews = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.candidateEnrollmentId, enrollment.id),
					eq(mockInterviews.interviewType, "professional"),
				),
			);

		const activeBookingThisWeek = myProInterviews.some(
			(i) =>
				i.weekStartDate === slot.weekStartDate &&
				(i.status === "scheduled" || i.status === "in_progress"),
		);
		const completedBookingThisWeek = myProInterviews.some(
			(i) => i.weekStartDate === slot.weekStartDate && i.status === "completed",
		);
		const completedInPassCount = myProInterviews.filter(
			(i) => i.status === "completed",
		).length;

		assertProfessionalBookingAllowed({
			preMentorScoreUnrounded: Number(enrollment.preMentorScore ?? 0),
			unlockThreshold: unlockThresholds.mockInterviewMinPreMentorScore,
			allCheckpointsPassed: enrollment.mockInterviewUnlocked,
			passActive: hasActivePaidPass(enrollment, now),
			hasActiveBookingThisWeek: activeBookingThisWeek,
			completedBookingThisWeek,
			completedInPassCount,
			maxProInterviewsTotal: passPlan.maxProInterviewsTotal,
		});

		try {
			const [interview] = await tx
				.insert(mockInterviews)
				.values({
					interviewType: "professional",
					careerTrackId: enrollment.careerTrackId,
					batchId: enrollment.batchId,
					candidateUserId: input.userId,
					candidateEnrollmentId: enrollment.id,
					interviewerUserId: slot.mentorUserId,
					status: "scheduled",
					scheduledStartAt: slot.slotStartAt,
					scheduledEndAt: slot.slotEndAt,
					weekStartDate: slot.weekStartDate,
					livekitRoomName: `pv-pro-${crypto.randomUUID()}`,
					focusCriteria: input.focusCriteria ?? mentorProfile.focusCriteria,
				})
				.returning();

			if (!interview) {
				throw new AppError(
					500,
					"BOOKING_FAILED",
					"Failed to create professional interview booking.",
				);
			}

			await tx
				.update(mentorAvailabilitySlots)
				.set({ status: "booked", bookedInterviewId: interview.id })
				.where(eq(mentorAvailabilitySlots.id, slot.id));

			await recordAuditLog(
				{
					category: "learner_activity",
					actorUserId: input.userId,
					targetType: "mock_interview",
					targetId: interview.id,
					action: "professional_interview_booked",
					metadata: {
						slotId: slot.id,
						mentorUserId: slot.mentorUserId,
						weekStartDate: slot.weekStartDate,
					},
				},
				tx,
			);

			return interview;
		} catch (err) {
			const pgCode =
				err && typeof err === "object" && "code" in err ? String(err.code) : "";
			if (pgCode === "23505") {
				throw new AppError(
					409,
					"WEEKLY_MENTOR_LIMIT_REACHED",
					"You already have a professional interview booked or completed in this Asia/Dhaka week.",
				);
			}
			throw err;
		}
	});
}

export async function cancelProfessionalBooking(input: {
	enrollmentId: string;
	interviewId: string;
	userId: string;
}): Promise<MockInterview> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [interview] = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.id, input.interviewId),
					eq(mockInterviews.candidateEnrollmentId, input.enrollmentId),
					eq(mockInterviews.candidateUserId, input.userId),
					eq(mockInterviews.interviewType, "professional"),
				),
			)
			.for("update");

		if (!interview) {
			throw new AppError(
				404,
				"INTERVIEW_NOT_FOUND",
				"Professional interview booking not found.",
			);
		}
		if (interview.status !== "scheduled") {
			throw new AppError(
				409,
				"INTERVIEW_NOT_CANCELLABLE",
				"Only scheduled interviews can be cancelled.",
			);
		}

		const [cancelled] = await tx
			.update(mockInterviews)
			.set({ status: "cancelled" })
			.where(eq(mockInterviews.id, interview.id))
			.returning();

		await tx
			.update(mentorAvailabilitySlots)
			.set({ status: "open", bookedInterviewId: null })
			.where(eq(mentorAvailabilitySlots.bookedInterviewId, interview.id));

		return cancelled ?? interview;
	});
}

export async function joinProfessionalInterview(input: {
	interviewId: string;
	userId: string;
}): Promise<{ interview: MockInterview; livekit: LiveKitJoinInfo }> {
	const db = getDb();
	const now = new Date();

	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, input.interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!interview) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	const isCandidate = interview.candidateUserId === input.userId;
	const isMentor = interview.interviewerUserId === input.userId;
	if (!isCandidate && !isMentor) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"Only the booked candidate and assigned mentor can join this interview.",
		);
	}
	if (interview.status !== "scheduled" && interview.status !== "in_progress") {
		throw new AppError(
			409,
			"INTERVIEW_NOT_JOINABLE",
			`Cannot join a professional interview in status "${interview.status}".`,
		);
	}

	const [updated] = await db
		.update(mockInterviews)
		.set({
			status:
				interview.status === "scheduled" ? "in_progress" : interview.status,
			...(interview.startedAt ? {} : { startedAt: now }),
			...(isCandidate && !interview.candidateJoinedAt
				? { candidateJoinedAt: now }
				: {}),
			...(isMentor && !interview.interviewerJoinedAt
				? { interviewerJoinedAt: now }
				: {}),
		})
		.where(eq(mockInterviews.id, interview.id))
		.returning();

	const [userRow] = await db
		.select({ fullName: users.fullName })
		.from(users)
		.where(eq(users.id, input.userId))
		.limit(1);

	const roomName = interview.livekitRoomName ?? `pv-pro-${interview.id}`;
	const video = getVideoProvider();
	await video.createRoom(roomName, 2);
	const tokenData = await video.issueParticipantToken({
		roomName,
		userId: input.userId,
		displayName: userRow?.fullName ?? (isMentor ? "Mentor" : "Candidate"),
		canPublishAudio: true,
		canPublishVideo: true,
	});

	const finalInterview = updated ?? interview;
	const maxDur =
		finalInterview.durationSeconds > 0
			? Math.min(finalInterview.durationSeconds, 600)
			: 600;
	const startedAt = finalInterview.startedAt;
	const elapsedSeconds = startedAt
		? Math.max(
				0,
				Math.min(
					maxDur,
					Math.floor((now.getTime() - startedAt.getTime()) / 1000),
				),
			)
		: 0;
	const remainingSeconds = Math.max(0, maxDur - elapsedSeconds);

	emitToSession(finalInterview.id, "pro_session:state", {
		interviewId: finalInterview.id,
		status: finalInterview.status,
		mentorJoined: finalInterview.interviewerJoinedAt !== null,
		candidateJoined: finalInterview.candidateJoinedAt !== null,
		timer: {
			maxDurationSeconds: maxDur,
			startedAt: startedAt?.toISOString() ?? null,
			endsAt: startedAt
				? new Date(startedAt.getTime() + maxDur * 1000).toISOString()
				: null,
			elapsedSeconds,
			remainingSeconds,
			isTimerRunning:
				finalInterview.status === "in_progress" &&
				!finalInterview.endedAt &&
				remainingSeconds > 0,
			isExpired: remainingSeconds === 0,
			serverTime: now.toISOString(),
		},
	});

	return {
		interview: finalInterview,
		livekit: {
			url: tokenData.url,
			token: tokenData.token,
			roomName,
			role: isMentor ? "mentor" : "candidate",
			canPublishAudio: true,
			canPublishVideo: true,
		},
	};
}

export async function submitMentorScorecard(input: {
	interviewId: string;
	mentorUserId: string;
	criteriaScores: Array<{
		criterionKey: string;
		criterionName: string;
		level: 1 | 2 | 3 | 4;
		weight: number;
		skillNodeId?: string;
	}>;
	strength: string;
	improvementPoint: string;
	assessmentNote: string;
	mustHaveFlags: MustHaveFlagsJson;
	recommendedTopicIds: string[];
	privateDeliveryFeedback?: string;
}) {
	const db = getDb();
	const now = new Date();
	const todayDhaka = getDhakaDateString(now);

	const [mentorProfile] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, input.mentorUserId))
		.limit(1);
	if (!mentorProfile || !isMentorCalibrationActive(mentorProfile, now)) {
		throw new AppError(
			403,
			"MENTOR_NOT_CALIBRATED",
			"An active mentor calibration is required to submit scorecards.",
		);
	}

	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, input.interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);
	if (!interview) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (interview.interviewerUserId !== input.mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only score interviews assigned to you.",
		);
	}
	if (
		interview.status === "cancelled" ||
		interview.status === "no_show_candidate" ||
		interview.status === "no_show_interviewer" ||
		interview.status === "tech_failure_redo" ||
		interview.status === "slot_open"
	) {
		throw new AppError(
			409,
			"INTERVIEW_NOT_SCORABLE",
			`Cannot submit a qualifying scorecard for an interview in status "${interview.status}".`,
		);
	}

	const { activePack } = await getActiveTrackWithPack(interview.careerTrackId);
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

	const saved = await db.transaction(async (tx) => {
		const [dup] = await tx
			.select()
			.from(scorecards)
			.where(
				and(
					eq(scorecards.interviewId, interview.id),
					eq(scorecards.evaluatorUserId, input.mentorUserId),
				),
			)
			.limit(1);
		if (dup) {
			throw new AppError(
				409,
				"SCORECARD_ALREADY_SUBMITTED",
				"A mentor scorecard has already been submitted for this interview.",
			);
		}

		const [scorecard] = await tx
			.insert(scorecards)
			.values({
				interviewId: interview.id,
				scorecardType: "professional",
				evaluatorUserId: input.mentorUserId,
				candidateUserId: interview.candidateUserId,
				candidateEnrollmentId: interview.candidateEnrollmentId,
				careerTrackId: interview.careerTrackId,
				packId: activePack.id,
				criteriaScores: normalizedCriteria,
				overallNormalized: overallNormalized.toFixed(3),
				strength: input.strength,
				improvementPoint: input.improvementPoint,
				assessmentNote: input.assessmentNote,
				mustHaveFlags: input.mustHaveFlags,
				recommendedTopicIds: input.recommendedTopicIds,
				privateDeliveryFeedback: input.privateDeliveryFeedback ?? null,
				submittedAt: now,
			})
			.returning();

		if (!scorecard) {
			throw new AppError(
				500,
				"SCORECARD_INSERT_FAILED",
				"Failed to persist mentor scorecard.",
			);
		}

		await tx
			.update(mockInterviews)
			.set({
				status: "completed",
				...(interview.endedAt ? {} : { endedAt: now }),
			})
			.where(eq(mockInterviews.id, interview.id));

		await tx
			.update(mentorScorecardDrafts)
			.set({ submittedScorecardId: scorecard.id })
			.where(
				and(
					eq(mentorScorecardDrafts.interviewId, interview.id),
					eq(mentorScorecardDrafts.mentorUserId, input.mentorUserId),
				),
			);

		if (interview.candidateEnrollmentId && interview.candidateUserId) {
			await appendLedgerEntry(
				{
					enrollmentId: interview.candidateEnrollmentId,
					userId: interview.candidateUserId,
					careerTrackId: interview.careerTrackId,
					packId: activePack.id,
					eventType: "mentor_scorecard",
					scorecardId: scorecard.id,
					normalizedScore: overallNormalized,
					evidence: {
						summary: "Professional mentor scorecard submitted.",
						packVersion: activePack.version,
						calculationInputs: { rawScore: overallNormalized },
					},
				},
				tx,
			);

			await recordCompletedActivityInternal(tx, {
				enrollmentId: interview.candidateEnrollmentId,
				calendarDateDhaka: todayDhaka,
				taskType: "mentor_interview",
				sourceEntityId: scorecard.id,
				minutesSpent: 10,
				completedAt: now,
				skipScoreRecalculation: true,
			});

			const [candEnrollment] = await tx
				.select()
				.from(enrollments)
				.where(eq(enrollments.id, interview.candidateEnrollmentId))
				.limit(1);
			if (candEnrollment) {
				await syncTargetedReviewItems(candEnrollment, now, tx);
			}
		}

		return scorecard;
	});

	if (interview.candidateEnrollmentId) {
		await recalculateEnrollmentScoring(interview.candidateEnrollmentId, {
			asOfDate: now,
		}).catch(() => {});
	}

	return saved;
}

export async function issueTechnicalFailureRedoAdmin(input: {
	interviewId: string;
	adminUserId: string;
	reason: string;
}): Promise<MockInterview> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [interview] = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.id, input.interviewId),
					eq(mockInterviews.interviewType, "professional"),
				),
			)
			.for("update");
		if (!interview) {
			throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
		}

		// Marking tech_failure_redo excludes row from mock_interviews_pro_weekly_limit_unique
		const [updated] = await tx
			.update(mockInterviews)
			.set({ status: "tech_failure_redo" })
			.where(eq(mockInterviews.id, interview.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: input.adminUserId,
				targetType: "mock_interview",
				targetId: interview.id,
				action: "tech_failure_redo_issued",
				metadata: {
					status: "tech_failure_redo",
					reason: input.reason,
				},
			},
			tx,
		);

		return updated ?? interview;
	});
}

export async function listProfessionalInterviewHistory(input: {
	enrollmentId: string;
	userId: string;
}) {
	const db = getDb();
	const interviews = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.candidateEnrollmentId, input.enrollmentId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.orderBy(desc(mockInterviews.scheduledStartAt));

	const interviewIds = interviews.map((i) => i.id);
	const cards =
		interviewIds.length > 0
			? await db
					.select()
					.from(scorecards)
					.where(
						and(
							eq(scorecards.scorecardType, "professional"),
							inArray(scorecards.interviewId, interviewIds),
						),
					)
					.orderBy(desc(scorecards.submittedAt))
			: [];

	const cardIds = cards.map((c) => c.id);
	const disputes =
		cardIds.length > 0
			? await db
					.select()
					.from(reviewRequests)
					.where(
						and(
							eq(reviewRequests.requestType, "score_dispute"),
							eq(reviewRequests.targetType, "scorecard"),
							inArray(reviewRequests.targetId, cardIds),
						),
					)
			: [];

	const disputeByCard = new Map(disputes.map((d) => [d.targetId, d]));
	const cardsByInterview = new Map<string, typeof cards>();
	for (const c of cards) {
		if (!c.interviewId) continue;
		const bucket = cardsByInterview.get(c.interviewId) ?? [];
		bucket.push(sanitizeScorecardForViewer(c, input.userId));
		cardsByInterview.set(c.interviewId, bucket);
	}

	return interviews.map((interview) => {
		const interviewCards = cardsByInterview.get(interview.id) ?? [];
		const latestCard = interviewCards[0] ?? null;
		const disp = latestCard ? disputeByCard.get(latestCard.id) : null;
		return {
			interview,
			scorecard: latestCard,
			disputeStatus: disp?.status ?? "none",
		};
	});
}
