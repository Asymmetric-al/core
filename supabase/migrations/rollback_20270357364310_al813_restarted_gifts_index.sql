-- Rollback for 20270357364310_al813_restarted_gifts_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.recurring_groups_tenant_pred_idx;
