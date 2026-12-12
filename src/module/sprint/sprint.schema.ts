import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../../lib/db-columns.js";
import { users } from "../auth/auth.schema.js";
import { enrollments } from "../enrollment/enrollment.schema.js";
import { reviewRequests } from "../governance/governance.schema.js";
import { configurations } from "../scoring/scoring.schema.js";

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

export const plannedTaskJsonSchema = z.object({
	id: z.string(),
	taskType: z.enum([
		"quest_mission",
		"chapter_checkpoint",
		"daily_quest",
		"targeted_review",
		"peer_interview",
		"mentor_interview",
	]),
	title: z.string(),
	referenceId: z.uuid().optional(),
	completed: z.boolean().default(false),
});

export const plannedTasksJsonSchema = z.array(plannedTaskJsonSchema);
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
	],
);

export type SprintDay = typeof sprintDays.$inferSelect;
export type NewSprintDay = typeof sprintDays.$inferInsert;
