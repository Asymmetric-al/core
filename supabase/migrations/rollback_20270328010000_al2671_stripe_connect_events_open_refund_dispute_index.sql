-- Rollback for 20270328010000_al2671_stripe_connect_events_open_refund_dispute_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_open_refund_dispute_idx;
