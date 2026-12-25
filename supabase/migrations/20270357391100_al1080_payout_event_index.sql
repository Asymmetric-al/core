-- AL-1080: find the payout events of one provider account since a moment, without
-- reading every stored event of the account. public.settlement_due_work and
-- private.settlement_payouts_to_read (20270357391000) look for them on every turn.
-- Only payout events are indexed, so other events cost no index write. Built without
-- blocking event writes; the drop first clears an invalid index that an interrupted
-- build left, so a fresh dispatch builds it again (docs/ops/release-job.md, step
-- Migrate). Never mark this version applied while the index has indisvalid = false.
-- Down: rollback_20270357391100_al1080_payout_event_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_payout_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_payout_idx
  ON public.stripe_connect_events (tenant_id, provider_account_id, received_at)
  WHERE event_type LIKE 'payout.%';
