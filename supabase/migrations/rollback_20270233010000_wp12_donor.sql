-- AL-2685. Restore the contract stubs before removing the monthly schema.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.recurring_groups) THEN
    RAISE EXCEPTION 'Repair live monthly gifts forward';
  END IF;
END;
$$;
DROP FUNCTION public.donor_recurring_commitments(uuid, uuid, integer);
DROP FUNCTION tenant_guard.donor_recurring_commitments(uuid, uuid, integer);
DROP FUNCTION public.change_recurring_amount(uuid, uuid, uuid, uuid, bigint, bigint, integer, text);
DROP FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, uuid, bigint, bigint, integer, text);
DROP FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, uuid, integer);
DROP FUNCTION public.attach_recurring_setup(uuid, uuid, uuid, text);
DROP FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, uuid, text);
DROP FUNCTION public.set_recurring_pm(uuid, uuid, uuid, uuid, text, jsonb, integer, text);
DROP FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, uuid, text, jsonb, integer, text);
DROP FUNCTION public.cancel_recurring(uuid, uuid, uuid, integer, text);
DROP FUNCTION tenant_guard.cancel_recurring(uuid, uuid, uuid, integer, text);
DROP FUNCTION private.queue_recurring_change(uuid, uuid, uuid, integer, text, text, jsonb);
DROP FUNCTION private.lock_recurring_cohort(uuid, uuid, uuid);
DROP FUNCTION private.recurring_next_date(uuid, uuid);
DROP FUNCTION private.recurring_donor(uuid, uuid);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.donor_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.donor_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.donor_recurring_commitments(uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, text) TO authenticated;

CREATE FUNCTION tenant_guard.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.cancel_recurring(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_recurring(uuid, uuid, integer, text) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.donor_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.donor_recurring_commitments(p_tenant, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.donor_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_recurring_commitments(uuid, integer) TO authenticated;

CREATE FUNCTION public.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.change_recurring_amount(p_tenant, p_group, p_line, p_cents, p_fee, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) TO authenticated;

CREATE FUNCTION public.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.prepare_recurring_pm_setup(p_tenant, p_group, p_rev);
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.attach_recurring_setup(p_tenant, p_setup, p_setup_intent_id);
END;
$$;
REVOKE ALL ON FUNCTION public.attach_recurring_setup(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.attach_recurring_setup(uuid, uuid, text) TO authenticated;

CREATE FUNCTION public.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.set_recurring_pm(p_tenant, p_group, p_setup, p_pm_id, p_card, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) TO authenticated;

CREATE FUNCTION public.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.cancel_recurring(p_tenant, p_group, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_recurring(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_recurring(uuid, uuid, integer, text) TO authenticated;
COMMIT;
