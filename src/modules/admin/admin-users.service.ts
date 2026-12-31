import crypto from "node:crypto";
import {
	and,
	count,
	desc,
	eq,
	ilike,
	inArray,
	isNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import {
	type MentorProfileJson,
	mentorProfileJsonSchema,
	users,
} from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { auditLogs, reviewRequests } from "../../db/schema/governance.js";
import {
	type MentorProfile,
	mentorAvailabilitySlots,
	mentorCalibrationAssessments,
	mentorProfiles,
	mockInterviews,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { readinessPassports } from "../../db/schema/passport.js";
import { payments } from "../../db/schema/payment.js";
import { sprintPauses } from "../../db/schema/sprint.js";
import { sendTemplatedEmail } from "../../lib/email.js";
import {
	hasActivePaidPass,
	isPassExpired,
} from "../../middleware/require-enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { hashToken } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { revokeAllUserSessions } from "../auth/auth.session.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import type {
	AssignCalibrationAssessmentInput,
	ListAdminMentorsQuery,
	ListAdminsQuery,
	RevokeSessionsBody,
	UpdateMentorScreeningInput,
} from "./admin.validation.js";

const INVITE_EXPIRY_DAYS = 7;
const INVITE_EXPIRY_MS = INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

const safeUserColumns = {
	id: users.id,
	fullName: users.fullName,
	email: users.email,
	phone: users.phone,
	authProvider: users.authProvider,
	role: users.role,
	status: users.status,
	emailVerifiedAt: users.emailVerifiedAt,
	phoneVerifiedAt: users.phoneVerifiedAt,
	mustChangePassword: users.mustChangePassword,
	inviteExpiresAt: users.inviteExpiresAt,
	sessionsRevokedAt: users.sessionsRevokedAt,
	profile: users.profile,
	mentorProfile: users.mentorProfile,
	createdAt: users.createdAt,
	updatedAt: users.updatedAt,
};

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

export function deriveEffectiveMentorCalibrationStatus(
	profileRow: Pick<
		MentorProfile,
		"isCalibrated" | "calibrationExpiresAt"
	> | null,
	jsonCalibrationStatus?: MentorProfileJson["calibrationStatus"],
	now: Date = new Date(),
): "uncalibrated" | "calibrated" | "recalibration_required" | "expired" {
	if (profileRow?.isCalibrated) {
		if (
			profileRow.calibrationExpiresAt &&
			profileRow.calibrationExpiresAt.getTime() <= now.getTime()
		) {
			return "expired";
		}
		return "calibrated";
	}
	if (jsonCalibrationStatus === "recalibration_required") {
		return "recalibration_required";
	}
	if (
		profileRow?.calibrationExpiresAt &&
		profileRow.calibrationExpiresAt.getTime() <= now.getTime()
	) {
		return "expired";
	}
	return "uncalibrated";
}

export async function getUserDetailAdmin(userId: string) {
	const db = getDb();
	const [user] = await db
		.select(safeUserColumns)
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	if (!user) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	const [enrollmentRows, mentorProfileRows, recentAuditRows] =
		await Promise.all([
			db
				.select({
					id: enrollments.id,
					careerTrackId: enrollments.careerTrackId,
					careerTrackName: careerTracks.name,
					batchId: enrollments.batchId,
					batchCode: batches.code,
					accessTier: enrollments.accessTier,
					status: enrollments.status,
					passExpiresAt: enrollments.passExpiresAt,
					preMentorScore: enrollments.preMentorScore,
					mentorScore: enrollments.mentorScore,
					readinessScore: enrollments.readinessScore,
					mockInterviewUnlocked: enrollments.mockInterviewUnlocked,
					verifiedJobsUnlocked: enrollments.verifiedJobsUnlocked,
					createdAt: enrollments.createdAt,
				})
				.from(enrollments)
				.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
				.leftJoin(batches, eq(enrollments.batchId, batches.id))
				.where(eq(enrollments.userId, user.id))
				.orderBy(desc(enrollments.createdAt)),
			user.role === "mentor"
				? db
						.select()
						.from(mentorProfiles)
						.where(eq(mentorProfiles.userId, user.id))
						.limit(1)
				: Promise.resolve([]),
			db
				.select()
				.from(auditLogs)
				.where(
					or(
						eq(auditLogs.actorUserId, user.id),
						and(
							eq(auditLogs.targetType, "user"),
							eq(auditLogs.targetId, user.id),
						),
					),
				)
				.orderBy(desc(auditLogs.createdAt))
				.limit(15),
		]);

	return {
		user,
		enrollments: enrollmentRows,
		mentorProfileRecord: mentorProfileRows[0] ?? null,
		recentAuditLogs: recentAuditRows,
	};
}

export async function getLearnerDetailsAndProgressAdmin(
	userId: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const [user] = await db
		.select(safeUserColumns)
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	if (!user) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}
	if (user.role !== "learner") {
		throw new AppError(
			422,
			"USER_NOT_LEARNER",
			"Requested user is not a Learner account.",
		);
	}

	const enrollmentRows = await db
		.select({
			enrollment: enrollments,
			trackName: careerTracks.name,
			trackSlug: careerTracks.slug,
			batchName: batches.name,
			batchCode: batches.code,
		})
		.from(enrollments)
		.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
		.leftJoin(batches, eq(enrollments.batchId, batches.id))
		.where(eq(enrollments.userId, userId))
		.orderBy(desc(enrollments.updatedAt));

	const enrollmentIds = enrollmentRows.map((r) => r.enrollment.id);
	const enrolledTrackIds = Array.from(
		new Set(enrollmentRows.map((r) => r.enrollment.careerTrackId)),
	);

	const [
		diagRows,
		pauseRows,
		interviewCounts,
		passportRows,
		paymentRows,
		trackSkillRows,
	] =
		enrollmentIds.length > 0
			? await Promise.all([
					db
						.select({
							enrollmentId: diagnosticReports.enrollmentId,
							analysisStatus: diagnosticReports.analysisStatus,
							overallScore: diagnosticReports.overallScore,
							answeredCount: diagnosticReports.answeredCount,
							totalQuestions: diagnosticReports.totalQuestions,
							analysisCompletedAt: diagnosticReports.analysisCompletedAt,
						})
						.from(diagnosticReports)
						.where(inArray(diagnosticReports.enrollmentId, enrollmentIds)),
					db
						.select()
						.from(sprintPauses)
						.where(inArray(sprintPauses.enrollmentId, enrollmentIds))
						.orderBy(desc(sprintPauses.createdAt)),
					db
						.select({
							candidateEnrollmentId: mockInterviews.candidateEnrollmentId,
							interviewType: mockInterviews.interviewType,
							status: mockInterviews.status,
							total: count(),
						})
						.from(mockInterviews)
						.where(inArray(mockInterviews.candidateEnrollmentId, enrollmentIds))
						.groupBy(
							mockInterviews.candidateEnrollmentId,
							mockInterviews.interviewType,
							mockInterviews.status,
						),
					db
						.select({
							id: readinessPassports.id,
							enrollmentId: readinessPassports.enrollmentId,
							verificationCode: readinessPassports.verificationCode,
							status: readinessPassports.status,
							assessmentLevel: readinessPassports.assessmentLevel,
							mentorScoreSnapshot: readinessPassports.mentorScoreSnapshot,
							issuedAt: readinessPassports.issuedAt,
							expiresAt: readinessPassports.expiresAt,
							revokedAt: readinessPassports.revokedAt,
						})
						.from(readinessPassports)
						.where(inArray(readinessPassports.enrollmentId, enrollmentIds)),
					db
						.select({
							id: payments.id,
							enrollmentId: payments.enrollmentId,
							paymentType: payments.paymentType,
							provider: payments.provider,
							amountPoisha: payments.amountPoisha,
							status: payments.status,
							settledAt: payments.settledAt,
							createdAt: payments.createdAt,
						})
						.from(payments)
						.where(inArray(payments.enrollmentId, enrollmentIds))
						.orderBy(desc(payments.createdAt)),
					enrolledTrackIds.length > 0
						? db
								.select({
									id: skillNodes.id,
									careerTrackId: skillNodes.careerTrackId,
									name: skillNodes.name,
									sortOrder: skillNodes.sortOrder,
								})
								.from(skillNodes)
								.where(
									and(
										inArray(skillNodes.careerTrackId, enrolledTrackIds),
										eq(skillNodes.nodeType, "skill"),
									),
								)
						: Promise.resolve([]),
				])
			: [[], [], [], [], [], []];

	const diagByEnrollment = new Map(diagRows.map((d) => [d.enrollmentId, d]));
	const pausesByEnrollment = new Map<string, typeof pauseRows>();
	for (const p of pauseRows) {
		const list = pausesByEnrollment.get(p.enrollmentId) ?? [];
		list.push(p);
		pausesByEnrollment.set(p.enrollmentId, list);
	}
	const passportsByEnrollment = new Map<string, typeof passportRows>();
	for (const pp of passportRows) {
		const list = passportsByEnrollment.get(pp.enrollmentId) ?? [];
		list.push(pp);
		passportsByEnrollment.set(pp.enrollmentId, list);
	}
	const paymentsByEnrollment = new Map<string, typeof paymentRows>();
	for (const pay of paymentRows) {
		if (!pay.enrollmentId) continue;
		const list = paymentsByEnrollment.get(pay.enrollmentId) ?? [];
		list.push(pay);
		paymentsByEnrollment.set(pay.enrollmentId, list);
	}

	return {
		learner: user,
		enrollments: enrollmentRows.map((row) => {
			const e = row.enrollment;
			const skillEntries = Object.values(e.skillMap ?? {});
			const skillStatusCounts = {
				not_assessed: 0,
				needs_improvement: 0,
				developing: 0,
				proficient: 0,
				mastered: 0,
			};
			for (const entry of skillEntries) {
				if (entry.status in skillStatusCounts) {
					skillStatusCounts[entry.status] += 1;
				}
			}

			const myInterviewStats = interviewCounts.filter(
				(c) => c.candidateEnrollmentId === e.id,
			);
			const completedPeer = myInterviewStats
				.filter((c) => c.interviewType === "peer" && c.status === "completed")
				.reduce((acc, c) => acc + Number(c.total), 0);
			const completedPro = myInterviewStats
				.filter(
					(c) => c.interviewType === "professional" && c.status === "completed",
				)
				.reduce((acc, c) => acc + Number(c.total), 0);

			return {
				enrollmentId: e.id,
				careerTrack: {
					id: e.careerTrackId,
					name: row.trackName,
					slug: row.trackSlug,
				},
				batch: e.batchId
					? { id: e.batchId, name: row.batchName, code: row.batchCode }
					: null,
				accessState: {
					accessTier: e.accessTier,
					status: e.status,
					hasActivePaidPass: hasActivePaidPass(e, asOfDate),
					isPassExpired: isPassExpired(e, asOfDate),
					passStartedAt: e.passStartedAt,
					passExpiresAt: e.passExpiresAt,
				},
				scores: {
					preMentorScore: Number(e.preMentorScore),
					mentorScore: e.mentorScore !== null ? Number(e.mentorScore) : null,
					readinessScore: Number(e.readinessScore),
					mockInterviewUnlocked: e.mockInterviewUnlocked,
					verifiedJobsUnlocked: e.verifiedJobsUnlocked,
				},
				engagement: {
					xpTotal: e.xpTotal,
					practiceCredits: e.practiceCredits,
					currentStreak: e.currentStreak,
					longestStreak: e.longestStreak,
					achievementsCount: (e.achievements ?? []).length,
				},
				skillMapSummary: skillStatusCounts,
				skills: trackSkillRows
					.filter((sk) => sk.careerTrackId === e.careerTrackId)
					.sort((a, b) => a.sortOrder - b.sortOrder)
					.map((sk) => {
						const entry = e.skillMap?.[sk.id];
						return {
							skillNodeId: sk.id,
							skillName: sk.name,
							status: entry?.status ?? "not_assessed",
							masteryScore: Number(entry?.masteryScore ?? 0),
							freshnessPercent:
								entry?.freshnessFactor !== undefined
									? Math.round(Number(entry.freshnessFactor) * 100)
									: 100,
						};
					}),
				diagnostic: diagByEnrollment.get(e.id) ?? null,
				interviews: {
					completedPeerCount: completedPeer,
					completedProfessionalCount: completedPro,
				},
				activePausesCount: (pausesByEnrollment.get(e.id) ?? []).filter(
					(p) =>
						p.lifecycleState === "active" ||
						p.lifecycleState === "approval_pending",
				).length,
				passports: passportsByEnrollment.get(e.id) ?? [],
				payments: paymentsByEnrollment.get(e.id) ?? [],
			};
		}),
	};
}

export async function listMentorsAdmin(
	query: ListAdminMentorsQuery,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const conditions: SQL[] = [eq(users.role, "mentor"), isNull(users.deletedAt)];

	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const mentorUsers = await db
		.select(safeUserColumns)
		.from(users)
		.where(and(...conditions))
		.orderBy(desc(users.createdAt));

	if (mentorUsers.length === 0) {
		return {
			items: [],
			meta: {
				page: query.page,
				limit: query.limit,
				total: 0,
			} as PaginationMeta,
		};
	}

	const mentorIds = mentorUsers.map((u) => u.id);
	const [profiles, interviewAgg, slotAgg] = await Promise.all([
		db
			.select()
			.from(mentorProfiles)
			.where(inArray(mentorProfiles.userId, mentorIds)),
		db
			.select({
				interviewerUserId: mockInterviews.interviewerUserId,
				completedCount: sql<number>`COUNT(*) FILTER (WHERE ${mockInterviews.status} = 'completed')`,
				scheduledCount: sql<number>`COUNT(*) FILTER (WHERE ${mockInterviews.status} = 'scheduled')`,
			})
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.interviewType, "professional"),
					inArray(mockInterviews.interviewerUserId, mentorIds),
				),
			)
			.groupBy(mockInterviews.interviewerUserId),
		db
			.select({
				mentorUserId: mentorAvailabilitySlots.mentorUserId,
				openSlotsCount: sql<number>`COUNT(*) FILTER (WHERE ${mentorAvailabilitySlots.status} = 'open' AND ${mentorAvailabilitySlots.slotStartAt} > ${asOfDate})`,
			})
			.from(mentorAvailabilitySlots)
			.where(inArray(mentorAvailabilitySlots.mentorUserId, mentorIds))
			.groupBy(mentorAvailabilitySlots.mentorUserId),
	]);

	const profileByUserId = new Map(profiles.map((p) => [p.userId, p]));
	const interviewByUserId = new Map(
		interviewAgg.map((r) => [r.interviewerUserId, r]),
	);
	const slotByUserId = new Map(slotAgg.map((r) => [r.mentorUserId, r]));

	const enriched = mentorUsers
		.map((u) => {
			const profileRow = profileByUserId.get(u.id) ?? null;
			const jsonMeta = u.mentorProfile
				? mentorProfileJsonSchema.safeParse(u.mentorProfile).data
				: undefined;
			const screeningStatus = jsonMeta?.screeningStatus ?? "pending";
			const calibrationStatus = deriveEffectiveMentorCalibrationStatus(
				profileRow,
				jsonMeta?.calibrationStatus,
				asOfDate,
			);
			const approvedTrackIds =
				profileRow?.approvedTrackIds ?? jsonMeta?.expertiseTrackIds ?? [];
			const isActive = profileRow ? profileRow.isActive : u.status === "active";
			const iAgg = interviewByUserId.get(u.id);
			const sAgg = slotByUserId.get(u.id);

			return {
				user: u,
				screeningStatus,
				calibrationStatus,
				approvedTrackIds,
				weeklyCapacity: profileRow?.weeklyCapacity ?? 5,
				isActive,
				calibratedAt: profileRow?.calibratedAt ?? null,
				calibrationExpiresAt: profileRow?.calibrationExpiresAt ?? null,
				headline: profileRow?.headline ?? null,
				title: profileRow?.title ?? null,
				company: profileRow?.company ?? null,
				metrics: {
					completedInterviewsCount: Number(iAgg?.completedCount ?? 0),
					upcomingScheduledCount: Number(iAgg?.scheduledCount ?? 0),
					upcomingOpenSlotsCount: Number(sAgg?.openSlotsCount ?? 0),
				},
			};
		})
		.filter((item) => {
			if (
				query.screeningStatus &&
				item.screeningStatus !== query.screeningStatus
			) {
				return false;
			}
			if (
				query.calibrationStatus &&
				item.calibrationStatus !== query.calibrationStatus
			) {
				return false;
			}
			if (
				query.careerTrackId &&
				!item.approvedTrackIds.includes(query.careerTrackId)
			) {
				return false;
			}
			if (query.isActive !== undefined && item.isActive !== query.isActive) {
				return false;
			}
			return true;
		});

	const total = enriched.length;
	const offset = (query.page - 1) * query.limit;
	const items = enriched.slice(offset, offset + query.limit);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		} as PaginationMeta,
	};
}

