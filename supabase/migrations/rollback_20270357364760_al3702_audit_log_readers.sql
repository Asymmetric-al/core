-- Rollback of 20270357364760_al3702_audit_log_readers.sql: the staff policy on
-- public.audit_logs returns to the text 20261127040000 wrote, and
-- authenticated to a grant of SELECT on the whole table. No row changes in
-- either direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "authz staff tenant select audit_logs" ON public.audit_logs
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

-- The REVOKE clears the column grants the table grant replaces.
REVOKE SELECT ON public.audit_logs FROM authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
