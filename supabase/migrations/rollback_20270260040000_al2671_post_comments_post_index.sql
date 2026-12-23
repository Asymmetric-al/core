-- Rollback for 20270260040000_al2671_post_comments_post_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.post_comments_post_created_idx;
