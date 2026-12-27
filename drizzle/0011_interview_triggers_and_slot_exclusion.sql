-- Phase 2: Enforce append-only immutability on submitted Scorecards at the PostgreSQL layer
-- (reusing public.prevent_append_only_ledger_mutation created in migration 0009).
CREATE TRIGGER "scorecards_append_only_trg"
	BEFORE UPDATE OR DELETE ON "scorecards"
	FOR EACH ROW EXECUTE FUNCTION "public"."prevent_append_only_ledger_mutation"();--> statement-breakpoint

-- Phase 2: Prevent overlapping open/booked availability slots per Mentor at the PostgreSQL layer
-- (reusing btree_gist extension enabled in migration 0009).
ALTER TABLE "mentor_availability_slots"
	ADD CONSTRAINT "mentor_availability_slots_no_overlap"
	EXCLUDE USING gist (
		"mentor_user_id" WITH =,
		tstzrange("slot_start_at", "slot_end_at", '[)') WITH &&
	)
	WHERE ("status" IN ('open', 'booked'));
