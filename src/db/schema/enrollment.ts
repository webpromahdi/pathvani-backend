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
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { batches } from "./batch.js";
import { careerTracks } from "./career-track.js";
import { squads } from "./interview.js";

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
	educationalBackground: z.string().max(160).optional(),
	educationLevel: z.string().max(80).optional(),
	institution: z.string().max(200).optional(),
	fieldOfStudy: z.string().max(160).optional(),
	currentStatus: z.string().max(80).optional(),
	technicalSkills: z.array(z.string().max(80)).optional(),
	previousTraining: z.string().max(600).optional(),
	experience: z.string().max(1000).optional(),
	weeklyHours: z.string().max(40).optional(),
	preferredSchedule: z.string().max(80).optional(),
	preferredStudyDays: z.array(z.number().int().min(1).max(7)).optional(),
	dailyMinutes: z.number().int().min(10).max(240).optional(),
	dailyMinuteOverrides: z
		.record(z.string(), z.number().int().min(10).max(240))
		.optional(),
	preparationGoal: z
		.enum([
			"balanced",
			"weak_areas",
			"fundamentals",
			"problem_solving",
			"interview_performance",
			"upcoming_interview",
		])
		.optional(),
	upcomingInterviewDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable()
		.optional(),
	preparationPreferences: z.array(z.string().max(120)).optional(),
});

export type IntakeProfileJson = z.infer<typeof intakeProfileJsonSchema>;

export const pendingScheduleChangeJsonSchema = z.object({
	effectiveWeekStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	preferredStudyDays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
	dailyMinutes: z.number().int().min(10).max(240),
	dailyMinuteOverrides: z
		.record(z.string(), z.number().int().min(10).max(240))
		.default({}),
	preferredPace: z.enum(["relaxed", "standard", "intensive"]),
	preparationGoal: z.enum([
		"balanced",
		"weak_areas",
		"fundamentals",
		"problem_solving",
		"interview_performance",
		"upcoming_interview",
	]),
	upcomingInterviewDate: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable(),
	totalWeeklyMinutes: z.number().int().positive(),
	updatedAt: z.string(),
});

export type PendingScheduleChangeJson = z.infer<
	typeof pendingScheduleChangeJsonSchema
>;

export const intakeDraftJsonSchema = z.object({
	targetRole: z.string().max(160).optional(),
	weeklyStudyDays: z.number().int().min(1).max(7).optional(),
	preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
	selfReportedSkills: z.array(z.string().max(80)).optional(),
	goals: z.string().max(1000).optional(),
	educationalBackground: z.string().max(160).optional(),
	educationLevel: z.string().max(80).optional(),
	institution: z.string().max(200).optional(),
	fieldOfStudy: z.string().max(160).optional(),
	currentStatus: z.string().max(80).optional(),
	technicalSkills: z.array(z.string().max(80)).optional(),
	previousTraining: z.string().max(600).optional(),
	experience: z.string().max(1000).optional(),
	weeklyHours: z.string().max(40).optional(),
	preferredSchedule: z.string().max(80).optional(),
	preferredStudyDays: z.array(z.number().int().min(1).max(7)).optional(),
	preparationPreferences: z.array(z.string().max(120)).optional(),
});

export type IntakeDraftJson = z.infer<typeof intakeDraftJsonSchema>;

export const onboardingStateJsonSchema = z.object({
	careerTrackSelectedAt: z.string().nullable().default(null),
	profileCompletedAt: z.string().nullable().default(null),
	cvUploadedAt: z.string().nullable().default(null),
});

export type OnboardingStateJson = z.infer<typeof onboardingStateJsonSchema>;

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
	fileSize: z.number().int().nonnegative().optional(),
	fileSha256: z
		.string()
		.regex(/^[a-f0-9]{64}$/i)
		.optional(),
	mimeType: z.string().max(120).optional(),
	accessMode: z.enum(["authenticated", "sandbox", "public_legacy"]).optional(),
	extractionStatus: z.enum(["extracted", "unavailable"]).optional(),
	extractedTextCacheKey: z.string().max(255).optional(),
	extractedTextDigest: z.string().max(128).optional(),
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
		batchJoinedAt: timestamp("batch_joined_at", { withTimezone: true }),
		squadId: uuid("squad_id").references((): AnyPgColumn => squads.id, {
			onDelete: "set null",
		}),
		accessTier: accessTierEnum("access_tier").default("free").notNull(),
		passStartedAt: timestamp("pass_started_at", { withTimezone: true }),
		passExpiresAt: timestamp("pass_expires_at", { withTimezone: true }),
		sprintSetupCompletedAt: timestamp("sprint_setup_completed_at", {
			withTimezone: true,
		}),
		pendingScheduleChange: jsonb(
			"pending_schedule_change",
		).$type<PendingScheduleChangeJson | null>(),
		status: enrollmentStatusEnum("status").default("active").notNull(),
		intakeProfile: jsonb("intake_profile")
			.$type<IntakeProfileJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		intakeDraft: jsonb("intake_draft").$type<IntakeDraftJson>(),
		onboardingState: jsonb("onboarding_state")
			.$type<OnboardingStateJson>()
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
		index("enrollments_cv_expires_at_idx")
			.on(sql`((${table.cvAsset}->>'expiresAt')::timestamptz)`)
			.where(sql`${table.cvAsset} IS NOT NULL`),
	],
);

export type Enrollment = typeof enrollments.$inferSelect;
export type NewEnrollment = typeof enrollments.$inferInsert;
