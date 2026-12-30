import {
	and,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import { adminNotifications, auditLogs } from "../../db/schema/governance.js";
import { configurations } from "../../db/schema/scoring.js";
import { AppError } from "../../utils/app-error.js";
import {
	addDaysToDateKey,
	getDhakaDateString,
	startOfDhakaDateUtc,
} from "../../utils/dhaka-date.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	getActiveConfiguration,
	publishConfigurationVersion,
} from "../configuration/configuration.service.js";
import {
	type ConfigType,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../configuration/configuration.validation.js";
import type {
	ListAdminNotificationsQuery,
	ListConfigVersionHistoryQuery,
	SettingsScopeQuery,
	UpdatePrepAndInterviewRulesInput,
	UpdateScoringSettingsInput,
	UpdateThresholdSettingsInput,
} from "./admin.validation.js";
import { getAdministrativeAttentionItems } from "./admin-overview.service.js";

export interface RolePermissionEntry {
	role: "platform_admin" | "mentor" | "learner" | "recruiter";
	displayName: string;
	selfRegistrationAllowed: boolean;
	dataScope: string;
	capabilities: string[];
}

export function buildRolePermissionMatrix(): RolePermissionEntry[] {
	return [
		{
			role: "platform_admin",
			displayName: "Platform Admin",
			selfRegistrationAllowed: false,
			dataScope:
				"Centralized single-tenant governance across all Pathvani modules",
			capabilities: [
				"users.manage",
				"mentors.screen_and_calibrate",
				"batches.manage_and_reassign",
				"squads_and_interviews.manage",
				"tracks_and_rkp.manage_and_import",
				"ai_content.review_and_publish",
				"reviews_disputes_and_fraud.resolve",
				"passports.revoke",
				"payments_refunds_and_payouts.manage",
				"configurations.version_and_publish",
				"audit_logs.inspect",
			],
		},
		{
			role: "mentor",
			displayName: "Mentor",
			selfRegistrationAllowed: false,
			dataScope: "Assigned/booked learners and own availability slots only",
			capabilities: [
				"mentor_slots.manage",
				"professional_interviews.conduct",
				"mentor_scorecards.submit",
				"calibration.participate",
			],
		},
		{
			role: "learner",
			displayName: "Learner",
			selfRegistrationAllowed: true,
			dataScope:
				"Strictly own private enrollments, assessments, CV, and scorecards",
			capabilities: [
				"career_track.select_and_diagnose",
				"pass.purchase_and_request_refund",
				"sprint.plan_and_pause",
				"career_quest.practice_and_checkpoints",
				"peer_interviews.participate",
				"professional_interviews.book_when_unlocked",
				"scorecards.dispute",
			],
		},
		{
			role: "recruiter",
			displayName: "Recruiter",
			selfRegistrationAllowed: false,
			dataScope:
				"Own company job posts and authorized applicant submissions only (excluded from Platform Admin Dashboard Phase 1)",
			capabilities: [
				"company_jobs.manage_when_verified",
				"applications.review_own_company",
			],
		},
	];
}

async function safeGetActiveConfig<T extends ConfigType>(
	configType: T,
	careerTrackId: string | null,
) {
	try {
		const cfg = await getActiveConfiguration(configType, careerTrackId);
		return {
			configId: cfg.id,
			version: cfg.version,
			careerTrackId: cfg.careerTrackId,
			effectiveFrom: cfg.effectiveFrom,
			payload: cfg.payload,
		};
	} catch {
		return {
			configId: null,
			version: 0,
			careerTrackId: null,
			effectiveFrom: null,
			payload: DEFAULT_CONFIGURATION_PAYLOADS[configType],
		};
	}
}

// ============================================================================
// Domain Settings: Scoring, Thresholds, Rules & Version History
// ============================================================================

export async function getScoringSettingsAdmin(query: SettingsScopeQuery) {
	const trackId = query.careerTrackId ?? null;
	const [scoringWeights, freshnessRules] = await Promise.all([
		safeGetActiveConfig("scoring_weights", trackId),
		safeGetActiveConfig("freshness_rules", trackId),
	]);
	return {
		careerTrackId: trackId,
		scoringWeights,
		freshnessRules,
	};
}

export async function updateScoringSettingsAdmin(
	actorAdminUserId: string,
	input: UpdateScoringSettingsInput,
) {
	const trackId = input.careerTrackId ?? null;
	const published: Record<string, unknown> = {};

	if (input.scoringWeights) {
		published.scoringWeights = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "scoring_weights",
				careerTrackId: trackId,
				payload: input.scoringWeights,
				...(input.effectiveFrom ? { effectiveFrom: input.effectiveFrom } : {}),
			},
		);
	}
	if (input.freshnessRules) {
		published.freshnessRules = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "freshness_rules",
				careerTrackId: trackId,
				payload: input.freshnessRules,
				...(input.effectiveFrom ? { effectiveFrom: input.effectiveFrom } : {}),
			},
		);
	}

	return published;
}

