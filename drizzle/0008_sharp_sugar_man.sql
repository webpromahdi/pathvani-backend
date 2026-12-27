CREATE TYPE "public"."mentor_availability_slot_status" AS ENUM('open', 'booked', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."practice_credit_event_type" AS ENUM('initial_grant', 'booking_escrow', 'interviewer_reward', 'no_show_refund', 'no_show_penalty', 'admin_adjustment');--> statement-breakpoint
CREATE TABLE "mentor_availability_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mentor_user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"slot_start_at" timestamp with time zone NOT NULL,
	"slot_end_at" timestamp with time zone NOT NULL,
	"week_start_date" date NOT NULL,
	"status" "mentor_availability_slot_status" DEFAULT 'open' NOT NULL,
	"booked_interview_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mentor_availability_slots_time_order" CHECK ("mentor_availability_slots"."slot_end_at" > "mentor_availability_slots"."slot_start_at")
);
--> statement-breakpoint
CREATE TABLE "mentor_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"approved_track_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_calibrated" boolean DEFAULT false NOT NULL,
	"calibrated_at" timestamp with time zone,
	"headline" text,
	"credentials" text,
	"weekly_capacity" integer DEFAULT 5 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mentor_profiles_weekly_capacity_positive" CHECK ("mentor_profiles"."weekly_capacity" > 0)
);
--> statement-breakpoint
CREATE TABLE "practice_credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"interview_id" uuid,
	"event_type" "practice_credit_event_type" NOT NULL,
	"delta" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"idempotency_key" varchar(160) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "practice_credit_ledger_balance_non_negative" CHECK ("practice_credit_ledger"."balance_after" >= 0)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sessions_revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "interviewer_enrollment_id" uuid;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "candidate_joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "interviewer_joined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "no_show_user_id" uuid;--> statement-breakpoint
