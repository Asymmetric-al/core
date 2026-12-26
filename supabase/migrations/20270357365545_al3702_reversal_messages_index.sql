-- AL-3702: find what the payment provider told of one refund or dispute, without
-- reading every stored event of the payment account. private.gift_refund_made_at and
-- private.gift_dispute_days (20270357365210) ask for it once for each refund and
-- dispute. The object of a charge.refunded message is the charge, so all totals of one
-- charge share its ID here. A reader's conditions have to imply this index's
-- conditions. Built without blocking event writes; the drop first clears an invalid
-- index that an interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied while the
-- index has indisvalid = false.
-- Down: rollback_20270357365545_al3702_reversal_messages_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_reversal_messages_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_reversal_messages_idx
  ON public.stripe_connect_events
  (tenant_id, provider_account_id, livemode, (raw_payload #>> '{data,object,id}'))
  WHERE event_type LIKE 'charge.refund%'
     OR event_type LIKE 'refund.%'
     OR event_type LIKE 'charge.dispute.%';
