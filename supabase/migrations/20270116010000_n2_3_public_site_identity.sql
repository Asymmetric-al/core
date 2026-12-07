-- N2 part 3, pull request A (AL-2671): public Site identity and default-off credit.
--
-- What this migration does:
--   1. Adds public.sites.footer_credit boolean NOT NULL DEFAULT false (instant
--      PG17 metadata-only add; every existing and new Site defaults to off).
--   2. Reclassifies public.sites.name from contact to public across all five
--      surfaces (Mission Control v-- -> ve-, public stays v--, donor/missionary/
--      export stay ---) and seeds five public.field_policies rows for
--      public.sites.footer_credit (public: Mission Control ve-, public v--,
--      donor/missionary/export ---).
--   3. Grants tenant_guard column-scoped UPDATE (name, footer_credit) on
--      public.sites (no grant to anon, authenticated or service_role).
--   4. Adds tenant_guard.set_site_identity(uuid, uuid, text, boolean) and its
--      public.set_site_identity wrapper (capability sites.manage, owner
--      tenant_guard, EXECUTE for authenticated only, no SET of app.*).
--   5. Restates tenant_guard.tenant_site_settings(uuid) in place to include
--      footer_credit in each Site object, keeping every security mark.
--   6. Drops and recreates public.read_public_site(text) and
--      public.admit_public_request(text, text) in ONE transaction to project
--      (name, navigation, footer_credit, site_id, generation) and
--      (tenant_id, release_id, listed, site_id, generation), restating owner
--      postgres and exact EXECUTE grants (anon, authenticated, service_role).
--
-- Locks acquired (all bounded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on public.sites (instant ADD COLUMN with constant default)
--   - ROW EXCLUSIVE on public.field_policies
--   - ACCESS EXCLUSIVE on public.read_public_site(text) and
--     public.admit_public_request(text, text) (DROP + CREATE inside one txn)
--   - ROW EXCLUSIVE on pg_proc for tenant_guard.tenant_site_settings and
--     tenant_guard.set_site_identity
--
-- Complete Down (also stored at rollback_20270116010000_n2_3_public_site_identity.sql):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.read_public_site(text);
--   DROP FUNCTION public.admit_public_request(text, text);
--   CREATE FUNCTION public.admit_public_request(p_host text, p_path text)
--   RETURNS TABLE (tenant_id uuid, release_id uuid, listed boolean) ...
--   CREATE FUNCTION public.read_public_site(p_host text)
--   RETURNS TABLE (name text, navigation jsonb) ...
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   CREATE OR REPLACE FUNCTION tenant_guard.tenant_site_settings(p_tenant_id uuid) ... (without footer_credit)
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   DROP FUNCTION public.set_site_identity(uuid, uuid, text, boolean);
--   DROP FUNCTION tenant_guard.set_site_identity(uuid, uuid, text, boolean);
--   REVOKE UPDATE (name, footer_credit) ON public.sites FROM tenant_guard;
--   DELETE FROM public.field_policies
--    WHERE tenant_id IS NULL AND record_type = 'sites' AND field_key = 'footer_credit';
--   UPDATE public.field_policies
--      SET sensitivity_category = 'contact'::public.field_sensitivity_category,
--          editable = false
--    WHERE tenant_id IS NULL AND record_type = 'sites' AND field_key = 'name';
--   ALTER TABLE public.sites DROP COLUMN footer_credit;
--   COMMIT;
--   SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.sites
  ADD COLUMN footer_credit boolean NOT NULL DEFAULT false;

UPDATE public.field_policies
   SET sensitivity_category = 'public'::public.field_sensitivity_category,
       editable = (surface = 'mission_control')
 WHERE tenant_id IS NULL
   AND record_type = 'sites'
   AND field_key = 'name';

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT 'sites',
       'footer_credit',
       surface,
       surface IN ('mission_control', 'public'),
       surface = 'mission_control',
       false,
       'public'::public.field_sensitivity_category
  FROM pg_catalog.unnest(
    ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
  ) AS surface;

GRANT UPDATE (name, footer_credit) ON public.sites TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_site_identity(
  p_tenant_id uuid,
  p_site_id uuid,
  p_name text,
  p_footer_credit boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_assignment record;
  v_assignment_found boolean;
  v_before public.sites;
  v_site_found boolean;
  v_site public.sites;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  SELECT *
    INTO v_before
    FROM public.sites
   WHERE tenant_id = v_ctx.tenant_id
     AND id = p_site_id
     FOR UPDATE;
  v_site_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'set_site_identity: Site not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.sites
     SET name = p_name,
         footer_credit = p_footer_credit
   WHERE tenant_id = v_ctx.tenant_id
     AND id = p_site_id
  RETURNING * INTO STRICT v_site;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_identity_updated',
    'site',
    v_site.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from', pg_catalog.jsonb_build_object(
        'name', v_before.name,
        'footer_credit', v_before.footer_credit
      ),
      'to', pg_catalog.jsonb_build_object(
        'name', v_site.name,
        'footer_credit', v_site.footer_credit
      )
    )
  );

  RETURN pg_catalog.to_jsonb(v_site);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_site_identity(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_site_identity(uuid, uuid, text, boolean)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.tenant_site_settings(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_sites jsonb;
  v_brand text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'is_default', s.is_default,
               'status', s.status,
               'primary_domain', s.primary_domain,
               'footer_credit', s.footer_credit
             )
             ORDER BY s.is_default DESC, s.name, s.id
           ),
           '[]'::jsonb
         )
    INTO v_sites
    FROM public.sites AS s
   WHERE s.tenant_id = v_ctx.tenant_id;

  SELECT b.display_name
    INTO v_brand
    FROM public.donor_account_brands AS b
   WHERE b.tenant_id = v_ctx.tenant_id;

  RETURN pg_catalog.jsonb_build_object(
    'sites', v_sites,
    'brand', CASE
               WHEN v_brand IS NULL THEN NULL
               ELSE pg_catalog.jsonb_build_object('display_name', v_brand)
             END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.tenant_site_settings(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.tenant_site_settings(uuid)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_site_identity(
  p_tenant_id uuid,
  p_site_id uuid,
  p_name text,
  p_footer_credit boolean
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_site_identity(p_tenant_id, p_site_id, p_name, p_footer_credit);
$$;

ALTER FUNCTION public.set_site_identity(uuid, uuid, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_site_identity(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_site_identity(uuid, uuid, text, boolean)
  TO authenticated;

DROP FUNCTION public.read_public_site(text);
DROP FUNCTION public.admit_public_request(text, text);

CREATE FUNCTION public.admit_public_request(p_host text, p_path text)
RETURNS TABLE (
  tenant_id uuid,
  release_id uuid,
  listed boolean,
  site_id uuid,
  generation bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH admitted_name AS (
    SELECT d.tenant_id, d.site_id, d.generation
      FROM public.site_domains AS d
      JOIN public.tenants AS t ON t.id = d.tenant_id AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id AND s.id = d.site_id AND s.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT n.tenant_id, NULL::uuid, NULL::boolean, n.site_id, n.generation
    FROM admitted_name AS n
   WHERE p_path IS NULL
  UNION ALL
  SELECT n.tenant_id, h.release_id, r.reach = 'listed', n.site_id, n.generation
    FROM admitted_name AS n
    JOIN public.site_release_heads AS h
      ON h.tenant_id = n.tenant_id
     AND h.site_id = n.site_id
     AND h.doc_kind = 'page'
     AND h.locale = 'en'
     AND h.status = 'live'
     AND h.path = (p_path COLLATE "C")
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id
     AND r.id = h.release_id
   WHERE pg_catalog.left(p_path, 1) = '/'
     AND private.normalize_site_page_path(
           CASE WHEN p_path = '/' THEN 'home' ELSE pg_catalog.substr(p_path, 2) END
         ) = (p_path COLLATE "C")
     AND private.site_release_servable(
           r.tenant_id,
           r.referenced_worker_ids || r.ministry_assignment_id,
           r.referenced_fund_ids || r.fund_id,
           r.reach
         );
$$;

ALTER FUNCTION public.admit_public_request(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_public_request(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_public_request(text, text)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.read_public_site(p_host text)
RETURNS TABLE (
  name text,
  navigation jsonb,
  footer_credit boolean,
  site_id uuid,
  generation bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.name,
         (SELECT nav.body
            FROM public.site_release_heads AS h
            JOIN public.site_releases AS nav
              ON nav.tenant_id = h.tenant_id
             AND nav.id = h.release_id
           WHERE h.tenant_id = r.tenant_id
             AND h.site_id = r.site_id
             AND h.doc_kind = 'navigation'
             AND h.locale = 'en'
             AND h.status = 'live'
             AND nav.doc_kind = 'navigation'
             AND private.site_release_servable(
                   nav.tenant_id,
                   nav.referenced_worker_ids,
                   nav.referenced_fund_ids,
                   'listed'
                 )),
         s.footer_credit,
         a.site_id,
         a.generation
    FROM public.admit_public_request(p_host, '/') AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.sites AS s
      ON s.tenant_id = r.tenant_id
     AND s.id = r.site_id;
$$;

ALTER FUNCTION public.read_public_site(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_site(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_site(text)
  TO anon, authenticated, service_role;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
