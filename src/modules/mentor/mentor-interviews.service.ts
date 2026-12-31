import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	lte,
	or,
	type SQL,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { batches } from "../../db/schema/batch.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	mentorNotifications,
	reviewRequests,
} from "../../db/schema/governance.js";
import {
	interviewIssueReports,
	mentorAvailabilitySlots,
	mentorCalibrationAssessments,
	mentorProfiles,
	mockInterviews,
	scorecards,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import {
	endOfDhakaDateUtc,
	getDhakaDateString,
	getMondayOfDhakaWeek,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { deriveEffectiveMentorCalibrationStatus } from "../admin/admin-users.service.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { isMentorCalibrationActive } from "../interview/mentor-management.service.js";
import type {
	CancelMentorInterviewBody,
	ListMentorDisputesQuery,
	ListMentorInterviewsQuery,
	ListMentorNotificationsQuery,
	RecordCandidateNoShowBody,
} from "./mentor.validation.js";
import { getMentorEarningsSummary } from "./mentor-earnings.service.js";

const DEFAULT_CANCELLATION_MIN_LEAD_HOURS = 2;

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

/**
 * Pure cancellation window validator (Doc §9.5).
 */
export function assertMentorCancellationAllowed(input: {
	status: string;
	scheduledStartAt: Date;
	minLeadHours?: number;
	now?: Date;
}): void {
	const now = input.now ?? new Date();
	const minLeadHours =
		input.minLeadHours ?? DEFAULT_CANCELLATION_MIN_LEAD_HOURS;
	if (input.status !== "scheduled") {
		throw new AppError(
			409,
			"INTERVIEW_NOT_CANCELLABLE",
			`Only scheduled interviews can be cancelled (current status: "${input.status}").`,
		);
	}
	const leadMs = input.scheduledStartAt.getTime() - now.getTime();
	if (leadMs < minLeadHours * 60 * 60 * 1000) {
		throw new AppError(
			409,
			"CANCELLATION_WINDOW_PASSED",
			`Mentor cancellations must be made at least ${minLeadHours} hours before the scheduled start time.`,
		);
	}
}

export async function getMentorDashboardSummary(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const currentWeekStart = getMondayOfDhakaWeek(getDhakaDateString(now));

	const [
		profileRows,
		allProInterviews,
		submittedScorecardRows,
		earningsSummary,
		unreadNotifRows,
	] = await Promise.all([
		db
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentorUserId))
			.limit(1),
		db
			.select({
				id: mockInterviews.id,
				status: mockInterviews.status,
				scheduledStartAt: mockInterviews.scheduledStartAt,
				scheduledEndAt: mockInterviews.scheduledEndAt,
				weekStartDate: mockInterviews.weekStartDate,
				careerTrackId: mockInterviews.careerTrackId,
				careerTrackName: careerTracks.name,
				candidateUserId: mockInterviews.candidateUserId,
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
				),
			)
			.orderBy(asc(mockInterviews.scheduledStartAt)),
		db
			.select({
				id: scorecards.id,
				interviewId: scorecards.interviewId,
			})
			.from(scorecards)
			.where(
				and(
					eq(scorecards.scorecardType, "professional"),
					eq(scorecards.evaluatorUserId, mentorUserId),
				),
			),
		getMentorEarningsSummary(mentorUserId, now),
		db
			.select({ total: count() })
			.from(mentorNotifications)
			.where(
				and(
					eq(mentorNotifications.mentorUserId, mentorUserId),
					eq(mentorNotifications.isRead, false),
				),
			),
	]);

	const scoredInterviewIds = new Set(
		submittedScorecardRows
			.map((s) => s.interviewId)
			.filter((id): id is string => Boolean(id)),
	);
	const myScorecardIds = submittedScorecardRows.map((s) => s.id);

	const openDisputesRows =
		myScorecardIds.length > 0
			? await db
					.select({ total: count() })
					.from(reviewRequests)
					.where(
						and(
							eq(reviewRequests.targetType, "scorecard"),
							inArray(reviewRequests.targetId, myScorecardIds),
							inArray(reviewRequests.requestType, [
								"score_dispute",
								"scorecard_correction",
							]),
							inArray(reviewRequests.status, ["open", "in_review"]),
						),
					)
			: [{ total: 0 }];

	const upcoming = allProInterviews.filter(
		(i) =>
			(i.status === "scheduled" || i.status === "in_progress") &&
			i.scheduledEndAt.getTime() >= now.getTime(),
	);
	const pendingScorecards = allProInterviews.filter(
		(i) =>
			(i.status === "completed" ||
				(i.status === "in_progress" &&
					i.scheduledEndAt.getTime() < now.getTime())) &&
			!scoredInterviewIds.has(i.id),
	);
	const completedTotal = allProInterviews.filter(
		(i) => i.status === "completed",
	).length;
	const completedThisWeek = allProInterviews.filter(
		(i) => i.status === "completed" && i.weekStartDate === currentWeekStart,
	).length;

	const profile = profileRows[0] ?? null;
	const calibrationStatus = deriveEffectiveMentorCalibrationStatus(
		profile,
		undefined,
		now,
	);
	const nextInterview = upcoming[0] ?? null;

	return {
		asOfDate: now.toISOString(),
		kpis: {
			upcomingInterviewsCount: upcoming.length,
			pendingScorecardsCount: pendingScorecards.length,
			completedInterviewsTotal: completedTotal,
			completedInterviewsThisWeek: completedThisWeek,
			openDisputesCount: Number(openDisputesRows[0]?.total ?? 0),
			unreadNotificationsCount: Number(unreadNotifRows[0]?.total ?? 0),
			pendingEarningsBdt: earningsSummary.pendingCompensation.totalUnsettledBdt,
			totalReceivedEarningsBdt: earningsSummary.totalReceivedBdt,
		},
		calibration: {
			status: calibrationStatus,
			isActive: profile ? isMentorCalibrationActive(profile, now) : false,
			calibrationExpiresAt:
				profile?.calibrationExpiresAt?.toISOString() ?? null,
		},
		nextScheduledInterview: nextInterview
			? {
					interviewId: nextInterview.id,
					status: nextInterview.status,
					careerTrackId: nextInterview.careerTrackId,
					careerTrackName: nextInterview.careerTrackName,
					scheduledStartAt: nextInterview.scheduledStartAt.toISOString(),
					scheduledEndAt: nextInterview.scheduledEndAt.toISOString(),
					candidateName: nextInterview.candidateName ?? "Candidate",
				}
			: null,
	};
}