export async function getThresholdSettingsAdmin(query: SettingsScopeQuery) {
	const trackId = query.careerTrackId ?? null;
	const unlockThresholds = await safeGetActiveConfig(
		"unlock_thresholds",
		trackId,
	);
	return {
		careerTrackId: trackId,
		unlockThresholds,
	};
}

export async function updateThresholdSettingsAdmin(
	actorAdminUserId: string,
	input: UpdateThresholdSettingsInput,
) {
	return publishConfigurationVersion(actorAdminUserId, {
		configType: "unlock_thresholds",
		careerTrackId: input.careerTrackId ?? null,
		payload: input.unlockThresholds,
		...(input.effectiveFrom ? { effectiveFrom: input.effectiveFrom } : {}),
	});
}

export async function getPrepAndInterviewRulesAdmin(query: SettingsScopeQuery) {
	const trackId = query.careerTrackId ?? null;
	const [
		pauseLimits,
		practiceCredits,
		careerQuestRules,
		xpCaps,
		aiLimits,
		mentorCompensation,
		adminNotificationRules,
	] = await Promise.all([
		safeGetActiveConfig("pause_limits", trackId),
		safeGetActiveConfig("practice_credits", trackId),
		safeGetActiveConfig("career_quest_rules", trackId),
		safeGetActiveConfig("xp_caps", trackId),
		safeGetActiveConfig("ai_limits", trackId),
		safeGetActiveConfig("mentor_compensation", trackId),
		safeGetActiveConfig("admin_notification_rules", trackId),
	]);

	return {
		careerTrackId: trackId,
		pauseLimits,
		practiceCredits,
		careerQuestRules,
		xpCaps,
		aiLimits,
		mentorCompensation,
		adminNotificationRules,
	};
}

export async function updatePrepAndInterviewRulesAdmin(
	actorAdminUserId: string,
	input: UpdatePrepAndInterviewRulesInput,
) {
	const trackId = input.careerTrackId ?? null;
	const effective = input.effectiveFrom
		? { effectiveFrom: input.effectiveFrom }
		: {};
	const published: Record<string, unknown> = {};

	if (input.pauseLimits) {
		published.pauseLimits = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "pause_limits",
				careerTrackId: trackId,
				payload: input.pauseLimits,
				...effective,
			},
		);
	}
	if (input.practiceCredits) {
		published.practiceCredits = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "practice_credits",
				careerTrackId: trackId,
				payload: input.practiceCredits,
				...effective,
			},
		);
	}
	if (input.careerQuestRules) {
		published.careerQuestRules = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "career_quest_rules",
				careerTrackId: trackId,
				payload: input.careerQuestRules,
				...effective,
			},
		);
	}
	if (input.xpCaps) {
		published.xpCaps = await publishConfigurationVersion(actorAdminUserId, {
			configType: "xp_caps",
			careerTrackId: trackId,
			payload: input.xpCaps,
			...effective,
		});
	}
	if (input.aiLimits) {
		published.aiLimits = await publishConfigurationVersion(actorAdminUserId, {
			configType: "ai_limits",
			careerTrackId: trackId,
			payload: input.aiLimits,
			...effective,
		});
	}
	if (input.mentorCompensation) {
		published.mentorCompensation = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "mentor_compensation",
				careerTrackId: trackId,
				payload: input.mentorCompensation,
				...effective,
			},
		);
	}
	if (input.adminNotificationRules) {
		published.adminNotificationRules = await publishConfigurationVersion(
			actorAdminUserId,
			{
				configType: "admin_notification_rules",
				careerTrackId: trackId,
				payload: input.adminNotificationRules,
				...effective,
			},
		);
	}

	return published;
}

