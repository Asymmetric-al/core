-- AL-1357. Show staff where a page stands in the menus visitors see.
-- The answer keeps the visitor body of each live menu and marks the links to
-- one page before the public reader removes page IDs and hidden links. Labels
-- a visitor cannot see never leave the database, and a menu that shows visitors
-- no link to the page is left out. The caller applies the same
-- display rules as the public website and keeps only this page's places.
-- The signature, owner and grants of 20270357480480 stay as they are.
--
-- Recovery. Every statement can run again. Repair a missing ledger entry only
-- if the following is true.
-- Check begins
-- SELECT strpos(pg_get_functiondef('public.web_studio_menu_placements(uuid,uuid,uuid)'::regprocedure), 'placement') > 0;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.web_studio_menu_placements(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)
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
          WHERE links.link->>'pageId' = p_page_doc_id::text OR (
                  NOT links.link ? 'pageId' AND nav.body->>'schemaVersion' IS DISTINCT FROM '2'
                  AND page.path <> '/' AND links.link->>'href' = page.path
                )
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

COMMIT;