ALTER TABLE "scorecards" ADD COLUMN "candidate_enrollment_id" uuid;--> statement-breakpoint
ALTER TABLE "mentor_availability_slots" ADD CONSTRAINT "mentor_availability_slots_mentor_user_id_users_id_fk" FOREIGN KEY ("mentor_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_availability_slots" ADD CONSTRAINT "mentor_availability_slots_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_availability_slots" ADD CONSTRAINT "mentor_availability_slots_booked_interview_id_mock_interviews_id_fk" FOREIGN KEY ("booked_interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD CONSTRAINT "mentor_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_credit_ledger" ADD CONSTRAINT "practice_credit_ledger_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_credit_ledger" ADD CONSTRAINT "practice_credit_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "practice_credit_ledger" ADD CONSTRAINT "practice_credit_ledger_interview_id_mock_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_availability_slots_mentor_start_unique" ON "mentor_availability_slots" USING btree ("mentor_user_id","slot_start_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_availability_slots_interview_unique" ON "mentor_availability_slots" USING btree ("booked_interview_id") WHERE "mentor_availability_slots"."booked_interview_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mentor_availability_slots_track_status_start_idx" ON "mentor_availability_slots" USING btree ("career_track_id","status","slot_start_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mentor_profiles_user_unique" ON "mentor_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mentor_profiles_active_calibrated_idx" ON "mentor_profiles" USING btree ("is_active","is_calibrated");--> statement-breakpoint
CREATE INDEX "mentor_profiles_approved_tracks_gin_idx" ON "mentor_profiles" USING gin ("approved_track_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "practice_credit_ledger_idempotency_key_unique" ON "practice_credit_ledger" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "practice_credit_ledger_enrollment_created_idx" ON "practice_credit_ledger" USING btree ("enrollment_id","created_at");--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_interviewer_enrollment_id_enrollments_id_fk" FOREIGN KEY ("interviewer_enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_no_show_user_id_users_id_fk" FOREIGN KEY ("no_show_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_candidate_enrollment_id_enrollments_id_fk" FOREIGN KEY ("candidate_enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "career_tracks_active_pack_idx" ON "career_tracks" USING btree ("active_pack_id");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_track_idx" ON "role_knowledge_chunks" USING btree ("career_track_id");--> statement-breakpoint
CREATE INDEX "role_knowledge_chunks_skill_node_idx" ON "role_knowledge_chunks" USING btree ("skill_node_id") WHERE "role_knowledge_chunks"."skill_node_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "enrollments_cv_expires_at_idx" ON "enrollments" USING btree ((("cv_asset"->>'expiresAt')::timestamptz)) WHERE "enrollments"."cv_asset" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mock_interviews_candidate_enrollment_idx" ON "mock_interviews" USING btree ("candidate_enrollment_id","interview_type","status");--> statement-breakpoint
CREATE INDEX "scorecards_candidate_enrollment_idx" ON "scorecards" USING btree ("candidate_enrollment_id") WHERE "scorecards"."candidate_enrollment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mission_attempts_mission_idx" ON "mission_attempts" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "targeted_review_items_user_idx" ON "targeted_review_items" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "targeted_review_items_mission_idx" ON "targeted_review_items" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "xp_events_user_idx" ON "xp_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "xp_events_mission_idx" ON "xp_events" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "xp_events_attempt_idx" ON "xp_events" USING btree ("attempt_id");--> statement-breakpoint
CREATE INDEX "job_applications_enrollment_idx" ON "job_applications" USING btree ("enrollment_id");--> statement-breakpoint
CREATE INDEX "job_applications_passport_idx" ON "job_applications" USING btree ("passport_id");--> statement-breakpoint
CREATE INDEX "job_posts_compatible_tracks_gin_idx" ON "job_posts" USING gin ("compatible_track_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "score_ledger_attempt_skill_event_unique" ON "score_ledger" USING btree ("mission_attempt_id",COALESCE("skill_node_id", '00000000-0000-0000-0000-000000000000'::uuid),"event_type") WHERE "score_ledger"."mission_attempt_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "score_ledger_enrollment_active_day_unique" ON "score_ledger" USING btree ("enrollment_id","sprint_day_id") WHERE "score_ledger"."event_type" = 'active_day' AND "score_ledger"."sprint_day_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "score_ledger_mission_attempt_idx" ON "score_ledger" USING btree ("mission_attempt_id") WHERE "score_ledger"."mission_attempt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "score_ledger_sprint_day_idx" ON "score_ledger" USING btree ("sprint_day_id") WHERE "score_ledger"."sprint_day_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "score_ledger_scorecard_idx" ON "score_ledger" USING btree ("scorecard_id") WHERE "score_ledger"."scorecard_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "score_ledger_config_idx" ON "score_ledger" USING btree ("config_id");--> statement-breakpoint
CREATE INDEX "score_ledger_pack_idx" ON "score_ledger" USING btree ("pack_id") WHERE "score_ledger"."pack_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK ("users"."email" IS NULL OR "users"."email" = lower("users"."email"));--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_date_order" CHECK ("batches"."end_date" IS NULL OR "batches"."end_date" >= "batches"."start_date");--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_no_self_interview" CHECK ("mock_interviews"."candidate_user_id" IS NULL OR "mock_interviews"."candidate_user_id" <> "mock_interviews"."interviewer_user_id");--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_interview_required_non_calibration" CHECK ("scorecards"."scorecard_type" = 'mentor_calibration' OR "scorecards"."interview_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_source_matches_event_type" CHECK ((
				("score_ledger"."event_type" NOT IN ('diagnostic', 'quest_mission', 'chapter_checkpoint', 'daily_quest') OR "score_ledger"."mission_attempt_id" IS NOT NULL)
				AND ("score_ledger"."event_type" NOT IN ('peer_scorecard', 'mentor_scorecard') OR "score_ledger"."scorecard_id" IS NOT NULL)
				AND ("score_ledger"."event_type" <> 'scorecard_correction' OR "score_ledger"."corrects_entry_id" IS NOT NULL)
				AND ("score_ledger"."event_type" <> 'active_day' OR "score_ledger"."sprint_day_id" IS NOT NULL)
			));