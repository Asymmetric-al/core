-- Down for 20270357366720_al2671_donor_account_names.sql. Unset
-- DONOR_ACCOUNT_ZONE and redeploy the donor app first, then run this as the
-- migrating postgres role. The five wrappers return to the definitions in
-- force before; their signatures, owner and grants are unchanged.
--
-- The labels stay, because an address never passes to another organization while
-- the one it was given to exists: private.donor_account_names keeps its rows, and the trigger that
-- removes the labels of a deleted organization stays with its function, because
-- the foreign key would refuse that deletion without it. No role can read the
-- table. An organization added after this file has no label until the forward
-- file is applied again, which keeps every label and names only organizations
-- that have none.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.signed_in_gift_for_fund(p_fund_id uuid, p_step text, p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT f.tenant_id INTO v_org FROM public.funds AS f WHERE f.id = p_fund_id;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_step, p_request
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_gift_for_worker(p_missionary_id uuid, p_step text, p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT m.tenant_id INTO v_org FROM public.missionaries AS m WHERE m.id = p_missionary_id;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_step, p_request
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_recurring_gift_for_fund(p_fund_id uuid, p_req jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.funds AS t WHERE t.id = p_fund_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_req);
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_recurring_gift_for_worker(p_missionary_id uuid, p_req jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.missionaries AS t WHERE t.id = p_missionary_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_req);
END;
$$;

CREATE OR REPLACE FUNCTION public.recurring_restart_terms(p_group uuid, p_actor jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT g.tenant_id INTO v_tenant FROM public.recurring_groups AS g WHERE g.id = p_group;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'restart_unavailable' USING ERRCODE = 'P0002';
  END IF;
  RETURN tenant_guard.recurring_restart_terms(v_tenant, p_group, p_actor);
END;
$$;

DROP TRIGGER name_donor_account ON public.tenants;
DROP FUNCTION private.name_donor_account();
DROP FUNCTION public.caller_has_donor_history_at(uuid);
DROP FUNCTION public.donor_account_label(uuid);
DROP FUNCTION public.resolve_donor_account_name(text);
DROP FUNCTION private.donor_account_label_for(uuid, text);

NOTIFY pgrst, 'reload schema';

COMMIT;
