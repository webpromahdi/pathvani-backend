CREATE TYPE "public"."peer_room_difficulty" AS ENUM('beginner', 'intermediate', 'advanced');--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ALTER COLUMN "difficulty" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ALTER COLUMN "difficulty" SET DATA TYPE "public"."peer_room_difficulty" USING "difficulty"::text::"public"."peer_room_difficulty";--> statement-breakpoint
ALTER TABLE "peer_interview_rooms" ALTER COLUMN "difficulty" SET DEFAULT 'intermediate';--> statement-breakpoint
ALTER TABLE "private_practice_requests" ALTER COLUMN "difficulty" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "private_practice_requests" ALTER COLUMN "difficulty" SET DATA TYPE "public"."peer_room_difficulty" USING "difficulty"::text::"public"."peer_room_difficulty";--> statement-breakpoint
ALTER TABLE "private_practice_requests" ALTER COLUMN "difficulty" SET DEFAULT 'intermediate';