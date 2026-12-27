CREATE TYPE "public"."interview_issue_category" AS ENUM('technical', 'conduct', 'question');--> statement-breakpoint
CREATE TYPE "public"."interview_issue_status" AS ENUM('open', 'reviewed', 'redo_issued', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."peer_live_status" AS ENUM('not_joined', 'connected', 'reconnecting', 'left', 'timed_out');--> statement-breakpoint
CREATE TYPE "public"."peer_lobby_status" AS ENUM('waiting', 'ready', 'absent', 'late_declined');--> statement-breakpoint
CREATE TYPE "public"."peer_makeup_status" AS ENUM('available', 'redeemed', 'expired');--> statement-breakpoint
CREATE TYPE "public"."peer_missing_role" AS ENUM('interviewer', 'candidate');--> statement-breakpoint
CREATE TYPE "public"."peer_room_mode" AS ENUM('peer_shared', 'peer_private');--> statement-breakpoint
CREATE TYPE "public"."peer_room_status" AS ENUM('open', 'lobby_open', 'finalized', 'in_progress', 'completed', 'closed_unused', 'insufficient_participants', 'ended_below_two', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."peer_schedule_status" AS ENUM('pending', 'ready', 'unscored_fallback', 'insufficient_participants', 'closed_unused');--> statement-breakpoint
CREATE TYPE "public"."peer_turn_status" AS ENUM('upcoming', 'active', 'paused_reconnect', 'completed', 'cancelled_departure');--> statement-breakpoint
CREATE TYPE "public"."private_match_source" AS ENUM('squad', 'batch');--> statement-breakpoint
CREATE TYPE "public"."private_match_status" AS ENUM('searching', 'matched', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "interview_issue_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_user_id" uuid NOT NULL,
	"peer_room_id" uuid,
	"mock_interview_id" uuid,
	"category" "interview_issue_category" NOT NULL,
	"description" text NOT NULL,
	"review_request_id" uuid,
	"status" "interview_issue_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "peer_interview_rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" "peer_room_mode" DEFAULT 'peer_shared' NOT NULL,
	"career_track_id" uuid NOT NULL,
	"batch_id" uuid,
	"squad_id" uuid,
	"topic_skill_node_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"pack_version" varchar(40),
	"room_label" varchar(80) NOT NULL,
	"capacity" integer DEFAULT 6 NOT NULL,
	"difficulty" "difficulty_level" DEFAULT 'intermediate' NOT NULL,
	"private_format" "peer_format",
	"turn_duration_seconds" integer DEFAULT 300 NOT NULL,
	"reconnect_window_seconds" integer DEFAULT 60 NOT NULL,
	"scheduled_start_at" timestamp with time zone NOT NULL,
	"cutoff_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"status" "peer_room_status" DEFAULT 'open' NOT NULL,
	"schedule_revision" integer DEFAULT 0 NOT NULL,
	"schedule_status" "peer_schedule_status" DEFAULT 'pending' NOT NULL,
	"is_scored" boolean DEFAULT true NOT NULL,
	"announcement" text,
	"current_turn_index" integer DEFAULT 0 NOT NULL,
	"active_turn_ends_at" timestamp with time zone,
	"active_turn_remaining_seconds" integer,
	"reconnect_participant_user_id" uuid,
	"reconnect_role" varchar(20),
	"reconnect_deadline_at" timestamp with time zone,
	"livekit_room_name" varchar(160),
	"question_bank" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peer_interview_rooms_capacity_range" CHECK ("peer_interview_rooms"."capacity" >= 2 AND "peer_interview_rooms"."capacity" <= 6)
);
--> statement-breakpoint
CREATE TABLE "peer_makeup_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"missing_role" "peer_missing_role" NOT NULL,
	"reason" text NOT NULL,
	"status" "peer_makeup_status" DEFAULT 'available' NOT NULL,
	"redeemed_room_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "peer_room_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"seat_number" integer NOT NULL,
	"consented_to_shared" boolean DEFAULT false NOT NULL,
	"consented_at" timestamp with time zone,
	"consented_to_unscored" boolean DEFAULT false NOT NULL,
	"lobby_status" "peer_lobby_status" DEFAULT 'waiting' NOT NULL,
	"live_status" "peer_live_status" DEFAULT 'not_joined' NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"left_deliberately" boolean DEFAULT false NOT NULL,
	"private_observer_notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peer_room_participants_seat_range" CHECK ("peer_room_participants"."seat_number" >= 1 AND "peer_room_participants"."seat_number" <= 6)
);
--> statement-breakpoint
CREATE TABLE "peer_room_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"turn_number" integer NOT NULL,
	"interviewer_user_id" uuid NOT NULL,
	"candidate_user_id" uuid NOT NULL,
	"interviewer_enrollment_id" uuid,
	"candidate_enrollment_id" uuid,
	"question_id" varchar(80) NOT NULL,
	"question_offset" integer DEFAULT 0 NOT NULL,
	"status" "peer_turn_status" DEFAULT 'upcoming' NOT NULL,
	"is_scored" boolean DEFAULT true NOT NULL,
	"is_final_turn" boolean DEFAULT false NOT NULL,
	"mock_interview_id" uuid,
	"started_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"remaining_seconds" integer,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peer_room_turns_no_self_interview" CHECK ("peer_room_turns"."interviewer_user_id" <> "peer_room_turns"."candidate_user_id")
);
--> statement-breakpoint
CREATE TABLE "peer_scorecard_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"turn_id" uuid NOT NULL,
	"evaluator_user_id" uuid NOT NULL,
	"candidate_user_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"submitted_scorecard_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "private_practice_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"batch_id" uuid,
	"squad_id" uuid,
	"topic_skill_node_id" uuid NOT NULL,
	"difficulty" "difficulty_level" DEFAULT 'intermediate' NOT NULL,
	"preferred_format" "peer_format" DEFAULT 'role_swap' NOT NULL,
	"preferred_start_at" timestamp with time zone NOT NULL,
	"status" "private_match_status" DEFAULT 'searching' NOT NULL,
	"matched_room_id" uuid,
	"matched_source" "private_match_source",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "title" varchar(120);--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "company" varchar(120);--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "bio" text;--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "focus_criteria" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mentor_profiles" ADD COLUMN "calibration_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "is_scored" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "peer_room_id" uuid;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "livekit_room_name" varchar(160);--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD COLUMN "focus_criteria" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "interview_issue_reports" ADD CONSTRAINT "interview_issue_reports_reporter_user_id_users_id_fk" FOREIGN KEY ("reporter_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_issue_reports" ADD CONSTRAINT "interview_issue_reports_peer_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("peer_room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_issue_reports" ADD CONSTRAINT "interview_issue_reports_mock_interview_id_mock_interviews_id_fk" FOREIGN KEY ("mock_interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_issue_reports" ADD CONSTRAINT "interview_issue_reports_review_request_id_review_requests_id_fk" FOREIGN KEY ("review_request_id") REFERENCES "public"."review_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_squad_id_squads_id_fk" FOREIGN KEY ("squad_id") REFERENCES "public"."squads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_topic_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("topic_skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_reconnect_participant_user_id_users_id_fk" FOREIGN KEY ("reconnect_participant_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ADD CONSTRAINT "peer_interview_rooms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_makeup_offers" ADD CONSTRAINT "peer_makeup_offers_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_makeup_offers" ADD CONSTRAINT "peer_makeup_offers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_makeup_offers" ADD CONSTRAINT "peer_makeup_offers_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_makeup_offers" ADD CONSTRAINT "peer_makeup_offers_redeemed_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("redeemed_room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_participants" ADD CONSTRAINT "peer_room_participants_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_participants" ADD CONSTRAINT "peer_room_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_participants" ADD CONSTRAINT "peer_room_participants_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_interviewer_user_id_users_id_fk" FOREIGN KEY ("interviewer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_interviewer_enrollment_id_enrollments_id_fk" FOREIGN KEY ("interviewer_enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_candidate_enrollment_id_enrollments_id_fk" FOREIGN KEY ("candidate_enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_room_turns" ADD CONSTRAINT "peer_room_turns_mock_interview_id_mock_interviews_id_fk" FOREIGN KEY ("mock_interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_scorecard_drafts" ADD CONSTRAINT "peer_scorecard_drafts_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_scorecard_drafts" ADD CONSTRAINT "peer_scorecard_drafts_turn_id_peer_room_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."peer_room_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_scorecard_drafts" ADD CONSTRAINT "peer_scorecard_drafts_evaluator_user_id_users_id_fk" FOREIGN KEY ("evaluator_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_scorecard_drafts" ADD CONSTRAINT "peer_scorecard_drafts_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_scorecard_drafts" ADD CONSTRAINT "peer_scorecard_drafts_submitted_scorecard_id_scorecards_id_fk" FOREIGN KEY ("submitted_scorecard_id") REFERENCES "public"."scorecards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_squad_id_squads_id_fk" FOREIGN KEY ("squad_id") REFERENCES "public"."squads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_topic_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("topic_skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ADD CONSTRAINT "private_practice_requests_matched_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("matched_room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interview_issue_reports_reporter_idx" ON "interview_issue_reports" USING btree ("reporter_user_id");--> statement-breakpoint
CREATE INDEX "interview_issue_reports_room_idx" ON "interview_issue_reports" USING btree ("peer_room_id") WHERE "interview_issue_reports"."peer_room_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "interview_issue_reports_status_idx" ON "interview_issue_reports" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_interview_rooms_livekit_name_unique" ON "peer_interview_rooms" USING btree ("livekit_room_name") WHERE "peer_interview_rooms"."livekit_room_name" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "peer_interview_rooms_batch_status_start_idx" ON "peer_interview_rooms" USING btree ("batch_id","status","scheduled_start_at");--> statement-breakpoint
CREATE INDEX "peer_interview_rooms_track_mode_status_idx" ON "peer_interview_rooms" USING btree ("career_track_id","mode","status");--> statement-breakpoint
CREATE INDEX "peer_interview_rooms_cutoff_idx" ON "peer_interview_rooms" USING btree ("cutoff_at") WHERE "peer_interview_rooms"."status" IN ('open', 'lobby_open');--> statement-breakpoint
CREATE INDEX "peer_interview_rooms_active_turn_ends_idx" ON "peer_interview_rooms" USING btree ("active_turn_ends_at") WHERE "peer_interview_rooms"."status" = 'in_progress';--> statement-breakpoint
CREATE INDEX "peer_interview_rooms_reconnect_deadline_idx" ON "peer_interview_rooms" USING btree ("reconnect_deadline_at") WHERE "peer_interview_rooms"."reconnect_deadline_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "peer_makeup_offers_room_user_role_unique" ON "peer_makeup_offers" USING btree ("room_id","user_id","missing_role");--> statement-breakpoint
CREATE INDEX "peer_makeup_offers_enrollment_status_idx" ON "peer_makeup_offers" USING btree ("enrollment_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_room_participants_room_user_unique" ON "peer_room_participants" USING btree ("room_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_room_participants_room_seat_unique" ON "peer_room_participants" USING btree ("room_id","seat_number");--> statement-breakpoint
CREATE INDEX "peer_room_participants_user_room_idx" ON "peer_room_participants" USING btree ("user_id","room_id");--> statement-breakpoint
CREATE INDEX "peer_room_participants_room_lobby_status_idx" ON "peer_room_participants" USING btree ("room_id","lobby_status");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_room_turns_active_room_turn_num_unique" ON "peer_room_turns" USING btree ("room_id","turn_number") WHERE "peer_room_turns"."status" <> 'cancelled_departure';--> statement-breakpoint
CREATE UNIQUE INDEX "peer_room_turns_mock_interview_unique" ON "peer_room_turns" USING btree ("mock_interview_id") WHERE "peer_room_turns"."mock_interview_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "peer_room_turns_room_status_num_idx" ON "peer_room_turns" USING btree ("room_id","status","turn_number");--> statement-breakpoint
CREATE INDEX "peer_room_turns_interviewer_idx" ON "peer_room_turns" USING btree ("interviewer_user_id");--> statement-breakpoint
CREATE INDEX "peer_room_turns_candidate_idx" ON "peer_room_turns" USING btree ("candidate_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_scorecard_drafts_turn_evaluator_unique" ON "peer_scorecard_drafts" USING btree ("turn_id","evaluator_user_id");--> statement-breakpoint
CREATE INDEX "peer_scorecard_drafts_room_evaluator_idx" ON "peer_scorecard_drafts" USING btree ("room_id","evaluator_user_id");--> statement-breakpoint
CREATE INDEX "private_practice_requests_track_status_start_idx" ON "private_practice_requests" USING btree ("career_track_id","status","preferred_start_at");--> statement-breakpoint
CREATE INDEX "private_practice_requests_user_status_idx" ON "private_practice_requests" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_peer_room_id_peer_interview_rooms_id_fk" FOREIGN KEY ("peer_room_id") REFERENCES "public"."peer_interview_rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mock_interviews_peer_room_idx" ON "mock_interviews" USING btree ("peer_room_id") WHERE "mock_interviews"."peer_room_id" IS NOT NULL;