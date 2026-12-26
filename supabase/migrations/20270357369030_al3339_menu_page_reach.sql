-- AL-3339 ISM-03. A new menu may only list pages that allow discovery.
-- Check under the Site publish lock after worker, fund and name screening.
-- A paired page replaces its own live head with the intent's resolved
-- reach, including a pinned organization default.
-- A page published alone leaves earlier menu snapshots alone (ADR-0145).
--
-- Replace only the relevant part of the command from 20270316010000.
-- Catalog locks only. The old app reports a generic invalid publish payload.
-- Grants: docs/security/function-execute-grants/al-3339-menu-page-reach.md.
-- Down: rollback_20270357369030_al3339_menu_page_reach.sql.
--
-- Recovery. This file runs in one transaction. A second run fails at the
-- definition check in the DO block. Confirm the change with this read-only
-- check before repairing a missing ledger entry for 20270357369030.
-- Check begins
-- SELECT pg_catalog.strpos(prosrc, 'navigation_page_link_only') > 0 AS committed
--   FROM pg_catalog.pg_proc
--  WHERE oid = 'tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)'::regprocedure;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)'::regprocedure;
  definition CONSTANT text := pg_catalog.pg_get_functiondef(target);
  anchor CONSTANT text := $anchor$
      USING ERRCODE = '42501', HINT = 'withheld_name_in_content';
  END IF;
$anchor$;
  guard CONSTANT text := $guard$
  IF v_intent.navigation_doc_id IS NOT NULL THEN
    DECLARE
      v_href text;
      v_host text;
      v_menu_path text;
    BEGIN
      -- Safety references can include other Sites and alternate readings of a
      -- language-shaped prefix. Check the destination of each actual menu link.
      FOR v_href IN
        SELECT item ->> 'href'
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*]') AS menu(item)
      LOOP
        v_host := pg_catalog.substring(
          pg_catalog.lower(pg_catalog.replace(v_href, E'\\', '/')) COLLATE "C",
          '^(?:https?:)?//+([^/:?#]+)'
        );
        IF v_host IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM public.site_domains AS d
           WHERE d.tenant_id = p_tenant_id AND d.site_id = v_intent.site_id
             AND d.host = pg_catalog.rtrim(v_host, '.')
             AND d.state IN ('ready', 'active')
        ) THEN
          CONTINUE;
        END IF;

        -- For one href the only alternate path drops its first segment.
        -- The full path is the one the public Site opens.
        v_menu_path := (
          SELECT p.path
            FROM private.extract_core_links_from_body(
              p_tenant_id, pg_catalog.jsonb_build_object('href', v_href)
            ) AS links
            CROSS JOIN LATERAL pg_catalog.unnest(links.page_paths) AS p(path)
           ORDER BY pg_catalog.char_length(p.path) DESC
           LIMIT 1
        );

        IF (v_menu_path = v_path AND v_reach = 'link_only') OR EXISTS (
          SELECT 1
            FROM public.site_release_heads AS h
            JOIN public.site_releases AS r
              ON r.tenant_id = h.tenant_id
             AND r.id = h.release_id
           WHERE h.tenant_id = p_tenant_id
             AND h.site_id = v_intent.site_id
             AND h.locale = v_intent.locale
             AND h.doc_kind = 'page'
             AND h.status = 'live'
             AND h.path = v_menu_path
             AND h.doc_id IS DISTINCT FROM v_intent.page_doc_id
             AND r.reach = 'link_only'
        ) THEN
          RAISE EXCEPTION 'The page at % is Shared by link. Remove its link from the menu or publish the page as Listed.',
            v_menu_path
            USING ERRCODE = '22023', HINT = 'navigation_page_link_only';
        END IF;
      END LOOP;
    END;
  END IF;
$guard$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, anchor)) <> 2
     OR pg_catalog.strpos(definition, 'navigation_page_link_only') > 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, anchor, anchor || guard);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
