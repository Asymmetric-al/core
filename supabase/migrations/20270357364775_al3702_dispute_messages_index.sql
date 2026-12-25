-- AL-3702: find what the payment provider told of one dispute, without reading
-- every stored event of the payment account. private.accounting_gift_disputes and
-- private.gift_change_happened_at (20270357364780) ask for it once for each
-- dispute. Their conditions are this index's conditions. Built without blocking
-- event writes; the drop first clears an invalid index that an interrupted build
-- left, so a fresh dispatch builds it again (docs/ops/release-job.md, step
-- Migrate). Never mark this version applied while the index has
-- indisvalid = false.
-- Down: rollback_20270357364775_al3702_dispute_messages_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_dispute_messages_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_dispute_messages_idx
  ON public.stripe_connect_events
  (tenant_id, provider_account_id, livemode, (raw_payload #>> '{data,object,id}'))
  WHERE event_type LIKE 'charge.dispute.%';
