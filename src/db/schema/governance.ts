import { sql } from "drizzle-orm";
import {
	boolean,
	index,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { immutableTimestamps, timestamps } from "../columns.js";
import { users } from "./auth.js";

export const reviewRequestTypeEnum = pgEnum("review_request_type", [
	"job_approval",
	"recruiter_verification",
	"mentor_screening",
	"score_dispute",
	"extended_pause",
	"subscription_extension",
	"job_report",
	"user_report",
	"payment_risk_review",
	"technical_issue",
	"content_moderation",
	"fraud_investigation",
	"scorecard_correction",
]);

export const adminNotificationSeverityEnum = pgEnum(
	"admin_notification_severity",
	["info", "warning", "critical"],
);

export const reviewRequestStatusEnum = pgEnum("review_request_status", [
	"open",
	"in_review",
	"approved",
	"changes_requested",
	"rejected",
	"resolved",
]);

export const auditLogCategoryEnum = pgEnum("audit_log_category", [
	"admin_action",
	"learner_activity",
	"security",
	"score_correction",
	"credential_revocation",
	"ai_gateway",
	"notification",
	"practice_credit",
	"pass_extension",
]);

export const reviewRequests = pgTable(
	"review_requests",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		requestType: reviewRequestTypeEnum("request_type").notNull(),
		targetType: varchar("target_type", { length: 64 }).notNull(),
		targetId: uuid("target_id").notNull(),
		submittedByUserId: uuid("submitted_by_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		status: reviewRequestStatusEnum("status").default("open").notNull(),
		reason: text("reason").notNull(),
		payload: jsonb("payload")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		assignedAdminId: uuid("assigned_admin_id").references(() => users.id, {
			onDelete: "set null",
		}),
		resolutionNote: text("resolution_note"),
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		index("review_requests_status_type_idx").on(
			table.status,
			table.requestType,
		),
		index("review_requests_target_idx").on(table.targetType, table.targetId),
		index("review_requests_submitter_idx").on(table.submittedByUserId),
	],
);

// Append-only operational log: never store secrets, JWTs, or raw PII in metadata.
export const auditLogs = pgTable(
	"audit_logs",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		category: auditLogCategoryEnum("category").notNull(),
		actorUserId: uuid("actor_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		targetType: varchar("target_type", { length: 64 }).notNull(),
		targetId: uuid("target_id"),
		action: varchar("action", { length: 120 }).notNull(),
		metadata: jsonb("metadata")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		...immutableTimestamps,
	},
	(table) => [
		index("audit_logs_category_created_idx").on(
			table.category,
			table.createdAt,
		),
		index("audit_logs_target_idx").on(table.targetType, table.targetId),
		index("audit_logs_actor_idx").on(table.actorUserId),
	],
);

export const adminNotifications = pgTable(
	"admin_notifications",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		// Null means broadcast to all Platform Admins; set UUID targets a specific Platform Admin.
		recipientUserId: uuid("recipient_user_id").references(() => users.id, {
			onDelete: "cascade",
		}),
		severity: adminNotificationSeverityEnum("severity")
			.default("info")
			.notNull(),
		category: varchar("category", { length: 64 }).notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		message: text("message").notNull(),
		targetType: varchar("target_type", { length: 64 }),
		targetId: uuid("target_id"),
		dedupeKey: varchar("dedupe_key", { length: 160 }),
		metadata: jsonb("metadata")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		isRead: boolean("is_read").default(false).notNull(),
		readAt: timestamp("read_at", { withTimezone: true }),
		readByUserId: uuid("read_by_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		...timestamps,
	},
	(table) => [
		uniqueIndex("admin_notifications_dedupe_key_unique")
			.on(table.dedupeKey)
			.where(sql`${table.dedupeKey} IS NOT NULL`),
		index("admin_notifications_read_severity_created_idx").on(
			table.isRead,
			table.severity,
			table.createdAt,
		),
		index("admin_notifications_recipient_read_idx").on(
			table.recipientUserId,
			table.isRead,
		),
		index("admin_notifications_target_idx").on(
			table.targetType,
			table.targetId,
		),
		index("admin_notifications_read_by_idx").on(table.readByUserId),
	],
);

export const mentorNotifications = pgTable(
	"mentor_notifications",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		mentorUserId: uuid("mentor_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		severity: adminNotificationSeverityEnum("severity")
			.default("info")
			.notNull(),
		category: varchar("category", { length: 64 }).notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		message: text("message").notNull(),
		targetType: varchar("target_type", { length: 64 }),
		targetId: uuid("target_id"),
		dedupeKey: varchar("dedupe_key", { length: 160 }),
		metadata: jsonb("metadata")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		isRead: boolean("is_read").default(false).notNull(),
		readAt: timestamp("read_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("mentor_notifications_mentor_dedupe_unique")
			.on(table.mentorUserId, table.dedupeKey)
			.where(sql`${table.dedupeKey} IS NOT NULL`),
		index("mentor_notifications_mentor_read_created_idx").on(
			table.mentorUserId,
			table.isRead,
			table.createdAt,
		),
		index("mentor_notifications_target_idx").on(
			table.targetType,
			table.targetId,
		),
	],
);

export type ReviewRequest = typeof reviewRequests.$inferSelect;
export type NewReviewRequest = typeof reviewRequests.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
export type AdminNotification = typeof adminNotifications.$inferSelect;
export type NewAdminNotification = typeof adminNotifications.$inferInsert;
export type MentorNotification = typeof mentorNotifications.$inferSelect;
export type NewMentorNotification = typeof mentorNotifications.$inferInsert;
