CREATE TYPE "public"."background_job_status" AS ENUM('running', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."sprint_generation_status" AS ENUM('queued', 'processing', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."sprint_generation_trigger" AS ENUM('manual_setup', 'manual_regenerate', 'schedule_edit', 'early_resume', 'weekly_rollover');--> statement-breakpoint
CREATE TYPE "public"."sprint_pause_lifecycle" AS ENUM('scheduled', 'approval_pending', 'approved', 'active', 'declined', 'completed', 'resumed_early', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."sprint_pause_reason" AS ENUM('rest', 'examination', 'holiday', 'extended');--> statement-breakpoint
ALTER TYPE "public"."review_request_type" ADD VALUE 'payment_risk_review';--> statement-breakpoint
ALTER TYPE "public"."payment_provider" ADD VALUE 'sslcommerz';--> statement-breakpoint
CREATE TABLE "background_job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_name" varchar(80) NOT NULL,
	"run_key" varchar(160) NOT NULL,
	"status" "background_job_status" DEFAULT 'running' NOT NULL,
	"attempt_count" integer DEFAULT 1 NOT NULL,
	"items_processed" integer DEFAULT 0 NOT NULL,
	"items_succeeded" integer DEFAULT 0 NOT NULL,
	"items_failed" integer DEFAULT 0 NOT NULL,
	"error_summary" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sprint_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"week_start_date" date NOT NULL,
	"week_end_date" date NOT NULL,
	"sprint_week_number" integer NOT NULL,
	"trigger_source" "sprint_generation_trigger" NOT NULL,
	"status" "sprint_generation_status" DEFAULT 'queued' NOT NULL,
	"stage" varchar(64) DEFAULT 'reviewing_skill_gaps' NOT NULL,
	"idempotency_key" varchar(160),
	"pack_id" uuid,
	"pack_version" varchar(40),
	"ai_workflow" varchar(80),
	"ai_provider" varchar(64),
	"ai_model" varchar(120),
	"prompt_version" varchar(40),
	"generator_mode" varchar(40) DEFAULT 'deterministic_fallback' NOT NULL,
	"why_this_sprint" jsonb,
	"input_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" varchar(80),
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sprint_pauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"reason_type" "sprint_pause_reason" NOT NULL,
	"pause_category" varchar(40),
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"original_end_date" date NOT NULL,
	"resume_date" date NOT NULL,
	"calendar_days" integer NOT NULL,
	"preparation_days" integer NOT NULL,
	"requires_approval" boolean DEFAULT false NOT NULL,
	"lifecycle_state" "sprint_pause_lifecycle" NOT NULL,
	"review_request_id" uuid,
	"note" text,
	"resolution_note" text,
	"resumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprint_pauses_valid_range" CHECK ("sprint_pauses"."end_date" >= "sprint_pauses"."start_date"),
	CONSTRAINT "sprint_pauses_calendar_days_positive" CHECK ("sprint_pauses"."calendar_days" > 0),
	CONSTRAINT "sprint_pauses_prep_days_non_negative" CHECK ("sprint_pauses"."preparation_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "batch_joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "sprint_setup_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "enrollments" ADD COLUMN "pending_schedule_change" jsonb;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD COLUMN "pause_record_id" uuid;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD COLUMN "planned_budget_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD COLUMN "day_summary" varchar(160);--> statement-breakpoint
ALTER TABLE "sprint_days" ADD COLUMN "resumed_early" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD COLUMN "note" varchar(500);--> statement-breakpoint
ALTER TABLE "sprint_generations" ADD CONSTRAINT "sprint_generations_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_generations" ADD CONSTRAINT "sprint_generations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_generations" ADD CONSTRAINT "sprint_generations_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_generations" ADD CONSTRAINT "sprint_generations_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_pauses" ADD CONSTRAINT "sprint_pauses_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_pauses" ADD CONSTRAINT "sprint_pauses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_pauses" ADD CONSTRAINT "sprint_pauses_review_request_id_review_requests_id_fk" FOREIGN KEY ("review_request_id") REFERENCES "public"."review_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "background_job_runs_run_key_unique" ON "background_job_runs" USING btree ("run_key");--> statement-breakpoint
CREATE INDEX "background_job_runs_job_created_idx" ON "background_job_runs" USING btree ("job_name","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_generations_active_unique" ON "sprint_generations" USING btree ("enrollment_id","week_start_date") WHERE "sprint_generations"."status" IN ('queued', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_generations_enrollment_idem_unique" ON "sprint_generations" USING btree ("enrollment_id","idempotency_key") WHERE "sprint_generations"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sprint_generations_enrollment_week_idx" ON "sprint_generations" USING btree ("enrollment_id","week_start_date","created_at");--> statement-breakpoint
CREATE INDEX "sprint_pauses_enrollment_dates_idx" ON "sprint_pauses" USING btree ("enrollment_id","start_date","end_date");--> statement-breakpoint
CREATE INDEX "sprint_pauses_enrollment_state_idx" ON "sprint_pauses" USING btree ("enrollment_id","lifecycle_state");--> statement-breakpoint
ALTER TABLE "sprint_days" ADD CONSTRAINT "sprint_days_pause_record_id_sprint_pauses_id_fk" FOREIGN KEY ("pause_record_id") REFERENCES "public"."sprint_pauses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_enrollment_type_status_idx" ON "payments" USING btree ("enrollment_id","payment_type","status","created_at");--> statement-breakpoint
CREATE INDEX "sprint_days_pause_record_idx" ON "sprint_days" USING btree ("pause_record_id");