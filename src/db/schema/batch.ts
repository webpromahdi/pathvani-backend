import { sql } from "drizzle-orm";
import {
	check,
	date,
	index,
	integer,
	pgEnum,
	pgTable,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { careerTracks } from "./career-track.js";

export const batchStatusEnum = pgEnum("batch_status", [
	"open",
	"full",
	"active",
	"completed",
	"archived",
]);

export const batches = pgTable(
	"batches",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		name: varchar("name", { length: 160 }).notNull(),
		code: varchar("code", { length: 64 }).notNull(),
		capacity: integer("capacity").default(60).notNull(),
		status: batchStatusEnum("status").default("open").notNull(),
		startDate: date("start_date").notNull(),
		endDate: date("end_date"),
		// Nullable when auto-created during paid learner fallback placement.
		createdBy: uuid("created_by").references(() => users.id, {
			onDelete: "set null",
		}),
		...timestamps,
	},
	(table) => [
		check("batches_capacity_positive", sql`${table.capacity} > 0`),
		check(
			"batches_date_order",
			sql`${table.endDate} IS NULL OR ${table.endDate} >= ${table.startDate}`,
		),
		uniqueIndex("batches_code_unique").on(table.code),
		index("batches_track_status_idx").on(table.careerTrackId, table.status),
	],
);

export type Batch = typeof batches.$inferSelect;
export type NewBatch = typeof batches.$inferInsert;
