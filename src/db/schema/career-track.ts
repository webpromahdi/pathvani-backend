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
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../columns.js";
import { users } from "./auth.js";

export const packStatusEnum = pgEnum("pack_status", [
	"draft",
	"reviewed",
	"approved",
	"archived",
]);

export const skillNodeTypeEnum = pgEnum("skill_node_type", [
	"skill",
	"topic",
	"concept",
]);

export const rkpChunkSectionTypeEnum = pgEnum("rkp_chunk_section_type", [
	"role_overview",
	"responsibilities",
	"career_path",
	"concept_record",
	"tech_stack",
	"skill_policy",
	"skill_dependencies",
	"proficiency_expectation",
	"practical_project",
	"workplace_task",
	"interview_question",
	"interview_patterns",
	"assessment_guidelines",
	"scoring_guide",
	"assessment_fixture",
	"common_misconceptions",
	"references",
]);

export const rkpChunkDifficultyEnum = pgEnum("rkp_chunk_difficulty", [
	"beginner",
	"intermediate",
	"advanced",
]);

export const rkpRoleRelevanceEnum = pgEnum("rkp_role_relevance", [
	"essential",
	"recommended",
	"optional",
]);

export const scoringGuideJsonSchema = z.object({
	levels: z
		.array(
			z.object({
				level: z.union([
					z.literal(1),
					z.literal(2),
					z.literal(3),
					z.literal(4),
				]),
				label: z.string(),
				normalizedScore: z.number().min(0).max(100),
				description: z.string(),
			}),
		)
		.min(4)
		.max(4),
	criteria: z.array(
		z.object({
			key: z.string(),
			name: z.string(),
			weight: z.number().positive(),
			observableBehaviors: z.array(z.string()),
		}),
	),
	feedbackRequirements: z.array(z.string()).default([]),
});

export type ScoringGuideJson = z.infer<typeof scoringGuideJsonSchema>;

export const packProvenanceJsonSchema = z.array(
	z.object({
		sourceUrl: z.url(),
		publisher: z.string(),
		sourceType: z.string(),
		verificationStatus: z.enum(["pending", "verified", "retired"]),
		lastReviewedAt: z.string(),
	}),
);

export type PackProvenanceJson = z.infer<typeof packProvenanceJsonSchema>;

export const skillWeightsJsonSchema = z.record(
	z.uuid(),
	z.number().min(0).max(100),
);

export type SkillWeightsJson = z.infer<typeof skillWeightsJsonSchema>;

export const careerTrackAssessmentAreaJsonSchema = z.object({
	id: z.string().min(1).max(80),
	title: z.string().min(1).max(160),
	description: z.string().min(1).max(500),
	icon: z.string().min(1).max(40).default("code"),
	skillNodeId: z.uuid().optional(),
});

export type CareerTrackAssessmentAreaJson = z.infer<
	typeof careerTrackAssessmentAreaJsonSchema
>;

export const careerTrackMetadataJsonSchema = z.object({
	shortDescription: z.string().max(300).optional(),
	overview: z.string().max(2000).optional(),
	responsibilities: z.array(z.string().max(300)).optional(),
	technicalSkills: z.array(z.string().max(120)).optional(),
	assessmentHeadline: z.string().max(200).optional(),
	assessmentAreas: z.array(careerTrackAssessmentAreaJsonSchema).optional(),
});

export type CareerTrackMetadataJson = z.infer<
	typeof careerTrackMetadataJsonSchema
>;

export const rkpChunkMetadataJsonSchema = z.object({
	packExternalId: z.string().max(80).optional(),
	stack: z.string().max(40).optional(),
	prerequisiteCodes: z.array(z.string().max(80)).optional(),
	sourceIds: z.array(z.string().max(40)).optional(),
	relatedQuestionCodes: z.array(z.string().max(80)).optional(),
	questionCategory: z.string().max(80).optional(),
	isAnswerKeySensitive: z.boolean().optional(),
	reviewStatus: z.string().max(80).optional(),
	skillCodes: z.array(z.string().max(24)).optional(),
	conceptCodes: z.array(z.string().max(64)).optional(),
});

export type RkpChunkMetadataJson = z.infer<typeof rkpChunkMetadataJsonSchema>;

export const careerTracks = pgTable(
	"career_tracks",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		slug: varchar("slug", { length: 120 }).notNull(),
		name: varchar("name", { length: 160 }).notNull(),
		category: varchar("category", { length: 120 }).notNull(),
		description: text("description").notNull(),
		icon: varchar("icon", { length: 40 }).default("code").notNull(),
		level: varchar("level", { length: 64 }).default("Entry level").notNull(),
		metadata: jsonb("metadata")
			.$type<CareerTrackMetadataJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		activePackId: uuid("active_pack_id").references(
			(): AnyPgColumn => roleKnowledgePacks.id,
			{ onDelete: "set null" },
		),
		compatibleTrackIds: uuid("compatible_track_ids")
			.array()
			.default(sql`'{}'::uuid[]`)
			.notNull(),
		isActive: boolean("is_active").default(true).notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("career_tracks_slug_unique").on(table.slug),
		index("career_tracks_category_active_idx").on(
			table.category,
			table.isActive,
		),
		index("career_tracks_active_name_idx").on(table.isActive, table.name),
		index("career_tracks_active_pack_idx").on(table.activePackId),
	],
);