export async function getMentorDetailAdmin(
	userId: string,
	asOfDate: Date = new Date(),
) {
	const db = getDb();
	const [user] = await db
		.select(safeUserColumns)
		.from(users)
		.where(and(eq(users.id, userId), eq(users.role, "mentor")))
		.limit(1);

	if (!user) {
		throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
	}

	const [
		profileRows,
		calibrationRows,
		upcomingSlots,
		recentInterviews,
		payouts,
	] = await Promise.all([
		db
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, userId))
			.limit(1),
		db
			.select({
				id: scorecards.id,
				careerTrackId: scorecards.careerTrackId,
				overallNormalized: scorecards.overallNormalized,
				assessmentNote: scorecards.assessmentNote,
				evaluatorUserId: scorecards.evaluatorUserId,
				submittedAt: scorecards.submittedAt,
			})
			.from(scorecards)
			.where(
				and(
					eq(scorecards.scorecardType, "mentor_calibration"),
					eq(scorecards.candidateUserId, userId),
				),
			)
			.orderBy(desc(scorecards.submittedAt))
			.limit(20),
		db
			.select()
			.from(mentorAvailabilitySlots)
			.where(eq(mentorAvailabilitySlots.mentorUserId, userId))
			.orderBy(desc(mentorAvailabilitySlots.slotStartAt))
			.limit(25),
		db
			.select({
				id: mockInterviews.id,
				careerTrackId: mockInterviews.careerTrackId,
				status: mockInterviews.status,
				scheduledStartAt: mockInterviews.scheduledStartAt,
				scheduledEndAt: mockInterviews.scheduledEndAt,
				weekStartDate: mockInterviews.weekStartDate,
			})
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.interviewType, "professional"),
					eq(mockInterviews.interviewerUserId, userId),
				),
			)
			.orderBy(desc(mockInterviews.scheduledStartAt))
			.limit(25),
		db
			.select({
				id: payments.id,
				provider: payments.provider,
				providerRef: payments.providerRef,
				amountPoisha: payments.amountPoisha,
				currency: payments.currency,
				status: payments.status,
				settledAt: payments.settledAt,
				createdAt: payments.createdAt,
			})
			.from(payments)
			.where(
				and(
					eq(payments.userId, userId),
					eq(payments.paymentType, "mentor_payout"),
				),
			)
			.orderBy(desc(payments.createdAt))
			.limit(20),
	]);

	const profileRow = profileRows[0] ?? null;
	const jsonMeta = user.mentorProfile
		? mentorProfileJsonSchema.safeParse(user.mentorProfile).data
		: undefined;

	return {
		user,
		mentorProfile: profileRow,
		screeningStatus: jsonMeta?.screeningStatus ?? "pending",
		calibrationStatus: deriveEffectiveMentorCalibrationStatus(
			profileRow,
			jsonMeta?.calibrationStatus,
			asOfDate,
		),
		calibrations: calibrationRows,
		upcomingSlots,
		recentInterviews,
		payouts,
	};
}