export async function getNextScheduledInterview(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const [row] = await db
		.select({
			interview: mockInterviews,
			trackName: careerTracks.name,
			candidateName: users.fullName,
			readinessScore: enrollments.readinessScore,
			preMentorScore: enrollments.preMentorScore,
		})
		.from(mockInterviews)
		.innerJoin(careerTracks, eq(mockInterviews.careerTrackId, careerTracks.id))
		.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
		.leftJoin(
			enrollments,
			eq(mockInterviews.candidateEnrollmentId, enrollments.id),
		)
		.where(
			and(
				eq(mockInterviews.interviewType, "professional"),
				eq(mockInterviews.interviewerUserId, mentorUserId),
				inArray(mockInterviews.status, ["scheduled", "in_progress"]),
				gte(mockInterviews.scheduledEndAt, now),
			),
		)
		.orderBy(asc(mockInterviews.scheduledStartAt))
		.limit(1);

	if (!row) {
		return null;
	}

	const minutesUntilStart = Math.round(
		(row.interview.scheduledStartAt.getTime() - now.getTime()) / 60000,
	);

	return {
		interviewId: row.interview.id,
		status: row.interview.status,
		careerTrackId: row.interview.careerTrackId,
		careerTrackName: row.trackName,
		scheduledStartAt: row.interview.scheduledStartAt.toISOString(),
		scheduledEndAt: row.interview.scheduledEndAt.toISOString(),
		minutesUntilStart,
		canJoinNow: minutesUntilStart <= 15,
		candidate: row.interview.candidateUserId
			? {
					userId: row.interview.candidateUserId,
					fullName: row.candidateName ?? "Candidate",
					preMentorScore:
						row.preMentorScore !== null ? Number(row.preMentorScore) : null,
					readinessScore:
						row.readinessScore !== null ? Number(row.readinessScore) : null,
				}
			: null,
	};
}

