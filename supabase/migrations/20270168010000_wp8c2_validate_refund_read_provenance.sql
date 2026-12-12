-- AL-2681 WP8c. A separate transaction releases the earlier ACCESS EXCLUSIVE
-- lock before this scan under SHARE UPDATE EXCLUSIVE. The narrow partial
-- index takes SHARE on reservations while it scans. No rows are rewritten.
-- Read-only committed check:
-- SELECT to_regclass('private.posted_refund_recent_reads') IS NOT NULL;
-- If the migration committed but its ledger row is missing, repair the ledger
-- per docs/ops/release-job.md. Otherwise correct the failure and redispatch.
-- Earlier workers can run with the validated constraint and index in place.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.payment_repair_cases VALIDATE CONSTRAINT payment_repair_cases_resolution_complete_check;
CREATE INDEX IF NOT EXISTS posted_refund_recent_reads
 ON private.posted_refund_reservations(tenant_id,read_started_at DESC,operation_id DESC)
 WHERE read_answer->'refund'->>'id'=refund_id;
COMMIT;
