-- AL-2681 WP8c. A separate transaction releases the earlier ACCESS EXCLUSIVE
-- lock before this scan under SHARE UPDATE EXCLUSIVE. The narrow partial
-- index takes SHARE on reservations while it scans. No rows are rewritten.
-- LOCK-REVIEWED: issue=AL-2681 The final partial refund index takes SHARE on stripe_connect_events before the rebuild. Bound the wait to one second and the entire build to three seconds, then commit immediately.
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
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '3s';
CREATE INDEX IF NOT EXISTS posted_refund_payment_events
 ON public.stripe_connect_events(tenant_id,provider_account_id,livemode,processing_status,event_created_at)
 WHERE (processing_status IN ('received','processing','failed','deferred','dead_letter')
        AND event_type IN ('refund.created','refund.updated','charge.refund.updated','charge.refunded'))
    OR (processing_status='processed' AND event_type='charge.refunded');
COMMIT;