export async function listMentorInterviews(
	mentorUserId: string,
	query: ListMentorInterviewsQuery,
	now: Date = new Date(),
) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(mockInterviews.interviewType, "professional"),
		eq(mockInterviews.interviewerUserId, mentorUserId),
	];

	if (query.status) {
		conditions.push(eq(mockInterviews.status, query.status));
	}
	if (query.careerTrackId) {
		conditions.push(eq(mockInterviews.careerTrackId, query.careerTrackId));
	}
	if (query.dateFrom) {
		conditions.push(
			gte(mockInterviews.scheduledStartAt, startOfDhakaDateUtc(query.dateFrom)),
		);
	}
	if (query.dateTo) {
		conditions.push(
			lte(mockInterviews.scheduledStartAt, endOfDhakaDateUtc(query.dateTo)),
		);
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(users.fullName, pattern),
			ilike(careerTracks.name, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	if (query.scope === "upcoming") {
		conditions.push(
			inArray(mockInterviews.status, ["scheduled", "in_progress"]),
		);
		conditions.push(gte(mockInterviews.scheduledEndAt, now));
	} else if (query.scope === "history") {
		conditions.push(
			inArray(mockInterviews.status, [
				"completed",
				"cancelled",
				"no_show_candidate",
				"no_show_interviewer",
				"tech_failure_redo",
			]),
		);
	} else if (query.scope === "pending_scorecard") {
		conditions.push(
			inArray(mockInterviews.status, ["completed", "in_progress"]),
		);
	}

	const orderColumn =
		query.sortBy === "createdAt"
			? mockInterviews.createdAt
			: query.sortBy === "status"
				? mockInterviews.status
				: mockInterviews.scheduledStartAt;
	const orderByExpr =
		query.sortOrder === "asc" ? asc(orderColumn) : desc(orderColumn);

	const rows = await db
		.select({
			interview: mockInterviews,
			trackName: careerTracks.name,
			candidateName: users.fullName,
		})
		.from(mockInterviews)
		.innerJoin(careerTracks, eq(mockInterviews.careerTrackId, careerTracks.id))
		.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
		.where(and(...conditions))
		.orderBy(orderByExpr);

	const interviewIds = rows.map((r) => r.interview.id);
	const submittedScorecards =
		interviewIds.length > 0
			? await db
					.select({
						id: scorecards.id,
						interviewId: scorecards.interviewId,
						overallNormalized: scorecards.overallNormalized,
						submittedAt: scorecards.submittedAt,
					})
					.from(scorecards)
					.where(
						and(
							eq(scorecards.scorecardType, "professional"),
							eq(scorecards.evaluatorUserId, mentorUserId),
							inArray(scorecards.interviewId, interviewIds),
						),
					)
			: [];

	const scorecardByInterview = new Map(
		submittedScorecards
			.filter((s): s is typeof s & { interviewId: string } =>
				Boolean(s.interviewId),
			)
			.map((s) => [s.interviewId, s]),
	);

	let enriched = rows.map((r) => {
		const sc = scorecardByInterview.get(r.interview.id) ?? null;
		const scorecardPending =
			!sc &&
			(r.interview.status === "completed" ||
				(r.interview.status === "in_progress" &&
					r.interview.scheduledEndAt.getTime() < now.getTime()));

		return {
			interviewId: r.interview.id,
			careerTrackId: r.interview.careerTrackId,
			careerTrackName: r.trackName,
			status: r.interview.status,
			scheduledStartAt: r.interview.scheduledStartAt.toISOString(),
			scheduledEndAt: r.interview.scheduledEndAt.toISOString(),
			weekStartDate: r.interview.weekStartDate,
			candidate: r.interview.candidateUserId
				? {
						userId: r.interview.candidateUserId,
						fullName: r.candidateName ?? "Candidate",
					}
				: null,
			scorecardStatus: sc
				? ("submitted" as const)
				: scorecardPending
					? ("pending" as const)
					: ("not_ready" as const),
			scorecardId: sc?.id ?? null,
			scorecardOverallNormalized: sc ? Number(sc.overallNormalized) : null,
		};
	});

	if (query.scope === "pending_scorecard") {
		enriched = enriched.filter((e) => e.scorecardStatus === "pending");
	}

	const total = enriched.length;
	const offset = (query.page - 1) * query.limit;

	return {
		items: enriched.slice(offset, offset + query.limit),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		} as PaginationMeta,
	};
}

