-- Down for 20270234010000_wp12_staff_msn.sql. Stop new requests first.
-- Keep staff controls available until pending stops are confirmed. Then
-- roll back the application before restoring the three refusing bodies
-- of 20270230010000 and dropping the helper and indexes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.recurring_groups IN SHARE MODE;
DO $guard$
BEGIN
  IF pg_catalog.row_security_active('public.recurring_groups'::regclass) THEN
    RAISE EXCEPTION 'Rollback requires visibility of every tenant''s monthly stops.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT FROM public.recurring_groups WHERE commitment_status = 'stop_pending') THEN
    RAISE EXCEPTION 'Monthly stops still need confirmation. Keep staff controls and repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$guard$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring_staff(p_tenant uuid, p_group uuid, p_reason text, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'partners.add');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.recurring_next_date(text, integer, date);
DROP INDEX public.recurring_invoices_staff_period;
DROP INDEX public.recurring_groups_staff_page;

NOTIFY pgrst, 'reload schema';
COMMIT;
