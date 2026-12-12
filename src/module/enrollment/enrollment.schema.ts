import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../../lib/db-columns.js";
import { users } from "../auth/auth.schema.js";
import { batches } from "../batch/batch.schema.js";
import { careerTracks } from "../career-track/career-track.schema.js";
import { squads } from "../interview/interview.schema.js";

export const accessTierEnum = pgEnum("access_tier", ["free", "paid_pass"]);

export const enrollmentStatusEnum = pgEnum("enrollment_status", [
	"active",
	"expired",
	"completed",
]);

export const intakeProfileJsonSchema = z.object({
	targetRole: z.string().max(160).optional(),
	weeklyStudyDays: z.number().int().min(1).max(7).default(5),
	preferredPace: z
		.enum(["relaxed", "standard", "intensive"])
		.default("standard"),
	selfReportedSkills: z.array(z.string()).default([]),
	goals: z.string().max(1000).optional(),
});

export type IntakeProfileJson = z.infer<typeof intakeProfileJsonSchema>;

export const skillMapEntryJsonSchema = z.object({
	status: z.enum([
		"not_assessed",
		"needs_improvement",
		"developing",
		"proficient",
		"mastered",
	]),
	masteryScore: z.number().min(0).max(100),
	bestScore: z.number().min(0).max(100),
	freshnessFactor: z.number().min(0.8).max(1).default(1),
	lastPracticedAt: z.string().optional(),
	checkpointPassed: z.boolean().default(false),
	reviewQueue: z
		.object({
			dueAt: z.string(),
			intervalDays: z.number().int().positive(),
			consecutivePasses: z.number().int().min(0),
			source: z.string(),
		})
		.optional(),
});

export const skillMapJsonSchema = z.record(z.uuid(), skillMapEntryJsonSchema);
export type SkillMapJson = z.infer<typeof skillMapJsonSchema>;

export const achievementEntryJsonSchema = z.object({
	code: z.string(),
	category: z.enum(["readiness", "preparation", "peer"]),
	title: z.string(),
	earnedAt: z.string(),
	passportEligible: z.boolean().default(false),
});

export const achievementsJsonSchema = z.array(achievementEntryJsonSchema);
export type AchievementsJson = z.infer<typeof achievementsJsonSchema>;

export const cvAssetJsonSchema = z.object({
	cloudinaryPublicId: z.string(),
	url: z.url(),
	fileName: z.string(),
	uploadedAt: z.string(),
	expiresAt: z.string(),
});

export type CvAssetJson = z.infer<typeof cvAssetJsonSchema>;

export const enrollments = pgTable(
	"enrollments",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		squadId: uuid("squad_id").references((): AnyPgColumn => squads.id, {
			onDelete: "set null",
		}),
		accessTier: accessTierEnum("access_tier").default("free").notNull(),
		passStartedAt: timestamp("pass_started_at", { withTimezone: true }),
		passExpiresAt: timestamp("pass_expires_at", { withTimezone: true }),
		status: enrollmentStatusEnum("status").default("active").notNull(),
		intakeProfile: jsonb("intake_profile")
			.$type<IntakeProfileJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		// Derived caches rebuilt from append-only score_ledger.
		preMentorScore: numeric("pre_mentor_score", { precision: 5, scale: 2 })
			.default("0.00")
			.notNull(),
		mentorScore: numeric("mentor_score", { precision: 5, scale: 2 }),
		readinessScore: numeric("readiness_score", { precision: 5, scale: 2 })
			.default("0.00")
			.notNull(),
		mockInterviewUnlocked: boolean("mock_interview_unlocked")
			.default(false)
			.notNull(),
		verifiedJobsUnlocked: boolean("verified_jobs_unlocked")
			.default(false)
			.notNull(),
		verifiedJobsEverUnlocked: boolean("verified_jobs_ever_unlocked")
			.default(false)
			.notNull(),
		xpTotal: integer("xp_total").default(0).notNull(),
		practiceCredits: integer("practice_credits").default(3).notNull(),
		currentStreak: integer("current_streak").default(0).notNull(),
		longestStreak: integer("longest_streak").default(0).notNull(),
		skillMap: jsonb("skill_map")
			.$type<SkillMapJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		achievements: jsonb("achievements")
			.$type<AchievementsJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		cvAsset: jsonb("cv_asset").$type<CvAssetJson>(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("enrollments_user_track_unique").on(
			table.userId,
			table.careerTrackId,
		),
		index("enrollments_batch_idx").on(table.batchId),
		index("enrollments_squad_idx").on(table.squadId),
		index("enrollments_pass_expiry_idx").on(
			table.accessTier,
			table.passExpiresAt,
		),
	],
);

export type Enrollment = typeof enrollments.$inferSelect;
export type NewEnrollment = typeof enrollments.$inferInsert;
