import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { immutableTimestamps, timestamps } from "../columns.js";
import { users } from "./auth.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { scorecards } from "./interview.js";
import { missionAttempts } from "./quest-mission.js";
import { sprintDays } from "./sprint.js";

export const configTypeEnum = pgEnum("config_type", [
	"scoring_weights",
	"unlock_thresholds",
	"xp_caps",
	"subscription_plans",
	"ai_limits",
	"freshness_rules",
	"pause_limits",
	"practice_credits",
	"career_quest_rules",
	"mentor_compensation",
	"admin_notification_rules",
]);

export const ledgerEventTypeEnum = pgEnum("ledger_event_type", [
	"diagnostic",
	"quest_mission",
	"chapter_checkpoint",
	"daily_quest",
	"active_day",
	"peer_scorecard",
	"mentor_scorecard",
	"scorecard_correction",
	"freshness_decay",
	"freshness_restore",
]);

export const configurationPayloadJsonSchema = z.record(z.string(), z.unknown());
export type ConfigurationPayloadJson = z.infer<
	typeof configurationPayloadJsonSchema
>;

export const ledgerEvidenceJsonSchema = z.object({
	summary: z.string().optional(),
	packVersion: z.string().optional(),
	calculationInputs: z.record(z.string(), z.unknown()).optional(),
});
export type LedgerEvidenceJson = z.infer<typeof ledgerEvidenceJsonSchema>;

export const configurations = pgTable(
	"configurations",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		configType: configTypeEnum("config_type").notNull(),
		// Null means platform-wide default configuration.
		careerTrackId: uuid("career_track_id").references(() => careerTracks.id, {
			onDelete: "cascade",
		}),
		version: integer("version").default(1).notNull(),
		isActive: boolean("is_active").default(true).notNull(),
		payload: jsonb("payload").$type<ConfigurationPayloadJson>().notNull(),
		createdBy: uuid("created_by").references(() => users.id, {
			onDelete: "set null",
		}),
		effectiveFrom: timestamp("effective_from", { withTimezone: true })
			.defaultNow()
			.notNull(),
		...timestamps,
	},
	(table) => [
		unique("configurations_type_track_version_unique")
			.on(table.configType, table.careerTrackId, table.version)
			.nullsNotDistinct(),
		uniqueIndex("configurations_single_active_global_unique")
			.on(table.configType)
			.where(sql`${table.isActive} = true AND ${table.careerTrackId} IS NULL`),
		uniqueIndex("configurations_single_active_track_unique")
			.on(table.configType, table.careerTrackId)
			.where(
				sql`${table.isActive} = true AND ${table.careerTrackId} IS NOT NULL`,
			),
		index("configurations_type_active_idx").on(
			table.configType,
			table.isActive,
		),
	],
);

// Append-only ledger: never UPDATE or DELETE rows. Corrections append new entries.
export const scoreLedger = pgTable(
	"score_ledger",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "restrict" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		configId: uuid("config_id")
			.notNull()
			.references(() => configurations.id, { onDelete: "restrict" }),
		packId: uuid("pack_id").references(() => roleKnowledgePacks.id, {
			onDelete: "restrict",
		}),
		skillNodeId: uuid("skill_node_id").references(() => skillNodes.id, {
			onDelete: "restrict",
		}),
		eventType: ledgerEventTypeEnum("event_type").notNull(),
		missionAttemptId: uuid("mission_attempt_id").references(
			() => missionAttempts.id,
			{ onDelete: "restrict" },
		),
		scorecardId: uuid("scorecard_id").references(() => scorecards.id, {
			onDelete: "restrict",
		}),
		sprintDayId: uuid("sprint_day_id").references(() => sprintDays.id, {
			onDelete: "restrict",
		}),
		correctsEntryId: uuid("corrects_entry_id").references(
			(): AnyPgColumn => scoreLedger.id,
			{ onDelete: "restrict" },
		),
		normalizedScore: numeric("normalized_score", {
			precision: 6,
			scale: 3,
		}).notNull(),
		pointsDelta: numeric("points_delta", {
			precision: 6,
			scale: 3,
		}).notNull(),
		evidence: jsonb("evidence")
			.$type<LedgerEvidenceJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		...immutableTimestamps,
	},
	(table) => [
		check(
			"score_ledger_single_source",
			sql`(CASE WHEN ${table.missionAttemptId} IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN ${table.scorecardId} IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN ${table.sprintDayId} IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN ${table.correctsEntryId} IS NOT NULL THEN 1 ELSE 0 END) <= 1`,
		),
		check(
			"score_ledger_source_matches_event_type",
			sql`(
				(${table.eventType} NOT IN ('diagnostic', 'quest_mission', 'chapter_checkpoint', 'daily_quest') OR ${table.missionAttemptId} IS NOT NULL)
				AND (${table.eventType} NOT IN ('peer_scorecard', 'mentor_scorecard') OR ${table.scorecardId} IS NOT NULL)
				AND (${table.eventType} <> 'scorecard_correction' OR ${table.correctsEntryId} IS NOT NULL)
				AND (${table.eventType} <> 'active_day' OR ${table.sprintDayId} IS NOT NULL)
			)`,
		),
		uniqueIndex("score_ledger_attempt_skill_event_unique")
			.on(
				table.missionAttemptId,
				sql`COALESCE(${table.skillNodeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
				table.eventType,
			)
			.where(sql`${table.missionAttemptId} IS NOT NULL`),
		uniqueIndex("score_ledger_enrollment_active_day_unique")
			.on(table.enrollmentId, table.sprintDayId)
			.where(
				sql`${table.eventType} = 'active_day' AND ${table.sprintDayId} IS NOT NULL`,
			),
		index("score_ledger_enrollment_created_idx").on(
			table.enrollmentId,
			table.createdAt,
		),
		index("score_ledger_enrollment_skill_idx").on(
			table.enrollmentId,
			table.skillNodeId,
		),
		index("score_ledger_user_idx").on(table.userId),
		index("score_ledger_mission_attempt_idx")
			.on(table.missionAttemptId)
			.where(sql`${table.missionAttemptId} IS NOT NULL`),
		index("score_ledger_sprint_day_idx")
			.on(table.sprintDayId)
			.where(sql`${table.sprintDayId} IS NOT NULL`),
		index("score_ledger_scorecard_idx")
			.on(table.scorecardId)
			.where(sql`${table.scorecardId} IS NOT NULL`),
		index("score_ledger_config_idx").on(table.configId),
		index("score_ledger_pack_idx")
			.on(table.packId)
			.where(sql`${table.packId} IS NOT NULL`),
	],
);

export type Configuration = typeof configurations.$inferSelect;
export type NewConfiguration = typeof configurations.$inferInsert;
export type ScoreLedgerEntry = typeof scoreLedger.$inferSelect;
export type NewScoreLedgerEntry = typeof scoreLedger.$inferInsert;
