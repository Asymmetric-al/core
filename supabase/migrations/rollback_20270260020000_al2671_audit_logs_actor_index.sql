-- Rollback for 20270260020000_al2671_audit_logs_actor_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.audit_logs_tenant_user_action_created_idx;
