import crypto from "node:crypto";
import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import {
	careerTracks,
	roleKnowledgeChunks,
	roleKnowledgePacks,
} from "../../db/schema/career-track.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	auditLogs,
	type ReviewRequest,
	reviewRequests,
} from "../../db/schema/governance.js";
import {
	interviewIssueReports,
	practiceCreditLedger,
	scorecards,
} from "../../db/schema/interview.js";
import {
	type ReadinessPassport,
	readinessPassports,
} from "../../db/schema/passport.js";
import { payments } from "../../db/schema/payment.js";
import { questMissions } from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { revokeAllUserSessions } from "../auth/auth.session.js";
import type {
	AssignReviewRequestInput,
	CreateContentModerationInput,
	CreateFraudInvestigationInput,
	ListAdminPassportsQuery,
	ListCentralReviewsQuery,
	ListTechnicalIssuesQuery,
	ResolveContentModerationInput,
	ResolveFraudInvestigationInput,
	ResolveTechnicalIssueInput,
	RevokePassportAdminInput,
} from "./admin.validation.js";
import { assertPackEditableForContentMutation } from "./admin-content.service.js";
import {
	issueTechnicalFailureRedoFromIssueAdmin,
	sanitizeScorecardForAdmin,
} from "./admin-interviews.service.js";
import { IN_SCOPE_ADMIN_REVIEW_TYPES } from "./admin-overview.service.js";

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

function roundTwo(value: number): number {
	return Math.round(value * 100) / 100;
}

export interface ReciprocalHighRatingAlert {
	pairKey: string;
	userIds: [string, string];
	directionACount: number;
	directionBCount: number;
	mutualHighScoreCount: number;
	averageMutualScore: number;
}

/**
 * Pure anti-collusion detector (Doc §5.9): flags pairs of learners who repeatedly
 * exchange unusually high reciprocal peer ratings (>= minScoreThreshold in both directions).
 */
export function detectReciprocalHighPeerRatings(input: {
	scorecards: ReadonlyArray<{
		evaluatorUserId: string;
		candidateUserId: string | null;
		overallNormalized: number;
	}>;
	minScoreThreshold?: number;
	minMutualPairings?: number;
}): ReciprocalHighRatingAlert[] {
	const minScore = input.minScoreThreshold ?? 90;
	const minMutual = input.minMutualPairings ?? 2;

	const buckets = new Map<
		string,
		{
			userA: string;
			userB: string;
			aToBScores: number[];
			bToAScores: number[];
		}
	>();

	for (const card of input.scorecards) {
		if (!card.candidateUserId) continue;
		if (card.evaluatorUserId === card.candidateUserId) continue;
		if (card.overallNormalized < minScore) continue;

		const [userA, userB] =
			card.evaluatorUserId < card.candidateUserId
				? [card.evaluatorUserId, card.candidateUserId]
				: [card.candidateUserId, card.evaluatorUserId];
		const key = `${userA}:${userB}`;

		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = { userA, userB, aToBScores: [], bToAScores: [] };
			buckets.set(key, bucket);
		}
		if (card.evaluatorUserId === userA) {
			bucket.aToBScores.push(card.overallNormalized);
		} else {
			bucket.bToAScores.push(card.overallNormalized);
		}
	}

	const alerts: ReciprocalHighRatingAlert[] = [];
	for (const [pairKey, bucket] of buckets) {
		const mutualCount = Math.min(
			bucket.aToBScores.length,
			bucket.bToAScores.length,
		);
		if (mutualCount < minMutual) continue;

		const allScores = [...bucket.aToBScores, ...bucket.bToAScores];
		const avg =
			allScores.reduce((sum, s) => sum + s, 0) / Math.max(1, allScores.length);

		alerts.push({
			pairKey,
			userIds: [bucket.userA, bucket.userB],
			directionACount: bucket.aToBScores.length,
			directionBCount: bucket.bToAScores.length,
			mutualHighScoreCount: mutualCount,
			averageMutualScore: roundTwo(avg),
		});
	}

	alerts.sort(
		(a, b) =>
			b.mutualHighScoreCount - a.mutualHighScoreCount ||
			b.averageMutualScore - a.averageMutualScore,
	);
	return alerts;
}

