-- AL-3339 / ISM-24. The rule save has no trusted preview, test run or activity
-- log evidence. Keep the authenticated command as inert as the admin POST.
-- EXPAND-EXCEPTION: The REVOKE removes only the schema CREATE needed in this transaction to replace the command as its owner. issue=AL-3339
-- Down: rollback_20270278010000_al3339_ism24_automation_rule_save.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.save_mission_control_automation_rule(
  p_tenant_id UUID,
  p_rule_id UUID,
  p_name TEXT,
  p_mode TEXT,
  p_trigger JSONB,
  p_conditions JSONB,
  p_actions JSONB,
  p_run_mode TEXT,
  p_enabled BOOLEAN,
  p_activation_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_row public.mission_control_automation_rules;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage automations.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.btrim(COALESCE(p_name, '')) = ''
     OR p_mode IS NULL OR p_mode NOT IN ('simple', 'advanced')
     OR p_run_mode IS NULL OR p_run_mode NOT IN ('automatic', 'review_first')
     OR p_enabled IS DISTINCT FROM FALSE
     OR (p_activation_status IS NOT NULL
         AND p_activation_status NOT IN ('draft', 'ready', 'paused', 'disabled'))
     OR p_trigger IS NULL OR pg_catalog.jsonb_typeof(p_trigger) <> 'object'
     OR p_conditions IS NULL OR pg_catalog.jsonb_typeof(p_conditions) <> 'array'
     OR p_actions IS NULL OR pg_catalog.jsonb_typeof(p_actions) <> 'array' THEN
    RAISE EXCEPTION 'The automation rule is not valid.' USING ERRCODE = '22023';
  END IF;

  v_profile := private.caller_profile_id();

  IF p_rule_id IS NULL THEN
    INSERT INTO public.mission_control_automation_rules AS r (
      tenant_id, name, mode, trigger, conditions, actions, run_mode, enabled,
      activation_status, created_by, updated_by, updated_at
    )
    VALUES (
      v_ctx.tenant_id, p_name, p_mode, p_trigger, p_conditions, p_actions,
      p_run_mode, p_enabled, COALESCE(p_activation_status, 'draft'),
      v_profile, v_profile, pg_catalog.now()
    )
    RETURNING r.* INTO v_row;
  ELSE
    SELECT r.activation_status INTO v_row.activation_status
      FROM public.mission_control_automation_rules AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_rule_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Automation rule not found.' USING ERRCODE = 'P0002';
    END IF;
    IF p_activation_status IS NULL AND v_row.activation_status = 'active' THEN
      RAISE EXCEPTION 'Choose an inactive status to disable this rule.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.mission_control_automation_rules AS r
       SET name = p_name,
           mode = p_mode,
           trigger = p_trigger,
           conditions = p_conditions,
           actions = p_actions,
           run_mode = p_run_mode,
           enabled = p_enabled,
           activation_status = COALESCE(p_activation_status, r.activation_status),
           updated_by = v_profile,
           updated_at = pg_catalog.now()
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_rule_id
    RETURNING r.* INTO v_row;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'mode', v_row.mode,
    'trigger', v_row.trigger,
    'conditions', v_row.conditions,
    'actions', v_row.actions,
    'run_mode', v_row.run_mode,
    'enabled', v_row.enabled,
    'activation_status', v_row.activation_status
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
