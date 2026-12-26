-- Down for 20270357369010_al3339_drift_task_recovery.sql. Restores the previous
-- text of tenant_guard.reconcile_payment_account, with the same owner and
-- grants. Tasks a matching reading completed stay completed: they are history,
-- and the next mismatch opens its own task. After this, a matching reading
-- leaves the drift task open again.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.reconcile_payment_account(uuid,uuid,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  needle text := $new$  IF v_target = v_binding.status THEN
    -- A matching reading ends the mismatch, so the next one opens its own task.
    -- Unknown capabilities can map to pending or restricted without evidence
    -- of recovery. Keep those tasks, assignments and permanent loss records.
    UPDATE public.mission_control_tasks AS t
       SET status = 'completed',
           completed_at = pg_catalog.clock_timestamp(),
           updated_at = pg_catalog.clock_timestamp()
     WHERE t.tenant_id = p_tenant_id
       AND p_snapshot ->> 'card_payments_status' IN ('active', 'pending', 'restricted', 'unsupported')
       AND t.source_module = 'payments'
       AND t.issue_type = 'payment_account_drift'
       AND t.created_by_kind = 'system'
       AND t.status = 'open'
       AND t.assignee_profile_id IS NULL
       AND t.queue_id IS NULL
       AND EXISTS (
         SELECT 1
           FROM public.mission_control_task_links AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.task_id = t.id
            AND l.record_type = 'payment_account_binding'
            AND l.record_id = v_binding.id::TEXT
            AND l.relationship = 'payment_account_drift'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.mission_control_task_links AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.task_id = t.id
            AND (l.metadata ->> 'access_lost' = 'true'
                 OR l.metadata ->> 'observed' = 'disconnected')
       );

    RETURN pg_catalog.jsonb_build_object($new$;
  replacement text := $old$  IF v_target = v_binding.status THEN
    RETURN pg_catalog.jsonb_build_object($old$;
BEGIN
  IF length(body) - length(replace(body, needle, '')) <> length(needle) THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE replace(body, needle, replacement);
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