export async function listMentorCalibrationsAdmin(userId: string) {
	const db = getDb();
	const [user] = await db
		.select({ id: users.id, role: users.role })
		.from(users)
		.where(and(eq(users.id, userId), eq(users.role, "mentor")))
		.limit(1);

	if (!user) {
		throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
	}

	return db
		.select({
			id: scorecards.id,
			careerTrackId: scorecards.careerTrackId,
			careerTrackName: careerTracks.name,
			evaluatorUserId: scorecards.evaluatorUserId,
			overallNormalized: scorecards.overallNormalized,
			criteriaScores: scorecards.criteriaScores,
			assessmentNote: scorecards.assessmentNote,
			submittedAt: scorecards.submittedAt,
		})
		.from(scorecards)
		.innerJoin(careerTracks, eq(scorecards.careerTrackId, careerTracks.id))
		.where(
			and(
				eq(scorecards.scorecardType, "mentor_calibration"),
				eq(scorecards.candidateUserId, userId),
			),
		)
		.orderBy(desc(scorecards.submittedAt));
}

export async function updateMentorScreeningAdmin(
	actorAdminUserId: string,
	mentorUserId: string,
	input: UpdateMentorScreeningInput,
) {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const [user] = await tx
			.select()
			.from(users)
			.where(and(eq(users.id, mentorUserId), eq(users.role, "mentor")))
			.for("update")
			.limit(1);

		if (!user) {
			throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
		}

		const uniqueTracks = input.approvedTrackIds
			? Array.from(new Set(input.approvedTrackIds))
			: undefined;

		if (uniqueTracks && uniqueTracks.length > 0) {
			const found = await tx
				.select({ id: careerTracks.id })
				.from(careerTracks)
				.where(inArray(careerTracks.id, uniqueTracks));
			if (found.length !== uniqueTracks.length) {
				throw new AppError(
					404,
					"CAREER_TRACK_NOT_FOUND",
					"One or more specified Career Tracks do not exist.",
				);
			}
		}

		const existingJson = user.mentorProfile
			? mentorProfileJsonSchema.parse(user.mentorProfile)
			: mentorProfileJsonSchema.parse({});

		const nextJson: MentorProfileJson = {
			...existingJson,
			screeningStatus: input.screeningStatus,
			...(uniqueTracks ? { expertiseTrackIds: uniqueTracks } : {}),
			...(input.credentialsSummary !== undefined
				? { credentialsSummary: input.credentialsSummary }
				: {}),
		};

		const [updatedUser] = await tx
			.update(users)
			.set({ mentorProfile: nextJson })
			.where(eq(users.id, mentorUserId))
			.returning(safeUserColumns);

		const [existingProfile] = await tx
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentorUserId))
			.limit(1);

		const nextIsActive = input.screeningStatus === "approved";
		let savedProfile: MentorProfile | null = existingProfile ?? null;

		if (existingProfile) {
			const [updatedProfile] = await tx
				.update(mentorProfiles)
				.set({
					isActive: nextIsActive,
					...(uniqueTracks ? { approvedTrackIds: uniqueTracks } : {}),
					...(input.weeklyCapacity !== undefined
						? { weeklyCapacity: input.weeklyCapacity }
						: {}),
					...(input.credentialsSummary !== undefined
						? { credentials: input.credentialsSummary }
						: {}),
				})
				.where(eq(mentorProfiles.id, existingProfile.id))
				.returning();
			savedProfile = updatedProfile ?? existingProfile;
		} else if (nextIsActive) {
			const [createdProfile] = await tx
				.insert(mentorProfiles)
				.values({
					userId: mentorUserId,
					approvedTrackIds: uniqueTracks ?? existingJson.expertiseTrackIds,
					credentials:
						input.credentialsSummary ?? existingJson.credentialsSummary ?? null,
					weeklyCapacity: input.weeklyCapacity ?? 5,
					isActive: true,
					isCalibrated: false,
				})
				.returning();
			savedProfile = createdProfile ?? null;
		}

		// Sync any open mentor_screening review request targeting this mentor
		if (
			input.screeningStatus === "approved" ||
			input.screeningStatus === "rejected"
		) {
			await tx
				.update(reviewRequests)
				.set({
					status:
						input.screeningStatus === "approved" ? "approved" : "rejected",
					assignedAdminId: actorAdminUserId,
					resolutionNote: input.note,
					resolvedAt: now,
				})
				.where(
					and(
						eq(reviewRequests.requestType, "mentor_screening"),
						eq(reviewRequests.targetId, mentorUserId),
						inArray(reviewRequests.status, ["open", "in_review"]),
					),
				);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "user",
				targetId: mentorUserId,
				action: "mentor.screening_updated",
				metadata: {
					previousScreeningStatus: existingJson.screeningStatus,
					newScreeningStatus: input.screeningStatus,
					isActive: nextIsActive,
					note: input.note,
				},
			},
			tx,
		);

		return {
			user: updatedUser,
			mentorProfile: savedProfile,
			screeningStatus: input.screeningStatus,
		};
	});
}

