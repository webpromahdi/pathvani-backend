CREATE TYPE "public"."admin_notification_severity" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
ALTER TYPE "public"."review_request_type" ADD VALUE 'technical_issue';--> statement-breakpoint
ALTER TYPE "public"."review_request_type" ADD VALUE 'content_moderation';--> statement-breakpoint
ALTER TYPE "public"."review_request_type" ADD VALUE 'fraud_investigation';--> statement-breakpoint
ALTER TYPE "public"."config_type" ADD VALUE 'mentor_compensation';--> statement-breakpoint
ALTER TYPE "public"."config_type" ADD VALUE 'admin_notification_rules';--> statement-breakpoint
CREATE TABLE "admin_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient_user_id" uuid,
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
	"read_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_notifications" ADD CONSTRAINT "admin_notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_notifications" ADD CONSTRAINT "admin_notifications_read_by_user_id_users_id_fk" FOREIGN KEY ("read_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_notifications_dedupe_key_unique" ON "admin_notifications" USING btree ("dedupe_key") WHERE "admin_notifications"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "admin_notifications_read_severity_created_idx" ON "admin_notifications" USING btree ("is_read","severity","created_at");--> statement-breakpoint
CREATE INDEX "admin_notifications_recipient_read_idx" ON "admin_notifications" USING btree ("recipient_user_id","is_read");--> statement-breakpoint
CREATE INDEX "admin_notifications_target_idx" ON "admin_notifications" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "admin_notifications_read_by_idx" ON "admin_notifications" USING btree ("read_by_user_id");