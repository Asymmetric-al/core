-- Rollback for 20270357391100_al1080_payout_event_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_payout_idx;