export async function resendUserInviteAdmin(
	actorAdminUserId: string,
	targetUserId: string,
) {
	const db = getDb();
	const rawInviteToken = crypto.randomBytes(32).toString("hex");
	const inviteTokenHash = hashToken(rawInviteToken);
	const inviteExpiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

	const updatedUser = await db.transaction(async (tx) => {
		const [target] = await tx
			.select()
			.from(users)
			.where(eq(users.id, targetUserId))
			.for("update")
			.limit(1);

		if (!target || target.deletedAt !== null) {
			throw new AppError(404, "USER_NOT_FOUND", "User not found.");
		}
		if (target.status !== "pending_invite") {
			throw new AppError(
				409,
				"INVITE_ALREADY_ACCEPTED",
				"Only users with status 'pending_invite' can be re-invited.",
			);
		}
		if (!target.email) {
			throw new AppError(
				422,
				"EMAIL_REQUIRED",
				"User account does not have an email address for invitation delivery.",
			);
		}

		const [updated] = await tx
			.update(users)
			.set({
				inviteTokenHash,
				inviteExpiresAt,
				mustChangePassword: true,
			})
			.where(eq(users.id, target.id))
			.returning(safeUserColumns);

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "user",
				targetId: target.id,
				action: "user.invite_resent",
				metadata: {
					role: target.role,
					inviteExpiresAt: inviteExpiresAt.toISOString(),
				},
			},
			tx,
		);

		return updated ?? target;
	});

	const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
	const email = updatedUser.email as string;
	const inviteUrl = `${frontendBase}/accept-invite?email=${encodeURIComponent(email)}&token=${encodeURIComponent(rawInviteToken)}`;
	const roleLabel =
		updatedUser.role === "mentor"
			? "Mentor"
			: updatedUser.role === "platform_admin"
				? "Platform Admin"
				: "User";

	let inviteEmailSent = true;
	try {
		await sendTemplatedEmail({
			to: email,
			subject: `Reminder: Your Pathvani ${roleLabel} invitation link`,
			template: "account-invite",
			data: {
				fullName: updatedUser.fullName,
				roleLabel,
				inviteUrl,
				expirationDays: INVITE_EXPIRY_DAYS,
			},
		});
	} catch {
		inviteEmailSent = false;
	}

	return {
		userId: updatedUser.id,
		role: updatedUser.role,
		inviteExpiresAt,
		inviteEmailSent,
	};
}

