-- Rollback for 20270270006000_al2671_donations_recurring_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.
-- Roll back 20270270010000 first.

DROP INDEX CONCURRENTLY IF EXISTS public.donations_tenant_recurring_status_idx;