export async function getMentorActionRequired(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const [pendingScorecardsRes, profileRows, assignedCalibs, myScorecardIds] =
		await Promise.all([
			listMentorInterviews(
				mentorUserId,
				{
					scope: "pending_scorecard",
					sortBy: "scheduledStartAt",
					sortOrder: "asc",
					page: 1,
					limit: 20,
				},
				now,
			),
			db
				.select()
				.from(mentorProfiles)
				.where(eq(mentorProfiles.userId, mentorUserId))
				.limit(1),
			db
				.select({
					id: mentorCalibrationAssessments.id,
					title: mentorCalibrationAssessments.title,
					status: mentorCalibrationAssessments.status,
					dueAt: mentorCalibrationAssessments.dueAt,
				})
				.from(mentorCalibrationAssessments)
				.where(
					and(
						eq(mentorCalibrationAssessments.mentorUserId, mentorUserId),
						inArray(mentorCalibrationAssessments.status, [
							"assigned",
							"recalibration_required",
						]),
					),
				),
			db
				.select({ id: scorecards.id })
				.from(scorecards)
				.where(
					and(
						eq(scorecards.scorecardType, "professional"),
						eq(scorecards.evaluatorUserId, mentorUserId),
					),
				),
		]);

	const scIds = myScorecardIds.map((s) => s.id);
	const openDisputes =
		scIds.length > 0
			? await db
					.select({
						id: reviewRequests.id,
						targetId: reviewRequests.targetId,
						requestType: reviewRequests.requestType,
						status: reviewRequests.status,
						reason: reviewRequests.reason,
						payload: reviewRequests.payload,
						createdAt: reviewRequests.createdAt,
					})
					.from(reviewRequests)
					.where(
						and(
							eq(reviewRequests.targetType, "scorecard"),
							inArray(reviewRequests.targetId, scIds),
							eq(reviewRequests.requestType, "score_dispute"),
							inArray(reviewRequests.status, ["open", "in_review"]),
						),
					)
			: [];

	const items: Array<{
		type:
			| "pending_scorecard"
			| "dispute_response_needed"
			| "calibration_required"
			| "calibration_expiring_soon";
		severity: "critical" | "warning" | "info";
		title: string;
		message: string;
		targetId: string | null;
	}> = [];

	for (const p of pendingScorecardsRes.items) {
		items.push({
			type: "pending_scorecard",
			severity: "critical",
			title: `Submit scorecard for ${p.candidate?.fullName ?? "Candidate"}`,
			message: `Interview in ${p.careerTrackName} is awaiting your final Scorecard submission.`,
			targetId: p.interviewId,
		});
	}

	for (const d of openDisputes) {
		const hasResponse = Boolean(
			(d.payload as Record<string, unknown>)?.mentorResponse,
		);
		if (!hasResponse) {
			items.push({
				type: "dispute_response_needed",
				severity: "warning",
				title: "Scorecard dispute awaiting mentor response",
				message: d.reason.slice(0, 160),
				targetId: d.id,
			});
		}
	}

	const profile = profileRows[0] ?? null;
	const calibStatus = deriveEffectiveMentorCalibrationStatus(
		profile,
		undefined,
		now,
	);
	if (calibStatus !== "calibrated") {
		items.push({
			type: "calibration_required",
			severity: "critical",
			title: "Calibration required",
			message: `Your calibration status is "${calibStatus}". Active calibration is required to submit qualifying scorecards.`,
			targetId: assignedCalibs[0]?.id ?? null,
		});
	} else if (profile?.calibrationExpiresAt) {
		const daysLeft = Math.ceil(
			(profile.calibrationExpiresAt.getTime() - now.getTime()) /
				(24 * 60 * 60 * 1000),
		);
		if (daysLeft <= 14) {
			items.push({
				type: "calibration_expiring_soon",
				severity: "warning",
				title: `Calibration expires in ${Math.max(0, daysLeft)} day(s)`,
				message: "Complete recalibration soon to avoid interruption.",
				targetId: assignedCalibs[0]?.id ?? null,
			});
		}
	}

	return {
		totalCount: items.length,
		items,
	};
}