/**
 * Enforces Doc §8.4: Passports are revoked, never deleted, and cannot be revoked twice.
 */
export function assertPassportRevocable(
	passport: Pick<ReadinessPassport, "id" | "status">,
): void {
	if (passport.status === "revoked") {
		throw new AppError(
			409,
			"PASSPORT_ALREADY_REVOKED",
			"This Readiness Passport has already been revoked.",
		);
	}
}

// ============================================================================
// Centralized Review Queue & Evidence / Decision History
// ============================================================================

export async function listCentralReviewsAdmin(query: ListCentralReviewsQuery) {
	const db = getDb();
	const conditions: SQL[] = [
		inArray(reviewRequests.requestType, [...IN_SCOPE_ADMIN_REVIEW_TYPES]),
	];

	if (query.requestType) {
		conditions.push(eq(reviewRequests.requestType, query.requestType));
	}
	if (query.status) {
		conditions.push(eq(reviewRequests.status, query.status));
	}
	if (query.assignedAdminId) {
		conditions.push(eq(reviewRequests.assignedAdminId, query.assignedAdminId));
	}
	if (query.submittedByUserId) {
		conditions.push(
			eq(reviewRequests.submittedByUserId, query.submittedByUserId),
		);
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(reviewRequests.reason, pattern),
			ilike(reviewRequests.targetType, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, items, openBreakdown] = await Promise.all([
		db.select({ total: count() }).from(reviewRequests).where(whereClause),
		db
			.select({
				review: reviewRequests,
				submitterName: users.fullName,
				submitterEmail: users.email,
			})
			.from(reviewRequests)
			.innerJoin(users, eq(reviewRequests.submittedByUserId, users.id))
			.where(whereClause)
			.orderBy(desc(reviewRequests.createdAt))
			.limit(query.limit)
			.offset(offset),
		db
			.select({
				requestType: reviewRequests.requestType,
				total: count(),
			})
			.from(reviewRequests)
			.where(
				and(
					inArray(reviewRequests.requestType, [...IN_SCOPE_ADMIN_REVIEW_TYPES]),
					inArray(reviewRequests.status, ["open", "in_review"]),
				),
			)
			.groupBy(reviewRequests.requestType),
	]);

	const openCountsByType: Record<string, number> = {};
	for (const row of openBreakdown) {
		openCountsByType[row.requestType] = Number(row.total);
	}

	return {
		summary: {
			openCountsByType,
		},
		items: items.map((r) => ({
			...r.review,
			submittedBy: {
				id: r.review.submittedByUserId,
				fullName: r.submitterName,
				email: r.submitterEmail,
			},
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function assignReviewRequestAdmin(
	actorAdminUserId: string,
	reviewRequestId: string,
	input: AssignReviewRequestInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [review] = await tx
			.select()
			.from(reviewRequests)
			.where(eq(reviewRequests.id, reviewRequestId))
			.for("update")
			.limit(1);

		if (!review) {
			throw new AppError(
				404,
				"REVIEW_REQUEST_NOT_FOUND",
				"Review request not found.",
			);
		}
		if (
			review.status === "resolved" ||
			review.status === "approved" ||
			review.status === "rejected"
		) {
			throw new AppError(
				409,
				"REVIEW_REQUEST_ALREADY_CLOSED",
				`Review request is already "${review.status}".`,
			);
		}

		const targetAdminId = input.assignedAdminId ?? actorAdminUserId;
		if (targetAdminId !== actorAdminUserId) {
			const [assignee] = await tx
				.select({ id: users.id, role: users.role })
				.from(users)
				.where(
					and(eq(users.id, targetAdminId), eq(users.role, "platform_admin")),
				)
				.limit(1);
			if (!assignee) {
				throw new AppError(
					404,
					"ADMIN_NOT_FOUND",
					"Assigned Platform Admin not found.",
				);
			}
		}

		const [updated] = await tx
			.update(reviewRequests)
			.set({
				assignedAdminId: targetAdminId,
				status: review.status === "open" ? "in_review" : review.status,
			})
			.where(eq(reviewRequests.id, review.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "review_request",
				targetId: review.id,
				action: "review_request.assigned",
				metadata: {
					requestType: review.requestType,
					assignedAdminId: targetAdminId,
				},
			},
			tx,
		);

		return updated ?? review;
	});
}

async function loadReviewTargetSnapshot(review: ReviewRequest) {
	const db = getDb();
	if (review.targetType === "scorecard") {
		const [card] = await db
			.select()
			.from(scorecards)
			.where(eq(scorecards.id, review.targetId))
			.limit(1);
		if (!card) return null;
		const corrections = await db
			.select()
			.from(scorecards)
			.where(eq(scorecards.supersedesId, card.id))
			.orderBy(asc(scorecards.submittedAt));
		return {
			scorecard: sanitizeScorecardForAdmin(card),
			corrections: corrections.map((c) => sanitizeScorecardForAdmin(c)),
		};
	}

	if (review.targetType === "quest_mission") {
		const [mission] = await db
			.select({
				id: questMissions.id,
				title: questMissions.title,
				missionType: questMissions.missionType,
				reviewStatus: questMissions.reviewStatus,
				validationStatus: questMissions.validationStatus,
				packId: questMissions.packId,
				packVersion: questMissions.packVersion,
			})
			.from(questMissions)
			.where(eq(questMissions.id, review.targetId))
			.limit(1);
		return mission ?? null;
	}

	if (review.targetType === "role_knowledge_chunk") {
		const [chunk] = await db
			.select()
			.from(roleKnowledgeChunks)
			.where(eq(roleKnowledgeChunks.id, review.targetId))
			.limit(1);
		return chunk ?? null;
	}

	if (review.targetType === "payment") {
		const [payment] = await db
			.select({
				id: payments.id,
				provider: payments.provider,
				providerRef: payments.providerRef,
				amountPoisha: payments.amountPoisha,
				currency: payments.currency,
				status: payments.status,
				settledAt: payments.settledAt,
			})
			.from(payments)
			.where(eq(payments.id, review.targetId))
			.limit(1);
		return payment ?? null;
	}

	if (review.targetType === "user") {
		const [u] = await db
			.select({
				id: users.id,
				fullName: users.fullName,
				email: users.email,
				role: users.role,
				status: users.status,
			})
			.from(users)
			.where(eq(users.id, review.targetId))
			.limit(1);
		return u ?? null;
	}

	if (review.targetType === "readiness_passport") {
		const [passport] = await db
			.select({
				id: readinessPassports.id,
				verificationCode: readinessPassports.verificationCode,
				status: readinessPassports.status,
				assessmentLevel: readinessPassports.assessmentLevel,
				issuedAt: readinessPassports.issuedAt,
				revokedAt: readinessPassports.revokedAt,
				revocationReason: readinessPassports.revocationReason,
			})
			.from(readinessPassports)
			.where(eq(readinessPassports.id, review.targetId))
			.limit(1);
		return passport ?? null;
	}

	return null;
}

export async function getReviewEvidenceAndHistoryAdmin(
	reviewRequestId: string,
) {
	const db = getDb();
	const [review] = await db
		.select()
		.from(reviewRequests)
		.where(eq(reviewRequests.id, reviewRequestId))
		.limit(1);

	if (!review) {
		throw new AppError(
			404,
			"REVIEW_REQUEST_NOT_FOUND",
			"Review request not found.",
		);
	}

	const userIds = [
		review.submittedByUserId,
		...(review.assignedAdminId ? [review.assignedAdminId] : []),
	];

	const [userRows, targetEvidence, decisionHistory] = await Promise.all([
		db
			.select({
				id: users.id,
				fullName: users.fullName,
				email: users.email,
				role: users.role,
			})
			.from(users)
			.where(inArray(users.id, userIds)),
		loadReviewTargetSnapshot(review),
		db
			.select()
			.from(auditLogs)
			.where(
				or(
					and(
						eq(auditLogs.targetType, "review_request"),
						eq(auditLogs.targetId, review.id),
					),
					and(
						eq(auditLogs.targetType, review.targetType),
						eq(auditLogs.targetId, review.targetId),
					),
				),
			)
			.orderBy(desc(auditLogs.createdAt))
			.limit(50),
	]);

	const userMap = new Map(userRows.map((u) => [u.id, u]));

	return {
		reviewRequest: review,
		submittedBy: userMap.get(review.submittedByUserId) ?? null,
		assignedAdmin: review.assignedAdminId
			? (userMap.get(review.assignedAdminId) ?? null)
			: null,
		targetEvidence,
		decisionHistory,
	};
}

// ============================================================================
// Technical Issue Review
// ============================================================================

export async function listTechnicalIssuesAdmin(
	query: ListTechnicalIssuesQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.status) {
		conditions.push(eq(interviewIssueReports.status, query.status));
	}
	if (query.category) {
		conditions.push(eq(interviewIssueReports.category, query.category));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(interviewIssueReports)
			.where(whereClause),
		db
			.select({
				issue: interviewIssueReports,
				reporterName: users.fullName,
				reporterEmail: users.email,
			})
			.from(interviewIssueReports)
			.innerJoin(users, eq(interviewIssueReports.reporterUserId, users.id))
			.where(whereClause)
			.orderBy(desc(interviewIssueReports.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r.issue,
			reporter: {
				id: r.issue.reporterUserId,
				fullName: r.reporterName,
				email: r.reporterEmail,
			},
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function resolveTechnicalIssueAdmin(
	actorAdminUserId: string,
	issueReportId: string,
	input: ResolveTechnicalIssueInput,
) {
	if (input.decision === "issue_redo") {
		return issueTechnicalFailureRedoFromIssueAdmin(
			actorAdminUserId,
			issueReportId,
			{
				reason: input.resolutionNote,
				peerMissingRole: input.peerMissingRole,
				makeupExpiryDays: input.makeupExpiryDays,
			},
		);
	}

	const db = getDb();
	const now = new Date();
	const nextStatus = input.decision === "dismiss" ? "dismissed" : "reviewed";

	return db.transaction(async (tx) => {
		const [issue] = await tx
			.select()
			.from(interviewIssueReports)
			.where(eq(interviewIssueReports.id, issueReportId))
			.for("update")
			.limit(1);

		if (!issue) {
			throw new AppError(
				404,
				"ISSUE_REPORT_NOT_FOUND",
				"Technical issue report not found.",
			);
		}

		const [updated] = await tx
			.update(interviewIssueReports)
			.set({ status: nextStatus })
			.where(eq(interviewIssueReports.id, issue.id))
			.returning();

		if (issue.reviewRequestId) {
			await tx
				.update(reviewRequests)
				.set({
					status: input.decision === "dismiss" ? "rejected" : "resolved",
					assignedAdminId: actorAdminUserId,
					resolutionNote: input.resolutionNote,
					resolvedAt: now,
				})
				.where(eq(reviewRequests.id, issue.reviewRequestId));
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "interview_issue_report",
				targetId: issue.id,
				action: `technical_issue.${nextStatus}`,
				metadata: {
					category: issue.category,
					resolutionNote: input.resolutionNote,
				},
			},
			tx,
		);

		return {
			mode: nextStatus,
			issue: updated ?? issue,
		};
	});
}

// ============================================================================
// Content Moderation
// ============================================================================

export async function createContentModerationTicketAdmin(
	actorAdminUserId: string,
	input: CreateContentModerationInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		if (input.targetType === "quest_mission") {
			const [m] = await tx
				.select({ id: questMissions.id })
				.from(questMissions)
				.where(eq(questMissions.id, input.targetId))
				.limit(1);
			if (!m) {
				throw new AppError(
					404,
					"MISSION_NOT_FOUND",
					"Quest mission not found.",
				);
			}
		} else {
			const [chunk] = await tx
				.select({ id: roleKnowledgeChunks.id })
				.from(roleKnowledgeChunks)
				.where(eq(roleKnowledgeChunks.id, input.targetId))
				.limit(1);
			if (!chunk) {
				throw new AppError(
					404,
					"CHUNK_NOT_FOUND",
					"Role Knowledge Pack chunk not found.",
				);
			}
		}

		const [ticket] = await tx
			.insert(reviewRequests)
			.values({
				requestType: "content_moderation",
				targetType: input.targetType,
				targetId: input.targetId,
				submittedByUserId: actorAdminUserId,
				assignedAdminId: actorAdminUserId,
				status: "open",
				reason: input.reason,
				payload: { severity: input.severity },
			})
			.returning();

		if (!ticket) {
			throw new AppError(
				500,
				"MODERATION_TICKET_FAILED",
				"Failed to create content moderation ticket.",
			);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "review_request",
				targetId: ticket.id,
				action: "content_moderation.flagged",
				metadata: {
					contentTargetType: input.targetType,
					contentTargetId: input.targetId,
					severity: input.severity,
				},
			},
			tx,
		);

		return ticket;
	});
}

export async function resolveContentModerationAdmin(
	actorAdminUserId: string,
	reviewRequestId: string,
	input: ResolveContentModerationInput,
) {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const [ticket] = await tx
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.id, reviewRequestId),
					eq(reviewRequests.requestType, "content_moderation"),
				),
			)
			.for("update")
			.limit(1);

		if (!ticket) {
			throw new AppError(
				404,
				"REVIEW_REQUEST_NOT_FOUND",
				"Content moderation ticket not found.",
			);
		}
		if (
			ticket.status === "resolved" ||
			ticket.status === "approved" ||
			ticket.status === "rejected"
		) {
			throw new AppError(
				409,
				"REVIEW_REQUEST_ALREADY_CLOSED",
				"This moderation ticket has already been closed.",
			);
		}

		if (
			input.decision === "archive_content" ||
			input.decision === "keep_approved"
		) {
			const nextReviewStatus =
				input.decision === "archive_content" ? "archived" : "approved";

			if (ticket.targetType === "quest_mission") {
				await tx
					.update(questMissions)
					.set({
						reviewStatus: nextReviewStatus,
						reviewedByUserId: actorAdminUserId,
						reviewedAt: now,
						reviewNote: input.resolutionNote,
					})
					.where(eq(questMissions.id, ticket.targetId));
			} else if (ticket.targetType === "role_knowledge_chunk") {
				const [chunk] = await tx
					.select()
					.from(roleKnowledgeChunks)
					.where(eq(roleKnowledgeChunks.id, ticket.targetId))
					.limit(1);
				if (chunk) {
					const [pack] = await tx
						.select()
						.from(roleKnowledgePacks)
						.where(eq(roleKnowledgePacks.id, chunk.packId))
						.limit(1);
					if (pack) {
						assertPackEditableForContentMutation(pack);
					}
					await tx
						.update(roleKnowledgeChunks)
						.set({
							metadata: {
								...chunk.metadata,
								reviewStatus: nextReviewStatus,
							},
						})
						.where(eq(roleKnowledgeChunks.id, chunk.id));
				}
			}
		}

		const nextTicketStatus =
			input.decision === "reject_report" ? "rejected" : "resolved";

		const [updatedTicket] = await tx
			.update(reviewRequests)
			.set({
				status: nextTicketStatus,
				assignedAdminId: actorAdminUserId,
				resolutionNote: input.resolutionNote,
				resolvedAt: now,
			})
			.where(eq(reviewRequests.id, ticket.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: ticket.targetType,
				targetId: ticket.targetId,
				action: `content_moderation.${input.decision}`,
				metadata: {
					reviewRequestId: ticket.id,
					resolutionNote: input.resolutionNote,
				},
			},
			tx,
		);

		return updatedTicket ?? ticket;
	});
}

