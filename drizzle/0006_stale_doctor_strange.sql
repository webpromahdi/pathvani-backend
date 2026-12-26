CREATE TYPE "public"."mission_generation_status" AS ENUM('queued', 'planning', 'retrieving', 'generating', 'validating', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."review_queue_source" AS ENUM('diagnostic', 'quest_mission', 'chapter_checkpoint', 'skill_freshness', 'peer_interview', 'mentor_interview');--> statement-breakpoint
CREATE TYPE "public"."review_queue_status" AS ENUM('due', 'upcoming', 'completed');--> statement-breakpoint
CREATE TYPE "public"."xp_event_source" AS ENUM('quest_mission', 'chapter_checkpoint', 'daily_quest', 'review');--> statement-breakpoint
ALTER TYPE "public"."config_type" ADD VALUE 'career_quest_rules';--> statement-breakpoint
CREATE TABLE "mission_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"pack_id" uuid,
	"pack_version" varchar(40),
	"skill_node_id" uuid,
	"chapter_node_id" uuid,
	"concept_node_id" uuid,
	"mission_type" "mission_type" NOT NULL,
	"difficulty" "difficulty_level" DEFAULT 'beginner' NOT NULL,
	"target_mission_id" uuid,
	"status" "mission_generation_status" DEFAULT 'queued' NOT NULL,
	"stage" varchar(64) DEFAULT 'planning' NOT NULL,
	"idempotency_key" varchar(160),
	"prompt_version" varchar(40),
	"ai_provider" varchar(64),
	"ai_model" varchar(120),
	"generator_mode" varchar(40) DEFAULT 'dev_deterministic_adapter' NOT NULL,
	"retrieved_chunk_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"validation_report" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" varchar(80),
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "targeted_review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"skill_node_id" uuid NOT NULL,
	"chapter_node_id" uuid,
	"concept_node_id" uuid,
	"mission_id" uuid,
	"source" "review_queue_source" NOT NULL,
	"priority" integer DEFAULT 50 NOT NULL,
	"reason" text NOT NULL,
	"status" "review_queue_status" DEFAULT 'due' NOT NULL,
	"scheduled_for" date NOT NULL,
	"interval_days" integer DEFAULT 1 NOT NULL,
	"consecutive_passes" integer DEFAULT 0 NOT NULL,
	"last_reviewed_at" timestamp with time zone,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "xp_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"config_id" uuid,
	"mission_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"idempotency_key" varchar(160) NOT NULL,
	"calendar_date" date NOT NULL,
	"source" "xp_event_source" NOT NULL,
	"title" varchar(200) NOT NULL,
	"base_xp" integer NOT NULL,
	"awarded_xp" integer NOT NULL,
	"cap_applied" boolean DEFAULT false NOT NULL,
	"cap_reason" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "pack_version" varchar(40);--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "content_version" varchar(40);--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "scoring_config_id" uuid;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "parent_attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "retry_challenge_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "used_simpler_practice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "is_equivalent_retry" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "assistance_events" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "xp_cap_note" varchar(300);--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "submission_idempotency_key" varchar(160);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "chapter_node_id" uuid;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "concept_node_id" uuid;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "prerequisite_chapter_node_id" uuid;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "estimated_minutes" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "pass_threshold" integer DEFAULT 70 NOT NULL;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "restricts_assistance_during_attempt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "pack_version" varchar(40);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "scoring_guide_ref" varchar(160);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "prompt_version" varchar(40);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "ai_provider" varchar(64);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "ai_model" varchar(120);--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "validation_status" varchar(32) DEFAULT 'passed' NOT NULL;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "generated_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "reviewed_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD COLUMN "generation_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_chapter_node_id_skill_nodes_id_fk" FOREIGN KEY ("chapter_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_concept_node_id_skill_nodes_id_fk" FOREIGN KEY ("concept_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_generations" ADD CONSTRAINT "mission_generations_target_mission_id_quest_missions_id_fk" FOREIGN KEY ("target_mission_id") REFERENCES "public"."quest_missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_chapter_node_id_skill_nodes_id_fk" FOREIGN KEY ("chapter_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_concept_node_id_skill_nodes_id_fk" FOREIGN KEY ("concept_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "targeted_review_items" ADD CONSTRAINT "targeted_review_items_mission_id_quest_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."quest_missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_config_id_configurations_id_fk" FOREIGN KEY ("config_id") REFERENCES "public"."configurations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_mission_id_quest_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."quest_missions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_attempt_id_mission_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."mission_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mission_generations_user_idem_unique" ON "mission_generations" USING btree ("user_id","idempotency_key") WHERE "mission_generations"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mission_generations_enrollment_created_idx" ON "mission_generations" USING btree ("enrollment_id","created_at");--> statement-breakpoint
CREATE INDEX "mission_generations_track_status_idx" ON "mission_generations" USING btree ("career_track_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "targeted_review_items_enrollment_concept_unique" ON "targeted_review_items" USING btree ("enrollment_id","concept_node_id") WHERE "targeted_review_items"."concept_node_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "targeted_review_items_enrollment_skill_unique" ON "targeted_review_items" USING btree ("enrollment_id","skill_node_id") WHERE "targeted_review_items"."concept_node_id" IS NULL;--> statement-breakpoint
CREATE INDEX "targeted_review_items_enrollment_status_date_idx" ON "targeted_review_items" USING btree ("enrollment_id","status","scheduled_for");--> statement-breakpoint
CREATE INDEX "targeted_review_items_enrollment_skill_idx" ON "targeted_review_items" USING btree ("enrollment_id","skill_node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "xp_events_idempotency_key_unique" ON "xp_events" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "xp_events_enrollment_attempt_unique" ON "xp_events" USING btree ("enrollment_id","attempt_id");--> statement-breakpoint
CREATE INDEX "xp_events_enrollment_date_idx" ON "xp_events" USING btree ("enrollment_id","calendar_date");--> statement-breakpoint
CREATE INDEX "xp_events_enrollment_mission_date_idx" ON "xp_events" USING btree ("enrollment_id","mission_id","calendar_date");--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_scoring_config_id_configurations_id_fk" FOREIGN KEY ("scoring_config_id") REFERENCES "public"."configurations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_parent_attempt_id_mission_attempts_id_fk" FOREIGN KEY ("parent_attempt_id") REFERENCES "public"."mission_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_chapter_node_id_skill_nodes_id_fk" FOREIGN KEY ("chapter_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_concept_node_id_skill_nodes_id_fk" FOREIGN KEY ("concept_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_prerequisite_chapter_node_id_skill_nodes_id_fk" FOREIGN KEY ("prerequisite_chapter_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_generated_by_user_id_users_id_fk" FOREIGN KEY ("generated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mission_attempts_enrollment_idem_unique" ON "mission_attempts" USING btree ("enrollment_id","submission_idempotency_key") WHERE "mission_attempts"."submission_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mission_attempts_enrollment_mission_status_idx" ON "mission_attempts" USING btree ("enrollment_id","mission_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "quest_missions_daily_track_date_unique" ON "quest_missions" USING btree ("career_track_id","quest_date") WHERE "quest_missions"."mission_type" = 'daily_quest' AND "quest_missions"."batch_id" IS NULL;--> statement-breakpoint
CREATE INDEX "quest_missions_chapter_type_order_idx" ON "quest_missions" USING btree ("career_track_id","chapter_node_id","mission_type","sort_order");--> statement-breakpoint
CREATE INDEX "quest_missions_concept_node_idx" ON "quest_missions" USING btree ("concept_node_id");