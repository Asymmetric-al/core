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
--      public.set_site_identity wrapper (capability sites.manage, fresh staff
--      proof via private.require_fresh_staff_proof, owner tenant_guard,
--      EXECUTE for authenticated only, no SET of app.*).
--   5. Keeps tenant_guard.tenant_site_settings(uuid) untouched for the
--      previous admin build during database-first rollout; strips
--      footer_credit from tenant_guard.create_site and
--      tenant_guard.set_site_status replies so previous strict parsers keep
--      working; and adds tenant_guard.tenant_site_settings_v2(uuid) +
--      public.tenant_site_settings_v2(uuid) for the new admin build.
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
--   - ROW EXCLUSIVE on pg_proc for tenant_guard.create_site,
--     tenant_guard.set_site_status, tenant_guard.tenant_site_settings_v2, and
--     tenant_guard.set_site_identity
--
-- Way back:
--   Roll back the donor app build (and any newer admin build using
--   set_site_identity / tenant_site_settings_v2) BEFORE applying the database
--   rollback, because restoring public.admit_public_request drops site_id and
--   generation (and restoring public.read_public_site drops footer_credit,
--   site_id, and generation) which a newer donor build requires.
--   Then run the complete executable companion file
--   supabase/migrations/rollback_20270116010000_n2_3_public_site_identity.sql.
--   Warning: dropping public.sites.footer_credit discards any footer-credit
--   opt-in choices staff made after deployment.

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

CREATE OR REPLACE FUNCTION tenant_guard.create_site(p_tenant_id uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_assignment record;
  v_assignment_found boolean;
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

  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_name IS NOT NULL AND (
     pg_catalog.char_length(p_name) < 1
     OR pg_catalog.char_length(p_name) > 160
     OR p_name ~ $cc$[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]$cc$
     OR p_name ~ $edge$(^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$)$edge$
  ) THEN
    RAISE EXCEPTION 'create_site: invalid Site name' USING ERRCODE = '23514';
  END IF;

  -- Defaults make it non-default and active; it has no domain until one of its
  -- own claimed names is chosen.
  INSERT INTO public.sites (tenant_id, name)
  VALUES (v_ctx.tenant_id, p_name)
  RETURNING * INTO v_site;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_created',
    'site',
    v_site.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'to', pg_catalog.jsonb_build_object(
        'name', v_site.name,
        'status', v_site.status,
        'is_default', v_site.is_default
      )
    )
  );
  RETURN pg_catalog.to_jsonb(v_site) - 'footer_credit';
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_site_status(p_tenant_id uuid, p_site_id uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  SELECT * INTO v_before
    FROM public.sites
   WHERE tenant_id = v_ctx.tenant_id AND id = p_site_id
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

  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  -- A Site of another tenant is not found, with no hint that it exists.
  IF v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'set_site_status: Site not found' USING ERRCODE = 'P0002';
  END IF;

  -- The default Site's check refuses inactive (23514).
  UPDATE public.sites
     SET status = p_status
   WHERE tenant_id = v_ctx.tenant_id AND id = p_site_id
  RETURNING * INTO STRICT v_site;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_status_changed',
    'site',
    v_site.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from', pg_catalog.jsonb_build_object('status', v_before.status),
      'to', pg_catalog.jsonb_build_object('status', v_site.status)
    )
  );
  RETURN pg_catalog.to_jsonb(v_site) - 'footer_credit';
END;
$function$;

CREATE FUNCTION tenant_guard.set_site_identity(
  p_tenant_id uuid,
  p_site_id uuid,
  p_name text DEFAULT NULL,
  p_footer_credit boolean DEFAULT NULL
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

  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'set_site_identity: Site not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NULL AND p_footer_credit IS NULL THEN
    RAISE EXCEPTION 'set_site_identity: at least one field is required' USING ERRCODE = '22023';
  END IF;

  IF p_name IS NOT NULL AND (
     pg_catalog.char_length(p_name) < 1
     OR pg_catalog.char_length(p_name) > 160
     OR p_name ~ $cc$[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]$cc$
     OR p_name ~ $edge$(^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$)$edge$
  ) THEN
    RAISE EXCEPTION 'set_site_identity: invalid Site name' USING ERRCODE = '23514';
  END IF;

  UPDATE public.sites
     SET name = COALESCE(p_name, name),
         footer_credit = COALESCE(p_footer_credit, footer_credit)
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

CREATE FUNCTION tenant_guard.tenant_site_settings_v2(p_tenant_id uuid)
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

REVOKE ALL ON FUNCTION tenant_guard.tenant_site_settings_v2(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.tenant_site_settings_v2(uuid)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_site_identity(
  p_tenant_id uuid,
  p_site_id uuid,
  p_name text DEFAULT NULL,
  p_footer_credit boolean DEFAULT NULL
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

CREATE FUNCTION public.tenant_site_settings_v2(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.tenant_site_settings_v2(p_tenant_id);
$$;

ALTER FUNCTION public.tenant_site_settings_v2(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_site_settings_v2(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_site_settings_v2(uuid)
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
