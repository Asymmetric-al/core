-- AL-2671 (foundation review FR-129): whether a payment still has a refund or
-- dispute event that is not handled yet. The due list for automatic posting
-- asks it for every due gift (public.money_due_work, public.auto_post_due_work)
-- and each posting command asks it for its own gift
-- (private.auto_post_refund_or_deferred,
-- tenant_guard.approve_and_post_staged_gift,
-- private.finalize_preposted_gift_effects). Without this index the answer
-- reads every payment event ever received, or every one of the organization's
-- account. The index holds only the events still open, so it stays small as
-- the handled ones grow; its predicate is the one those readers write.
-- Row security keeps the payment reference out of the posting commands' index
-- condition: they read the open events of the organization's account and
-- compare the reference in each.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270328010000_al2671_stripe_connect_events_open_refund_dispute_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_open_refund_dispute_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_open_refund_dispute_idx
  ON public.stripe_connect_events
  (tenant_id, provider_account_id, livemode, (raw_payload -> 'data' -> 'object' ->> 'payment_intent'))
  WHERE processing_status NOT IN ('processed', 'ignored')
    AND (event_type LIKE 'charge.refund%' OR event_type LIKE 'refund.%' OR event_type LIKE 'charge.dispute.%');
