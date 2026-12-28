-- AL-3702. A failed refund can change the evidence for an earlier total as
-- well as a later one. Find the ended charge totals for just this payment.
-- The open refund and dispute index (20270328010000) excludes both states.
-- A bounded key also admits malformed, oversized references. The reader
-- must check the complete payment reference after matching this prefix.
--
-- Run outside a transaction. The drop clears an interrupted build on retry.
-- Verify indisvalid before recording the version (docs/ops/release-job.md).
-- Down: rollback_20270357366579_al3702_ended_refund_totals_index.sql
DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_ended_refund_totals;
CREATE INDEX CONCURRENTLY stripe_connect_events_ended_refund_totals
  ON public.stripe_connect_events
  (tenant_id, provider_account_id, livemode,
   (pg_catalog.left(raw_payload #>> '{data,object,payment_intent}', 255)))
  WHERE event_type = 'charge.refunded' AND processing_status IN ('processed', 'ignored');
