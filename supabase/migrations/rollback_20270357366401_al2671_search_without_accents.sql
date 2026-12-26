-- Rollback of 20270357366401_al2671_search_without_accents.sql: puts the
-- comparisons of the six searches back as they were and drops the four new
-- functions. No stored row changes in either direction.
--
-- Roll the application back first, or at the same time: where the two public
-- functions are missing, the new application searches as the release before it.
-- Roll back the task search first if it uses the shared search functions.
-- PostgreSQL does not track calls from the body of the PL/pgSQL reader.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc
     WHERE oid = pg_catalog.to_regprocedure('public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)')
       AND (pg_catalog.strpos(prosrc, 'authz.search_term(') > 0
         OR pg_catalog.strpos(prosrc, 'authz.search_matches(') > 0)
  ) THEN
    RAISE EXCEPTION 'Roll back the task search first. It still uses the shared search functions.'
      USING ERRCODE = '2BP01';
  END IF;
END
$guard$;

DO $patch$
DECLARE
  edit record;
  definition text;
BEGIN
  FOR edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        ('public.crm_donor_rows(uuid,text)'::regprocedure,
         ARRAY[$before$   CROSS JOIN (SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s OFFSET 0) AS term
$before$, $before$       OR authz.search_matches(d.name, term.plain, term.pattern)
       OR authz.search_matches(d.email, term.plain, term.pattern)
       OR authz.search_matches(d.organization, term.plain, term.pattern)
       OR authz.search_matches(d.phone, term.plain, term.pattern)$before$],
         ARRAY[$after$   CROSS JOIN (
     SELECT '%'
            || pg_catalog.replace(
                 pg_catalog.replace(
                   pg_catalog.replace(pg_catalog.lower(p_term), '\', '\\'),
                   '%',
                   '\%'
                 ),
                 '_',
                 '\_'
               )
            || '%' AS p
     OFFSET 0
   ) AS pattern
$after$, $after$       OR pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'$after$]),
        ('public.search_crm_donors(uuid,text)'::regprocedure,
         ARRAY[$before$  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  ), matched$before$, $before$     CROSS JOIN term
$before$, $before$         authz.search_matches(d.name, term.plain, term.pattern)
         OR authz.search_matches(d.email, term.plain, term.pattern)
         OR authz.search_matches(d.organization, term.plain, term.pattern)
         OR authz.search_matches(d.phone, term.plain, term.pattern)$before$],
         ARRAY[$after$  WITH pattern AS MATERIALIZED (
    SELECT '%'
           || pg_catalog.replace(
                pg_catalog.replace(
                  pg_catalog.replace(pg_catalog.lower(p_term), '\', '\\'),
                  '%',
                  '\%'
                ),
                '_',
                '\_'
              )
           || '%' AS p
  ), matched$after$, $after$     CROSS JOIN pattern
$after$, $after$         pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'$after$]),
        ('public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure,
         ARRAY[$before$  term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
$before$, $before$         t.plain IS NULL
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.concat_ws(' ',
                       NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                       NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, '')) AS words
                     OFFSET 0) AS shown)
$before$],
         ARRAY[$after$  term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
$after$, $after$         t.value IS NULL
         OR pg_catalog.strpos(
              pg_catalog.lower(pg_catalog.concat_ws(' ',
                NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, ''))),
              t.value) > 0
$after$]),
        ('public.crm_notes_page(uuid,text,text,boolean,integer,integer)'::regprocedure,
         ARRAY[$before$  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
$before$, $before$         t.plain IS NULL
         OR authz.search_matches(n.title, t.plain, t.pattern)
         OR authz.search_matches(n.body, t.plain, t.pattern)
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g')) AS words OFFSET 0) AS shown)
         OR authz.search_matches(COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control'), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_id, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_label, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_type, ''), t.plain, t.pattern)
$before$],
         ARRAY[$after$  WITH term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
$after$, $after$         t.value IS NULL
         OR pg_catalog.strpos(pg_catalog.lower(n.title), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(n.body), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g'))), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_id, '')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_label, '')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_type, '')), t.value) > 0
$after$]),
        ('public.staff_giving_report_snapshot(text,date,date,jsonb,integer)'::regprocedure,
         ARRAY[$before$  v_search text;
  v_search_pattern text;
$before$, $before$  SELECT s.plain, s.pattern
    INTO v_search, v_search_pattern
    FROM authz.search_term(NULLIF(v_filters ->> 'search', '')) AS s;
$before$, $before$authz.search_matches(g.label, v_search, v_search_pattern)$before$],
         ARRAY[$after$  v_search text;
$after$, $after$  v_search := pg_catalog.lower(NULLIF(v_filters ->> 'search', ''));
$after$, $after$pg_catalog.strpos(pg_catalog.lower(g.label), v_search) > 0$after$])
      ) AS e (target, before, after)
  LOOP
    definition := pg_catalog.pg_get_functiondef(edit.target);
    FOR step IN 1..pg_catalog.cardinality(edit.before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.before[step])) <> 2 THEN
        RAISE EXCEPTION 'Unexpected definition of %', edit.target;
      END IF;
      definition := pg_catalog.replace(definition, edit.before[step], edit.after[step]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  edit record;
  definition text;
BEGIN
  FOR edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        ('tenant_guard.read_import_review_rows(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,integer,integer)'::regprocedure,
         ARRAY[$before$            FROM public.imports_migration_staged_rows AS s
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
$before$, $before$                WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)))
$before$],
         ARRAY[$after$            FROM public.imports_migration_staged_rows AS s
$after$, $after$                WHERE pg_catalog.strpos(
                        pg_catalog.lower(c.cell ->> 'value'), pg_catalog.lower(p_search)) > 0))
$after$])
      ) AS e (target, before, after)
  LOOP
    definition := pg_catalog.pg_get_functiondef(edit.target);
    FOR step IN 1..pg_catalog.cardinality(edit.before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.before[step])) <> 2 THEN
        RAISE EXCEPTION 'Unexpected definition of %', edit.target;
      END IF;
      definition := pg_catalog.replace(definition, edit.before[step], edit.after[step]);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END
$patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.search_support_tickets(uuid, text, text[], text, text, uuid, integer);
DROP FUNCTION public.search_donor_ids(uuid, text, integer);
DROP FUNCTION authz.search_matches(text, text, text);
DROP FUNCTION authz.search_term(text);

COMMIT;
