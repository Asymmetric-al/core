-- Rollback for 20270357366589_al2671_open_staged_gifts_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.staged_gifts_open_idx;
