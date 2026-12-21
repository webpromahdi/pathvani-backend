import { sql } from "drizzle-orm";
import {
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
import { timestamps } from "../columns.js";

export const backgroundJobStatusEnum = pgEnum("background_job_status", [
	"running",
	"completed",
	"failed",
]);

export const backgroundJobRuns = pgTable(
	"background_job_runs",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		jobName: varchar("job_name", { length: 80 }).notNull(),
		runKey: varchar("run_key", { length: 160 }).notNull(),
		status: backgroundJobStatusEnum("status").default("running").notNull(),
		attemptCount: integer("attempt_count").default(1).notNull(),
		itemsProcessed: integer("items_processed").default(0).notNull(),
		itemsSucceeded: integer("items_succeeded").default(0).notNull(),
		itemsFailed: integer("items_failed").default(0).notNull(),
		errorSummary: text("error_summary"),
		metadata: jsonb("metadata")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		startedAt: timestamp("started_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("background_job_runs_run_key_unique").on(table.runKey),
		index("background_job_runs_job_created_idx").on(
			table.jobName,
			table.createdAt,
		),
	],
);

export type BackgroundJobRun = typeof backgroundJobRuns.$inferSelect;
export type NewBackgroundJobRun = typeof backgroundJobRuns.$inferInsert;