// ============================================================================
// Fraud Detection, Investigations & Readiness Passport Revocation
// ============================================================================

export async function getFraudAlertsAdmin(asOfDate: Date = new Date()) {
	const db = getDb();
	const windowStartUtc = startOfDhakaDateUtc(
		addDaysToDateKey(getDhakaDateString(asOfDate), -27),
	);

	const [recentPeerCards, riskPayments, openInvestigations] = await Promise.all(
		[
			db
				.select({
					evaluatorUserId: scorecards.evaluatorUserId,
					candidateUserId: scorecards.candidateUserId,
					overallNormalized: scorecards.overallNormalized,
				})
				.from(scorecards)
				.where(
					and(
						eq(scorecards.scorecardType, "peer"),
						gte(scorecards.submittedAt, windowStartUtc),
					),
				),
			db
				.select({
					id: payments.id,
					userId: payments.userId,
					providerRef: payments.providerRef,
					amountPoisha: payments.amountPoisha,
					createdAt: payments.createdAt,
					metadata: payments.metadata,
				})
				.from(payments)
				.where(
					and(
						eq(payments.status, "pending"),
						sql`(${payments.metadata}->>'riskReviewRequired') = 'true'`,
					),
				)
				.orderBy(desc(payments.createdAt))
				.limit(50),
			db
				.select()
				.from(reviewRequests)
				.where(
					and(
						eq(reviewRequests.requestType, "fraud_investigation"),
						inArray(reviewRequests.status, ["open", "in_review"]),
					),
				)
				.orderBy(desc(reviewRequests.createdAt))
				.limit(50),
		],
	);

	const reciprocalRatingAlerts = detectReciprocalHighPeerRatings({
		scorecards: recentPeerCards.map((c) => ({
			evaluatorUserId: c.evaluatorUserId,
			candidateUserId: c.candidateUserId,
			overallNormalized: Number(c.overallNormalized),
		})),
		minScoreThreshold: 90,
		minMutualPairings: 2,
	});

	const involvedUserIds = Array.from(
		new Set(reciprocalRatingAlerts.flatMap((a) => a.userIds)),
	);
	const involvedUsers =
		involvedUserIds.length > 0
			? await db
					.select({
						id: users.id,
						fullName: users.fullName,
						email: users.email,
					})
					.from(users)
					.where(inArray(users.id, involvedUserIds))
			: [];
	const userMap = new Map(involvedUsers.map((u) => [u.id, u]));

	return {
		asOfDate: asOfDate.toISOString(),
		reciprocalHighRatingAlerts: reciprocalRatingAlerts.map((a) => ({
			...a,
			users: a.userIds.map(
				(uid) =>
					userMap.get(uid) ?? { id: uid, fullName: "Unknown", email: null },
			),
		})),
		riskHeldPayments: riskPayments.map((p) => ({
			id: p.id,
			userId: p.userId,
			providerRef: p.providerRef,
			amountPoisha: p.amountPoisha,
			riskTitle:
				typeof p.metadata?.riskTitle === "string"
					? p.metadata.riskTitle
					: "Risk hold",
			createdAt: p.createdAt,
		})),
		openInvestigations,
	};
}

