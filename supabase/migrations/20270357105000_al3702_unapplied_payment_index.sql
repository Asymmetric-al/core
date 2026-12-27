-- AL-3702: find a successful payment that Core handled without applying it to
-- a gift, without reading every stored event of the organization.
-- private.accounting_earlier_activity (20270357110000) looks for one whenever
-- it finds no other money, which is every read after Native books open and for
-- a new Legal Entity. Its conditions are this index's conditions. An applied
-- payment is not indexed: it always has its gift. Built without blocking event
-- writes; the drop first clears an invalid index that an interrupted build
-- left, so a fresh dispatch builds it again (docs/ops/release-job.md, step
-- Migrate). Never mark this version applied while the index has
-- indisvalid = false.
-- Down: rollback_20270357105000_al3702_unapplied_payment_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_unapplied_payment_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_unapplied_payment_idx
  ON public.stripe_connect_events (tenant_id)
  WHERE event_type = 'payment_intent.succeeded'
    AND processing_status = 'processed'
    AND processing_outcome ->> 'effect' = 'succeeded'
    AND processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied';
