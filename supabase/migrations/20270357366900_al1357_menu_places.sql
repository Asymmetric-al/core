-- AL-1357. Show staff where a page stands in live and draft menus.
-- The database marks live links to this page and removes page IDs. A typed
-- top-level link to a closed fund can keep its label with an empty address.
-- The API reader applies the public display rules and drops that link.
-- Draft menus use the same rule to follow typed links to this page.
--
-- The answer about live menus has a new shape, so it gets a function of its
-- own. web_studio_menu_placements from AL-1356 stays as it is and keeps giving
-- menu IDs to the release that still runs. It can go once nobody asks it.
--
-- Recovery. Every statement can run again. Repair a missing ledger entry only
-- if the following is true.
-- Check begins
-- SELECT to_regprocedure('public.web_studio_menu_placements_v2(uuid,uuid,uuid)') IS NOT NULL
--    AND to_regprocedure('public.web_studio_links_to_page(uuid,uuid,uuid,text[])') IS NOT NULL;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.web_studio_menu_placements_v2(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $placements$
  SELECT (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'menuId', h.doc_id,
             'purpose', h.menu_purpose,
             'body', visitor.body
           ) ORDER BY h.doc_id), '[]'::jsonb)
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS nav ON nav.tenant_id = h.tenant_id AND nav.id = h.release_id
      JOIN public.site_release_heads AS page
        ON page.tenant_id = h.tenant_id AND page.site_id = h.site_id AND page.locale = h.locale
       AND page.doc_kind = 'page' AND page.doc_id = p_page_doc_id AND page.status = 'live'
     CROSS JOIN LATERAL (
       SELECT ARRAY(
         SELECT links.link
           FROM (
             SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*]') AS link
             UNION ALL
             SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*].items[*]')
           ) AS links
          WHERE (SELECT leads_to.page_id FROM private.menu_link_page(nav, links.link) AS leads_to) = p_page_doc_id
       ) AS links
     ) AS target
     CROSS JOIN LATERAL (
       SELECT pg_catalog.jsonb_agg(
                CASE WHEN pg_catalog.jsonb_typeof(top.item->'items') = 'array' THEN
                  pg_catalog.jsonb_set(top.item, '{items}', COALESCE((
                    SELECT pg_catalog.jsonb_agg(
                             child.item || pg_catalog.jsonb_build_object('placement', child.item = ANY (target.links))
                             ORDER BY child.position
                           )
                      FROM pg_catalog.jsonb_array_elements(top.item->'items') WITH ORDINALITY AS child(item, position)
                  ), '[]'::jsonb))
                ELSE
                  top.item || pg_catalog.jsonb_build_object('placement', top.item = ANY (target.links))
                END ORDER BY top.position
              ) AS items
         FROM pg_catalog.jsonb_path_query(nav.body, '$.items[*]') WITH ORDINALITY AS top(item, position)
     ) AS marked
     CROSS JOIN LATERAL (
       SELECT private.public_site_body(
                pg_catalog.jsonb_populate_record(nav, pg_catalog.jsonb_build_object(
                  'body', nav.body || pg_catalog.jsonb_build_object('items', marked.items)
                ))
              ) AS body
       OFFSET 0
     ) AS visitor
     WHERE h.tenant_id = p_tenant_id AND h.site_id = p_site_id AND h.locale = 'en'
       AND h.doc_kind = 'navigation' AND h.status = 'live' AND nav.doc_kind = 'navigation'
       AND pg_catalog.cardinality(target.links) > 0
       AND pg_catalog.jsonb_path_exists(visitor.body, '$.items[*].** ? (@.placement == true)')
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
  )
  WHERE p_tenant_id = authz.current_tenant_id() AND authz.assignment_holds('web_studio.edit')
    AND EXISTS (SELECT FROM public.sites WHERE tenant_id = p_tenant_id AND id = p_site_id);
$placements$;
REVOKE ALL ON FUNCTION public.web_studio_menu_placements_v2(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_menu_placements_v2(uuid, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.web_studio_links_to_page(
  p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_hrefs text[]
) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $links$
DECLARE
  menu public.site_releases;
  live_path text;
  names text[];
BEGIN
  IF pg_catalog.cardinality(p_hrefs) > 500 OR NOT EXISTS (
    SELECT FROM public.sites
     WHERE tenant_id = p_tenant_id AND id = p_site_id
       AND p_tenant_id = authz.current_tenant_id() AND authz.assignment_holds('web_studio.edit')
  ) THEN
    RETURN NULL;
  END IF;

  SELECT CASE WHEN status = 'live' THEN path END INTO live_path
    FROM public.site_release_heads
   WHERE tenant_id = p_tenant_id AND site_id = p_site_id AND locale = 'en'
     AND doc_kind = 'page' AND doc_id = p_page_doc_id
     AND (status = 'live' OR (status = 'withdrawn' AND withdrawal_cause = 'manual'));
  IF NOT FOUND THEN
    RETURN '{}';
  END IF;

  menu.tenant_id := p_tenant_id;
  menu.site_id := p_site_id;
  menu.locale := 'en';
  names := private.withheld_folded_names_for_parties(p_tenant_id, NULL);

  RETURN ARRAY(
    WITH matched AS MATERIALIZED (
      SELECT link.href, link.position, former.path
        FROM pg_catalog.unnest(p_hrefs) WITH ORDINALITY AS link(href, position)
       CROSS JOIN LATERAL (
         SELECT candidate AS path
           FROM private.extract_core_links_from_body(
                  p_tenant_id, pg_catalog.jsonb_build_object('href', link.href)) AS links
          CROSS JOIN LATERAL pg_catalog.unnest(links.page_paths) AS candidate
          ORDER BY pg_catalog.char_length(candidate) DESC LIMIT 1
       ) AS destination
       LEFT JOIN LATERAL (
         SELECT r.path FROM public.site_releases AS r
          WHERE r.tenant_id = p_tenant_id AND r.site_id = p_site_id AND r.locale = 'en'
            AND r.doc_kind = 'page' AND r.doc_id = p_page_doc_id
            AND r.path = destination.path AND r.path IS DISTINCT FROM live_path
          LIMIT 1
       ) AS former ON true
       WHERE (private.menu_link_page(menu, pg_catalog.jsonb_build_object('href', link.href))).page_id = p_page_doc_id
    )
    SELECT m.href FROM matched AS m
     WHERE m.path IS NULL OR pg_catalog.cardinality(names) = 0 OR NOT EXISTS (
       SELECT FROM private.screened_address_lines(m.path) AS l(line)
        WHERE EXISTS (SELECT FROM pg_catalog.unnest(names) AS n(pattern) WHERE pg_catalog.strpos(l.line, n.pattern) > 0)
     )
     ORDER BY m.position
  );
END;
$links$;
REVOKE ALL ON FUNCTION public.web_studio_links_to_page(uuid, uuid, uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_links_to_page(uuid, uuid, uuid, text[]) TO authenticated;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
