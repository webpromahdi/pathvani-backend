CREATE TYPE "public"."calibration_assessment_status" AS ENUM('assigned', 'submitted', 'passed', 'recalibration_required', 'expired');--> statement-breakpoint
ALTER TYPE "public"."review_request_type" ADD VALUE 'scorecard_correction';--> statement-breakpoint
CREATE TABLE "mentor_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mentor_user_id" uuid NOT NULL,
	"severity" "admin_notification_severity" DEFAULT 'info' NOT NULL,
	"category" varchar(64) NOT NULL,
	"title" varchar(200) NOT NULL,
	"message" text NOT NULL,
	"target_type" varchar(64),
	"target_id" uuid,
	"dedupe_key" varchar(160),
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mentor_calibration_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mentor_user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"assigned_by_admin_id" uuid,
	"title" varchar(200) NOT NULL,
	"sample_transcript" text NOT NULL,
	"reference_evaluation" jsonb NOT NULL,
	"agreement_threshold_percent" numeric(5, 2) DEFAULT '80.00' NOT NULL,
	"status" "calibration_assessment_status" DEFAULT 'assigned' NOT NULL,
	"mentor_scorecard_id" uuid,
	"agreement_score_percent" numeric(5, 2),
	"agreement_details" jsonb,
	"due_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"reviewed_by_admin_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mentor_scorecard_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_id" uuid NOT NULL,
	"mentor_user_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"submitted_scorecard_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "duration_seconds" integer DEFAULT 600 NOT NULL;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "current_question_index" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "cancellation_reason" text;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "cancelled_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "mentor_notifications" ADD CONSTRAINT "mentor_notifications_mentor_user_id_users_id_fk" FOREIGN KEY ("mentor_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_mentor_user_id_users_id_fk" FOREIGN KEY ("mentor_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_assigned_by_admin_id_users_id_fk" FOREIGN KEY ("assigned_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_mentor_scorecard_id_scorecards_id_fk" FOREIGN KEY ("mentor_scorecard_id") REFERENCES "public"."scorecards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_calibration_assessments" ADD CONSTRAINT "mentor_calibration_assessments_reviewed_by_admin_id_users_id_fk" FOREIGN KEY ("reviewed_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_scorecard_drafts" ADD CONSTRAINT "mentor_scorecard_drafts_interview_id_mock_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_scorecard_drafts" ADD CONSTRAINT "mentor_scorecard_drafts_mentor_user_id_users_id_fk" FOREIGN KEY ("mentor_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_scorecard_drafts" ADD CONSTRAINT "mentor_scorecard_drafts_submitted_scorecard_id_scorecards_id_fk" FOREIGN KEY ("submitted_scorecard_id") REFERENCES "public"."scorecards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_notifications_mentor_dedupe_unique" ON "mentor_notifications" USING btree ("mentor_user_id","dedupe_key") WHERE "mentor_notifications"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mentor_notifications_mentor_read_created_idx" ON "mentor_notifications" USING btree ("mentor_user_id","is_read","created_at");--> statement-breakpoint
CREATE INDEX "mentor_notifications_target_idx" ON "mentor_notifications" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "mentor_calibration_assessments_mentor_status_idx" ON "mentor_calibration_assessments" USING btree ("mentor_user_id","status");--> statement-breakpoint
CREATE INDEX "mentor_calibration_assessments_track_idx" ON "mentor_calibration_assessments" USING btree ("career_track_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_scorecard_drafts_interview_mentor_unique" ON "mentor_scorecard_drafts" USING btree ("interview_id","mentor_user_id");--> statement-breakpoint
CREATE INDEX "mentor_scorecard_drafts_mentor_idx" ON "mentor_scorecard_drafts" USING btree ("mentor_user_id");--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_cancelled_by_user_id_users_id_fk" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;