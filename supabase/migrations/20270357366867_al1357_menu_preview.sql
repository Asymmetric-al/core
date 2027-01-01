-- AL-1357. Show an editor the menu visitors would get from a saved menu. The
-- answer comes from the functions that serve a published menu: the same check
-- of the workers and funds it names, the same current page addresses and the
-- same missing links. Nothing is stored or published, and an answer does not
-- mean that the menu may be published.
--
-- A menu can use an address that its page has left. The lookup of such an
-- address answered only people who may publish, so the preview failed for
-- people who may only edit. It now answers them too.
--
-- Recovery. A second run fails at CREATE FUNCTION because the function already
-- exists. Confirm the signature and grants with the check below before
-- repairing the ledger. On an isolated replay only, run the companion rollback
-- before applying again.
-- Check begins
-- SELECT to_regprocedure('public.web_studio_menu_preview(uuid,uuid,jsonb)') IS NOT NULL
--    AND NOT has_function_privilege('anon', 'public.web_studio_menu_preview(uuid,uuid,jsonb)', 'EXECUTE')
--    AND NOT has_function_privilege('service_role', 'public.web_studio_menu_preview(uuid,uuid,jsonb)', 'EXECUTE')
--    AND has_function_privilege('authenticated', 'public.web_studio_menu_preview(uuid,uuid,jsonb)', 'EXECUTE')
--    AND strpos(pg_get_functiondef('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure), 'web_studio.edit') > 0;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.web_studio_menu_preview(p_tenant_id uuid, p_site_id uuid, p_body jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $preview$
DECLARE
  v_name text;
  v_menu public.site_releases;
BEGIN
  SELECT s.name INTO v_name
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id AND s.id = p_site_id
     AND p_tenant_id = authz.current_tenant_id() AND authz.assignment_holds('web_studio.edit');

  -- One menu of at most 12 items with 8 links in each group, in 64 KB.
  IF NOT FOUND
     OR pg_catalog.jsonb_typeof(p_body->'items') IS DISTINCT FROM 'array'
     OR p_body ? 'footer'
     OR COALESCE(p_body->>'purpose', 'primary') NOT IN ('primary', 'footer')
     OR pg_catalog.octet_length(p_body::text) > 65536
     OR p_body #> '{items,12}' IS NOT NULL
     OR pg_catalog.jsonb_path_exists(p_body, '$.items[*].items[8]')
     OR pg_catalog.jsonb_path_exists(p_body, '$.items[*].items[*].items') THEN
    RETURN NULL;
  END IF;

  v_menu.tenant_id := p_tenant_id;
  v_menu.site_id := p_site_id;
  v_menu.doc_kind := 'navigation';
  v_menu.locale := 'en';
  v_menu.body := p_body;

  SELECT links.worker_ids || pages.worker_ids, links.fund_ids || pages.fund_ids
    INTO v_menu.referenced_worker_ids, v_menu.referenced_fund_ids
    FROM private.extract_core_links_from_body(p_tenant_id, p_body) AS links
   CROSS JOIN LATERAL private.resolve_referenced_page_targets(
     p_tenant_id, p_site_id, v_menu.locale, links.page_paths
   ) AS pages;

  RETURN pg_catalog.jsonb_build_object(
    'name', v_name,
    'host', (SELECT live.host FROM public.web_studio_site_live_host(p_tenant_id, p_site_id) AS live),
    'menu', CASE
      WHEN private.site_release_servable(
             p_tenant_id, v_menu.referenced_worker_ids, v_menu.referenced_fund_ids, 'listed'
           )
        THEN private.public_site_body(v_menu)
      ELSE pg_catalog.jsonb_set(p_body, '{items}', '[]'::jsonb)
    END
  );
END;
$preview$;
REVOKE ALL ON FUNCTION public.web_studio_menu_preview(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_menu_preview(uuid, uuid, jsonb) TO authenticated;

-- A function that differs stops the migration instead of losing somebody
-- else's change.
DO $patch$
DECLARE
  links constant regprocedure := 'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure;
  definition constant text := pg_catalog.pg_get_functiondef(links);
  publishers constant text := $old$authz.assignment_holds('web_studio.publish') IS NOT TRUE$old$;
  editors constant text := $new$(authz.assignment_holds('web_studio.publish') OR authz.assignment_holds('web_studio.edit')) IS NOT TRUE$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, publishers)) <> 2 THEN
    RAISE EXCEPTION 'Expected one matching section in %', links;
  END IF;
  EXECUTE pg_catalog.replace(definition, publishers, editors);
END;
$patch$;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
