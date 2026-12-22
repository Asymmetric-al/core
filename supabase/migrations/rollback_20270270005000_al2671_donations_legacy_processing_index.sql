-- Rollback for 20270270005000_al2671_donations_legacy_processing_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.
-- Roll back 20270270010000 first.

DROP INDEX CONCURRENTLY IF EXISTS public.donations_tenant_legacy_processing_idx;