export async function getMentorInterviewDetail(
	mentorUserId: string,
	interviewId: string,
) {
	const db = getDb();
	const [row] = await db
		.select({
			interview: mockInterviews,
			trackName: careerTracks.name,
			trackSlug: careerTracks.slug,
			candidateName: users.fullName,
		})
		.from(mockInterviews)
		.innerJoin(careerTracks, eq(mockInterviews.careerTrackId, careerTracks.id))
		.leftJoin(users, eq(mockInterviews.candidateUserId, users.id))
		.where(
			and(
				eq(mockInterviews.id, interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!row) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (row.interview.interviewerUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only view interviews assigned to you.",
		);
	}

	const [scRows, issueRows] = await Promise.all([
		db
			.select({
				id: scorecards.id,
				overallNormalized: scorecards.overallNormalized,
				submittedAt: scorecards.submittedAt,
				supersedesId: scorecards.supersedesId,
			})
			.from(scorecards)
			.where(
				and(
					eq(scorecards.interviewId, row.interview.id),
					eq(scorecards.scorecardType, "professional"),
				),
			)
			.orderBy(desc(scorecards.submittedAt)),
		db
			.select()
			.from(interviewIssueReports)
			.where(eq(interviewIssueReports.mockInterviewId, row.interview.id))
			.orderBy(desc(interviewIssueReports.createdAt)),
	]);

	return {
		interview: {
			id: row.interview.id,
			careerTrack: {
				id: row.interview.careerTrackId,
				name: row.trackName,
				slug: row.trackSlug,
			},
			status: row.interview.status,
			scheduledStartAt: row.interview.scheduledStartAt.toISOString(),
			scheduledEndAt: row.interview.scheduledEndAt.toISOString(),
			startedAt: row.interview.startedAt?.toISOString() ?? null,
			endedAt: row.interview.endedAt?.toISOString() ?? null,
			durationSeconds: row.interview.durationSeconds,
			weekStartDate: row.interview.weekStartDate,
			focusCriteria: row.interview.focusCriteria,
			candidateJoinedAt: row.interview.candidateJoinedAt?.toISOString() ?? null,
			interviewerJoinedAt:
				row.interview.interviewerJoinedAt?.toISOString() ?? null,
			cancellationReason: row.interview.cancellationReason,
			recordingPolicy: "live_only_no_recording" as const,
		},
		candidate: row.interview.candidateUserId
			? {
					userId: row.interview.candidateUserId,
					fullName: row.candidateName ?? "Candidate",
				}
			: null,
		scorecards: scRows.map((s) => ({
			...s,
			overallNormalized: Number(s.overallNormalized),
			submittedAt: s.submittedAt.toISOString(),
		})),
		issueReports: issueRows,
	};
}

/**
 * Strictly isolated Assigned Candidate Details, Preparation Summary,
 * and Strengths & Skill Gaps (Doc §11.2, §12.1).
 * Accessible ONLY when this mentor is assigned to `interviewId`.
 */
export async function getAssignedCandidatePreparationSummary(
	mentorUserId: string,
	interviewId: string,
) {
	const db = getDb();
	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!interview) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (interview.interviewerUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You may only view preparation data for candidates assigned to your interviews.",
		);
	}
	if (!interview.candidateUserId || !interview.candidateEnrollmentId) {
		throw new AppError(
			404,
			"CANDIDATE_NOT_ASSIGNED",
			"No candidate is assigned to this interview.",
		);
	}

	const [candRows, enrollmentRows, trackNodes, diagRows, priorProCount] =
		await Promise.all([
			db
				.select({
					id: users.id,
					fullName: users.fullName,
					profile: users.profile,
				})
				.from(users)
				.where(eq(users.id, interview.candidateUserId))
				.limit(1),
			db
				.select({
					enrollment: enrollments,
					trackName: careerTracks.name,
					batchCode: batches.code,
				})
				.from(enrollments)
				.innerJoin(careerTracks, eq(enrollments.careerTrackId, careerTracks.id))
				.leftJoin(batches, eq(enrollments.batchId, batches.id))
				.where(eq(enrollments.id, interview.candidateEnrollmentId))
				.limit(1),
			db
				.select({
					id: skillNodes.id,
					name: skillNodes.name,
					nodeType: skillNodes.nodeType,
					isMustHave: skillNodes.isMustHave,
					sortOrder: skillNodes.sortOrder,
				})
				.from(skillNodes)
				.where(
					and(
						eq(skillNodes.careerTrackId, interview.careerTrackId),
						eq(skillNodes.nodeType, "skill"),
					),
				)
				.orderBy(asc(skillNodes.sortOrder)),
			db
				.select({
					overallScore: diagnosticReports.overallScore,
					analysisStatus: diagnosticReports.analysisStatus,
					analysisCompletedAt: diagnosticReports.analysisCompletedAt,
				})
				.from(diagnosticReports)
				.where(
					eq(diagnosticReports.enrollmentId, interview.candidateEnrollmentId),
				)
				.limit(1),
			db
				.select({ total: count() })
				.from(mockInterviews)
				.where(
					and(
						eq(
							mockInterviews.candidateEnrollmentId,
							interview.candidateEnrollmentId,
						),
						eq(mockInterviews.interviewType, "professional"),
						eq(mockInterviews.status, "completed"),
					),
				),
		]);

	const candidate = candRows[0];
	const enrollRow = enrollmentRows[0];
	if (!candidate || !enrollRow) {
		throw new AppError(
			404,
			"CANDIDATE_NOT_FOUND",
			"Assigned candidate record not found.",
		);
	}

	const skillMap = enrollRow.enrollment.skillMap ?? {};
	const skillBreakdown = trackNodes.map((node) => {
		const entry = skillMap[node.id];
		return {
			skillNodeId: node.id,
			skillName: node.name,
			isMustHave: node.isMustHave,
			status: entry?.status ?? "not_assessed",
			masteryScore: entry ? Number(entry.masteryScore) : null,
			checkpointPassed: entry?.checkpointPassed ?? false,
		};
	});

	const strengths = skillBreakdown
		.filter((s) => s.status === "mastered" || s.status === "proficient")
		.sort((a, b) => (b.masteryScore ?? 0) - (a.masteryScore ?? 0));
	const skillGaps = skillBreakdown
		.filter(
			(s) => s.status === "needs_improvement" || s.status === "developing",
		)
		.sort((a, b) => (a.masteryScore ?? 0) - (b.masteryScore ?? 0));

	return {
		interviewId: interview.id,
		candidate: {
			userId: candidate.id,
			fullName: candidate.fullName,
			headline: candidate.profile?.headline ?? null,
			targetRole: enrollRow.enrollment.intakeProfile?.targetRole ?? null,
			careerTrackName: enrollRow.trackName,
			batchCode: enrollRow.batchCode,
		},
		preparationSummary: {
			preMentorScore: Number(enrollRow.enrollment.preMentorScore),
			mentorScore:
				enrollRow.enrollment.mentorScore !== null
					? Number(enrollRow.enrollment.mentorScore)
					: null,
			readinessScore: Number(enrollRow.enrollment.readinessScore),
			completedProfessionalInterviewsCount: Number(
				priorProCount[0]?.total ?? 0,
			),
			diagnosticOverallScore:
				diagRows[0]?.overallScore !== null &&
				diagRows[0]?.overallScore !== undefined
					? Number(diagRows[0].overallScore)
					: null,
			focusCriteria: interview.focusCriteria,
		},
		strengths,
		skillGaps,
		allSkills: skillBreakdown,
	};
}

