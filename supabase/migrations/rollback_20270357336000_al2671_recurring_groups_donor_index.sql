-- Rollback for 20270357336000_al2671_recurring_groups_donor_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.recurring_groups_tenant_donor_idx;
