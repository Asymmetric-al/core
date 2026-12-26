-- AL-2671 (foundation review FR-76, R36b): a missionary's search in their own
-- tasks ignores accents, so "quinones" finds "Quiñones" and "Quiñones" still
-- finds it.
--
-- public.missionary_task_page compares a task's title, its description and the
-- name of its partner with the term through authz.search_term and
-- authz.search_matches (20270357365600), as the staff searches do. Refuse terms
-- over 500 characters before preparing the pattern. Check permission before
-- comparing a stored partner name. Hidden partners match only the label
-- shown. Deleted tasks stay out. Apply the filter before counting and paging
-- so totals, columns and cursors agree. An empty term still means no search,
-- and spaces are still part of the term.
--
-- The function is changed in place from the definition in force
-- (20270357313000). It keeps its signature, result, owner, grants, security,
-- volatility and settings. The file stops if the definition is not the one
-- expected or if one of the two functions it calls is missing. The running
-- release calls it as before.
--
-- No extension, no index, no table change, no row written. Locks: catalog only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE oid = pg_catalog.to_regprocedure('public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)')
--                   AND pg_catalog.strpos(prosrc, 'authz.search_matches') > 0)
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name. Run it BEFORE the rollback of
-- 20270357365600, which drops the two functions this one calls: the database
-- does not record that dependency and would not refuse.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)'::regprocedure;
  before CONSTANT text[] := ARRAY[
$before$  v_search text;
$before$,
$before$  v_search := NULLIF(pg_catalog.lower(p_search), '');
  v_label_found := COALESCE(pg_catalog.strpos(pg_catalog.lower('Anonymous partner'), v_search) > 0, FALSE);
$before$,
$before$     WHERE v_search IS NOT NULL
$before$,
$before$       AND (v_label_found
            OR pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0)
       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0
             ELSE v_label_found
           END
$before$,
$before$       AND (v_search IS NULL
            OR pg_catalog.strpos(pg_catalog.lower(t.title), v_search) > 0
            OR pg_catalog.strpos(pg_catalog.lower(t.description), v_search) > 0
$before$];
  after CONSTANT text[] := ARRAY[
$after$  v_plain text;
  v_pattern text;
$after$,
$after$  IF pg_catalog.char_length(p_search) > 500 THEN
    RAISE EXCEPTION 'task_search_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT s.plain, s.pattern
    INTO v_plain, v_pattern
    FROM authz.search_term(NULLIF(p_search, '')) AS s;
  v_label_found := COALESCE(authz.search_matches('Anonymous partner', v_plain, v_pattern), FALSE);
$after$,
$after$     WHERE v_plain IS NOT NULL
$after$,
$after$       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN authz.search_matches(COALESCE(NULLIF(d.name, ''), 'Donor'), v_plain, v_pattern)
             ELSE v_label_found
           END
$after$,
$after$       AND (v_plain IS NULL
            OR authz.search_matches(t.title, v_plain, v_pattern)
            OR authz.search_matches(t.description, v_plain, v_pattern)
$after$];
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  PERFORM 'authz.search_term(text)'::regprocedure,
          'authz.search_matches(text,text,text)'::regprocedure;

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