export async function listConfigVersionHistoryAdmin(
	query: ListConfigVersionHistoryQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.configType) {
		conditions.push(eq(configurations.configType, query.configType));
	}
	if (query.careerTrackId) {
		conditions.push(eq(configurations.careerTrackId, query.careerTrackId));
	}
	if (query.isActive !== undefined) {
		conditions.push(eq(configurations.isActive, query.isActive));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(configurations).where(whereClause),
		db
			.select({
				config: configurations,
				creatorName: users.fullName,
				creatorEmail: users.email,
			})
			.from(configurations)
			.leftJoin(users, eq(configurations.createdBy, users.id))
			.where(whereClause)
			.orderBy(desc(configurations.createdAt), desc(configurations.version))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r.config,
			createdByUser: r.config.createdBy
				? {
						id: r.config.createdBy,
						fullName: r.creatorName ?? "Unknown",
						email: r.creatorEmail ?? null,
					}
				: null,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

// ============================================================================
// Role & Permission Matrix + Audit Logs Summary
// ============================================================================

export async function getRolesAndPermissionsAdmin() {
	const db = getDb();
	const roleCounts = await db
		.select({
			role: users.role,
			total: count(),
			activeCount: sql<number>`COUNT(*) FILTER (WHERE ${users.status} = 'active')`,
			suspendedCount: sql<number>`COUNT(*) FILTER (WHERE ${users.status} = 'suspended')`,
			pendingInviteCount: sql<number>`COUNT(*) FILTER (WHERE ${users.status} = 'pending_invite')`,
		})
		.from(users)
		.where(isNull(users.deletedAt))
		.groupBy(users.role);

	const countMap = new Map(roleCounts.map((r) => [r.role, r]));
	const matrix = buildRolePermissionMatrix();

	return {
		roles: matrix.map((entry) => {
			const stats = countMap.get(entry.role);
			return {
				...entry,
				counts: {
					total: Number(stats?.total ?? 0),
					active: Number(stats?.activeCount ?? 0),
					suspended: Number(stats?.suspendedCount ?? 0),
					pendingInvite: Number(stats?.pendingInviteCount ?? 0),
				},
			};
		}),
	};
}

export async function getAuditLogsSummaryAdmin(asOfDate: Date = new Date()) {
	const db = getDb();
	const start7dUtc = startOfDhakaDateUtc(
		addDaysToDateKey(getDhakaDateString(asOfDate), -6),
	);

	const [byCategory, recentCritical] = await Promise.all([
		db
			.select({
				category: auditLogs.category,
				totalLast7Days: count(),
			})
			.from(auditLogs)
			.where(gte(auditLogs.createdAt, start7dUtc))
			.groupBy(auditLogs.category),
		db
			.select()
			.from(auditLogs)
			.where(
				inArray(auditLogs.category, [
					"security",
					"score_correction",
					"credential_revocation",
					"pass_extension",
				]),
			)
			.orderBy(desc(auditLogs.createdAt))
			.limit(20),
	]);

	const countsByCategory: Record<string, number> = {};
	for (const row of byCategory) {
		countsByCategory[row.category] = Number(row.totalLast7Days);
	}

	return {
		windowDays: 7,
		countsByCategory,
		recentSensitiveEvents: recentCritical,
	};
}

// ============================================================================
// Administrative Notifications (Persisted `admin_notifications`)
// ============================================================================

export async function listAdminNotificationsAdmin(
	adminUserId: string,
	query: ListAdminNotificationsQuery,
) {
	const db = getDb();
	const recipientScope = or(
		isNull(adminNotifications.recipientUserId),
		eq(adminNotifications.recipientUserId, adminUserId),
	) as SQL;

	const conditions: SQL[] = [recipientScope];
	if (query.severity) {
		conditions.push(eq(adminNotifications.severity, query.severity));
	}
	if (query.category) {
		conditions.push(eq(adminNotifications.category, query.category));
	}
	if (query.isRead !== undefined) {
		conditions.push(eq(adminNotifications.isRead, query.isRead));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, unreadRows, items] = await Promise.all([
		db.select({ total: count() }).from(adminNotifications).where(whereClause),
		db
			.select({ total: count() })
			.from(adminNotifications)
			.where(and(recipientScope, eq(adminNotifications.isRead, false))),
		db
			.select()
			.from(adminNotifications)
			.where(whereClause)
			.orderBy(desc(adminNotifications.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		unreadCount: Number(unreadRows[0]?.total ?? 0),
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function syncAdminNotificationsFromAttentionAdmin(
	actorAdminUserId: string,
) {
	const db = getDb();
	const attention = await getAdministrativeAttentionItems();

	let insertedCount = 0;
	for (const item of attention.items) {
		const inserted = await db
			.insert(adminNotifications)
			.values({
				recipientUserId: null,
				severity: item.severity,
				category: item.category,
				title: item.title,
				message: item.message,
				targetType: item.targetType,
				targetId: item.targetId,
				dedupeKey: item.dedupeKey,
				metadata: item.metadata,
				isRead: false,
			})
			.onConflictDoNothing({ target: adminNotifications.dedupeKey })
			.returning({ id: adminNotifications.id });
		if (inserted[0]) {
			insertedCount += 1;
		}
	}

	await recordAuditLog({
		category: "notification",
		actorUserId: actorAdminUserId,
		targetType: "admin_notification",
		targetId: null,
		action: "admin_notifications.synced",
		metadata: {
			evaluatedAttentionItems: attention.total,
			insertedCount,
		},
	});

	return {
		evaluatedAttentionItems: attention.total,
		insertedCount,
	};
}

export async function markAdminNotificationReadAdmin(
	actorAdminUserId: string,
	notificationId: string,
) {
	const db = getDb();
	const now = new Date();
	const [updated] = await db
		.update(adminNotifications)
		.set({
			isRead: true,
			readAt: now,
			readByUserId: actorAdminUserId,
		})
		.where(
			and(
				eq(adminNotifications.id, notificationId),
				or(
					isNull(adminNotifications.recipientUserId),
					eq(adminNotifications.recipientUserId, actorAdminUserId),
				),
			),
		)
		.returning();

	if (!updated) {
		throw new AppError(
			404,
			"NOTIFICATION_NOT_FOUND",
			"Administrative notification not found.",
		);
	}

	return updated;
}

export async function markAllAdminNotificationsReadAdmin(
	actorAdminUserId: string,
) {
	const db = getDb();
	const now = new Date();
	const updated = await db
		.update(adminNotifications)
		.set({
			isRead: true,
			readAt: now,
			readByUserId: actorAdminUserId,
		})
		.where(
			and(
				eq(adminNotifications.isRead, false),
				or(
					isNull(adminNotifications.recipientUserId),
					eq(adminNotifications.recipientUserId, actorAdminUserId),
				),
			),
		)
		.returning({ id: adminNotifications.id });

	return { markedReadCount: updated.length };
}

export const adminSettingsService = {
	getScoringSettingsAdmin,
	updateScoringSettingsAdmin,
	getThresholdSettingsAdmin,
	updateThresholdSettingsAdmin,
	getPrepAndInterviewRulesAdmin,
	updatePrepAndInterviewRulesAdmin,
	listConfigVersionHistoryAdmin,
	getRolesAndPermissionsAdmin,
	getAuditLogsSummaryAdmin,
	listAdminNotificationsAdmin,
	syncAdminNotificationsFromAttentionAdmin,
	markAdminNotificationReadAdmin,
	markAllAdminNotificationsReadAdmin,
};
