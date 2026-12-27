-- AL-2671 (foundation review FR-54): find the newest card event of a payment
-- method without reading every stored event of its account.
-- private.record_recurring_card (20270356010000) looks it up while it holds
-- the account, and an account keeps all its provider events. Only
-- payment_method.updated and payment_method.automatically_updated are
-- indexed, so other events cost no index write. Built without blocking event
-- writes. Clear any invalid index left by an interrupted build.
-- Down: rollback_20270356005000_al2671_card_event_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_card_updates;
CREATE INDEX CONCURRENTLY stripe_connect_events_card_updates
  ON public.stripe_connect_events (tenant_id, provider_account_id, livemode, event_created_at)
  WHERE event_type IN ('payment_method.updated', 'payment_method.automatically_updated');
