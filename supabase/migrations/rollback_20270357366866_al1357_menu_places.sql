-- AL-1357. Restore the answer from AL-1356, which holds menu IDs only.
-- An editor that reads places treats that answer as a failed check.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.web_studio_links_to_page(uuid, uuid, uuid, text[]);

CREATE OR REPLACE FUNCTION public.web_studio_menu_placements(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $placements$
  SELECT (
    SELECT COALESCE(pg_catalog.jsonb_agg(h.doc_id ORDER BY h.doc_id), '[]'::jsonb)
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS nav ON nav.tenant_id = h.tenant_id AND nav.id = h.release_id
      JOIN public.site_release_heads AS page
        ON page.tenant_id = h.tenant_id AND page.site_id = h.site_id AND page.locale = h.locale
       AND page.doc_kind = 'page' AND page.doc_id = p_page_doc_id AND page.status = 'live'
     WHERE h.tenant_id = p_tenant_id AND h.site_id = p_site_id AND h.locale = 'en'
       AND h.doc_kind = 'navigation' AND h.status = 'live' AND nav.doc_kind = 'navigation'
       AND private.site_release_servable(nav.tenant_id, nav.referenced_worker_ids, nav.referenced_fund_ids, 'listed')
       AND EXISTS (
         SELECT FROM public.site_domains AS d
          CROSS JOIN LATERAL public.admit_public_request(d.host, '/') AS home
          CROSS JOIN LATERAL public.admit_public_request_v2(d.host, page.path) AS admitted
          WHERE d.tenant_id = h.tenant_id AND d.site_id = h.site_id
            AND home.site_id = h.site_id AND home.tenant_id = h.tenant_id
            AND admitted.tenant_id = h.tenant_id AND admitted.site_id = h.site_id
            AND admitted.release_id = page.release_id
       )
       AND EXISTS (
         SELECT FROM (
           SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*]') AS link
           UNION ALL
           SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*].items[*]')
         ) AS links
          WHERE (SELECT leads_to.page_id FROM private.menu_link_page(nav, link) AS leads_to) = p_page_doc_id
            AND private.public_menu_link(nav, link) IS NOT NULL
            AND NOT EXISTS (
              SELECT FROM private.extract_core_links_from_body(
                nav.tenant_id, pg_catalog.jsonb_build_object('href', link->'href')) AS named
               WHERE named.fund_ids && private.unavailable_site_funds(nav)
            )
       )
  )
  WHERE p_tenant_id = authz.current_tenant_id() AND authz.assignment_holds('web_studio.edit')
    AND EXISTS (SELECT FROM public.sites WHERE tenant_id = p_tenant_id AND id = p_site_id);
$placements$;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
