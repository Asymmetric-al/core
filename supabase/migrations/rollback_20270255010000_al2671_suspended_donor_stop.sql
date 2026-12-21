-- Rollback of 20270255010000_al2671_suspended_donor_stop.sql:
-- tenant_guard.cancel_recurring returns to the definition 20270233010000
-- wrote, with its owner and grants unchanged, so a donor of a suspended
-- organization is again refused ('tenant_guard: tenant is not active').
-- tenant_guard.begin_donor_stop_command, private.recurring_stop_donor,
-- tenant_guard.donor_live_recurring_commitments, its public wrapper and
-- public.current_user_suspended_donor_assignments are dropped. Revert the
-- donor portal's suspended page first: it calls the dropped functions.
-- Stops already recorded stay recorded, and their queued provider requests
-- still run.

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  RETURN private.queue_recurring_change(p_tenant,v_ctx.actor_id,v_donor,p_group,p_rev,p_key,
    'cancel_subscription','{}'::jsonb);
END;
$$;

DROP FUNCTION tenant_guard.donor_live_recurring_commitments(uuid, integer);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.donor_live_recurring_commitments(uuid, integer);
DROP FUNCTION public.current_user_suspended_donor_assignments();
DROP FUNCTION private.recurring_stop_donor(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.begin_donor_stop_command(uuid);

COMMIT;
