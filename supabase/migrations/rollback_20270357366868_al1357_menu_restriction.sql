-- Rollback for 20270357366868_al1357_menu_restriction.sql.
-- Restore the address check and the function comment from AL-2671.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $restore$
DECLARE
  judge constant regprocedure := 'private.judge_live_site_heads(uuid,uuid[],text[])'::regprocedure;
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ($old$                       AND page.doc_kind = 'page' AND page.live_path = ref.path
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
$old$,
     $new$                       AND page.doc_kind = 'page' AND page.live_path = ref.path
$new$),
    ($old$    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind, h.doc_id,
$old$,
     $new$    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind,
$new$)
  ) AS changes(anchor, replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(judge);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %', judge;
    END IF;
    EXECUTE pg_catalog.replace(definition, part.anchor, part.replacement);
  END LOOP;
END;
$restore$;

COMMENT ON FUNCTION private.judge_live_site_heads(uuid, uuid[], text[]) IS
  'The live Site documents that may not stay up, and why: ''unreadable'' has a link Core cannot check, ''worker'' is about or links to one of p_worker_ids or a worker who may not be shown there, ''name'' uses one of p_withheld_names (AL-2671).';

COMMIT;
