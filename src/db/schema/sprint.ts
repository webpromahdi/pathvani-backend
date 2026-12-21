import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { careerTracks, roleKnowledgePacks } from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { reviewRequests } from "./governance.js";
import { configurations } from "./scoring.js";

export const sprintDayTypeEnum = pgEnum("sprint_day_type", [
	"planned",
	"rest",
	"exam_pause",
	"holiday_pause",
	"extended_pause",
]);

export const pauseStatusEnum = pgEnum("pause_status", [
	"none",
	"self_declared",
	"pending_approval",
	"approved",
	"rejected",
]);

export const sprintGenerationStatusEnum = pgEnum("sprint_generation_status", [
	"queued",
	"processing",
	"completed",
	"failed",
]);

export const sprintGenerationTriggerEnum = pgEnum("sprint_generation_trigger", [
	"manual_setup",
	"manual_regenerate",
	"schedule_edit",
	"early_resume",
	"weekly_rollover",
]);

export const sprintPauseReasonEnum = pgEnum("sprint_pause_reason", [
	"rest",
	"examination",
	"holiday",
	"extended",
]);

export const sprintPauseLifecycleEnum = pgEnum("sprint_pause_lifecycle", [
	"scheduled",
	"approval_pending",
	"approved",
	"active",
	"declined",
	"completed",
	"resumed_early",
	"cancelled",
]);

export const sprintWhyThisSprintJsonSchema = z.object({
	summary: z.string(),
	reasons: z.array(z.string()).default([]),
	evidenceSources: z.array(z.string()).default([]),
});

export type SprintWhyThisSprintJson = z.infer<
	typeof sprintWhyThisSprintJsonSchema
>;

export const plannedTaskEligibilityJsonSchema = z.object({
	requiredTier: z.enum(["free", "paid_pass"]),
	requiresPreMentorThreshold: z.boolean(),
	minPreMentorScore: z.number().nullable(),
});

export const plannedTaskJsonSchema = z.object({
	id: z.string(),
	taskType: z.enum([
		"quest_mission",
		"independent_challenge",
		"chapter_checkpoint",
		"daily_quest",
		"targeted_review",
		"peer_interview",
		"peer_interviewer",
		"mentor_interview",
		"diagnostic_review",
	]),
	title: z.string(),
	referenceId: z.uuid().optional(),
	completed: z.boolean().default(false),
	skillNodeId: z.uuid().nullable().optional(),
	skillName: z.string().max(160).nullable().optional(),
	conceptLabel: z.string().max(200).nullable().optional(),
	estimatedMinutes: z.number().int().positive().optional(),
	status: z
		.enum([
			"completed",
			"in_progress",
			"ready",
			"planned",
			"unmatched",
			"booked",
			"conditional",
			"missed",
		])
		.optional(),
	completedAt: z.string().nullable().optional(),
	isMandatoryCheckpoint: z.boolean().optional(),
	actionHint: z.string().max(500).nullable().optional(),
	destinationRef: z.string().max(300).nullable().optional(),
	appointment: z.record(z.string(), z.unknown()).nullable().optional(),
	prerequisiteNote: z.string().max(400).nullable().optional(),
	availableInCurrentPhase: z.boolean().optional(),
	availabilityNote: z.string().max(400).nullable().optional(),
	eligibility: plannedTaskEligibilityJsonSchema.optional(),
});

export const plannedTasksJsonSchema = z.array(plannedTaskJsonSchema);
export type PlannedTaskJson = z.infer<typeof plannedTaskJsonSchema>;
export type PlannedTasksJson = z.infer<typeof plannedTasksJsonSchema>;

export const dailyScoreSnapshotJsonSchema = z.object({
	mastery: z.number().min(0).max(100),
	consistency: z.number().min(0).max(100),
	practicePoints: z.number().min(0).max(60),
	peerParticipation: z.number().min(0).max(100),
	peerPerformance: z.number().min(0).max(100),
	peerContribution: z.number().min(0).max(100),
	peerPoints: z.number().min(0).max(15),
	preMentorScore: z.number().min(0).max(60),
	mentorScore: z.number().min(0).max(100).nullable(),
	mentorPoints: z.number().min(0).max(40).nullable(),
	readinessScore: z.number().min(0).max(100),
});

export type DailyScoreSnapshotJson = z.infer<
	typeof dailyScoreSnapshotJsonSchema
>;

