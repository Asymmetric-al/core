-- Rollback for 20270357105000_al3702_unapplied_payment_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_unapplied_payment_idx;
