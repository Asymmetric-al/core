-- Rollback of 20270357365650_al2671_r36b_task_search_without_accents.sql: puts
-- the comparisons of public.missionary_task_page back as 20270357313000 wrote
-- them. No stored row changes in either direction.
--
-- Run it before the rollback of 20270357365600, which drops the two functions
-- the changed text calls. In the other order every read of a missionary's Tasks
-- page fails until this file has run. It needs neither function, so it still
-- repairs that. Any release works with either text.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)'::regprocedure;
  before CONSTANT text[] := ARRAY[
$before$  v_plain text;
  v_pattern text;
$before$,
$before$  IF pg_catalog.char_length(p_search) > 500 THEN
    RAISE EXCEPTION 'task_search_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT s.plain, s.pattern
    INTO v_plain, v_pattern
    FROM authz.search_term(NULLIF(p_search, '')) AS s;
  v_label_found := COALESCE(authz.search_matches('Anonymous partner', v_plain, v_pattern), FALSE);
$before$,
$before$     WHERE v_plain IS NOT NULL
$before$,
$before$       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN authz.search_matches(COALESCE(NULLIF(d.name, ''), 'Donor'), v_plain, v_pattern)
             ELSE v_label_found
           END
$before$,
$before$       AND (v_plain IS NULL
            OR authz.search_matches(t.title, v_plain, v_pattern)
            OR authz.search_matches(t.description, v_plain, v_pattern)
$before$];
  after CONSTANT text[] := ARRAY[
$after$  v_search text;
$after$,
$after$  v_search := NULLIF(pg_catalog.lower(p_search), '');
  v_label_found := COALESCE(pg_catalog.strpos(pg_catalog.lower('Anonymous partner'), v_search) > 0, FALSE);
$after$,
$after$     WHERE v_search IS NOT NULL
$after$,
$after$       AND (v_label_found
            OR pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0)
       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0
             ELSE v_label_found
           END
$after$,
$after$       AND (v_search IS NULL
            OR pg_catalog.strpos(pg_catalog.lower(t.title), v_search) > 0
            OR pg_catalog.strpos(pg_catalog.lower(t.description), v_search) > 0
$after$];
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOR step IN 1..pg_catalog.cardinality(before) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before[step])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, before[step], after[step]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

COMMIT;
