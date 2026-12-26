-- LOCK-REVIEWED: issue=AL-2671 The DO blocks replace function texts only. They read the catalog and lock no table.
-- AL-2671 (foundation review FR-76): staff searches by name ignore accents, so
-- "quinones" finds "Quiñones" and "Quiñones" still finds it.
--
-- authz.search_term turns what was typed into a plain pattern, for values of
-- plain English letters, and one that allows every accented form of a Latin
-- letter, for all other values. authz.search_matches compares one value with
-- them. Both bring their text into the composed form (NFC) first, so a name is
-- found however its letters were stored or typed. That costs time in long notes,
-- so it is skipped where it changes nothing: in text of only composed Latin,
-- Cyrillic, Hindi, Chinese or Korean letters, common punctuation and emoji, no
-- character joins its neighbour or changes places with it. Text with separate
-- accents skips only the check and is composed at once.
-- Letters of other scripts are never dropped or made equal; only the two small
-- forms of the Greek sigma count as one letter, which they are.
--
-- Changed in place, only in how they compare a value with the term:
--   public.crm_donor_rows, public.search_crm_donors,
--   public.crm_relationships_page, public.crm_notes_page,
--   public.staff_giving_report_snapshot, tenant_guard.read_import_review_rows
-- They compare the same values as before: what a caller may not see is masked or
-- left out before the comparison, as it was. Each keeps its signature, owner,
-- grants, security, volatility and search path, and the file stops if a text in
-- force is not the one expected.
--
-- New, both reading under the caller's own row security:
--   public.search_donor_ids, for the search on Contributions
--   public.search_support_tickets, for the search in the support tickets. It
--   answers one page and takes the queue, the status and the last id read as
--   arguments: its search path keeps PostgreSQL from merging it into the query
--   around it, so a filter or limit set outside would compare every ticket of
--   the organization again for each page. The inner query puts the tickets in
--   order first; the outer one compares them in that order until the page is
--   full. The LEFT JOIN of the one term keeps that order without a second sort.
-- The running release does not call them. The new release searches as before
-- where they are missing.
--
-- No extension, no index, no table change, no row written. Locks: catalog only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- statement ("already exists") and changes nothing. It has committed when this
-- read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('authz.search_matches(text,text,text)') IS NOT NULL
--        AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                     WHERE oid = pg_catalog.to_regprocedure('public.crm_donor_rows(uuid,text)')
--                       AND pg_catalog.strpos(prosrc, 'authz.search_matches') > 0)
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION authz.search_term(p_term text, OUT plain text, OUT pattern text)
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH letters (letter, forms) AS (
    VALUES
      ('a', 'aàáâãäåāăąǎǟǡǻȁȃȧḁạảấầẩẫậắằẳẵặ'),
      ('b', 'bɓḃḅḇ'),
      ('c', 'cçćĉċčḉ'),
      ('d', 'dðďđɗḋḍḏḑḓ'),
      ('e', 'eèéêëēĕėęěɛȅȇȩḕḗḙḛḝẹẻẽếềểễệ'),
      ('f', 'fḟ'),
      ('g', 'gĝğġģǧǵḡ'),
      ('h', 'hĥħȟḣḥḧḩḫẖ'),
      ('i', 'iìíîïĩīĭįıǐȉȋḭḯỉị'),
      ('j', 'jĵǰ'),
      ('k', 'kķƙǩḱḳḵ'),
      ('l', 'lĺļľłḷḹḻḽ'),
      ('m', 'mḿṁṃ'),
      ('n', 'nñńņňŋǹṅṇṉṋ'),
      ('o', 'oòóôõöøōŏőɔơǒǫǭǿȍȏȫȭȯȱṍṏṑṓọỏốồổỗộớờởỡợ'),
      ('p', 'pṕṗ'),
      ('q', 'q'),
      ('r', 'rŕŗřȑȓṙṛṝṟ'),
      ('s', 'sśŝşšșṡṣṥṧṩ'),
      ('t', 'tţťŧțṫṭṯṱẗ'),
      ('u', 'uùúûüũūŭůűųưǔǖǘǚǜȕȗṳṵṷṹṻụủứừửữự'),
      ('v', 'vṽṿ'),
      ('w', 'wŵẁẃẅẇẉẘ'),
      ('x', 'xẋẍ'),
      ('y', 'yýÿŷƴȳẏẙỳỵỷỹ'),
      ('z', 'zźżžẑẓẕ'),
      ('σ', 'σς')
  ),
  typed AS (
    SELECT pg_catalog.regexp_replace(
             normalize(pg_catalog.lower(p_term COLLATE pg_catalog.pg_c_utf8), NFC),
             '([' || (SELECT pg_catalog.string_agg(forms, '') FROM letters WHERE letter <> 'σ')
                  || '])[\u0300-\u036f]+', '\1', 'g') AS term
  )
  SELECT '%' || pg_catalog.regexp_replace(
           pg_catalog.string_agg(COALESCE(l.letter, c.ch), '' ORDER BY c.n), '([\\%_])', '\\\1', 'g') || '%',
         pg_catalog.string_agg(
           CASE
             WHEN l.letter = 'σ' THEN '[' || l.forms || ']'
             WHEN l.letter IS NOT NULL THEN '[' || l.forms || '][\u0300-\u036f]*'
             ELSE pg_catalog.regexp_replace(c.ch, '([][\\^$.|?*+(){}])', '\\\1')
           END, '' ORDER BY c.n)
    FROM typed
   CROSS JOIN LATERAL pg_catalog.regexp_split_to_table(typed.term, '') WITH ORDINALITY AS c (ch, n)
    LEFT JOIN letters AS l ON c.ch <> '' AND pg_catalog.strpos(l.forms, c.ch) > 0