export async function listPlatformAdmins(query: ListAdminsQuery) {
	const db = getDb();
	const conditions: SQL[] = [eq(users.role, "platform_admin")];

	if (query.status) {
		conditions.push(eq(users.status, query.status));
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, items] = await Promise.all([
		db.select({ total: count() }).from(users).where(whereClause),
		db
			.select(safeUserColumns)
			.from(users)
			.where(whereClause)
			.orderBy(desc(users.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function revokeUserSessionsAdmin(
	actorAdminUserId: string,
	targetUserId: string,
	input: RevokeSessionsBody,
) {
	if (actorAdminUserId === targetUserId) {
		throw new AppError(
			403,
			"SELF_MODIFICATION_FORBIDDEN",
			"Use /api/v1/auth/logout-all to revoke your own sessions.",
		);
	}

	const db = getDb();
	const [target] = await db
		.select({ id: users.id, role: users.role, status: users.status })
		.from(users)
		.where(eq(users.id, targetUserId))
		.limit(1);

	if (!target) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	await revokeAllUserSessions(targetUserId);

	const revokedAt = new Date();
	await recordAuditLog({
		category: "security",
		actorUserId: actorAdminUserId,
		targetType: "user",
		targetId: targetUserId,
		action: "user.sessions_revoked_by_admin",
		metadata: {
			targetRole: target.role,
			reason: input.reason,
			revokedAt: revokedAt.toISOString(),
		},
	});

	return {
		userId: targetUserId,
		revokedAt: revokedAt.toISOString(),
	};
}

export async function assignMentorCalibrationAssessmentAdmin(
	actorAdminUserId: string,
	mentorUserId: string,
	input: AssignCalibrationAssessmentInput,
) {
	const db = getDb();
	const [mentor] = await db
		.select({ id: users.id, role: users.role })
		.from(users)
		.where(and(eq(users.id, mentorUserId), eq(users.role, "mentor")))
		.limit(1);

	if (!mentor) {
		throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
	}

	const { activePack } = await getActiveTrackWithPack(input.careerTrackId);
	const normalizedRefCriteria: ScorecardCriteriaJson =
		input.referenceCriteriaScores.map((c) => ({
			criterionKey: c.criterionKey,
			criterionName: c.criterionName,
			level: c.level,
			normalizedScore: SCORING_LEVEL_NORMALIZED_MAP[c.level],
			weight: c.weight,
			...(c.skillNodeId ? { skillNodeId: c.skillNodeId } : {}),
		}));
	const overallNormalized = calculateScorecardOverallNormalized(
		normalizedRefCriteria,
	);

	const [created] = await db
		.insert(mentorCalibrationAssessments)
		.values({
			mentorUserId,
			careerTrackId: input.careerTrackId,
			packId: activePack.id,
			assignedByAdminId: actorAdminUserId,
			title: input.title,
			sampleTranscript: input.sampleTranscript,
			referenceEvaluation: {
				criteriaScores: normalizedRefCriteria,
				overallNormalized,
				rationale: input.referenceRationale,
			},
			agreementThresholdPercent: input.agreementThresholdPercent.toFixed(2),
			status: "assigned",
			dueAt: input.dueAt ? new Date(input.dueAt) : null,
		})
		.returning();

	if (!created) {
		throw new AppError(
			500,
			"CALIBRATION_ASSIGN_FAILED",
			"Failed to assign calibration assessment.",
		);
	}

	await recordAuditLog({
		category: "admin_action",
		actorUserId: actorAdminUserId,
		targetType: "mentor_calibration_assessment",
		targetId: created.id,
		action: "mentor_calibration_assessment.assigned",
		metadata: {
			mentorUserId,
			careerTrackId: input.careerTrackId,
			packId: activePack.id,
		},
	});

	return created;
}

export const adminUsersService = {
	getUserDetailAdmin,
	getLearnerDetailsAndProgressAdmin,
	listMentorsAdmin,
	getMentorDetailAdmin,
	listMentorCalibrationsAdmin,
	updateMentorScreeningAdmin,
	assignMentorCalibrationAssessmentAdmin,
	resendUserInviteAdmin,
	listPlatformAdmins,
	revokeUserSessionsAdmin,
};
