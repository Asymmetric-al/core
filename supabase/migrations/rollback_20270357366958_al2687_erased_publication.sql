-- Down for 20270357366958_al2687_erased_publication.sql (AL-2687, AL-2683).
-- Run it before the down file of any earlier migration that it builds on. It gives the
-- five functions their former text and drops the guard and the two tables.
--
-- It stops once an erasure of a worker has run. The names are gone by then, and the marks
-- are all that still keeps them out of what is published.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.erased_name_keys, private.erased_name_marks IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.erased_name_keys) OR EXISTS (SELECT 1 FROM private.erased_name_marks) THEN
    RAISE EXCEPTION 'A worker was erased. Keep this migration and fix forward.' USING ERRCODE = '55000';
  END IF;
END $$;

DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.withdraw_erased_workers(uuid,uuid[],uuid[])',
     $b$  PERFORM private.mark_erased_names(p_tenant_id, p_party_ids);
  PERFORM private.withdraw_site_releases_for_parties($b$,
     $a$  PERFORM private.withdraw_site_releases_for_parties($a$),
    ('private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
     $b$  IF pg_catalog.cardinality(v_names) = 0
     AND NOT EXISTS (SELECT 1 FROM private.erased_name_keys AS k WHERE k.tenant_id = p_tenant_id) THEN$b$,
     $a$  IF pg_catalog.cardinality(v_names) = 0 THEN$a$),
    ('private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
     $b$     WHERE private.screened_line_names_any(e.line, v_names)
        OR e.line IN (SELECT private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.line FROM entries AS l), false))
$b$,
     $a$     WHERE private.screened_line_names_any(e.line, v_names)
$a$),
    ('private.site_page_branch(uuid,uuid,uuid,text)',
     $b$      WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
        SELECT FROM private.screened_address_lines(p_path) AS l(line)
        CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
        WHERE private.screened_line_names(l.line, n.pattern)
      ) OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.line FROM private.screened_address_lines(p_path) AS l(line)), false))
        THEN 'Choose another address to protect a worker.'$b$,
     $a$      WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
        SELECT FROM private.screened_address_lines(p_path) AS l(line)
        CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
        WHERE private.screened_line_names(l.line, n.pattern)
      ) THEN 'Choose another address to protect a worker.'$a$),
    ('private.site_page_branch(uuid,uuid,uuid,text)',
     $b$        ) OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, c.lines, false))
          THEN 'Choose another address to protect a worker.'$b$,
     $a$        ) THEN 'Choose another address to protect a worker.'$a$),
    ('private.refuse_worker_name_in_fund(uuid,text,text)',
     $b$  IF v_in_name OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY[v_name], true)) THEN$b$,
     $a$  IF v_in_name THEN$a$),
    ('private.refuse_worker_name_in_fund(uuid,text,text)',
     $b$  IF v_in_note OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY[v_note], true)) THEN$b$,
     $a$  IF v_in_note THEN$a$),
    ('private.texts_naming_withheld_worker(uuid,text[])',
     $b$      WHERE private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')
   )
      OR f.plain IN (SELECT private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.plain FROM folded AS l), true));$b$,
     $a$      WHERE private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')
   );$a$)
  ) AS v (target, old_text, new_text) LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(p.target));
    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, p.old_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $patch$;

DROP TRIGGER refuse_erased_names ON public.site_release_heads;
DROP TRIGGER refuse_erased_names ON public.site_releases;
DROP FUNCTION private.refuse_erased_names();
DROP FUNCTION private.lines_naming_erased(uuid, text[], boolean);
DROP FUNCTION private.mark_erased_names(uuid, uuid[]);
DROP FUNCTION private.name_spellings(text, boolean);
DROP TABLE private.erased_name_marks;
DROP TABLE private.erased_name_keys;

COMMIT;
