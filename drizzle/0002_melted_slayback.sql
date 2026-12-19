CREATE TYPE "public"."diagnostic_analysis_status" AS ENUM('processing', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."diagnostic_generator_mode" AS ENUM('live_ai', 'dev_deterministic_adapter');--> statement-breakpoint
CREATE TABLE "diagnostic_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"pack_version" varchar(40) NOT NULL,
	"scoring_guide_ref" varchar(160),
	"prompt_version" varchar(40),
	"analysis_status" "diagnostic_analysis_status" DEFAULT 'processing' NOT NULL,
	"analysis_stage" varchar(64) DEFAULT 'answers_received' NOT NULL,
	"analysis_attempts" integer DEFAULT 1 NOT NULL,
	"last_error_code" varchar(80),
	"last_error_message" text,
	"generator_mode" "diagnostic_generator_mode" DEFAULT 'dev_deterministic_adapter' NOT NULL,
	"ai_provider" varchar(64),
	"ai_model" varchar(120),
	"answered_count" integer DEFAULT 0 NOT NULL,
	"total_questions" integer DEFAULT 0 NOT NULL,
	"skipped_question_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"overall_score" numeric(5, 2),
	"summary" text,
	"findings" jsonb,
	"question_feedback" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skill_assessments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skill_map_nodes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unassessed_areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unassessed_report_note" text,
	"unassessed_ranking_note" text,
	"priorities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"legacy_skill_gap_report" jsonb,
	"ledger_seeded_at" timestamp with time zone,
	"analysis_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"analysis_completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "career_tracks" ADD COLUMN "icon" varchar(40) DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "career_tracks" ADD COLUMN "level" varchar(64) DEFAULT 'Entry level' NOT NULL;--> statement-breakpoint
ALTER TABLE "career_tracks" ADD COLUMN "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_nodes" ADD COLUMN "icon" varchar(40);--> statement-breakpoint
ALTER TABLE "skill_nodes" ADD COLUMN "assessment_area_key" varchar(80);--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "intake_draft" jsonb;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "onboarding_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "flagged_question_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "current_question_index" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "last_saved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "diagnostic_reports" ADD CONSTRAINT "diagnostic_reports_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "diagnostic_reports" ADD CONSTRAINT "diagnostic_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "diagnostic_reports" ADD CONSTRAINT "diagnostic_reports_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "diagnostic_reports" ADD CONSTRAINT "diagnostic_reports_attempt_id_mission_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."mission_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "diagnostic_reports" ADD CONSTRAINT "diagnostic_reports_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "diagnostic_reports_attempt_unique" ON "diagnostic_reports" USING btree ("attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "diagnostic_reports_enrollment_unique" ON "diagnostic_reports" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX "diagnostic_reports_user_status_idx" ON "diagnostic_reports" USING btree ("user_id","analysis_status");--> statement-breakpoint
CREATE INDEX "diagnostic_reports_track_pack_idx" ON "diagnostic_reports" USING btree ("career_track_id","pack_id");--> statement-breakpoint
CREATE INDEX "career_tracks_active_name_idx" ON "career_tracks" USING btree ("is_active","name");