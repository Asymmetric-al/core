-- AL-1357. The staff preview and the withdrawal follow menu links to the
-- same pages as the public menu. A page ID or an earlier address can still
-- identify a live page after it moves. Its worker or fund counts for the menu.
--
-- Both sections must match once for the change to take effect.
--
-- Recovery. A second run stops at the first section. Repair a missing ledger
-- entry only if the following is true.
-- Check begins
--   SELECT strpos(judge.body, 'h.locale, h.doc_kind, h.doc_id,') > 0
--      AND strpos(judge.body, 'private.menu_link_page(nav, shown.link)') > 0
--      AND strpos(judge.body, 'l.referenced_') = 0 AS committed
--     FROM pg_get_functiondef('private.judge_live_site_heads(uuid,uuid[],text[])'::regprocedure) AS judge(body);
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  judge constant regprocedure := 'private.judge_live_site_heads(uuid,uuid[],text[])'::regprocedure;
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ($old$    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind,
$old$,
     $new$    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind, h.doc_id,
$new$),
    ($old$                       AND page.doc_kind = 'page' AND page.live_path = ref.path
$old$,
     $new$                       AND page.doc_kind = 'page' AND page.live_path = ref.path
    UNION ALL
    SELECT menu.head_id, page.ministry_assignment_id, page.fund_id
      FROM live AS menu
      JOIN public.site_releases AS nav ON nav.tenant_id = p_tenant_id AND nav.id = menu.release_id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*]') AS link
       UNION ALL
       SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*].items[*]')
     ) AS shown
     CROSS JOIN LATERAL private.menu_link_page(nav, shown.link) AS leads_to
      JOIN live AS page ON page.site_id = menu.site_id AND page.locale = menu.locale
                       AND page.doc_kind = 'page' AND page.doc_id = leads_to.page_id
     WHERE menu.doc_kind = 'navigation'
$new$)
  ) AS changes(anchor, replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(judge);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %', judge;
    END IF;
    EXECUTE pg_catalog.replace(definition, part.anchor, part.replacement);
  END LOOP;
END;
$patch$;

COMMENT ON FUNCTION private.judge_live_site_heads(uuid, uuid[], text[]) IS
  'The staff preview and withdrawal identify live pages and menus by reason. ''unreadable'' marks a link Core cannot check. ''worker'' marks a worker in p_worker_ids or one who cannot be shown there, including the worker behind a linked page or fund. Menu links follow the public menu’s page lookup. ''name'' marks a name in p_withheld_names (AL-2671, AL-1357).';

COMMIT;