export async function getInterviewApprovedScoringGuide(
	mentorUserId: string,
	interviewId: string,
) {
	const db = getDb();
	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!interview) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (interview.interviewerUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only access scoring guides for interviews assigned to you.",
		);
	}

	const { careerTrack: track, activePack } = await getActiveTrackWithPack(
		interview.careerTrackId,
	);
	const mustHaveRows = await db
		.select({
			id: skillNodes.id,
			name: skillNodes.name,
			nodeType: skillNodes.nodeType,
		})
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, interview.careerTrackId),
				eq(skillNodes.isMustHave, true),
			),
		);

	return {
		interviewId: interview.id,
		careerTrack: { id: track.id, name: track.name, slug: track.slug },
		pack: { id: activePack.id, version: activePack.version },
		scoringGuide: activePack.scoringGuide,
		mustHaveSkills: mustHaveRows,
	};
}

export async function cancelMentorInterview(
	mentorUserId: string,
	interviewId: string,
	input: CancelMentorInterviewBody,
	now: Date = new Date(),
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [interview] = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.id, interviewId),
					eq(mockInterviews.interviewType, "professional"),
				),
			)
			.for("update");

		if (!interview) {
			throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
		}
		if (interview.interviewerUserId !== mentorUserId) {
			throw new AppError(
				403,
				"FORBIDDEN_ROLE",
				"You can only cancel interviews assigned to you.",
			);
		}

		assertMentorCancellationAllowed({
			status: interview.status,
			scheduledStartAt: interview.scheduledStartAt,
			now,
		});

		const [cancelled] = await tx
			.update(mockInterviews)
			.set({
				status: "cancelled",
				cancellationReason: input.reason,
				cancelledByUserId: mentorUserId,
			})
			.where(eq(mockInterviews.id, interview.id))
			.returning();

		await tx
			.update(mentorAvailabilitySlots)
			.set({
				status: input.releaseSlot ? "open" : "cancelled",
				bookedInterviewId: null,
			})
			.where(eq(mentorAvailabilitySlots.bookedInterviewId, interview.id));

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: mentorUserId,
				targetType: "mock_interview",
				targetId: interview.id,
				action: "mentor_interview_cancelled",
				metadata: {
					reason: input.reason,
					releaseSlot: input.releaseSlot,
				},
			},
			tx,
		);

		return cancelled ?? interview;
	});
}

