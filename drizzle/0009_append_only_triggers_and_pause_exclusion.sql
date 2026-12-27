-- F-04: Prevent overlapping active/scheduled/approved/pending sprint pauses at the PostgreSQL layer.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "sprint_pauses"
	ADD CONSTRAINT "sprint_pauses_no_active_overlap"
	EXCLUDE USING gist (
		"enrollment_id" WITH =,
		daterange("start_date", "end_date", '[]') WITH &&
	)
	WHERE ("lifecycle_state" IN ('active', 'scheduled', 'approved', 'approval_pending'));--> statement-breakpoint

-- F-02: Enforce append-only immutability on financial/scoring/audit ledgers at the PostgreSQL layer.
-- Isolated test teardowns may opt in to DELETE within a transaction via:
--   SET LOCAL app.allow_test_ledger_cleanup = 'on';
CREATE OR REPLACE FUNCTION "public"."prevent_append_only_ledger_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'DELETE' AND current_setting('app.allow_test_ledger_cleanup', true) = 'on' THEN
		RETURN OLD;
	END IF;
	RAISE EXCEPTION 'Table "%" is append-only: % operations are forbidden (use compensating/correction entries instead).', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'ER001';
END;
$$;--> statement-breakpoint

CREATE TRIGGER "score_ledger_append_only_trg"
	BEFORE UPDATE OR DELETE ON "score_ledger"
	FOR EACH ROW EXECUTE FUNCTION "public"."prevent_append_only_ledger_mutation"();--> statement-breakpoint

CREATE TRIGGER "xp_events_append_only_trg"
	BEFORE UPDATE OR DELETE ON "xp_events"
	FOR EACH ROW EXECUTE FUNCTION "public"."prevent_append_only_ledger_mutation"();--> statement-breakpoint

CREATE TRIGGER "audit_logs_append_only_trg"
	BEFORE UPDATE OR DELETE ON "audit_logs"
	FOR EACH ROW EXECUTE FUNCTION "public"."prevent_append_only_ledger_mutation"();--> statement-breakpoint

CREATE TRIGGER "practice_credit_ledger_append_only_trg"
	BEFORE UPDATE OR DELETE ON "practice_credit_ledger"
	FOR EACH ROW EXECUTE FUNCTION "public"."prevent_append_only_ledger_mutation"();