export async function createFraudInvestigationAdmin(
	actorAdminUserId: string,
	input: CreateFraudInvestigationInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [targetUser] = await tx
			.select({ id: users.id })
			.from(users)
			.where(eq(users.id, input.targetUserId))
			.limit(1);
		if (!targetUser) {
			throw new AppError(404, "USER_NOT_FOUND", "Target user not found.");
		}

		const [ticket] = await tx
			.insert(reviewRequests)
			.values({
				requestType: "fraud_investigation",
				targetType: "user",
				targetId: input.targetUserId,
				submittedByUserId: actorAdminUserId,
				assignedAdminId: actorAdminUserId,
				status: "in_review",
				reason: input.reason,
				payload: {
					category: input.category,
					evidenceRefs: input.evidenceRefs,
				},
			})
			.returning();

		if (!ticket) {
			throw new AppError(
				500,
				"FRAUD_TICKET_CREATE_FAILED",
				"Failed to open fraud investigation.",
			);
		}

		await recordAuditLog(
			{
				category: "security",
				actorUserId: actorAdminUserId,
				targetType: "review_request",
				targetId: ticket.id,
				action: "fraud_investigation.opened",
				metadata: {
					targetUserId: input.targetUserId,
					category: input.category,
				},
			},
			tx,
		);

		return ticket;
	});
}

