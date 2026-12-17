-- AL-2685. Restore the two contract stubs before any subscriptions exist.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
CREATE OR REPLACE FUNCTION tenant_guard.signed_in_recurring_gift(p_tenant_id uuid, p_anchor jsonb, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
