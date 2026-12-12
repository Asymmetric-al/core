-- AL-2671: rebuild an interrupted concurrent index before the constraint swap.
DROP INDEX CONCURRENTLY IF EXISTS public.contribution_operation_audit_events_tenant_id_id_key;
CREATE UNIQUE INDEX CONCURRENTLY contribution_operation_audit_events_tenant_id_id_key
  ON public.contribution_operation_audit_events (tenant_id, id);
