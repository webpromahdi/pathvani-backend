CREATE TYPE "public"."storage_cleanup_status" AS ENUM('pending', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "storage_cleanup_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_kind" varchar(40) DEFAULT 'avatar' NOT NULL,
	"provider" varchar(32) NOT NULL,
	"public_id" varchar(255) NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"status" "storage_cleanup_status" DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 8 NOT NULL,
	"next_retry_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_public_id" varchar(255);--> statement-breakpoint
CREATE UNIQUE INDEX "storage_cleanup_queue_provider_public_id_unique" ON "storage_cleanup_queue" USING btree ("provider","public_id");--> statement-breakpoint
CREATE INDEX "storage_cleanup_queue_status_next_retry_idx" ON "storage_cleanup_queue" USING btree ("status","next_retry_at");--> statement-breakpoint
CREATE INDEX "storage_cleanup_queue_owner_idx" ON "storage_cleanup_queue" USING btree ("owner_user_id");