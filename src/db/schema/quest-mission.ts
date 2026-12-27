import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { immutableTimestamps, timestamps } from "../columns.js";
import { users } from "./auth.js";
import { batches } from "./batch.js";
import {
	careerTrackAssessmentAreaJsonSchema,
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { configurations } from "./scoring.js";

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

export const missionGenerationStatusEnum = pgEnum("mission_generation_status", [
	"queued",
	"planning",
	"retrieving",
	"generating",
	"validating",
	"completed",
	"failed",
]);

export const reviewQueueSourceEnum = pgEnum("review_queue_source", [
	"diagnostic",
	"quest_mission",
	"chapter_checkpoint",
	"skill_freshness",
	"peer_interview",
	"mentor_interview",
]);

export const reviewQueueStatusEnum = pgEnum("review_queue_status", [
	"due",
	"upcoming",
	"completed",
]);

export const xpEventSourceEnum = pgEnum("xp_event_source", [
	"quest_mission",
	"chapter_checkpoint",
	"daily_quest",
	"review",
]);

export const questChallengeOptionJsonSchema = z.object({
	id: z.string().min(1).max(32),
	label: z.string().min(1).max(600),
});

export const questChallengeConceptCriterionJsonSchema = z.object({
	label: z.string().min(1).max(200),
	signals: z.array(z.string().min(1).max(80)).min(1).max(12),
});

export const questSimplerPracticeJsonSchema = z.object({
	prompt: z.string().min(5).max(800),
	options: z.array(questChallengeOptionJsonSchema).min(2).max(5),
	correctOptionId: z.string().min(1).max(32),
	explanation: z.string().min(5).max(1000),
});

export const questChallengeRetryVariantJsonSchema = z.object({
	prompt: z.string().min(5).max(1600),
	scenario: z.string().max(1200).optional(),
	code: z
		.object({
			language: z.string().min(1).max(40),
			content: z.string().min(1).max(4000),
		})
		.optional(),
	responseMode: z
		.enum(["single_choice", "multiple_choice", "text", "code_response"])
		.optional(),
	choiceOptions: z.array(questChallengeOptionJsonSchema).optional(),
	correctOptionId: z.string().min(1).max(32).optional(),
	correctOptionIds: z.array(z.string().min(1).max(32)).optional(),
	referenceAnswer: z.string().min(5).max(2500),
	requiredConcepts: z.array(z.string().min(1).max(240)).default([]),
	conceptCriteria: z
		.array(questChallengeConceptCriterionJsonSchema)
		.default([]),
});

export type QuestChallengeRetryVariantJson = z.infer<
	typeof questChallengeRetryVariantJsonSchema
>;

export const questChallengeJsonSchema = z.object({
	id: z.string(),
	shortTitle: z.string().max(120).optional(),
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
	responseMode: z
		.enum(["single_choice", "multiple_choice", "text", "code_response"])
		.optional(),
	skillNodeId: z.uuid().optional(),
	areaId: z.string().max(80).optional(),
	topic: z.string().max(160).optional(),
	format: z
		.enum([
			"multiple_choice",
			"short_explanation",
			"conceptual_comparison",
			"technical_reasoning",
			"code_analysis",
			"role_scenario",
		])
		.optional(),
	prompt: z.string(),
	scenario: z.string().optional(),
	code: z
		.object({
			language: z.string(),
			content: z.string(),
		})
		.optional(),
	codeStarter: z.string().max(4000).optional(),
	codeLanguage: z.string().max(40).optional(),
	responseSpec: z
		.object({
			type: z.enum(["text", "single_choice"]),
			placeholder: z.string().optional(),
			minWords: z.number().int().positive().optional(),
			maxLength: z.number().int().positive().optional(),
		})
		.optional(),
	placeholder: z.string().max(240).optional(),
	minWords: z.number().int().positive().optional(),
	maxLength: z.number().int().positive().optional(),
	// Legacy string[] options used by diagnostic missions
	options: z.array(z.string()).optional(),
	// Structured { id, label } options used by Career Quest challenges
	choiceOptions: z.array(questChallengeOptionJsonSchema).optional(),
	correctOptionId: z.string().max(32).optional(),
	correctOptionIds: z.array(z.string().max(32)).optional(),
	referenceAnswer: z.string(),
	keyFormula: z.string().max(300).optional(),
	takeawayTip: z.string().max(400).optional(),
	requiredConcepts: z.array(z.string()),
	conceptCriteria: z.array(questChallengeConceptCriterionJsonSchema).optional(),
	commonMisconceptions: z.array(z.string()).default([]),
	hint: z.string().optional(),
	workedExample: z.string().optional(),
	simplerPractice: questSimplerPracticeJsonSchema.optional(),
	retryVariantPrompt: z.string().optional(),
	retryVariant: questChallengeRetryVariantJsonSchema.optional(),
	followUpQuestions: z.array(z.string()).default([]),
	sourceChunkCodes: z.array(z.string().max(80)).optional(),
	maxPoints: z.number().positive(),
});

export type QuestChallengeJson = z.infer<typeof questChallengeJsonSchema>;

export const discoverConceptCardJsonSchema = z.object({
	title: z.string().min(1).max(160),
	summary: z.string().min(5).max(800),
	formulaOrSyntax: z.string().max(300).optional(),
});

export const discoverWorkedExampleJsonSchema = z.object({
	scenario: z.string().min(5).max(1200),
	highlights: z.array(z.string().min(1).max(200)).max(6).optional(),
	note: z.string().max(500).optional(),
});

export const questMissionContentJsonSchema = z.object({
	briefHeadline: z.string().max(200).optional(),
	missionBrief: z.string(),
	workplaceContext: z.string().max(1200).optional(),
	expectedOutcome: z.string().max(600).optional(),
	learningOutcomes: z.array(z.string().min(1).max(300)).max(8).optional(),
	discoverStage: z
		.object({
			definition: z.string(),
			conceptCards: z.array(discoverConceptCardJsonSchema).max(4).optional(),
			workedExample: discoverWorkedExampleJsonSchema.optional(),
			keyPrinciples: z.array(z.string()),
			terminology: z.array(z.string()).default([]),
			terminologyItems: z
				.array(
					z.object({
						term: z.string().min(1).max(120),
						meaning: z.string().min(1).max(400),
					}),
				)
				.optional(),
			example: z.string().optional(),
			codeExample: z
				.object({
					language: z.string().min(1).max(40),
					content: z.string().min(1).max(4000),
				})
				.optional(),
			commonMisconceptions: z.array(z.string()).default([]),
			whenUsed: z.string().optional(),
			interviewAngle: z.string().max(600).optional(),
			recommendedResources: z
				.array(z.object({ title: z.string(), url: z.url() }))
				.default([]),
		})
		.optional(),
	challenges: z.array(questChallengeJsonSchema).min(1),
	estimatedMinutes: z.number().int().positive().optional(),
	timeLimitMinutes: z.number().int().positive().nullable().optional(),
	instructions: z.array(z.string()).optional(),
	questionFormats: z.array(z.string()).optional(),
	assessmentAreas: z.array(careerTrackAssessmentAreaJsonSchema).optional(),
	scoringGuideRef: z.string().optional(),
	technicalVersion: z.string().optional(),
});

export type QuestMissionContentJson = z.infer<
	typeof questMissionContentJsonSchema
>;

export const questMissionGenerationMetadataJsonSchema = z.object({
	generatorMode: z
		.enum(["live_ai", "dev_deterministic_adapter", "seeded_rkp"])
		.optional(),
	retrievedChunkRefs: z
		.array(
			z.object({
				id: z.string().optional(),
				externalCode: z.string(),
				sectionType: z.string(),
				title: z.string().optional(),
			}),
		)
		.default([]),
	validationIssues: z.array(z.string()).default([]),
	repairAttempts: z.number().int().min(0).default(0),
	generatedAt: z.string().optional(),
	targetConceptIds: z.array(z.uuid()).optional(),
});

export type QuestMissionGenerationMetadataJson = z.infer<
	typeof questMissionGenerationMetadataJsonSchema
>;

export const attemptAssistanceEventJsonSchema = z.object({
	id: z.string().min(1).max(80),
	attemptId: z.uuid(),
	missionId: z.uuid(),
	challengeId: z.string().max(120).nullable().optional(),
	type: z.enum([
		"back_to_discover",
		"hint",
		"review",
		"worked_example",
		"simpler_practice",
		"equivalent_retry",
	]),
	recordedAt: z.string(),
	affectsIndependence: z.boolean(),
});

export type AttemptAssistanceEventJson = z.infer<
	typeof attemptAssistanceEventJsonSchema
>;

export const challengeEvaluationDetailJsonSchema = z.object({
	challengeId: z.string(),
	shortTitle: z.string().optional(),
	prompt: z.string(),
	scenario: z.string().optional(),
	challengeType: questChallengeJsonSchema.shape.challengeType,
	score: z.number().min(0),
	maxPoints: z.number().positive(),
	passed: z.boolean(),
	resultStatus: z.enum(["correct", "partial", "incorrect"]),
	userAnswerDisplay: z.string().optional(),
	keyFormula: z.string().optional(),
	takeawayTip: z.string().optional(),
	correctlyExplained: z.array(z.string()),
	missingOrIncorrect: z.array(z.string()),
	strength: z.string().optional(),
	improvementPoint: z.string().optional(),
	recommendedAction: z.string().optional(),
	referenceExplanation: z.string(),
	evaluationMode: z
		.enum(["deterministic_choice", "live_ai", "dev_deterministic_adapter"])
		.optional(),
	evaluatedAt: z.string().optional(),
});

export type ChallengeEvaluationDetailJson = z.infer<
	typeof challengeEvaluationDetailJsonSchema
>;

export const attemptEvaluationJsonSchema = z.object({
	score: z.number().min(0).max(100),
	passed: z.boolean().optional(),
	technicalAccuracyLabel: z
		.enum([
			"Strong understanding",
			"Proficient",
			"Developing",
			"Needs revision",
		])
		.optional(),
	correctlyExplained: z.array(z.string()),
	missingOrIncorrect: z.array(z.string()),
	strength: z.string(),
	improvementPoint: z.string(),
	referenceExplanation: z.string(),
	recommendedAction: z.string().optional(),
	isIndependentEvidence: z.boolean().optional(),
	isScoringEligible: z.boolean().optional(),
	evidenceStatusLabel: z.string().optional(),
	perChallenge: z.array(challengeEvaluationDetailJsonSchema).optional(),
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

export const reviewHistoryEntryJsonSchema = z.object({
	id: z.string().min(1).max(80),
	reviewedAt: z.string(),
	attemptId: z.uuid(),
	score: z.number().min(0).max(100),
	passed: z.boolean(),
	isIndependent: z.boolean(),
	nextIntervalDays: z.number().int().positive(),
});

export type ReviewHistoryEntryJson = z.infer<
	typeof reviewHistoryEntryJsonSchema
>;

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
		chapterNodeId: uuid("chapter_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		conceptNodeId: uuid("concept_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		prerequisiteChapterNodeId: uuid("prerequisite_chapter_node_id").references(
			() => skillNodes.id,
			{ onDelete: "set null" },
		),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		missionType: missionTypeEnum("mission_type").notNull(),
		difficulty: difficultyEnum("difficulty").default("beginner").notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		questDate: date("quest_date"),
		sortOrder: integer("sort_order").default(0).notNull(),
		estimatedMinutes: integer("estimated_minutes").default(10).notNull(),
		passThreshold: integer("pass_threshold").default(70).notNull(),
		restrictsAssistanceDuringAttempt: boolean(
			"restricts_assistance_during_attempt",
		)
			.default(false)
			.notNull(),
		contentVersion: varchar("content_version", { length: 40 })
			.default("1.0.0")
			.notNull(),
		packVersion: varchar("pack_version", { length: 40 }),
		scoringGuideRef: varchar("scoring_guide_ref", { length: 160 }),
		promptVersion: varchar("prompt_version", { length: 40 }),
		aiProvider: varchar("ai_provider", { length: 64 }),
		aiModel: varchar("ai_model", { length: 120 }),
		validationStatus: varchar("validation_status", { length: 32 })
			.default("passed")
			.notNull(),
		reviewStatus: contentReviewStatusEnum("review_status")
			.default("draft")
			.notNull(),
		generatedByUserId: uuid("generated_by_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		reviewedByUserId: uuid("reviewed_by_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		reviewNote: text("review_note"),
		maxPoints: numeric("max_points", { precision: 5, scale: 2 })
			.default("100.00")
			.notNull(),
		maxXp: integer("max_xp").default(50).notNull(),
		content: jsonb("content").$type<QuestMissionContentJson>().notNull(),
		generationMetadata: jsonb("generation_metadata")
			.$type<QuestMissionGenerationMetadataJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("quest_missions_daily_batch_date_unique")
			.on(table.batchId, table.questDate)
			.where(
				sql`${table.missionType} = 'daily_quest' AND ${table.batchId} IS NOT NULL`,
			),
		uniqueIndex("quest_missions_daily_track_date_unique")
			.on(table.careerTrackId, table.questDate)
			.where(
				sql`${table.missionType} = 'daily_quest' AND ${table.batchId} IS NULL`,
			),
		index("quest_missions_track_type_idx").on(
			table.careerTrackId,
			table.missionType,
			table.reviewStatus,
		),
		index("quest_missions_skill_node_idx").on(table.skillNodeId),
		index("quest_missions_chapter_type_order_idx").on(
			table.careerTrackId,
			table.chapterNodeId,
			table.missionType,
			table.sortOrder,
		),
		index("quest_missions_concept_node_idx").on(table.conceptNodeId),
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
		packVersion: varchar("pack_version", { length: 40 }),
		contentVersion: varchar("content_version", { length: 40 }),
		scoringConfigId: uuid("scoring_config_id").references(
			(): AnyPgColumn => configurations.id,
			{ onDelete: "set null" },
		),
		parentAttemptId: uuid("parent_attempt_id").references(
			(): AnyPgColumn => missionAttempts.id,
			{ onDelete: "set null" },
		),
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
		retryChallengeOverrides: jsonb("retry_challenge_overrides")
			.$type<Record<string, QuestChallengeRetryVariantJson>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		flaggedQuestionIds: jsonb("flagged_question_ids")
			.$type<string[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		currentQuestionIndex: integer("current_question_index")
			.default(0)
			.notNull(),
		lastSavedAt: timestamp("last_saved_at", { withTimezone: true }),
		version: integer("version").default(1).notNull(),
		usedHint: boolean("used_hint").default(false).notNull(),
		usedWorkedExample: boolean("used_worked_example").default(false).notNull(),
		usedReview: boolean("used_review").default(false).notNull(),
		usedSimplerPractice: boolean("used_simpler_practice")
			.default(false)
			.notNull(),
		isEquivalentRetry: boolean("is_equivalent_retry").default(false).notNull(),
		assistanceEvents: jsonb("assistance_events")
			.$type<AttemptAssistanceEventJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		isIndependent: boolean("is_independent").default(true).notNull(),
		isScoringEligible: boolean("is_scoring_eligible").default(false).notNull(),
		score: numeric("score", { precision: 5, scale: 2 }),
		passed: boolean("passed").default(false).notNull(),
		xpAwarded: integer("xp_awarded").default(0).notNull(),
		xpCapNote: varchar("xp_cap_note", { length: 300 }),
		submissionIdempotencyKey: varchar("submission_idempotency_key", {
			length: 160,
		}),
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
		uniqueIndex("mission_attempts_one_active_per_mission")
			.on(table.enrollmentId, table.missionId)
			.where(sql`${table.status} = 'in_progress'`),
		uniqueIndex("mission_attempts_enrollment_idem_unique")
			.on(table.enrollmentId, table.submissionIdempotencyKey)
			.where(sql`${table.submissionIdempotencyKey} IS NOT NULL`),
		index("mission_attempts_enrollment_eligible_idx").on(
			table.enrollmentId,
			table.isScoringEligible,
		),
		index("mission_attempts_enrollment_mission_status_idx").on(
			table.enrollmentId,
			table.missionId,
			table.status,
		),
		index("mission_attempts_user_idx").on(table.userId),
		index("mission_attempts_mission_idx").on(table.missionId),
	],
);

export const missionGenerations = pgTable(
	"mission_generations",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id").references(() => enrollments.id, {
			onDelete: "cascade",
		}),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		packId: uuid("pack_id").references(() => roleKnowledgePacks.id, {
			onDelete: "restrict",
		}),
		packVersion: varchar("pack_version", { length: 40 }),
		skillNodeId: uuid("skill_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		chapterNodeId: uuid("chapter_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		conceptNodeId: uuid("concept_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		missionType: missionTypeEnum("mission_type").notNull(),
		difficulty: difficultyEnum("difficulty").default("beginner").notNull(),
		targetMissionId: uuid("target_mission_id").references(
			() => questMissions.id,
			{ onDelete: "set null" },
		),
		status: missionGenerationStatusEnum("status").default("queued").notNull(),
		stage: varchar("stage", { length: 64 }).default("planning").notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 160 }),
		promptVersion: varchar("prompt_version", { length: 40 }),
		aiProvider: varchar("ai_provider", { length: 64 }),
		aiModel: varchar("ai_model", { length: 120 }),
		generatorMode: varchar("generator_mode", { length: 40 })
			.default("dev_deterministic_adapter")
			.notNull(),
		retrievedChunkRefs: jsonb("retrieved_chunk_refs")
			.$type<
				Array<{
					id?: string;
					externalCode: string;
					sectionType: string;
					title?: string;
				}>
			>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		validationReport: jsonb("validation_report")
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
		uniqueIndex("mission_generations_user_idem_unique")
			.on(table.userId, table.idempotencyKey)
			.where(sql`${table.idempotencyKey} IS NOT NULL`),
		index("mission_generations_enrollment_created_idx").on(
			table.enrollmentId,
			table.createdAt,
		),
		index("mission_generations_track_status_idx").on(
			table.careerTrackId,
			table.status,
		),
	],
);

export const targetedReviewItems = pgTable(
	"targeted_review_items",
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
		skillNodeId: uuid("skill_node_id")
			.notNull()
			.references(() => skillNodes.id, { onDelete: "cascade" }),
		chapterNodeId: uuid("chapter_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		conceptNodeId: uuid("concept_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		missionId: uuid("mission_id").references(() => questMissions.id, {
			onDelete: "set null",
		}),
		source: reviewQueueSourceEnum("source").notNull(),
		priority: integer("priority").default(50).notNull(),
		reason: text("reason").notNull(),
		status: reviewQueueStatusEnum("status").default("due").notNull(),
		scheduledFor: date("scheduled_for").notNull(),
		intervalDays: integer("interval_days").default(1).notNull(),
		consecutivePasses: integer("consecutive_passes").default(0).notNull(),
		lastReviewedAt: timestamp("last_reviewed_at", { withTimezone: true }),
		history: jsonb("history")
			.$type<ReviewHistoryEntryJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("targeted_review_items_enrollment_concept_unique")
			.on(table.enrollmentId, table.conceptNodeId)
			.where(sql`${table.conceptNodeId} IS NOT NULL`),
		uniqueIndex("targeted_review_items_enrollment_skill_unique")
			.on(table.enrollmentId, table.skillNodeId)
			.where(sql`${table.conceptNodeId} IS NULL`),
		index("targeted_review_items_enrollment_status_date_idx").on(
			table.enrollmentId,
			table.status,
			table.scheduledFor,
		),
		index("targeted_review_items_enrollment_skill_idx").on(
			table.enrollmentId,
			table.skillNodeId,
		),
		index("targeted_review_items_user_idx").on(table.userId),
		index("targeted_review_items_mission_idx").on(table.missionId),
	],
);

// Append-only XP reward ledger (strictly separate from score_ledger, Doc §7.13).
export const xpEvents = pgTable(
	"xp_events",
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
		configId: uuid("config_id").references(
			(): AnyPgColumn => configurations.id,
			{ onDelete: "set null" },
		),
		missionId: uuid("mission_id")
			.notNull()
			.references(() => questMissions.id, { onDelete: "restrict" }),
		attemptId: uuid("attempt_id")
			.notNull()
			.references(() => missionAttempts.id, { onDelete: "restrict" }),
		idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull(),
		calendarDate: date("calendar_date").notNull(),
		source: xpEventSourceEnum("source").notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		baseXp: integer("base_xp").notNull(),
		awardedXp: integer("awarded_xp").notNull(),
		capApplied: boolean("cap_applied").default(false).notNull(),
		capReason: varchar("cap_reason", { length: 300 }),
		...immutableTimestamps,
	},
	(table) => [
		uniqueIndex("xp_events_idempotency_key_unique").on(table.idempotencyKey),
		uniqueIndex("xp_events_enrollment_attempt_unique").on(
			table.enrollmentId,
			table.attemptId,
		),
		index("xp_events_enrollment_date_idx").on(
			table.enrollmentId,
			table.calendarDate,
		),
		index("xp_events_enrollment_mission_date_idx").on(
			table.enrollmentId,
			table.missionId,
			table.calendarDate,
		),
		index("xp_events_user_idx").on(table.userId),
		index("xp_events_mission_idx").on(table.missionId),
		index("xp_events_attempt_idx").on(table.attemptId),
	],
);

export type QuestMission = typeof questMissions.$inferSelect;
export type NewQuestMission = typeof questMissions.$inferInsert;
export type MissionAttempt = typeof missionAttempts.$inferSelect;
export type NewMissionAttempt = typeof missionAttempts.$inferInsert;
export type MissionGeneration = typeof missionGenerations.$inferSelect;
export type NewMissionGeneration = typeof missionGenerations.$inferInsert;
export type TargetedReviewItem = typeof targetedReviewItems.$inferSelect;
export type NewTargetedReviewItem = typeof targetedReviewItems.$inferInsert;
export type XpEvent = typeof xpEvents.$inferSelect;
export type NewXpEvent = typeof xpEvents.$inferInsert;
