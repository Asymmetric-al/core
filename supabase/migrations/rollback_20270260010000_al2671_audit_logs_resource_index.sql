-- Rollback for 20270260010000_al2671_audit_logs_resource_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.audit_logs_tenant_resource_created_idx;