export async function recordCandidateNoShow(
	mentorUserId: string,
	interviewId: string,
	input: RecordCandidateNoShowBody,
	now: Date = new Date(),
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [interview] = await tx
			.select()
			.from(mockInterviews)
			.where(
				and(
					eq(mockInterviews.id, interviewId),
					eq(mockInterviews.interviewType, "professional"),
				),
			)
			.for("update");

		if (!interview) {
			throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
		}
		if (interview.interviewerUserId !== mentorUserId) {
			throw new AppError(
				403,
				"FORBIDDEN_ROLE",
				"You can only record no-shows for interviews assigned to you.",
			);
		}
		if (
			interview.status !== "scheduled" &&
			interview.status !== "in_progress"
		) {
			throw new AppError(
				409,
				"INVALID_STATUS_FOR_NO_SHOW",
				`Cannot mark candidate no-show for interview in status "${interview.status}".`,
			);
		}
		if (now.getTime() < interview.scheduledStartAt.getTime()) {
			throw new AppError(
				409,
				"INTERVIEW_NOT_STARTED_YET",
				"Cannot mark candidate no-show before the scheduled start time.",
			);
		}
		if (interview.candidateJoinedAt !== null) {
			throw new AppError(
				409,
				"CANDIDATE_ALREADY_JOINED",
				"Candidate joined this interview; cannot mark as no-show.",
			);
		}

		const [updated] = await tx
			.update(mockInterviews)
			.set({
				status: "no_show_candidate",
				noShowUserId: interview.candidateUserId,
				endedAt: now,
			})
			.where(eq(mockInterviews.id, interview.id))
			.returning();

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: mentorUserId,
				targetType: "mock_interview",
				targetId: interview.id,
				action: "mentor_recorded_candidate_no_show",
				metadata: {
					candidateUserId: interview.candidateUserId,
					note: input.note ?? null,
				},
			},
			tx,
		);

		return updated ?? interview;
	});
}

