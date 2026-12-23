-- AL-2671 (foundation review FR-57): a contribution's history reads the audit
-- rows of its own gift by organization and resource, newest first, instead of
-- every organization's audit rows (packages/api/src/admin/contribution-operations/
-- operations.ts, loadCommandHistory).
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270260010000_al2671_audit_logs_resource_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.audit_logs_tenant_resource_created_idx;
CREATE INDEX CONCURRENTLY audit_logs_tenant_resource_created_idx
  ON public.audit_logs (tenant_id, resource_id, created_at DESC);
