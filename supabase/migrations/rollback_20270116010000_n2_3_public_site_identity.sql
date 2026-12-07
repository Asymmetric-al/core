\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.read_public_site(text);
DROP FUNCTION IF EXISTS public.admit_public_request(text, text);

CREATE FUNCTION public.admit_public_request(p_host text, p_path text)
RETURNS TABLE (tenant_id uuid, release_id uuid, listed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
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

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
               'primary_domain', s.primary_domain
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

REVOKE ALL ON FUNCTION tenant_guard.tenant_site_settings(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.tenant_site_settings(uuid) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS public.set_site_identity(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS tenant_guard.set_site_identity(uuid, uuid, text, boolean);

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

ALTER TABLE public.sites DROP COLUMN IF EXISTS footer_credit;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
