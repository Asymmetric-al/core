-- Rollback for 20270357366587_al2671_unfinished_messages_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_unfinished_idx;
