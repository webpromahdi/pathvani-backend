import { and, count, desc, eq, inArray, type SQL } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	mentorNotificationPreferencesSchema,
	mentorProfileJsonSchema,
	users,
} from "../../db/schema/auth.js";
import {
	careerTracks,
	roleKnowledgePacks,
} from "../../db/schema/career-track.js";
import {
	type CalibrationAgreementDetailsJson,
	mentorCalibrationAssessments,
	mentorProfiles,
	type ReferenceCalibrationEvaluationJson,
	type ScorecardCriteriaJson,
	scorecards,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { deriveEffectiveMentorCalibrationStatus } from "../admin/admin-users.service.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { isMentorCalibrationActive } from "../interview/mentor-management.service.js";
import {
	calculateScorecardOverallNormalized,
	SCORING_LEVEL_NORMALIZED_MAP,
} from "../scoring/mentor-score.service.js";
import type {
	ListCalibrationAssessmentsQuery,
	SubmitCalibrationAssessmentBody,
	UpdateMentorPreferencesBody,
	UpdateMentorProfileBody,
} from "./mentor.validation.js";

/**
 * Pure calibration agreement calculator (Doc §9.3):
 * Compares mentor's submitted criteria levels (1–4) against the approved reference evaluation.
 * - Exact level match = 100% agreement on that criterion
 * - Off by 1 level = 66.67% agreement
 * - Off by 2 levels = 33.33% agreement
 * - Off by 3 levels = 0% agreement
 */
export function computeCalibrationAgreement(input: {
	mentorCriteria: ScorecardCriteriaJson;
	referenceEvaluation: ReferenceCalibrationEvaluationJson;
	agreementThresholdPercent: number;
}): CalibrationAgreementDetailsJson {
	const refByKey = new Map(
		input.referenceEvaluation.criteriaScores.map((c) => [c.criterionKey, c]),
	);

	const comparisons = input.mentorCriteria.map((mc) => {
		const ref = refByKey.get(mc.criterionKey);
		const refLevel = ref?.level ?? mc.level;
		const diff = Math.abs(mc.level - refLevel);
		const agreementPercent = Math.round(((3 - diff) / 3) * 10000) / 100;
		return {
			criterionKey: mc.criterionKey,
			criterionName: mc.criterionName,
			mentorLevel: mc.level,
			referenceLevel: refLevel,
			levelDifference: diff,
			agreementPercent,
		};
	});

	const overallAgreementPercent =
		comparisons.length > 0
			? Math.round(
					(comparisons.reduce((sum, c) => sum + c.agreementPercent, 0) /
						comparisons.length) *
						100,
				) / 100
			: 0;

	const mentorOverall = calculateScorecardOverallNormalized(
		input.mentorCriteria,
	);
	const overallScoreDelta =
		Math.round(
			Math.abs(mentorOverall - input.referenceEvaluation.overallNormalized) *
				100,
		) / 100;

	return {
		overallAgreementPercent,
		overallScoreDelta,
		passedThreshold: overallAgreementPercent >= input.agreementThresholdPercent,
		criteriaComparisons: comparisons,
	};
}

export async function getMentorProfileAndVerification(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const [user] = await db
		.select({
			id: users.id,
			fullName: users.fullName,
			avatarUrl: users.avatarUrl,
			email: users.email,
			phone: users.phone,
			role: users.role,
			status: users.status,
			emailVerifiedAt: users.emailVerifiedAt,
			phoneVerifiedAt: users.phoneVerifiedAt,
			mustChangePassword: users.mustChangePassword,
			mentorProfile: users.mentorProfile,
			createdAt: users.createdAt,
		})
		.from(users)
		.where(and(eq(users.id, mentorUserId), eq(users.role, "mentor")))
		.limit(1);

	if (!user) {
		throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
	}

	const [profileRow] = await db
		.select()
		.from(mentorProfiles)
		.where(eq(mentorProfiles.userId, mentorUserId))
		.limit(1);

	const jsonMeta = mentorProfileJsonSchema.parse(user.mentorProfile ?? {});
	const approvedTrackIds =
		profileRow?.approvedTrackIds ?? jsonMeta.expertiseTrackIds ?? [];

	const approvedTracks =
		approvedTrackIds.length > 0
			? await db
					.select({
						id: careerTracks.id,
						slug: careerTracks.slug,
						name: careerTracks.name,
						category: careerTracks.category,
					})
					.from(careerTracks)
					.where(inArray(careerTracks.id, approvedTrackIds))
			: [];

	const calibrationStatus = deriveEffectiveMentorCalibrationStatus(
		profileRow ?? null,
		jsonMeta.calibrationStatus,
		now,
	);
	const calibrationActive = profileRow
		? isMentorCalibrationActive(profileRow, now)
		: false;
	const screeningStatus = jsonMeta.screeningStatus;
	const recalibrationRequired =
		calibrationStatus === "expired" ||
		calibrationStatus === "recalibration_required" ||
		calibrationStatus === "uncalibrated";

	const notificationPreferences = mentorNotificationPreferencesSchema.parse(
		jsonMeta.notificationPreferences ?? {},
	);

	return {
		account: {
			id: user.id,
			fullName: user.fullName,
			avatarUrl: user.avatarUrl ?? null,
			email: user.email,
			phone: user.phone,
			status: user.status,
			emailVerified: user.emailVerifiedAt !== null,
			phoneVerified: user.phoneVerifiedAt !== null,
			mustChangePassword: user.mustChangePassword,
			createdAt: user.createdAt.toISOString(),
		},
		profile: {
			headline: profileRow?.headline ?? null,
			bio: profileRow?.bio ?? null,
			title: profileRow?.title ?? null,
			company: profileRow?.company ?? null,
			avatarUrl: user.avatarUrl ?? profileRow?.avatarUrl ?? null,
			credentials:
				profileRow?.credentials ?? jsonMeta.credentialsSummary ?? null,
			focusCriteria: profileRow?.focusCriteria ?? [],
			weeklyCapacity: profileRow?.weeklyCapacity ?? 5,
			payoutMethod: jsonMeta.payoutMethod ?? null,
		},
		verification: {
			screeningStatus,
			isActive: profileRow?.isActive ?? false,
			approvedSpecializations: approvedTracks,
		},
		calibration: {
			status: calibrationStatus,
			isCalibrationActive: calibrationActive,
			calibratedAt: profileRow?.calibratedAt?.toISOString() ?? null,
			calibrationExpiresAt:
				profileRow?.calibrationExpiresAt?.toISOString() ?? null,
			recalibrationRequired,
			canSubmitQualifyingScorecards:
				user.status === "active" &&
				screeningStatus === "approved" &&
				calibrationActive,
			// Feature 8 Readiness Passport approval integration-readiness indicator
			passportApprovalReady:
				user.status === "active" &&
				screeningStatus === "approved" &&
				calibrationActive &&
				approvedTracks.length > 0,
		},
		notificationPreferences,
	};
}

/**
 * Allows mentors to update ONLY non-privileged profile fields.
 * Never mutates screeningStatus, isCalibrated, approvedTrackIds, isActive, weeklyCapacity, or role.
 */
export async function updateMentorProfile(
	mentorUserId: string,
	input: UpdateMentorProfileBody,
) {
	const db = getDb();
	await db.transaction(async (tx) => {
		const [user] = await tx
			.select()
			.from(users)
			.where(and(eq(users.id, mentorUserId), eq(users.role, "mentor")))
			.for("update")
			.limit(1);

		if (!user) {
			throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
		}

		const existingJson = mentorProfileJsonSchema.parse(
			user.mentorProfile ?? {},
		);
		const nextJson =
			input.payoutMethod !== undefined
				? { ...existingJson, payoutMethod: input.payoutMethod }
				: existingJson;

		if (
			input.fullName !== undefined ||
			input.phone !== undefined ||
			input.payoutMethod !== undefined
		) {
			await tx
				.update(users)
				.set({
					...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
					...(input.phone !== undefined ? { phone: input.phone } : {}),
					...(input.payoutMethod !== undefined
						? { mentorProfile: nextJson }
						: {}),
				})
				.where(eq(users.id, mentorUserId));
		}

		const [existingProfile] = await tx
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentorUserId))
			.limit(1);

		const hasProfileFieldUpdates =
			input.headline !== undefined ||
			input.bio !== undefined ||
			input.title !== undefined ||
			input.company !== undefined ||
			input.avatarUrl !== undefined ||
			input.focusCriteria !== undefined;

		if (existingProfile && hasProfileFieldUpdates) {
			await tx
				.update(mentorProfiles)
				.set({
					...(input.headline !== undefined ? { headline: input.headline } : {}),
					...(input.bio !== undefined ? { bio: input.bio } : {}),
					...(input.title !== undefined ? { title: input.title } : {}),
					...(input.company !== undefined ? { company: input.company } : {}),
					...(input.avatarUrl !== undefined
						? { avatarUrl: input.avatarUrl }
						: {}),
					...(input.focusCriteria !== undefined
						? { focusCriteria: input.focusCriteria }
						: {}),
				})
				.where(eq(mentorProfiles.id, existingProfile.id));
		} else if (!existingProfile && hasProfileFieldUpdates) {
			await tx.insert(mentorProfiles).values({
				userId: mentorUserId,
				approvedTrackIds: existingJson.expertiseTrackIds,
				headline: input.headline ?? null,
				bio: input.bio ?? null,
				title: input.title ?? null,
				company: input.company ?? null,
				avatarUrl: input.avatarUrl ?? null,
				credentials: existingJson.credentialsSummary ?? null,
				focusCriteria: input.focusCriteria ?? [],
				weeklyCapacity: 5,
				isActive: false,
				isCalibrated: false,
			});
		}

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: mentorUserId,
				targetType: "user",
				targetId: mentorUserId,
				action: "mentor_profile_updated",
				metadata: {
					updatedFields: Object.keys(input),
				},
			},
			tx,
		);
	});

	return getMentorProfileAndVerification(mentorUserId);
}

