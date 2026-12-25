-- Rollback for 20270357364775_al3702_reversal_messages_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_reversal_messages_idx;