export const sprintGenerations = pgTable(
	"sprint_generations",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		weekStartDate: date("week_start_date").notNull(),
		weekEndDate: date("week_end_date").notNull(),
		sprintWeekNumber: integer("sprint_week_number").notNull(),
		triggerSource: sprintGenerationTriggerEnum("trigger_source").notNull(),
		status: sprintGenerationStatusEnum("status").default("queued").notNull(),
		stage: varchar("stage", { length: 64 })
			.default("reviewing_skill_gaps")
			.notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 160 }),
		packId: uuid("pack_id").references(() => roleKnowledgePacks.id, {
			onDelete: "restrict",
		}),
		packVersion: varchar("pack_version", { length: 40 }),
		aiWorkflow: varchar("ai_workflow", { length: 80 }),
		aiProvider: varchar("ai_provider", { length: 64 }),
		aiModel: varchar("ai_model", { length: 120 }),
		promptVersion: varchar("prompt_version", { length: 40 }),
		generatorMode: varchar("generator_mode", { length: 40 })
			.default("deterministic_fallback")
			.notNull(),
		whyThisSprint: jsonb("why_this_sprint").$type<SprintWhyThisSprintJson>(),
		inputSnapshot: jsonb("input_snapshot")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		errorCode: varchar("error_code", { length: 80 }),
		errorMessage: text("error_message"),
		startedAt: timestamp("started_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("sprint_generations_active_unique")
			.on(table.enrollmentId, table.weekStartDate)
			.where(sql`${table.status} IN ('queued', 'processing')`),
		uniqueIndex("sprint_generations_enrollment_idem_unique")
			.on(table.enrollmentId, table.idempotencyKey)
			.where(sql`${table.idempotencyKey} IS NOT NULL`),
		index("sprint_generations_enrollment_week_idx").on(
			table.enrollmentId,
			table.weekStartDate,
			table.createdAt,
		),
	],
);

export const sprintPauses = pgTable(
	"sprint_pauses",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		reasonType: sprintPauseReasonEnum("reason_type").notNull(),
		pauseCategory: varchar("pause_category", { length: 40 }),
		startDate: date("start_date").notNull(),
		endDate: date("end_date").notNull(),
		originalEndDate: date("original_end_date").notNull(),
		resumeDate: date("resume_date").notNull(),
		calendarDays: integer("calendar_days").notNull(),
		preparationDays: integer("preparation_days").notNull(),
		requiresApproval: boolean("requires_approval").default(false).notNull(),
		lifecycleState: sprintPauseLifecycleEnum("lifecycle_state").notNull(),
		reviewRequestId: uuid("review_request_id").references(
			(): AnyPgColumn => reviewRequests.id,
			{ onDelete: "set null" },
		),
		note: text("note"),
		resolutionNote: text("resolution_note"),
		resumedAt: timestamp("resumed_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		check(
			"sprint_pauses_valid_range",
			sql`${table.endDate} >= ${table.startDate}`,
		),
		check(
			"sprint_pauses_calendar_days_positive",
			sql`${table.calendarDays} > 0`,
		),
		check(
			"sprint_pauses_prep_days_non_negative",
			sql`${table.preparationDays} >= 0`,
		),
		index("sprint_pauses_enrollment_dates_idx").on(
			table.enrollmentId,
			table.startDate,
			table.endDate,
		),
		index("sprint_pauses_enrollment_state_idx").on(
			table.enrollmentId,
			table.lifecycleState,
		),
	],
);

export const sprintDays = pgTable(
	"sprint_days",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		calendarDate: date("calendar_date").notNull(),
		sprintWeekNumber: integer("sprint_week_number").default(1).notNull(),
		dayType: sprintDayTypeEnum("day_type").default("planned").notNull(),
		pauseStatus: pauseStatusEnum("pause_status").default("none").notNull(),
		pauseReviewRequestId: uuid("pause_review_request_id").references(
			(): AnyPgColumn => reviewRequests.id,
			{ onDelete: "set null" },
		),
		pauseRecordId: uuid("pause_record_id").references(
			(): AnyPgColumn => sprintPauses.id,
			{ onDelete: "set null" },
		),
		plannedBudgetMinutes: integer("planned_budget_minutes")
			.default(0)
			.notNull(),
		daySummary: varchar("day_summary", { length: 160 }),
		resumedEarly: boolean("resumed_early").default(false).notNull(),
		note: varchar("note", { length: 500 }),
		plannedTasks: jsonb("planned_tasks")
			.$type<PlannedTasksJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		focusedMinutes: integer("focused_minutes").default(0).notNull(),
		isActiveDay: boolean("is_active_day").default(false).notNull(),
		scoreConfigId: uuid("score_config_id").references(
			(): AnyPgColumn => configurations.id,
			{ onDelete: "set null" },
		),
		dailyScoreSnapshot: jsonb(
			"daily_score_snapshot",
		).$type<DailyScoreSnapshotJson>(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("sprint_days_enrollment_date_unique").on(
			table.enrollmentId,
			table.calendarDate,
		),
		index("sprint_days_user_date_idx").on(table.userId, table.calendarDate),
		index("sprint_days_pause_status_idx").on(table.pauseStatus),
		index("sprint_days_pause_record_idx").on(table.pauseRecordId),
	],
);

export type SprintGeneration = typeof sprintGenerations.$inferSelect;
export type NewSprintGeneration = typeof sprintGenerations.$inferInsert;
export type SprintPause = typeof sprintPauses.$inferSelect;
export type NewSprintPause = typeof sprintPauses.$inferInsert;
export type SprintDay = typeof sprintDays.$inferSelect;
export type NewSprintDay = typeof sprintDays.$inferInsert;