export async function updateMentorNotificationPreferences(
	mentorUserId: string,
	input: UpdateMentorPreferencesBody,
) {
	const db = getDb();
	const [user] = await db
		.select()
		.from(users)
		.where(and(eq(users.id, mentorUserId), eq(users.role, "mentor")))
		.limit(1);

	if (!user) {
		throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor account not found.");
	}

	const existingJson = mentorProfileJsonSchema.parse(user.mentorProfile ?? {});
	const mergedPrefs = mentorNotificationPreferencesSchema.parse({
		...(existingJson.notificationPreferences ?? {}),
		...input.notificationPreferences,
	});

	await db
		.update(users)
		.set({
			mentorProfile: {
				...existingJson,
				notificationPreferences: mergedPrefs,
			},
		})
		.where(eq(users.id, mentorUserId));

	return { notificationPreferences: mergedPrefs };
}

export async function getMentorCalibrationStatusAndHistory(
	mentorUserId: string,
	now: Date = new Date(),
) {
	const db = getDb();
	const [profileOverview, calibrationScorecards, assignedAssessments] =
		await Promise.all([
			getMentorProfileAndVerification(mentorUserId, now),
			db
				.select({
					id: scorecards.id,
					careerTrackId: scorecards.careerTrackId,
					careerTrackName: careerTracks.name,
					overallNormalized: scorecards.overallNormalized,
					assessmentNote: scorecards.assessmentNote,
					submittedAt: scorecards.submittedAt,
				})
				.from(scorecards)
				.innerJoin(careerTracks, eq(scorecards.careerTrackId, careerTracks.id))
				.where(
					and(
						eq(scorecards.scorecardType, "mentor_calibration"),
						eq(scorecards.candidateUserId, mentorUserId),
					),
				)
				.orderBy(desc(scorecards.submittedAt))
				.limit(25),
			db
				.select({
					id: mentorCalibrationAssessments.id,
					status: mentorCalibrationAssessments.status,
					agreementScorePercent:
						mentorCalibrationAssessments.agreementScorePercent,
					dueAt: mentorCalibrationAssessments.dueAt,
				})
				.from(mentorCalibrationAssessments)
				.where(eq(mentorCalibrationAssessments.mentorUserId, mentorUserId)),
		]);

	const pendingAssessmentsCount = assignedAssessments.filter(
		(a) => a.status === "assigned" || a.status === "recalibration_required",
	).length;

	return {
		calibration: profileOverview.calibration,
		pendingAssessmentsCount,
		history: calibrationScorecards.map((c) => ({
			id: c.id,
			careerTrackId: c.careerTrackId,
			careerTrackName: c.careerTrackName,
			overallNormalized: Number(c.overallNormalized),
			assessmentNote: c.assessmentNote,
			submittedAt: c.submittedAt.toISOString(),
		})),
	};
}

