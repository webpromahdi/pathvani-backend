CREATE TYPE "public"."rkp_chunk_difficulty" AS ENUM('beginner', 'intermediate', 'advanced');--> statement-breakpoint
CREATE TYPE "public"."rkp_chunk_section_type" AS ENUM('role_overview', 'responsibilities', 'career_path', 'concept_record', 'tech_stack', 'skill_policy', 'skill_dependencies', 'proficiency_expectation', 'practical_project', 'workplace_task', 'interview_question', 'interview_patterns', 'assessment_guidelines', 'scoring_guide', 'assessment_fixture', 'common_misconceptions', 'references');--> statement-breakpoint
CREATE TYPE "public"."rkp_role_relevance" AS ENUM('essential', 'recommended', 'optional');--> statement-breakpoint
CREATE TABLE "role_knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pack_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"skill_node_id" uuid,
	"section_type" "rkp_chunk_section_type" NOT NULL,
	"external_code" varchar(80) NOT NULL,
	"skill_code" varchar(24),
	"concept_code" varchar(64),
	"difficulty" "rkp_chunk_difficulty",
	"role_relevance" "rkp_role_relevance",
	"title" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"token_count" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "role_knowledge_chunks" ADD CONSTRAINT "role_knowledge_chunks_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_knowledge_chunks" ADD CONSTRAINT "role_knowledge_chunks_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_knowledge_chunks" ADD CONSTRAINT "role_knowledge_chunks_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "role_knowledge_chunks_pack_external_code_unique" ON "role_knowledge_chunks" USING btree ("pack_id","external_code");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_pack_section_idx" ON "role_knowledge_chunks" USING btree ("pack_id","section_type");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_pack_skill_node_idx" ON "role_knowledge_chunks" USING btree ("pack_id","skill_node_id");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_pack_skill_code_idx" ON "role_knowledge_chunks" USING btree ("pack_id","skill_code","section_type");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_pack_concept_code_idx" ON "role_knowledge_chunks" USING btree ("pack_id","concept_code");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_search_gin_idx" ON "role_knowledge_chunks" USING gin (to_tsvector('english', "title" || ' ' || "content"));