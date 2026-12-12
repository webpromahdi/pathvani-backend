CREATE TYPE "public"."user_role" AS ENUM('learner', 'mentor', 'platform_admin', 'recruiter');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('pending_invite', 'active', 'suspended', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."batch_status" AS ENUM('open', 'full', 'active', 'completed', 'archived');--> statement-breakpoint
CREATE TYPE "public"."pack_status" AS ENUM('draft', 'reviewed', 'approved', 'archived');--> statement-breakpoint
CREATE TYPE "public"."skill_node_type" AS ENUM('skill', 'topic', 'concept');--> statement-breakpoint
CREATE TYPE "public"."access_tier" AS ENUM('free', 'paid_pass');--> statement-breakpoint
CREATE TYPE "public"."enrollment_status" AS ENUM('active', 'expired', 'completed');--> statement-breakpoint
CREATE TYPE "public"."audit_log_category" AS ENUM('admin_action', 'security', 'score_correction', 'credential_revocation', 'ai_gateway', 'notification', 'practice_credit', 'pass_extension');--> statement-breakpoint
CREATE TYPE "public"."review_request_status" AS ENUM('open', 'in_review', 'approved', 'changes_requested', 'rejected', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."review_request_type" AS ENUM('job_approval', 'recruiter_verification', 'mentor_screening', 'score_dispute', 'extended_pause', 'subscription_extension', 'job_report', 'user_report');--> statement-breakpoint
CREATE TYPE "public"."interview_status" AS ENUM('slot_open', 'requested', 'scheduled', 'in_progress', 'completed', 'cancelled', 'no_show_candidate', 'no_show_interviewer', 'tech_failure_redo');--> statement-breakpoint
CREATE TYPE "public"."interview_type" AS ENUM('peer', 'professional');--> statement-breakpoint
CREATE TYPE "public"."peer_format" AS ENUM('candidate_only', 'interviewer_only', 'role_swap');--> statement-breakpoint
CREATE TYPE "public"."scorecard_type" AS ENUM('peer', 'professional', 'mentor_calibration');--> statement-breakpoint
CREATE TYPE "public"."squad_status" AS ENUM('open', 'full', 'archived');--> statement-breakpoint
CREATE TYPE "public"."mentor_assessment_level" AS ENUM('developing', 'proficient', 'job_ready');--> statement-breakpoint
CREATE TYPE "public"."passport_status" AS ENUM('active', 'expired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('bkash', 'nagad', 'card', 'manual_sandbox');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('pending', 'completed', 'failed', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."payment_type" AS ENUM('pass_purchase', 'pass_refund', 'mentor_payout', 'recruiter_fee');--> statement-breakpoint
CREATE TYPE "public"."attempt_status" AS ENUM('in_progress', 'submitted', 'evaluated');--> statement-breakpoint
CREATE TYPE "public"."content_review_status" AS ENUM('draft', 'reviewed', 'approved', 'archived');--> statement-breakpoint
CREATE TYPE "public"."difficulty_level" AS ENUM('beginner', 'intermediate', 'advanced');--> statement-breakpoint
CREATE TYPE "public"."mission_type" AS ENUM('standard', 'chapter_checkpoint', 'daily_quest', 'review', 'diagnostic');--> statement-breakpoint
CREATE TYPE "public"."company_verification_status" AS ENUM('pending', 'verified', 'rejected', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."employment_type" AS ENUM('full_time', 'part_time', 'internship', 'contract');--> statement-breakpoint
CREATE TYPE "public"."job_application_status" AS ENUM('applied', 'viewed', 'shortlisted', 'interview', 'offer', 'hired', 'not_selected', 'withdrawn', 'position_closed');--> statement-breakpoint
CREATE TYPE "public"."job_post_status" AS ENUM('draft', 'submitted', 'under_review', 'changes_requested', 'approved', 'published', 'rejected', 'suspended', 'closed');--> statement-breakpoint
CREATE TYPE "public"."work_mode" AS ENUM('onsite', 'hybrid', 'remote');--> statement-breakpoint
CREATE TYPE "public"."config_type" AS ENUM('scoring_weights', 'unlock_thresholds', 'xp_caps', 'subscription_plans', 'ai_limits', 'freshness_rules', 'pause_limits', 'practice_credits');--> statement-breakpoint
CREATE TYPE "public"."ledger_event_type" AS ENUM('diagnostic', 'quest_mission', 'chapter_checkpoint', 'daily_quest', 'active_day', 'peer_scorecard', 'mentor_scorecard', 'scorecard_correction', 'freshness_decay', 'freshness_restore');--> statement-breakpoint
CREATE TYPE "public"."pause_status" AS ENUM('none', 'self_declared', 'pending_approval', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."sprint_day_type" AS ENUM('planned', 'rest', 'exam_pause', 'holiday_pause', 'extended_pause');--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(255),
	"phone" varchar(32),
	"password_hash" text,
	"full_name" varchar(160) NOT NULL,
	"role" "user_role" DEFAULT 'learner' NOT NULL,
	"status" "user_status" DEFAULT 'active' NOT NULL,
	"email_verified_at" timestamp with time zone,
	"phone_verified_at" timestamp with time zone,
	"verification_token_hash" text,
	"verification_expires_at" timestamp with time zone,
	"invite_token_hash" text,
	"invite_expires_at" timestamp with time zone,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"recruiter_company_id" uuid,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mentor_profile" jsonb,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_contact_required" CHECK ("users"."email" IS NOT NULL OR "users"."phone" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"career_track_id" uuid NOT NULL,
	"name" varchar(160) NOT NULL,
	"code" varchar(64) NOT NULL,
	"capacity" integer DEFAULT 60 NOT NULL,
	"status" "batch_status" DEFAULT 'open' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "batches_capacity_positive" CHECK ("batches"."capacity" > 0)
);
--> statement-breakpoint
CREATE TABLE "career_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(120) NOT NULL,
	"name" varchar(160) NOT NULL,
	"category" varchar(120) NOT NULL,
	"description" text NOT NULL,
	"active_pack_id" uuid,
	"compatible_track_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_knowledge_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"career_track_id" uuid NOT NULL,
	"version" varchar(40) NOT NULL,
	"status" "pack_status" DEFAULT 'draft' NOT NULL,
	"rag_index_ref" varchar(255),
	"scoring_guide" jsonb NOT NULL,
	"skill_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"must_have_skill_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"provenance" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"career_track_id" uuid NOT NULL,
	"parent_id" uuid,
	"node_type" "skill_node_type" NOT NULL,
	"slug" varchar(120) NOT NULL,
	"name" varchar(160) NOT NULL,
	"description" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_must_have" boolean DEFAULT false NOT NULL,
	"is_checkpoint_required" boolean DEFAULT false NOT NULL,
	"weight" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skill_nodes_track_parent_slug_unique" UNIQUE NULLS NOT DISTINCT("career_track_id","parent_id","slug")
);
--> statement-breakpoint
CREATE TABLE "enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"batch_id" uuid,
	"squad_id" uuid,
	"access_tier" "access_tier" DEFAULT 'free' NOT NULL,
	"pass_started_at" timestamp with time zone,
	"pass_expires_at" timestamp with time zone,
	"status" "enrollment_status" DEFAULT 'active' NOT NULL,
	"intake_profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pre_mentor_score" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"mentor_score" numeric(5, 2),
	"readiness_score" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"mock_interview_unlocked" boolean DEFAULT false NOT NULL,
	"verified_jobs_unlocked" boolean DEFAULT false NOT NULL,
	"verified_jobs_ever_unlocked" boolean DEFAULT false NOT NULL,
	"xp_total" integer DEFAULT 0 NOT NULL,
	"practice_credits" integer DEFAULT 3 NOT NULL,
	"current_streak" integer DEFAULT 0 NOT NULL,
	"longest_streak" integer DEFAULT 0 NOT NULL,
	"skill_map" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"achievements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cv_asset" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"category" "audit_log_category" NOT NULL,
	"actor_user_id" uuid,
	"target_type" varchar(64) NOT NULL,
	"target_id" uuid,
	"action" varchar(120) NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "review_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_type" "review_request_type" NOT NULL,
	"target_type" varchar(64) NOT NULL,
	"target_id" uuid NOT NULL,
	"submitted_by_user_id" uuid NOT NULL,
	"status" "review_request_status" DEFAULT 'open' NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"assigned_admin_id" uuid,
	"resolution_note" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mock_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_type" "interview_type" NOT NULL,
	"career_track_id" uuid NOT NULL,
	"batch_id" uuid,
	"squad_id" uuid,
	"candidate_user_id" uuid,
	"candidate_enrollment_id" uuid,
	"interviewer_user_id" uuid NOT NULL,
	"peer_format" "peer_format",
	"status" "interview_status" DEFAULT 'slot_open' NOT NULL,
	"scheduled_start_at" timestamp with time zone NOT NULL,
	"scheduled_end_at" timestamp with time zone NOT NULL,
	"week_start_date" date NOT NULL,
	"meeting_url" text,
	"interview_guide" jsonb,
	"redo_of_interview_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mock_interviews_time_order" CHECK ("mock_interviews"."scheduled_end_at" > "mock_interviews"."scheduled_start_at")
);
--> statement-breakpoint
CREATE TABLE "scorecards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_id" uuid,
	"scorecard_type" "scorecard_type" NOT NULL,
	"evaluator_user_id" uuid NOT NULL,
	"candidate_user_id" uuid,
	"career_track_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"criteria_scores" jsonb NOT NULL,
	"overall_normalized" numeric(6, 3) NOT NULL,
	"strength" text NOT NULL,
	"improvement_point" text NOT NULL,
	"assessment_note" text NOT NULL,
	"must_have_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recommended_topic_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"private_delivery_feedback" text,
	"ai_quality_check" jsonb,
	"supersedes_id" uuid,
	"correction_reason" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "squads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"max_members" integer DEFAULT 6 NOT NULL,
	"status" "squad_status" DEFAULT 'open' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "squads_max_members_range" CHECK ("squads"."max_members" >= 2 AND "squads"."max_members" <= 6)
);
--> statement-breakpoint
CREATE TABLE "readiness_passports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"verification_code" varchar(64) NOT NULL,
	"status" "passport_status" DEFAULT 'active' NOT NULL,
	"mentor_score_snapshot" numeric(5, 2) NOT NULL,
	"assessment_level" "mentor_assessment_level" NOT NULL,
	"completed_interviews_count" integer NOT NULL,
	"evidence_snapshot" jsonb NOT NULL,
	"digital_signature" text NOT NULL,
	"share_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"revocation_reason" text,
	"supersedes_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"enrollment_id" uuid,
	"recruiter_company_id" uuid,
	"payment_type" "payment_type" NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"provider_ref" varchar(160) NOT NULL,
	"amount_poisha" integer NOT NULL,
	"currency" varchar(8) DEFAULT 'BDT' NOT NULL,
	"status" "payment_status" DEFAULT 'pending' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount_poisha" > 0)
);
--> statement-breakpoint
CREATE TABLE "mission_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"status" "attempt_status" DEFAULT 'in_progress' NOT NULL,
	"current_stage" varchar(40) DEFAULT 'brief' NOT NULL,
	"saved_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"responses" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"used_hint" boolean DEFAULT false NOT NULL,
	"used_worked_example" boolean DEFAULT false NOT NULL,
	"used_review" boolean DEFAULT false NOT NULL,
	"is_independent" boolean DEFAULT true NOT NULL,
	"is_scoring_eligible" boolean DEFAULT false NOT NULL,
	"score" numeric(5, 2),
	"passed" boolean DEFAULT false NOT NULL,
	"xp_awarded" integer DEFAULT 0 NOT NULL,
	"ai_evaluation" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quest_missions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"career_track_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"skill_node_id" uuid,
	"batch_id" uuid,
	"mission_type" "mission_type" NOT NULL,
	"difficulty" "difficulty_level" DEFAULT 'beginner' NOT NULL,
	"title" varchar(200) NOT NULL,
	"quest_date" date,
	"content_version" varchar(40) DEFAULT '1.0.0' NOT NULL,
	"review_status" "content_review_status" DEFAULT 'draft' NOT NULL,
	"max_points" numeric(5, 2) DEFAULT '100.00' NOT NULL,
	"max_xp" integer DEFAULT 50 NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"passport_id" uuid NOT NULL,
	"passport_share_token" varchar(128) NOT NULL,
	"cv_snapshot_url" text,
	"cover_letter" text,
	"application_note" text,
	"status" "job_application_status" DEFAULT 'applied' NOT NULL,
	"status_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recruiter_company_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"compatible_track_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text NOT NULL,
	"required_skills" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"employment_type" "employment_type" NOT NULL,
	"work_mode" "work_mode" NOT NULL,
	"location" varchar(160) NOT NULL,
	"salary_min_bdt" integer NOT NULL,
	"salary_max_bdt" integer NOT NULL,
	"application_deadline" date NOT NULL,
	"application_procedure" text NOT NULL,
	"status" "job_post_status" DEFAULT 'draft' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_posts_salary_range_valid" CHECK ("job_posts"."salary_min_bdt" > 0 AND "job_posts"."salary_max_bdt" >= "job_posts"."salary_min_bdt")
);
--> statement-breakpoint
CREATE TABLE "recruiter_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(200) NOT NULL,
	"official_email_domain" varchar(255) NOT NULL,
	"registration_number" varchar(120),
	"trade_license_ref" varchar(160),
	"tax_id" varchar(120),
	"website_url" text,
	"description" text,
	"verification_status" "company_verification_status" DEFAULT 'pending' NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "configurations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"config_type" "config_type" NOT NULL,
	"career_track_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"payload" jsonb NOT NULL,
	"created_by" uuid,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "configurations_type_track_version_unique" UNIQUE NULLS NOT DISTINCT("config_type","career_track_id","version")
);
--> statement-breakpoint
CREATE TABLE "score_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"career_track_id" uuid NOT NULL,
	"config_id" uuid NOT NULL,
	"pack_id" uuid,
	"skill_node_id" uuid,
	"event_type" "ledger_event_type" NOT NULL,
	"mission_attempt_id" uuid,
	"scorecard_id" uuid,
	"sprint_day_id" uuid,
	"corrects_entry_id" uuid,
	"normalized_score" numeric(6, 3) NOT NULL,
	"points_delta" numeric(6, 3) NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "score_ledger_single_source" CHECK ((CASE WHEN "score_ledger"."mission_attempt_id" IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN "score_ledger"."scorecard_id" IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN "score_ledger"."sprint_day_id" IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN "score_ledger"."corrects_entry_id" IS NOT NULL THEN 1 ELSE 0 END) <= 1)
);
--> statement-breakpoint
CREATE TABLE "sprint_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"calendar_date" date NOT NULL,
	"sprint_week_number" integer DEFAULT 1 NOT NULL,
	"day_type" "sprint_day_type" DEFAULT 'planned' NOT NULL,
	"pause_status" "pause_status" DEFAULT 'none' NOT NULL,
	"pause_review_request_id" uuid,
	"planned_tasks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"focused_minutes" integer DEFAULT 0 NOT NULL,
	"is_active_day" boolean DEFAULT false NOT NULL,
	"score_config_id" uuid,
	"daily_score_snapshot" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_recruiter_company_id_recruiter_companies_id_fk" FOREIGN KEY ("recruiter_company_id") REFERENCES "public"."recruiter_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batches" ADD CONSTRAINT "batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "career_tracks" ADD CONSTRAINT "career_tracks_active_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("active_pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_knowledge_packs" ADD CONSTRAINT "role_knowledge_packs_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_knowledge_packs" ADD CONSTRAINT "role_knowledge_packs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_nodes" ADD CONSTRAINT "skill_nodes_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_nodes" ADD CONSTRAINT "skill_nodes_parent_id_skill_nodes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."skill_nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_squad_id_squads_id_fk" FOREIGN KEY ("squad_id") REFERENCES "public"."squads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_submitted_by_user_id_users_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_assigned_admin_id_users_id_fk" FOREIGN KEY ("assigned_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_squad_id_squads_id_fk" FOREIGN KEY ("squad_id") REFERENCES "public"."squads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_candidate_enrollment_id_enrollments_id_fk" FOREIGN KEY ("candidate_enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_interviewer_user_id_users_id_fk" FOREIGN KEY ("interviewer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mock_interviews" ADD CONSTRAINT "mock_interviews_redo_of_interview_id_mock_interviews_id_fk" FOREIGN KEY ("redo_of_interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_interview_id_mock_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."mock_interviews"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_evaluator_user_id_users_id_fk" FOREIGN KEY ("evaluator_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecards" ADD CONSTRAINT "scorecards_supersedes_id_scorecards_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."scorecards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "squads" ADD CONSTRAINT "squads_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "squads" ADD CONSTRAINT "squads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readiness_passports" ADD CONSTRAINT "readiness_passports_supersedes_id_readiness_passports_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."readiness_passports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recruiter_company_id_recruiter_companies_id_fk" FOREIGN KEY ("recruiter_company_id") REFERENCES "public"."recruiter_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_mission_id_quest_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."quest_missions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_attempts" ADD CONSTRAINT "mission_attempts_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_missions" ADD CONSTRAINT "quest_missions_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_job_post_id_job_posts_id_fk" FOREIGN KEY ("job_post_id") REFERENCES "public"."job_posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_passport_id_readiness_passports_id_fk" FOREIGN KEY ("passport_id") REFERENCES "public"."readiness_passports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_posts" ADD CONSTRAINT "job_posts_recruiter_company_id_recruiter_companies_id_fk" FOREIGN KEY ("recruiter_company_id") REFERENCES "public"."recruiter_companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_posts" ADD CONSTRAINT "job_posts_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_posts" ADD CONSTRAINT "job_posts_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_posts" ADD CONSTRAINT "job_posts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recruiter_companies" ADD CONSTRAINT "recruiter_companies_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configurations" ADD CONSTRAINT "configurations_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configurations" ADD CONSTRAINT "configurations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_career_track_id_career_tracks_id_fk" FOREIGN KEY ("career_track_id") REFERENCES "public"."career_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_config_id_configurations_id_fk" FOREIGN KEY ("config_id") REFERENCES "public"."configurations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_pack_id_role_knowledge_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."role_knowledge_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_skill_node_id_skill_nodes_id_fk" FOREIGN KEY ("skill_node_id") REFERENCES "public"."skill_nodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_mission_attempt_id_mission_attempts_id_fk" FOREIGN KEY ("mission_attempt_id") REFERENCES "public"."mission_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_scorecard_id_scorecards_id_fk" FOREIGN KEY ("scorecard_id") REFERENCES "public"."scorecards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_sprint_day_id_sprint_days_id_fk" FOREIGN KEY ("sprint_day_id") REFERENCES "public"."sprint_days"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_ledger" ADD CONSTRAINT "score_ledger_corrects_entry_id_score_ledger_id_fk" FOREIGN KEY ("corrects_entry_id") REFERENCES "public"."score_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD CONSTRAINT "sprint_days_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD CONSTRAINT "sprint_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD CONSTRAINT "sprint_days_pause_review_request_id_review_requests_id_fk" FOREIGN KEY ("pause_review_request_id") REFERENCES "public"."review_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_days" ADD CONSTRAINT "sprint_days_score_config_id_configurations_id_fk" FOREIGN KEY ("score_config_id") REFERENCES "public"."configurations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "users_phone_unique" ON "users" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "users_role_status_idx" ON "users" USING btree ("role","status");--> statement-breakpoint
CREATE INDEX "users_recruiter_company_idx" ON "users" USING btree ("recruiter_company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "batches_code_unique" ON "batches" USING btree ("code");--> statement-breakpoint
CREATE INDEX "batches_track_status_idx" ON "batches" USING btree ("career_track_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "career_tracks_slug_unique" ON "career_tracks" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "career_tracks_category_active_idx" ON "career_tracks" USING btree ("category","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "role_knowledge_packs_track_version_unique" ON "role_knowledge_packs" USING btree ("career_track_id","version");--> statement-breakpoint
CREATE INDEX "role_knowledge_packs_track_status_idx" ON "role_knowledge_packs" USING btree ("career_track_id","status");--> statement-breakpoint
CREATE INDEX "skill_nodes_track_type_idx" ON "skill_nodes" USING btree ("career_track_id","node_type");--> statement-breakpoint
CREATE INDEX "skill_nodes_parent_idx" ON "skill_nodes" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "enrollments_user_track_unique" ON "enrollments" USING btree ("user_id","career_track_id");--> statement-breakpoint
CREATE INDEX "enrollments_batch_idx" ON "enrollments" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "enrollments_squad_idx" ON "enrollments" USING btree ("squad_id");--> statement-breakpoint
CREATE INDEX "enrollments_pass_expiry_idx" ON "enrollments" USING btree ("access_tier","pass_expires_at");--> statement-breakpoint
CREATE INDEX "audit_logs_category_created_idx" ON "audit_logs" USING btree ("category","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_target_idx" ON "audit_logs" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "review_requests_status_type_idx" ON "review_requests" USING btree ("status","request_type");--> statement-breakpoint
CREATE INDEX "review_requests_target_idx" ON "review_requests" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "review_requests_submitter_idx" ON "review_requests" USING btree ("submitted_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mock_interviews_pro_weekly_limit_unique" ON "mock_interviews" USING btree ("candidate_user_id","week_start_date") WHERE "mock_interviews"."interview_type" = 'professional' AND "mock_interviews"."candidate_user_id" IS NOT NULL AND "mock_interviews"."status" IN ('scheduled', 'in_progress', 'completed');--> statement-breakpoint
CREATE INDEX "mock_interviews_interviewer_start_idx" ON "mock_interviews" USING btree ("interviewer_user_id","scheduled_start_at");--> statement-breakpoint
CREATE INDEX "mock_interviews_candidate_status_idx" ON "mock_interviews" USING btree ("candidate_user_id","status");--> statement-breakpoint
CREATE INDEX "mock_interviews_squad_status_idx" ON "mock_interviews" USING btree ("squad_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "scorecards_original_per_evaluator_unique" ON "scorecards" USING btree ("interview_id","evaluator_user_id") WHERE "scorecards"."supersedes_id" IS NULL AND "scorecards"."interview_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "scorecards_candidate_type_idx" ON "scorecards" USING btree ("candidate_user_id","scorecard_type","submitted_at");--> statement-breakpoint
CREATE INDEX "scorecards_evaluator_idx" ON "scorecards" USING btree ("evaluator_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "squads_batch_name_unique" ON "squads" USING btree ("batch_id","name");--> statement-breakpoint
CREATE INDEX "squads_batch_status_idx" ON "squads" USING btree ("batch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "readiness_passports_verification_code_unique" ON "readiness_passports" USING btree ("verification_code");--> statement-breakpoint
CREATE UNIQUE INDEX "readiness_passports_active_enrollment_unique" ON "readiness_passports" USING btree ("enrollment_id") WHERE "readiness_passports"."status" = 'active';--> statement-breakpoint
CREATE INDEX "readiness_passports_user_status_idx" ON "readiness_passports" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "readiness_passports_share_links_gin_idx" ON "readiness_passports" USING gin ("share_links");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_ref_unique" ON "payments" USING btree ("provider_ref");--> statement-breakpoint
CREATE INDEX "payments_user_type_idx" ON "payments" USING btree ("user_id","payment_type");--> statement-breakpoint
CREATE INDEX "payments_status_idx" ON "payments" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "mission_attempts_enrollment_mission_num_unique" ON "mission_attempts" USING btree ("enrollment_id","mission_id","attempt_number");--> statement-breakpoint
CREATE INDEX "mission_attempts_enrollment_eligible_idx" ON "mission_attempts" USING btree ("enrollment_id","is_scoring_eligible");--> statement-breakpoint
CREATE INDEX "mission_attempts_user_idx" ON "mission_attempts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quest_missions_daily_batch_date_unique" ON "quest_missions" USING btree ("batch_id","quest_date") WHERE "quest_missions"."mission_type" = 'daily_quest' AND "quest_missions"."batch_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "quest_missions_track_type_idx" ON "quest_missions" USING btree ("career_track_id","mission_type","review_status");--> statement-breakpoint
CREATE INDEX "quest_missions_skill_node_idx" ON "quest_missions" USING btree ("skill_node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_applications_job_user_unique" ON "job_applications" USING btree ("job_post_id","user_id");--> statement-breakpoint
CREATE INDEX "job_applications_job_status_idx" ON "job_applications" USING btree ("job_post_id","status");--> statement-breakpoint
CREATE INDEX "job_applications_user_idx" ON "job_applications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "job_posts_status_track_deadline_idx" ON "job_posts" USING btree ("status","career_track_id","application_deadline");--> statement-breakpoint
CREATE INDEX "job_posts_company_idx" ON "job_posts" USING btree ("recruiter_company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recruiter_companies_domain_unique" ON "recruiter_companies" USING btree ("official_email_domain");--> statement-breakpoint
CREATE INDEX "recruiter_companies_status_idx" ON "recruiter_companies" USING btree ("verification_status");--> statement-breakpoint
CREATE UNIQUE INDEX "configurations_single_active_global_unique" ON "configurations" USING btree ("config_type") WHERE "configurations"."is_active" = true AND "configurations"."career_track_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "configurations_single_active_track_unique" ON "configurations" USING btree ("config_type","career_track_id") WHERE "configurations"."is_active" = true AND "configurations"."career_track_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "configurations_type_active_idx" ON "configurations" USING btree ("config_type","is_active");--> statement-breakpoint
CREATE INDEX "score_ledger_enrollment_created_idx" ON "score_ledger" USING btree ("enrollment_id","created_at");--> statement-breakpoint
CREATE INDEX "score_ledger_enrollment_skill_idx" ON "score_ledger" USING btree ("enrollment_id","skill_node_id");--> statement-breakpoint
CREATE INDEX "score_ledger_user_idx" ON "score_ledger" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_days_enrollment_date_unique" ON "sprint_days" USING btree ("enrollment_id","calendar_date");--> statement-breakpoint
CREATE INDEX "sprint_days_user_date_idx" ON "sprint_days" USING btree ("user_id","calendar_date");--> statement-breakpoint
CREATE INDEX "sprint_days_pause_status_idx" ON "sprint_days" USING btree ("pause_status");