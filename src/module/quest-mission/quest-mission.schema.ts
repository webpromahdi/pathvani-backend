import { sql } from "drizzle-orm";
import {
	boolean,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../../lib/db-columns.js";
import { users } from "../auth/auth.schema.js";
import { batches } from "../batch/batch.schema.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "../career-track/career-track.schema.js";
import { enrollments } from "../enrollment/enrollment.schema.js";

export const missionTypeEnum = pgEnum("mission_type", [
	"standard",
	"chapter_checkpoint",
	"daily_quest",
	"review",
	"diagnostic",
]);

export const difficultyEnum = pgEnum("difficulty_level", [
	"beginner",
	"intermediate",
	"advanced",
]);

export const contentReviewStatusEnum = pgEnum("content_review_status", [
	"draft",
	"reviewed",
	"approved",
	"archived",
]);

export const attemptStatusEnum = pgEnum("attempt_status", [
	"in_progress",
	"submitted",
	"evaluated",
]);

export const questChallengeJsonSchema = z.object({
	id: z.string(),
	challengeType: z.enum([
		"definition",
		"comparison",
		"conceptual",
		"reasoning",
		"code_analysis",
		"debugging",
		"scenario_based",
		"follow_up",
		"practical",
		"mcq",
	]),
	prompt: z.string(),
	options: z.array(z.string()).optional(),
	referenceAnswer: z.string(),
	requiredConcepts: z.array(z.string()),
	commonMisconceptions: z.array(z.string()).default([]),
	hint: z.string().optional(),
	workedExample: z.string().optional(),
	retryVariantPrompt: z.string().optional(),
	followUpQuestions: z.array(z.string()).default([]),
	maxPoints: z.number().positive(),
});

export const questMissionContentJsonSchema = z.object({
	missionBrief: z.string(),
	discoverStage: z
		.object({
			definition: z.string(),
			keyPrinciples: z.array(z.string()),
			terminology: z.array(z.string()).default([]),
			example: z.string().optional(),
			commonMisconceptions: z.array(z.string()).default([]),
			whenUsed: z.string().optional(),
			recommendedResources: z
				.array(z.object({ title: z.string(), url: z.url() }))
				.default([]),
		})
		.optional(),
	challenges: z.array(questChallengeJsonSchema).min(1),
	scoringGuideRef: z.string().optional(),
	technicalVersion: z.string().optional(),
});

export type QuestMissionContentJson = z.infer<
	typeof questMissionContentJsonSchema
>;

export const attemptEvaluationJsonSchema = z.object({
	score: z.number().min(0).max(100),
	correctlyExplained: z.array(z.string()),
	missingOrIncorrect: z.array(z.string()),
	strength: z.string(),
	improvementPoint: z.string(),
	referenceExplanation: z.string(),
	recommendedAction: z.string().optional(),
	// Populated when missionType === "diagnostic".
	skillGapReport: z
		.object({
			strengths: z.array(z.string()),
			weakConcepts: z.array(z.string()),
			missingKnowledge: z.array(z.string()),
			communicationNotes: z.array(z.string()),
			recommendedPriorities: z.array(z.string()),
			skillSeedScores: z.record(z.uuid(), z.number().min(0).max(100)),
		})
		.optional(),
});

export type AttemptEvaluationJson = z.infer<typeof attemptEvaluationJsonSchema>;

export const questMissions = pgTable(
	"quest_missions",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		skillNodeId: uuid("skill_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		missionType: missionTypeEnum("mission_type").notNull(),
		difficulty: difficultyEnum("difficulty").default("beginner").notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		questDate: date("quest_date"),
		contentVersion: varchar("content_version", { length: 40 })
			.default("1.0.0")
			.notNull(),
		reviewStatus: contentReviewStatusEnum("review_status")
			.default("draft")
			.notNull(),
		maxPoints: numeric("max_points", { precision: 5, scale: 2 })
			.default("100.00")
			.notNull(),
		maxXp: integer("max_xp").default(50).notNull(),
		content: jsonb("content").$type<QuestMissionContentJson>().notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("quest_missions_daily_batch_date_unique")
			.on(table.batchId, table.questDate)
			.where(
				sql`${table.missionType} = 'daily_quest' AND ${table.batchId} IS NOT NULL`,
			),
		index("quest_missions_track_type_idx").on(
			table.careerTrackId,
			table.missionType,
			table.reviewStatus,
		),
		index("quest_missions_skill_node_idx").on(table.skillNodeId),
	],
);

export const missionAttempts = pgTable(
	"mission_attempts",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		missionId: uuid("mission_id")
			.notNull()
			.references(() => questMissions.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		attemptNumber: integer("attempt_number").default(1).notNull(),
		status: attemptStatusEnum("status").default("in_progress").notNull(),
		currentStage: varchar("current_stage", { length: 40 })
			.default("brief")
			.notNull(),
		savedState: jsonb("saved_state")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		responses: jsonb("responses")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		usedHint: boolean("used_hint").default(false).notNull(),
		usedWorkedExample: boolean("used_worked_example").default(false).notNull(),
		usedReview: boolean("used_review").default(false).notNull(),
		isIndependent: boolean("is_independent").default(true).notNull(),
		isScoringEligible: boolean("is_scoring_eligible").default(false).notNull(),
		score: numeric("score", { precision: 5, scale: 2 }),
		passed: boolean("passed").default(false).notNull(),
		xpAwarded: integer("xp_awarded").default(0).notNull(),
		aiEvaluation: jsonb("ai_evaluation").$type<AttemptEvaluationJson>(),
		startedAt: timestamp("started_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		submittedAt: timestamp("submitted_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("mission_attempts_enrollment_mission_num_unique").on(
			table.enrollmentId,
			table.missionId,
			table.attemptNumber,
		),
		index("mission_attempts_enrollment_eligible_idx").on(
			table.enrollmentId,
			table.isScoringEligible,
		),
		index("mission_attempts_user_idx").on(table.userId),
	],
);

export type QuestMission = typeof questMissions.$inferSelect;
export type NewQuestMission = typeof questMissions.$inferInsert;
export type MissionAttempt = typeof missionAttempts.$inferSelect;
export type NewMissionAttempt = typeof missionAttempts.$inferInsert;