export async function listMentorDisputes(
	mentorUserId: string,
	query: ListMentorDisputesQuery,
) {
	const db = getDb();
	const myScorecards = await db
		.select({ id: scorecards.id, interviewId: scorecards.interviewId })
		.from(scorecards)
		.where(
			and(
				eq(scorecards.scorecardType, "professional"),
				eq(scorecards.evaluatorUserId, mentorUserId),
			),
		);

	const scIds = myScorecards.map((s) => s.id);
	if (scIds.length === 0) {
		return {
			items: [],
			meta: {
				page: query.page,
				limit: query.limit,
				total: 0,
			} as PaginationMeta,
		};
	}

	const conditions: SQL[] = [
		eq(reviewRequests.targetType, "scorecard"),
		inArray(reviewRequests.targetId, scIds),
		query.requestType
			? eq(reviewRequests.requestType, query.requestType)
			: inArray(reviewRequests.requestType, [
					"score_dispute",
					"scorecard_correction",
				]),
	];
	if (query.status) {
		conditions.push(eq(reviewRequests.status, query.status));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(reviewRequests).where(whereClause),
		db
			.select()
			.from(reviewRequests)
			.where(whereClause)
			.orderBy(desc(reviewRequests.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows,
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function listMentorNotifications(
	mentorUserId: string,
	query: ListMentorNotificationsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(mentorNotifications.mentorUserId, mentorUserId),
	];
	if (query.isRead !== undefined) {
		conditions.push(eq(mentorNotifications.isRead, query.isRead));
	}
	if (query.severity) {
		conditions.push(eq(mentorNotifications.severity, query.severity));
	}
	if (query.category) {
		conditions.push(eq(mentorNotifications.category, query.category));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, unreadRows, rows] = await Promise.all([
		db.select({ total: count() }).from(mentorNotifications).where(whereClause),
		db
			.select({ total: count() })
			.from(mentorNotifications)
			.where(
				and(
					eq(mentorNotifications.mentorUserId, mentorUserId),
					eq(mentorNotifications.isRead, false),
				),
			),
		db
			.select()
			.from(mentorNotifications)
			.where(whereClause)
			.orderBy(desc(mentorNotifications.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		unreadCount: Number(unreadRows[0]?.total ?? 0),
		items: rows,
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function syncMentorNotifications(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const actionRequired = await getMentorActionRequired(mentorUserId, now);

	let insertedCount = 0;
	for (const item of actionRequired.items) {
		const dedupeKey = `${item.type}:${item.targetId ?? getDhakaDateString(now)}`;
		const inserted = await db
			.insert(mentorNotifications)
			.values({
				mentorUserId,
				severity: item.severity,
				category: item.type,
				title: item.title,
				message: item.message,
				targetType:
					item.type === "pending_scorecard"
						? "mock_interview"
						: item.type === "dispute_response_needed"
							? "review_request"
							: "calibration",
				targetId: item.targetId,
				dedupeKey,
			})
			.onConflictDoNothing()
			.returning({ id: mentorNotifications.id });
		if (inserted.length > 0) insertedCount += 1;
	}

	return {
		syncedAt: now.toISOString(),
		newNotificationsCreated: insertedCount,
		activeActionItemsCount: actionRequired.totalCount,
	};
}

export async function markMentorNotificationRead(
	mentorUserId: string,
	notificationId: string,
) {
	const db = getDb();
	const [updated] = await db
		.update(mentorNotifications)
		.set({ isRead: true, readAt: new Date() })
		.where(
			and(
				eq(mentorNotifications.id, notificationId),
				eq(mentorNotifications.mentorUserId, mentorUserId),
			),
		)
		.returning();

	if (!updated) {
		throw new AppError(
			404,
			"NOTIFICATION_NOT_FOUND",
			"Notification not found.",
		);
	}
	return updated;
}

export async function markAllMentorNotificationsRead(mentorUserId: string) {
	const db = getDb();
	const res = await db
		.update(mentorNotifications)
		.set({ isRead: true, readAt: new Date() })
		.where(
			and(
				eq(mentorNotifications.mentorUserId, mentorUserId),
				eq(mentorNotifications.isRead, false),
			),
		)
		.returning({ id: mentorNotifications.id });

	return { markedReadCount: res.length };
}

export const mentorInterviewsService = {
	assertMentorCancellationAllowed,
	getMentorDashboardSummary,
	getNextScheduledInterview,
	listMentorInterviews,
	getMentorActionRequired,
	getMentorInterviewDetail,
	getAssignedCandidatePreparationSummary,
	getInterviewApprovedScoringGuide,
	cancelMentorInterview,
	recordCandidateNoShow,
	listMentorDisputes,
	listMentorNotifications,
	syncMentorNotifications,
	markMentorNotificationRead,
	markAllMentorNotificationsRead,
};