export async function resolveFraudInvestigationAdmin(
	actorAdminUserId: string,
	reviewRequestId: string,
	input: ResolveFraudInvestigationInput,
) {
	const db = getDb();
	const now = new Date();
	let suspendedUserId: string | null = null;

	const result = await db.transaction(async (tx) => {
		const [ticket] = await tx
			.select()
			.from(reviewRequests)
			.where(
				and(
					eq(reviewRequests.id, reviewRequestId),
					eq(reviewRequests.requestType, "fraud_investigation"),
				),
			)
			.for("update")
			.limit(1);

		if (!ticket) {
			throw new AppError(
				404,
				"REVIEW_REQUEST_NOT_FOUND",
				"Fraud investigation ticket not found.",
			);
		}
		if (ticket.status === "resolved" || ticket.status === "rejected") {
			throw new AppError(
				409,
				"REVIEW_REQUEST_ALREADY_CLOSED",
				"This fraud investigation is already closed.",
			);
		}

		let revokedPassportId: string | null = null;

		if (input.decision === "confirm_fraud") {
			if (input.action === "suspend_user" && ticket.targetType === "user") {
				if (ticket.targetId === actorAdminUserId) {
					throw new AppError(
						403,
						"SELF_MODIFICATION_FORBIDDEN",
						"Cannot suspend your own account.",
					);
				}
				await tx
					.update(users)
					.set({ status: "suspended" })
					.where(eq(users.id, ticket.targetId));
				suspendedUserId = ticket.targetId;
			} else if (input.action === "revoke_passport") {
				const targetPassportId = input.passportId;
				if (!targetPassportId) {
					throw new AppError(
						422,
						"PASSPORT_ID_REQUIRED",
						"Provide passportId when action is 'revoke_passport'.",
					);
				}
				const [passport] = await tx
					.select()
					.from(readinessPassports)
					.where(eq(readinessPassports.id, targetPassportId))
					.for("update")
					.limit(1);
				if (!passport) {
					throw new AppError(
						404,
						"PASSPORT_NOT_FOUND",
						"Readiness Passport not found.",
					);
				}
				assertPassportRevocable(passport);

				await tx
					.update(readinessPassports)
					.set({
						status: "revoked",
						revokedAt: now,
						revokedBy: actorAdminUserId,
						revocationReason: input.resolutionNote,
					})
					.where(eq(readinessPassports.id, passport.id));
				revokedPassportId = passport.id;

				await recordAuditLog(
					{
						category: "credential_revocation",
						actorUserId: actorAdminUserId,
						targetType: "readiness_passport",
						targetId: passport.id,
						action: "readiness_passport.revoked_fraud",
						metadata: {
							reviewRequestId: ticket.id,
							verificationCode: passport.verificationCode,
							revocationReason: input.resolutionNote,
						},
					},
					tx,
				);
			} else if (
				input.action === "adjust_practice_credits" &&
				input.enrollmentId &&
				input.practiceCreditDelta !== undefined
			) {
				const [enrollment] = await tx
					.select()
					.from(enrollments)
					.where(eq(enrollments.id, input.enrollmentId))
					.for("update")
					.limit(1);
				if (!enrollment) {
					throw new AppError(
						404,
						"ENROLLMENT_NOT_FOUND",
						"Enrollment not found for practice credit adjustment.",
					);
				}
				const nextBalance = Math.max(
					0,
					enrollment.practiceCredits + input.practiceCreditDelta,
				);
				await tx
					.update(enrollments)
					.set({ practiceCredits: nextBalance })
					.where(eq(enrollments.id, enrollment.id));

				await tx.insert(practiceCreditLedger).values({
					enrollmentId: enrollment.id,
					userId: enrollment.userId,
					eventType: "admin_adjustment",
					delta: nextBalance - enrollment.practiceCredits,
					balanceAfter: nextBalance,
					idempotencyKey: `fraud-adj:${ticket.id}:${crypto.randomUUID()}`,
					note: input.resolutionNote,
				});
			}
		}

		const [updated] = await tx
			.update(reviewRequests)
			.set({
				status: input.decision === "dismiss" ? "rejected" : "resolved",
				assignedAdminId: actorAdminUserId,
				resolutionNote: input.resolutionNote,
				resolvedAt: now,
			})
			.where(eq(reviewRequests.id, ticket.id))
			.returning();

		await recordAuditLog(
			{
				category: "security",
				actorUserId: actorAdminUserId,
				targetType: "review_request",
				targetId: ticket.id,
				action: `fraud_investigation.${input.decision}`,
				metadata: {
					action: input.action,
					revokedPassportId,
					suspendedUserId,
					resolutionNote: input.resolutionNote,
				},
			},
			tx,
		);

		return {
			reviewRequest: updated ?? ticket,
			actionTaken: input.decision === "confirm_fraud" ? input.action : "none",
			revokedPassportId,
		};
	});

	if (suspendedUserId) {
		await revokeAllUserSessions(suspendedUserId);
	}

	return result;
}

