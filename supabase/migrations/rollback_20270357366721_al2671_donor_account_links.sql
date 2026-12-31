-- Down for 20270357366721_al2671_donor_account_links.sql. Release with no
-- account_zone in scripts/release/core-surface-hosts.json first, then unset
-- DONOR_ACCOUNT_ZONE and redeploy the donor app, then run this as the migrating
-- postgres role. Links that lead to an organization's address and have not
-- expired stop working when the zone is taken out; the person asks for a new
-- one. Every function returns to the definition in force before; signatures,
-- owners and grants are unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_target regprocedure;
  v_body text;
  v_new text;
  v_old constant text :=
    'private\.protected_link_host_admits\((p_tenant_id, (v_link|l)\.name_generation, \2\.surface), \2\.host\)';
  v_ask constant text := 'private.protected_link_host(\1)';
BEGIN
  FOREACH v_target IN ARRAY ARRAY[
    'tenant_guard.press_protected_link(uuid,text,text,bytea,bigint,bytea,bytea,bytea)',
    'tenant_guard.redeem_protected_link(uuid,text,text,bytea,bigint,bytea,bytea)',
    'tenant_guard.read_protected_landing(uuid,text,text,bytea,bigint)',
    'tenant_guard.seal_protected_landing(uuid,text,text,bytea,bigint,bytea)',
    'tenant_guard.open_protected_landing(uuid,text,text,bytea,bigint,text)',
    'tenant_guard.stash_protected_landing_session(uuid,text,text,bytea,bigint,text,uuid,bytea)',
    'tenant_guard.confirm_protected_landing(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.consume_protected_landing(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.record_address_change(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.issue_address_change(uuid,bigint,text,uuid,text,text,text,bytea,bytea,text,bytea,bytea,integer,boolean,bigint)',
    'tenant_guard.login_confirmation(uuid,text,text,bytea,bigint,uuid,uuid)',
    'tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)'
  ]::regprocedure[] LOOP
    v_body := pg_catalog.pg_get_functiondef(v_target);
    IF pg_catalog.regexp_count(v_body, v_old) <> 1 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target;
    END IF;
    v_new := pg_catalog.regexp_replace(v_body, 'NOT ' || v_old, v_ask || ' IS DISTINCT FROM \2.host');
    v_new := pg_catalog.regexp_replace(v_new, v_old, v_ask || ' IS NOT DISTINCT FROM \2.host');
    EXECUTE v_new;
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.organization_account_site(uuid);
DROP FUNCTION public.organization_account_membership(uuid, text);

DROP FUNCTION public.resolve_donor_account_name(text);
CREATE FUNCTION public.resolve_donor_account_name(p_label text)
RETURNS TABLE (tenant_id uuid, display_name text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.id, COALESCE(b.display_name, t.name)
    FROM private.donor_account_names AS n
    JOIN public.tenants AS t
      ON t.id = n.tenant_id AND t.status IN ('active', 'suspended')
    LEFT JOIN public.donor_account_brands AS b ON b.tenant_id = t.id
   WHERE n.label = (p_label COLLATE "C");
$$;
REVOKE ALL ON FUNCTION public.resolve_donor_account_name(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.resolve_donor_account_name(text) TO anon;

CREATE OR REPLACE FUNCTION public.protected_link_origin(p_selector text)
RETURNS TABLE (tenant_id uuid, host text, surface text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.tenant_id, l.host::TEXT, l.surface
    FROM public.protected_action_links AS l
    JOIN private.core_surface_hosts AS h
      ON h.surface = l.surface
     AND h.host = l.host
   WHERE l.selector = (p_selector COLLATE "C")
     AND l.name_generation = 0;
$$;

CREATE OR REPLACE FUNCTION private.protected_link_host(p_tenant_id uuid, p_name_generation bigint, p_surface text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT h.host
    FROM private.core_surface_hosts AS h
   WHERE h.surface = p_surface
     AND p_name_generation = 0
     AND p_tenant_id IS NOT NULL;
$$;

DROP FUNCTION private.protected_link_host_admits(uuid, bigint, text, text);

ALTER TABLE private.core_surface_hosts DROP COLUMN account_zone;

NOTIFY pgrst, 'reload schema';

COMMIT;
