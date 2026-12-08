-- Rollback for 20270116010000_n2_3_public_site_identity.sql (AL-2671 N2 part 3 PR A).
-- Deployment order: roll back the donor app build (and any newer admin build
-- using set_site_identity / tenant_site_settings_v2) BEFORE applying this
-- database rollback, because restoring public.admit_public_request drops
-- site_id and generation (and restoring public.read_public_site drops
-- footer_credit, site_id, and generation) which a newer donor build requires.
-- Warning: dropping public.sites.footer_credit discards any footer-credit
-- opt-in choices staff made after deployment.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.read_public_site(text);
DROP FUNCTION public.admit_public_request(text, text);

CREATE FUNCTION public.admit_public_request(p_host text, p_path text)
RETURNS TABLE (tenant_id uuid, release_id uuid, listed boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH admitted_name AS (
    SELECT d.tenant_id, d.site_id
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
  SELECT n.tenant_id, NULL::uuid, NULL::boolean
    FROM admitted_name AS n
   WHERE p_path IS NULL
  UNION ALL
  SELECT n.tenant_id, h.release_id, r.reach = 'listed'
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
RETURNS TABLE (name text, navigation jsonb)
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
                 ))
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

DROP FUNCTION public.tenant_site_settings_v2(uuid);
DROP FUNCTION public.set_site_identity(uuid, uuid, text, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.tenant_site_settings_v2(uuid);
DROP FUNCTION tenant_guard.set_site_identity(uuid, uuid, text, boolean);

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
  RETURN to_jsonb(v_site);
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
  RETURN to_jsonb(v_site);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE UPDATE (name, footer_credit) ON public.sites FROM tenant_guard;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'sites'
   AND field_key = 'footer_credit';

UPDATE public.field_policies
   SET sensitivity_category = 'contact'::public.field_sensitivity_category,
       editable = false
 WHERE tenant_id IS NULL
   AND record_type = 'sites'
   AND field_key = 'name';

ALTER TABLE public.sites DROP COLUMN footer_credit;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