export const roleKnowledgePacks = pgTable(
	"role_knowledge_packs",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		version: varchar("version", { length: 40 }).notNull(),
		status: packStatusEnum("status").default("draft").notNull(),
		ragIndexRef: varchar("rag_index_ref", { length: 255 }),
		scoringGuide: jsonb("scoring_guide").$type<ScoringGuideJson>().notNull(),
		skillWeights: jsonb("skill_weights")
			.$type<SkillWeightsJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		mustHaveSkillIds: uuid("must_have_skill_ids")
			.array()
			.default(sql`'{}'::uuid[]`)
			.notNull(),
		provenance: jsonb("provenance")
			.$type<PackProvenanceJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		approvedBy: uuid("approved_by").references(() => users.id, {
			onDelete: "set null",
		}),
		publishedAt: timestamp("published_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("role_knowledge_packs_track_version_unique").on(
			table.careerTrackId,
			table.version,
		),
		index("role_knowledge_packs_track_status_idx").on(
			table.careerTrackId,
			table.status,
		),
	],
);

export const skillNodes = pgTable(
	"skill_nodes",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "cascade" }),
		parentId: uuid("parent_id").references((): AnyPgColumn => skillNodes.id, {
			onDelete: "cascade",
		}),
		nodeType: skillNodeTypeEnum("node_type").notNull(),
		slug: varchar("slug", { length: 120 }).notNull(),
		name: varchar("name", { length: 160 }).notNull(),
		description: text("description"),
		icon: varchar("icon", { length: 40 }),
		assessmentAreaKey: varchar("assessment_area_key", { length: 80 }),
		sortOrder: integer("sort_order").default(0).notNull(),
		isMustHave: boolean("is_must_have").default(false).notNull(),
		// Chapter = Topic: required Chapter Checkpoints are attached to topic nodes.
		isCheckpointRequired: boolean("is_checkpoint_required")
			.default(false)
			.notNull(),
		weight: numeric("weight", { precision: 5, scale: 2 })
			.default("0.00")
			.notNull(),
		...timestamps,
	},
	(table) => [
		unique("skill_nodes_track_parent_slug_unique")
			.on(table.careerTrackId, table.parentId, table.slug)
			.nullsNotDistinct(),
		index("skill_nodes_track_type_idx").on(table.careerTrackId, table.nodeType),
		index("skill_nodes_parent_idx").on(table.parentId),
	],
);

export const roleKnowledgeChunks = pgTable(
	"role_knowledge_chunks",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "cascade" }),
		skillNodeId: uuid("skill_node_id").references(() => skillNodes.id, {
			onDelete: "set null",
		}),
		sectionType: rkpChunkSectionTypeEnum("section_type").notNull(),
		externalCode: varchar("external_code", { length: 80 }).notNull(),
		skillCode: varchar("skill_code", { length: 24 }),
		conceptCode: varchar("concept_code", { length: 64 }),
		difficulty: rkpChunkDifficultyEnum("difficulty"),
		roleRelevance: rkpRoleRelevanceEnum("role_relevance"),
		title: varchar("title", { length: 255 }).notNull(),
		content: text("content").notNull(),
		tokenCount: integer("token_count").notNull(),
		sortOrder: integer("sort_order").default(0).notNull(),
		metadata: jsonb("metadata")
			.$type<RkpChunkMetadataJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("role_knowledge_chunks_pack_external_code_unique").on(
			table.packId,
			table.externalCode,
		),
		index("role_knowledge_chunks_pack_section_idx").on(
			table.packId,
			table.sectionType,
		),
		index("role_knowledge_chunks_pack_skill_node_idx").on(
			table.packId,
			table.skillNodeId,
		),
		index("role_knowledge_chunks_pack_skill_code_idx").on(
			table.packId,
			table.skillCode,
			table.sectionType,
		),
		index("role_knowledge_chunks_pack_concept_code_idx").on(
			table.packId,
			table.conceptCode,
		),
		index("role_knowledge_chunks_track_idx").on(table.careerTrackId),
		index("role_knowledge_chunks_skill_node_idx")
			.on(table.skillNodeId)
			.where(sql`${table.skillNodeId} IS NOT NULL`),
		index("role_knowledge_chunks_search_gin_idx").using(
			"gin",
			sql`to_tsvector('english', ${table.title} || ' ' || ${table.content})`,
		),
	],
);

export type CareerTrack = typeof careerTracks.$inferSelect;
export type NewCareerTrack = typeof careerTracks.$inferInsert;
export type RoleKnowledgePack = typeof roleKnowledgePacks.$inferSelect;
export type NewRoleKnowledgePack = typeof roleKnowledgePacks.$inferInsert;
export type SkillNode = typeof skillNodes.$inferSelect;
export type NewSkillNode = typeof skillNodes.$inferInsert;
export type RoleKnowledgeChunk = typeof roleKnowledgeChunks.$inferSelect;
export type NewRoleKnowledgeChunk = typeof roleKnowledgeChunks.$inferInsert;