$$;

CREATE FUNCTION authz.search_matches(p_value text, p_plain text, p_pattern text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER
AS $$
  SELECT CASE
           WHEN pg_catalog.octet_length(p_value) = pg_catalog.char_length(p_value)
             THEN pg_catalog.lower(p_value COLLATE "C") LIKE p_plain
           WHEN p_value COLLATE pg_catalog.pg_c_utf8 !~ '[^\u0001-\u02ff\u0400-\u0482\u048a-\u052f\u0904-\u093b\u093d-\u0950\u0955-\u0957\u0960-\u097f\u1ea0-\u1ef9\u2010-\u2027\u20a0-\u20bf\u4e00-\u9fff\uac00-\ud7a3\U0001f300-\U0001faff]'
             OR p_value COLLATE pg_catalog.pg_c_utf8 !~ '[\u0300-\u036f\u093c\u1100-\u11ff]'
            AND pg_catalog.lower(p_value COLLATE pg_catalog.pg_c_utf8) IS NFC NORMALIZED
             THEN pg_catalog.lower(p_value COLLATE pg_catalog.pg_c_utf8) ~ p_pattern
           ELSE normalize(pg_catalog.lower(p_value COLLATE pg_catalog.pg_c_utf8), NFC) ~ p_pattern
         END
$$;

REVOKE ALL ON FUNCTION authz.search_term(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION authz.search_matches(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION authz.search_term(text) TO authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.search_matches(text, text, text) TO authenticated, service_role, tenant_guard;

CREATE FUNCTION public.search_donor_ids(p_tenant_id uuid, p_term text, p_limit integer)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  )
  SELECT d.id
    FROM public.donors AS d
   CROSS JOIN term
   WHERE d.tenant_id = p_tenant_id
     AND (SELECT authz.assignment_is('staff'))
     AND (
       authz.search_matches(d.name, term.plain, term.pattern)
       OR authz.search_matches(d.email, term.plain, term.pattern)
       OR authz.search_matches(d.organization, term.plain, term.pattern)
     )
   ORDER BY d.id
   LIMIT p_limit
$$;

CREATE FUNCTION public.search_support_tickets(
  p_tenant_id uuid, p_term text, p_tags text[], p_queue_id text, p_status text, p_after_id uuid, p_limit integer)
RETURNS SETOF public.support_tickets LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  )
  SELECT t.*
    FROM (
      SELECT asked.*
        FROM public.support_tickets AS asked
       WHERE asked.tenant_id = p_tenant_id
         AND (p_queue_id IS NULL OR asked.queue_id = p_queue_id)
         AND (p_status IS NULL OR asked.status = p_status)
         AND (p_after_id IS NULL OR asked.id > p_after_id)
       ORDER BY asked.id
      OFFSET 0
    ) AS t
    LEFT JOIN term ON true
   WHERE authz.search_matches(t.subject, term.plain, term.pattern)
      OR authz.search_matches(t.summary, term.plain, term.pattern)
      OR authz.search_matches(t.contact_name_snapshot, term.plain, term.pattern)
      OR authz.search_matches(t.contact_email_snapshot, term.plain, term.pattern)
      OR t.tags OPERATOR(pg_catalog.&&) p_tags
   ORDER BY t.id
   LIMIT p_limit
$$;

REVOKE ALL ON FUNCTION public.search_donor_ids(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_support_tickets(uuid, text, text[], text, text, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_donor_ids(uuid, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_support_tickets(uuid, text, text[], text, text, uuid, integer) TO authenticated;

DO $patch$
DECLARE
  edit record;
  definition text;
BEGIN
  FOR edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        ('public.crm_donor_rows(uuid,text)'::regprocedure,
         ARRAY[$before$   CROSS JOIN (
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
$before$, $before$       OR pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'$before$],
         ARRAY[$after$   CROSS JOIN (SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s OFFSET 0) AS term
$after$, $after$       OR authz.search_matches(d.name, term.plain, term.pattern)
       OR authz.search_matches(d.email, term.plain, term.pattern)
       OR authz.search_matches(d.organization, term.plain, term.pattern)
       OR authz.search_matches(d.phone, term.plain, term.pattern)$after$]),
        ('public.search_crm_donors(uuid,text)'::regprocedure,
         ARRAY[$before$  WITH pattern AS MATERIALIZED (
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
  ), matched$before$, $before$     CROSS JOIN pattern
$before$, $before$         pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'$before$],
         ARRAY[$after$  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  ), matched$after$, $after$     CROSS JOIN term
$after$, $after$         authz.search_matches(d.name, term.plain, term.pattern)
         OR authz.search_matches(d.email, term.plain, term.pattern)
         OR authz.search_matches(d.organization, term.plain, term.pattern)
         OR authz.search_matches(d.phone, term.plain, term.pattern)$after$]),
        ('public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure,
         ARRAY[$before$  term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
$before$, $before$         t.value IS NULL
         OR pg_catalog.strpos(
              pg_catalog.lower(pg_catalog.concat_ws(' ',
                NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, ''))),
              t.value) > 0
$before$],
         ARRAY[$after$  term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
$after$, $after$         t.plain IS NULL
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.concat_ws(' ',
                       NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                       NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, '')) AS words
                     OFFSET 0) AS shown)
$after$]),
        ('public.crm_notes_page(uuid,text,text,boolean,integer,integer)'::regprocedure,
         ARRAY[$before$  WITH term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
$before$, $before$         t.value IS NULL
         OR pg_catalog.strpos(pg_catalog.lower(n.title), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(n.body), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g'))), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_id, '')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_label, '')), t.value) > 0
         OR pg_catalog.strpos(pg_catalog.lower(COALESCE(n.linked_record_type, '')), t.value) > 0
$before$],
         ARRAY[$after$  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
$after$, $after$         t.plain IS NULL
         OR authz.search_matches(n.title, t.plain, t.pattern)
         OR authz.search_matches(n.body, t.plain, t.pattern)
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g')) AS words OFFSET 0) AS shown)
         OR authz.search_matches(COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control'), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_id, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_label, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_type, ''), t.plain, t.pattern)
$after$]),
        ('public.staff_giving_report_snapshot(text,date,date,jsonb,integer)'::regprocedure,
         ARRAY[$before$  v_search text;
$before$, $before$  v_search := pg_catalog.lower(NULLIF(v_filters ->> 'search', ''));
$before$, $before$pg_catalog.strpos(pg_catalog.lower(g.label), v_search) > 0$before$],
         ARRAY[$after$  v_search text;
  v_search_pattern text;
$after$, $after$  SELECT s.plain, s.pattern
    INTO v_search, v_search_pattern
    FROM authz.search_term(NULLIF(v_filters ->> 'search', '')) AS s;
$after$, $after$authz.search_matches(g.label, v_search, v_search_pattern)$after$])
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
$before$, $before$                WHERE pg_catalog.strpos(
                        pg_catalog.lower(c.cell ->> 'value'), pg_catalog.lower(p_search)) > 0))
$before$],
         ARRAY[$after$            FROM public.imports_migration_staged_rows AS s
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
$after$, $after$                WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)))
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

COMMIT;