// ============================================================================
// Readiness Passports Directory & Auditable Revocation (Doc §8.4)
// ============================================================================

export async function listPassportsAdmin(query: ListAdminPassportsQuery) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.status) {
		conditions.push(eq(readinessPassports.status, query.status));
	}
	if (query.careerTrackId) {
		conditions.push(eq(readinessPassports.careerTrackId, query.careerTrackId));
	}
	if (query.userId) {
		conditions.push(eq(readinessPassports.userId, query.userId));
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(readinessPassports.verificationCode, pattern),
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(readinessPassports)
			.innerJoin(users, eq(readinessPassports.userId, users.id))
			.where(whereClause),
		db
			.select({
				id: readinessPassports.id,
				enrollmentId: readinessPassports.enrollmentId,
				userId: readinessPassports.userId,
				learnerName: users.fullName,
				learnerEmail: users.email,
				careerTrackId: readinessPassports.careerTrackId,
				careerTrackName: careerTracks.name,
				verificationCode: readinessPassports.verificationCode,
				status: readinessPassports.status,
				mentorScoreSnapshot: readinessPassports.mentorScoreSnapshot,
				assessmentLevel: readinessPassports.assessmentLevel,
				completedInterviewsCount: readinessPassports.completedInterviewsCount,
				issuedAt: readinessPassports.issuedAt,
				expiresAt: readinessPassports.expiresAt,
				revokedAt: readinessPassports.revokedAt,
				revocationReason: readinessPassports.revocationReason,
			})
			.from(readinessPassports)
			.innerJoin(users, eq(readinessPassports.userId, users.id))
			.innerJoin(
				careerTracks,
				eq(readinessPassports.careerTrackId, careerTracks.id),
			)
			.where(whereClause)
			.orderBy(desc(readinessPassports.issuedAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r,
			mentorScoreSnapshot: Number(r.mentorScoreSnapshot),
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function revokeReadinessPassportAdmin(
	actorAdminUserId: string,
	passportId: string,
	input: RevokePassportAdminInput,
) {
	const db = getDb();
	const now = new Date();

	return db.transaction(async (tx) => {
		const [passport] = await tx
			.select()
			.from(readinessPassports)
			.where(eq(readinessPassports.id, passportId))
			.for("update")
			.limit(1);

		if (!passport) {
			throw new AppError(
				404,
				"PASSPORT_NOT_FOUND",
				"Readiness Passport not found.",
			);
		}
		assertPassportRevocable(passport);

		const [updated] = await tx
			.update(readinessPassports)
			.set({
				status: "revoked",
				revokedAt: now,
				revokedBy: actorAdminUserId,
				revocationReason: input.revocationReason,
			})
			.where(eq(readinessPassports.id, passport.id))
			.returning();

		await recordAuditLog(
			{
				category: "credential_revocation",
				actorUserId: actorAdminUserId,
				targetType: "readiness_passport",
				targetId: passport.id,
				action: "readiness_passport.revoked",
				metadata: {
					userId: passport.userId,
					enrollmentId: passport.enrollmentId,
					verificationCode: passport.verificationCode,
					previousStatus: passport.status,
					revocationReason: input.revocationReason,
				},
			},
			tx,
		);

		return updated ?? passport;
	});
}

export const adminReviewsService = {
	listCentralReviewsAdmin,
	assignReviewRequestAdmin,
	getReviewEvidenceAndHistoryAdmin,
	listTechnicalIssuesAdmin,
	resolveTechnicalIssueAdmin,
	createContentModerationTicketAdmin,
	resolveContentModerationAdmin,
	getFraudAlertsAdmin,
	createFraudInvestigationAdmin,
	resolveFraudInvestigationAdmin,
	listPassportsAdmin,
	revokeReadinessPassportAdmin,
};
