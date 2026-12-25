import { sql } from "drizzle-orm";
import {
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
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { careerTracks, roleKnowledgePacks } from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { missionAttempts } from "./quest-mission.js";

export const diagnosticAnalysisStatusEnum = pgEnum(
	"diagnostic_analysis_status",
	["processing", "completed", "failed"],
);

export const diagnosticGeneratorModeEnum = pgEnum("diagnostic_generator_mode", [
	"live_ai",
	"dev_deterministic_adapter",
]);

export const diagnosticFindingItemJsonSchema = z.object({
	kind: z.enum([
		"strengths",
		"needs_improvement",
		"missing_concept",
		"communication",
	]),
	label: z.string().min(1).max(80),
	headline: z.string().min(1).max(200),
	detail: z.string().min(1).max(1000),
	questionNumbers: z.array(z.number().int().positive()).default([]),
});

export type DiagnosticFindingItemJson = z.infer<
	typeof diagnosticFindingItemJsonSchema
>;

export const diagnosticReportFeedbackItemJsonSchema = z.object({
	title: z.string().min(1).max(80),
	detail: z.string().min(1).max(320),
	category: z
		.enum([
			"weak_concept",
			"missing_knowledge",
			"incorrect_understanding",
			"practical_gap",
		])
		.optional(),
	skillNodeId: z.uuid().nullable().optional(),
	areaId: z.string().min(1).max(80).nullable().optional(),
	questionNumbers: z.array(z.number().int().positive()).default([]),
});

export type DiagnosticReportFeedbackItemJson = z.infer<
	typeof diagnosticReportFeedbackItemJsonSchema
>;

export const diagnosticFindingJsonSchema = z.object({
	strengths: diagnosticFindingItemJsonSchema,
	needsImprovement: diagnosticFindingItemJsonSchema,
	missingConcept: diagnosticFindingItemJsonSchema,
	communication: diagnosticFindingItemJsonSchema,
	strengthItems: z
		.array(diagnosticReportFeedbackItemJsonSchema)
		.max(6)
		.optional(),
	skillGapItems: z
		.array(diagnosticReportFeedbackItemJsonSchema)
		.max(10)
		.optional(),
});

export type DiagnosticFindingJson = z.infer<typeof diagnosticFindingJsonSchema>;

export const diagnosticQuestionFeedbackJsonSchema = z.object({
	questionNumber: z.number().int().positive(),
	questionId: z.string().min(1).max(120),
	topic: z.string().min(1).max(200),
	skillNodeId: z.uuid().nullable(),
	areaId: z.string().min(1).max(80),
	status: z.enum(["assessed", "unassessed"]),
	score: z.number().min(0).max(100).nullable(),
	correctlyExplained: z.array(z.string()).default([]),
	missingOrIncorrect: z.array(z.string()).default([]),
	strengthNote: z.string().nullable().default(null),
	improvementNote: z.string().nullable().default(null),
	communicationNote: z.string().nullable().default(null),
	referenceExplanation: z.string().nullable().default(null),
});

export type DiagnosticQuestionFeedbackJson = z.infer<
	typeof diagnosticQuestionFeedbackJsonSchema
>;

export const diagnosticSkillAssessmentJsonSchema = z.object({
	skillNodeId: z.uuid(),
	slug: z.string().min(1).max(120),
	name: z.string().min(1).max(160),
	areaId: z.string().min(1).max(80).optional(),
	weight: z.number().min(0).max(100),
	isMustHave: z.boolean().default(false),
	status: z.enum([
		"not_assessed",
		"needs_improvement",
		"developing",
		"proficient",
		"mastered",
	]),
	seededScore: z.number().min(0).max(100).nullable(),
	answeredQuestions: z.number().int().min(0).default(0),
	totalQuestions: z.number().int().min(0).default(0),
	conceptNotes: z.array(z.string()).default([]),
});

export type DiagnosticSkillAssessmentJson = z.infer<
	typeof diagnosticSkillAssessmentJsonSchema
>;

export const diagnosticSkillMapNodeJsonSchema = z.object({
	areaId: z.string().min(1).max(80),
	skillNodeId: z.uuid().nullable(),
	title: z.string().min(1).max(160),
	icon: z.string().min(1).max(40).default("code"),
	proficiency: z.enum([
		"not_assessed",
		"needs_improvement",
		"developing",
		"proficient",
		"mastered",
	]),
	estimate: z.number().min(0).max(100).nullable(),
	questionNumbers: z.array(z.number().int().positive()).default([]),
	answeredQuestionNumbers: z.array(z.number().int().positive()).default([]),
	unassessedQuestionNumbers: z.array(z.number().int().positive()).default([]),
});

export type DiagnosticSkillMapNodeJson = z.infer<
	typeof diagnosticSkillMapNodeJsonSchema
>;

export const diagnosticUnassessedAreaJsonSchema = z.object({
	areaId: z.string().min(1).max(80),
	areaTitle: z.string().min(1).max(160),
	skillNodeId: z.uuid().nullable().optional(),
	questionNumbers: z.array(z.number().int().positive()).default([]),
});

export type DiagnosticUnassessedAreaJson = z.infer<
	typeof diagnosticUnassessedAreaJsonSchema
>;

export const diagnosticPriorityJsonSchema = z.object({
	id: z.string().min(1).max(120),
	rank: z.number().int().positive(),
	skillNodeId: z.uuid(),
	areaId: z.string().min(1).max(80),
	title: z.string().min(1).max(200),
	whatToImprove: z.string().min(1).max(1000),
	whyItMatters: z.string().min(1).max(1000),
	practiceNext: z.string().min(1).max(1000),
	questionNumbers: z.array(z.number().int().positive()).default([]),
	isMustHave: z.boolean().default(false),
});

export type DiagnosticPriorityJson = z.infer<
	typeof diagnosticPriorityJsonSchema
>;

export const diagnosticLegacySkillGapReportJsonSchema = z.object({
	strengths: z.array(z.string()),
	weakConcepts: z.array(z.string()),
	missingKnowledge: z.array(z.string()),
	communicationNotes: z.array(z.string()),
	recommendedPriorities: z.array(z.string()),
	skillSeedScores: z.record(z.uuid(), z.number().min(0).max(100)),
});

export type DiagnosticLegacySkillGapReportJson = z.infer<
	typeof diagnosticLegacySkillGapReportJsonSchema
>;

export const diagnosticCvComparisonItemJsonSchema = z.object({
	skill: z.string().min(1).max(120),
	matchedAreaId: z.string().min(1).max(80).nullable(),
	matchedSkillNodeId: z.uuid().nullable(),
	matchedAreaTitle: z.string().min(1).max(160).nullable(),
	testResult: z.enum([
		"proficient",
		"developing",
		"needs_improvement",
		"skipped",
		"not_tested",
		"no_result",
	]),
	questionNumbers: z.array(z.number().int().positive()).default([]),
});

export type DiagnosticCvComparisonItemJson = z.infer<
	typeof diagnosticCvComparisonItemJsonSchema
>;

export const diagnosticCvExtractedDetailsJsonSchema = z.object({
	skills: z.array(z.string().min(1).max(120)).max(30).default([]),
	education: z.array(z.string().min(1).max(200)).max(8).default([]),
	experience: z.array(z.string().min(1).max(200)).max(8).default([]),
	projects: z.array(z.string().min(1).max(200)).max(8).default([]),
	certifications: z.array(z.string().min(1).max(200)).max(8).default([]),
	detectedSections: z.array(z.string().min(1).max(60)).max(10).default([]),
});

export type DiagnosticCvExtractedDetailsJson = z.infer<
	typeof diagnosticCvExtractedDetailsJsonSchema
>;

export const diagnosticCvDocumentStatusEnum = z.enum([
	"processed",
	"insufficient_info",
	"incorrect_document",
	"parsing_failed",
	"expired",
	"not_uploaded",
]);

export type DiagnosticCvDocumentStatus = z.infer<
	typeof diagnosticCvDocumentStatusEnum
>;

export const diagnosticCvAlignmentLevelEnum = z.enum([
	"strong_alignment",
	"partial_overlap",
	"limited_overlap",
	"unrelated_background",
	"early_stage",
	"unable_to_assess",
]);

export type DiagnosticCvAlignmentLevel = z.infer<
	typeof diagnosticCvAlignmentLevelEnum
>;

export const diagnosticCvSkillCategoriesJsonSchema = z.object({
	relevant: z.array(z.string().min(1).max(120)).max(25).default([]),
	transferable: z.array(z.string().min(1).max(120)).max(25).default([]),
	other: z.array(z.string().min(1).max(120)).max(25).default([]),
});

export type DiagnosticCvSkillCategoriesJson = z.infer<
	typeof diagnosticCvSkillCategoriesJsonSchema
>;

export const diagnosticCvSourceFileJsonSchema = z.object({
	fileName: z.string().min(1).max(200),
	uploadedAt: z.string().min(1).max(80),
	expiresAt: z.string().min(1).max(80).nullable().optional(),
	extractionStatus: z.enum(["extracted", "unavailable"]).nullable().optional(),
});

export type DiagnosticCvSourceFileJson = z.infer<
	typeof diagnosticCvSourceFileJsonSchema
>;

export const diagnosticCvOverviewJsonSchema = z.object({
	documentStatus: diagnosticCvDocumentStatusEnum,
	processingLabel: z.string().min(1).max(120),
	alignmentLevel: diagnosticCvAlignmentLevelEnum,
	alignmentLabel: z.string().min(1).max(80),
	professionalBackground: z.string().min(1).max(160).nullable().default(null),
	targetTrackName: z.string().min(1).max(160),
	alignmentExplanation: z.string().min(1).max(600),
	isCareerTransition: z.boolean().default(false),
	isFreshGraduate: z.boolean().default(false),
	skillCategories: diagnosticCvSkillCategoriesJsonSchema,
	skillsToExplore: z.array(z.string().min(1).max(120)).max(15).default([]),
	skillsToExploreNote: z.string().min(1).max(300).nullable().default(null),
	totalSkillsCount: z.number().int().min(0).default(0),
	packId: z.uuid().nullable().optional(),
	packVersion: z.string().max(40).nullable().optional(),
	analyzedAt: z.string().max(80).optional(),
});

export type DiagnosticCvOverviewJson = z.infer<
	typeof diagnosticCvOverviewJsonSchema
>;

export const diagnosticCvComparisonJsonSchema = z.object({
	status: z.enum([
		"compared",
		"cv_text_unavailable",
		"cv_not_used",
		"no_cv_skills_detected",
		"legacy_unconfirmed",
	]),
	cvTextExtracted: z.boolean().nullable(),
	cvUsedInAnalysis: z.boolean().nullable(),
	items: z.array(diagnosticCvComparisonItemJsonSchema).default([]),
	extractedDetails: diagnosticCvExtractedDetailsJsonSchema.optional(),
	overview: diagnosticCvOverviewJsonSchema.optional(),
	sourceFile: diagnosticCvSourceFileJsonSchema.nullable().optional(),
	note: z.string().min(1).max(500),
});

export type DiagnosticCvComparisonJson = z.infer<
	typeof diagnosticCvComparisonJsonSchema
>;

export const diagnosticReports = pgTable(
	"diagnostic_reports",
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
		attemptId: uuid("attempt_id")
			.notNull()
			.references(() => missionAttempts.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		packVersion: varchar("pack_version", { length: 40 }).notNull(),
		scoringGuideRef: varchar("scoring_guide_ref", { length: 160 }),
		promptVersion: varchar("prompt_version", { length: 40 }),
		analysisStatus: diagnosticAnalysisStatusEnum("analysis_status")
			.default("processing")
			.notNull(),
		analysisStage: varchar("analysis_stage", { length: 64 })
			.default("answers_received")
			.notNull(),
		analysisAttempts: integer("analysis_attempts").default(1).notNull(),
		lastErrorCode: varchar("last_error_code", { length: 80 }),
		lastErrorMessage: text("last_error_message"),
		generatorMode: diagnosticGeneratorModeEnum("generator_mode")
			.default("dev_deterministic_adapter")
			.notNull(),
		aiProvider: varchar("ai_provider", { length: 64 }),
		aiModel: varchar("ai_model", { length: 120 }),
		answeredCount: integer("answered_count").default(0).notNull(),
		totalQuestions: integer("total_questions").default(0).notNull(),
		skippedQuestionNumbers: jsonb("skipped_question_numbers")
			.$type<number[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		overallScore: numeric("overall_score", { precision: 5, scale: 2 }),
		summary: text("summary"),
		findings: jsonb("findings").$type<DiagnosticFindingJson>(),
		questionFeedback: jsonb("question_feedback")
			.$type<DiagnosticQuestionFeedbackJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		skillAssessments: jsonb("skill_assessments")
			.$type<DiagnosticSkillAssessmentJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		skillMapNodes: jsonb("skill_map_nodes")
			.$type<DiagnosticSkillMapNodeJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		unassessedAreas: jsonb("unassessed_areas")
			.$type<DiagnosticUnassessedAreaJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		unassessedReportNote: text("unassessed_report_note"),
		unassessedRankingNote: text("unassessed_ranking_note"),
		priorities: jsonb("priorities")
			.$type<DiagnosticPriorityJson[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		cvComparison: jsonb(
			"cv_comparison",
		).$type<DiagnosticCvComparisonJson | null>(),
		legacySkillGapReport: jsonb(
			"legacy_skill_gap_report",
		).$type<DiagnosticLegacySkillGapReportJson>(),
		ledgerSeededAt: timestamp("ledger_seeded_at", { withTimezone: true }),
		analysisStartedAt: timestamp("analysis_started_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		analysisCompletedAt: timestamp("analysis_completed_at", {
			withTimezone: true,
		}),
		...timestamps,
	},
	(table) => [
		uniqueIndex("diagnostic_reports_attempt_unique").on(table.attemptId),
		uniqueIndex("diagnostic_reports_enrollment_unique").on(table.enrollmentId),
		index("diagnostic_reports_user_status_idx").on(
			table.userId,
			table.analysisStatus,
		),
		index("diagnostic_reports_track_pack_idx").on(
			table.careerTrackId,
			table.packId,
		),
	],
);

export type DiagnosticReport = typeof diagnosticReports.$inferSelect;
export type NewDiagnosticReport = typeof diagnosticReports.$inferInsert;