export async function listMentorCalibrationAssessments(
	mentorUserId: string,
	query: ListCalibrationAssessmentsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(mentorCalibrationAssessments.mentorUserId, mentorUserId),
	];
	if (query.status) {
		conditions.push(eq(mentorCalibrationAssessments.status, query.status));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(mentorCalibrationAssessments)
			.where(whereClause),
		db
			.select({
				assessment: mentorCalibrationAssessments,
				trackName: careerTracks.name,
				packVersion: roleKnowledgePacks.version,
			})
			.from(mentorCalibrationAssessments)
			.innerJoin(
				careerTracks,
				eq(mentorCalibrationAssessments.careerTrackId, careerTracks.id),
			)
			.innerJoin(
				roleKnowledgePacks,
				eq(mentorCalibrationAssessments.packId, roleKnowledgePacks.id),
			)
			.where(whereClause)
			.orderBy(desc(mentorCalibrationAssessments.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			id: r.assessment.id,
			title: r.assessment.title,
			careerTrackId: r.assessment.careerTrackId,
			careerTrackName: r.trackName,
			packId: r.assessment.packId,
			packVersion: r.packVersion,
			status: r.assessment.status,
			agreementThresholdPercent: Number(r.assessment.agreementThresholdPercent),
			agreementScorePercent:
				r.assessment.agreementScorePercent !== null
					? Number(r.assessment.agreementScorePercent)
					: null,
			dueAt: r.assessment.dueAt?.toISOString() ?? null,
			submittedAt: r.assessment.submittedAt?.toISOString() ?? null,
			createdAt: r.assessment.createdAt.toISOString(),
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function getMentorCalibrationAssessmentDetail(
	mentorUserId: string,
	assessmentId: string,
) {
	const db = getDb();
	const [row] = await db
		.select({
			assessment: mentorCalibrationAssessments,
			trackName: careerTracks.name,
			packVersion: roleKnowledgePacks.version,
			scoringGuide: roleKnowledgePacks.scoringGuide,
		})
		.from(mentorCalibrationAssessments)
		.innerJoin(
			careerTracks,
			eq(mentorCalibrationAssessments.careerTrackId, careerTracks.id),
		)
		.innerJoin(
			roleKnowledgePacks,
			eq(mentorCalibrationAssessments.packId, roleKnowledgePacks.id),
		)
		.where(
			and(
				eq(mentorCalibrationAssessments.id, assessmentId),
				eq(mentorCalibrationAssessments.mentorUserId, mentorUserId),
			),
		)
		.limit(1);

	if (!row) {
		throw new AppError(
			404,
			"CALIBRATION_ASSESSMENT_NOT_FOUND",
			"Calibration assessment not found.",
		);
	}

	const isSubmitted =
		row.assessment.status !== "assigned" && row.assessment.submittedAt !== null;

	return {
		id: row.assessment.id,
		title: row.assessment.title,
		careerTrackId: row.assessment.careerTrackId,
		careerTrackName: row.trackName,
		packId: row.assessment.packId,
		packVersion: row.packVersion,
		status: row.assessment.status,
		sampleTranscript: row.assessment.sampleTranscript,
		scoringGuide: row.scoringGuide,
		agreementThresholdPercent: Number(row.assessment.agreementThresholdPercent),
		dueAt: row.assessment.dueAt?.toISOString() ?? null,
		submittedAt: row.assessment.submittedAt?.toISOString() ?? null,
		// Reference evaluation & agreement breakdown are NEVER leaked before submission!
		agreementScorePercent:
			isSubmitted && row.assessment.agreementScorePercent !== null
				? Number(row.assessment.agreementScorePercent)
				: null,
		agreementDetails: isSubmitted ? row.assessment.agreementDetails : null,
		referenceEvaluation: isSubmitted
			? row.assessment.referenceEvaluation
			: null,
		requiresAdminApproval: true,
	};
}

/**
 * Submits a mentor's evaluation for an assigned standardized calibration assessment.
 * Computes objective agreement against the approved reference evaluation and persists a
 * `mentor_calibration` scorecard, but NEVER self-approves `mentor_profiles.isCalibrated`.
 */
export async function submitMentorCalibrationAssessment(
	mentorUserId: string,
	assessmentId: string,
	input: SubmitCalibrationAssessmentBody,
	now: Date = new Date(),
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [assessment] = await tx
			.select()
			.from(mentorCalibrationAssessments)
			.where(
				and(
					eq(mentorCalibrationAssessments.id, assessmentId),
					eq(mentorCalibrationAssessments.mentorUserId, mentorUserId),
				),
			)
			.for("update");

		if (!assessment) {
			throw new AppError(
				404,
				"CALIBRATION_ASSESSMENT_NOT_FOUND",
				"Calibration assessment not found.",
			);
		}
		if (assessment.status !== "assigned") {
			throw new AppError(
				409,
				"CALIBRATION_ALREADY_SUBMITTED",
				`This calibration assessment is already in status "${assessment.status}".`,
			);
		}
		if (assessment.dueAt && assessment.dueAt.getTime() < now.getTime()) {
			await tx
				.update(mentorCalibrationAssessments)
				.set({ status: "expired" })
				.where(eq(mentorCalibrationAssessments.id, assessment.id));
			throw new AppError(
				409,
				"CALIBRATION_ASSESSMENT_EXPIRED",
				"This calibration assessment has passed its due date.",
			);
		}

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

		const agreement = computeCalibrationAgreement({
			mentorCriteria: normalizedCriteria,
			referenceEvaluation: assessment.referenceEvaluation,
			agreementThresholdPercent: Number(assessment.agreementThresholdPercent),
		});

		const [scorecard] = await tx
			.insert(scorecards)
			.values({
				interviewId: null,
				scorecardType: "mentor_calibration",
				evaluatorUserId: mentorUserId,
				candidateUserId: mentorUserId,
				careerTrackId: assessment.careerTrackId,
				packId: assessment.packId,
				criteriaScores: normalizedCriteria,
				overallNormalized: overallNormalized.toFixed(3),
				strength: input.strength,
				improvementPoint: input.improvementPoint,
				assessmentNote: input.assessmentNote,
				submittedAt: now,
			})
			.returning();

		if (!scorecard) {
			throw new AppError(
				500,
				"CALIBRATION_SCORECARD_FAILED",
				"Failed to persist calibration scorecard.",
			);
		}

		// Never self-approve mentor_profiles.isCalibrated!
		// Status moves to "submitted" (pending Platform Admin sign-off) or "recalibration_required".
		const nextStatus = agreement.passedThreshold
			? ("submitted" as const)
			: ("recalibration_required" as const);

		const [updated] = await tx
			.update(mentorCalibrationAssessments)
			.set({
				status: nextStatus,
				mentorScorecardId: scorecard.id,
				agreementScorePercent: agreement.overallAgreementPercent.toFixed(2),
				agreementDetails: agreement,
				submittedAt: now,
			})
			.where(eq(mentorCalibrationAssessments.id, assessment.id))
			.returning();

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: mentorUserId,
				targetType: "mentor_calibration_assessment",
				targetId: assessment.id,
				action: "mentor_calibration_assessment_submitted",
				metadata: {
					scorecardId: scorecard.id,
					agreementScorePercent: agreement.overallAgreementPercent,
					passedThreshold: agreement.passedThreshold,
					status: nextStatus,
				},
			},
			tx,
		);

		return {
			assessment: updated ?? assessment,
			scorecard,
			agreement,
			referenceEvaluation: assessment.referenceEvaluation,
			awaitingAdminApproval: agreement.passedThreshold,
		};
	});
}

export const mentorProfileCalibrationService = {
	computeCalibrationAgreement,
	getMentorProfileAndVerification,
	updateMentorProfile,
	updateMentorNotificationPreferences,
	getMentorCalibrationStatusAndHistory,
	listMentorCalibrationAssessments,
	getMentorCalibrationAssessmentDetail,
	submitMentorCalibrationAssessment,
};
