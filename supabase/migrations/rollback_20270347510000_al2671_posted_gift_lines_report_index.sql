-- Rollback for 20270347510000_al2671_posted_gift_lines_report_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.
-- Roll back 20270348010000 first.

DROP INDEX CONCURRENTLY IF EXISTS public.posted_gift_lines_report_idx;
