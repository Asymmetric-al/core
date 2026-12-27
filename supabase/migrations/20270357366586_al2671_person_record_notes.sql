-- AL-2671 (foundation review FR-206): a note written on a person's CRM record
-- is shown on that record, and the CRM notes list names the note's person and
-- the member of staff who wrote it.
--
-- Until now the note box on a person's record wrote public.crm_notes and the
-- record's timeline read only public.donor_activities, so the note never came
-- back on the record. The notes list showed a person only when the caller had
-- sent a label with the note, which the record never did. It showed the stored
-- author_name, which the note command cannot write: every note said
-- 'Mission Control'.
--
-- 1. authz.crm_note_author_names(): new. For the caller's organization, the
--    name to show for each author of a note the caller can read. Only active
--    staff of that organization may read these names. It takes no argument. An
--    author with a record of their own in the organization whose security level
--    is not standard or sensitive is named by the public alias, or as
--    'Name withheld', for every reader: the rule staff readers use for a
--    worker. Every other author is named by the profile's display name, full
--    name or first and last name, or as 'Name not set'. The schema authz is not
--    served by the Data API, so only SQL run for a signed-in user reaches it.
-- 2. public.staff_donor_activities returns only donor activities unless the
--    caller asks for typed notes with the x-asym-crm-notes header set to 1.
--    That request also returns the organization's notes linked to this person's
--    ID, in any spelling PostgreSQL reads as that ID, as rows of type
--    'crm_note' or 'crm_note_restricted'. An activity can have any type, but
--    its title is NOT NULL. Only notes have a NULL activity title and carry
--    their own title and body together as JSON in the description. This keeps
--    the same result columns for both releases. In the mixed timeline only,
--    date is the displayed time (activity date, creation time, then epoch)
--    before both the SQL limit and the Data API sort. An untyped link to a
--    worker cannot identify a donor, even if the IDs coincide. The function
--    refuses anyone but active staff of the organization; a restricted note is
--    returned only to an administrator of the organization, by the condition
--    the notes list (3) already carries. Those are the conditions of the
--    policy crm_notes_tenant_select, under which the notes list reads.
--    Signature, owner, grants, SECURITY DEFINER and search path stay.
-- 3. public.crm_notes_page, the notes list, names the author through (1) when
--    the note has an author, in the row and in the search; a note without an
--    author keeps its stored author_name or 'Mission Control'. Where no label
--    is stored and the link is a person, the label is that person's name as the
--    caller's own row access on public.donors gives it, in the row and in the
--    search. A readable person supplies a canonical route ID and a missing
--    person type even with a stored label. A stored label remains the text to
--    display and search. For untyped links, both steps check the same set
--    of visible worker IDs so worker links are not resolved as person links.
--    Both names are compared with the term as the list's other values
--    are, through authz.search_matches. The people are never read once per
--    note: a search reads the organization's people whose name matches once,
--    and the label is read by the person's ID for the rows of the returned page
--    only. A page holds at most 100 rows; the page step repeats that ceiling as
--    its LIMIT so that the planner knows it. Signature, owner, grants, SECURITY
--    INVOKER and search path stay.
-- 4. An index on the spelling-free form of the stored link, so that opening a
--    person's record does not read every note of the organization.
--
-- No stored row changes. Earlier releases label every activity as standard,
-- so they keep their activity-only timeline even after this migration or an
-- application rollback. Earlier databases ignore the new header. Notes appear
-- in the timeline only when both reader and application support their types.
-- The notes list shows the two names as soon as this migration is applied.
--
-- Locks: SHARE on public.crm_notes while the index is built (the table is not
-- on the list of large tables), and catalog locks on three functions.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check below is
-- true only once this file has committed. Then follow docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('authz.crm_note_author_names()') IS NOT NULL AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-person-record-notes.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop when one of the replaced functions is no longer the text this file was
-- written from.
DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.staff_donor_activities(uuid,integer)', '404aba7ecd66db7f4646e963f9cf341f'),
      ('public.crm_notes_page(uuid,text,text,boolean,integer,integer)', '69d81d16afa8464caf8114e201969cba')
    ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE FUNCTION authz.crm_note_author_names()
RETURNS TABLE (profile_id uuid, name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT w.profile_id,
         CASE
           WHEN r.is_restricted THEN COALESCE(r.alias, 'Name withheld')
           ELSE COALESCE(
             NULLIF(pg_catalog.btrim(p.display_name), ''),
             NULLIF(pg_catalog.btrim(p.full_name), ''),
             NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), ''),
             'Name not set'
           )
         END AS name
    FROM (SELECT (SELECT authz.current_tenant_id()) AS tenant_id) AS c
    JOIN LATERAL (
      SELECT DISTINCT n.author_profile_id AS profile_id
        FROM public.crm_notes AS n
       WHERE n.tenant_id = c.tenant_id
         AND n.author_profile_id IS NOT NULL
         AND (n.visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
    ) AS w ON (SELECT authz.staff_read())
    LEFT JOIN public.profiles AS p ON p.id = w.profile_id
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*) > 0 AS is_restricted,
             pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')) AS alias
        FROM public.account_links AS a
        JOIN public.parties AS t ON t.tenant_id = a.tenant_id AND t.id = a.party_id
       WHERE a.tenant_id = c.tenant_id
         AND a.user_id = COALESCE(p.user_id, w.profile_id)
         AND (t.security_level IN ('standard', 'sensitive')) IS NOT TRUE
    ) AS r;
$function$;

ALTER FUNCTION authz.crm_note_author_names() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.crm_note_author_names() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.crm_note_author_names() TO authenticated;

COMMENT ON FUNCTION authz.crm_note_author_names() IS
  'AL-2671: for active staff of the request''s organization, the name to show for each author of a CRM note the caller may read. An author whose own record there is not standard or sensitive is named by the public alias or as Name withheld.';

CREATE INDEX crm_notes_tenant_linked_record_idx
  ON public.crm_notes (tenant_id, (pg_catalog.translate(pg_catalog.lower(linked_record_id), '{}-', '')))
  WHERE linked_record_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.staff_donor_activities(p_donor_id uuid, p_limit integer DEFAULT 50)
 RETURNS TABLE(id uuid, type text, title text, description text, amount bigint, date timestamp with time zone, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_sees_every_giver boolean;
  v_hides_money boolean;
  -- This header selects the response format. All permissions still apply.
  v_include_notes boolean :=
    (NULLIF(pg_catalog.current_setting('request.headers', true), '')::jsonb ->> 'x-asym-crm-notes') = '1';
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 1000.'
      USING ERRCODE = '22023';
  END IF;

  v_sees_every_giver := private.staff_sees_anonymous_giver();

  v_hides_money := NOT v_sees_every_giver AND (
    EXISTS (
      SELECT 1
        FROM public.donations AS d
       WHERE d.tenant_id = v_tenant_id
         AND d.donor_id = p_donor_id
         AND private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous)
    )
    OR EXISTS (
      SELECT 1
        FROM public.posted_gifts AS g
        JOIN private.posted_gift_revision_state AS r
          ON r.tenant_id = g.tenant_id
         AND r.posted_gift_id = g.id
       WHERE g.tenant_id = v_tenant_id
         AND g.donor_id = p_donor_id
         AND r.is_anonymous
    )
  );

  RETURN QUERY
  SELECT e.id, e.type, e.title, e.description, e.amount, e.date, e.created_at
    FROM (
      SELECT a.id, a.type, a.title, a.description, a.amount,
             CASE WHEN v_include_notes THEN COALESCE(a.date, a.created_at, 'epoch'::timestamptz)
                  ELSE a.date END AS date,
             a.created_at
        FROM public.donor_activities AS a
       WHERE a.tenant_id = v_tenant_id
         AND a.donor_id = p_donor_id
         AND NOT (
           v_hides_money
           AND (
             COALESCE(a.amount, 0) <> 0
             OR a.gift_type IS NOT NULL
             OR a.type ~* '(gift|donation|pledge|payment|recurring)'
           )
         )
      UNION ALL
      SELECT n.id,
             CASE WHEN n.visibility = 'restricted' THEN 'crm_note_restricted' ELSE 'crm_note' END,
             NULL::text, pg_catalog.jsonb_build_object('title', n.title, 'body', n.body)::text,
             NULL::bigint, n.created_at, n.created_at
        FROM public.crm_notes AS n
       WHERE v_include_notes
         AND n.tenant_id = v_tenant_id
         AND n.linked_record_id IS NOT NULL
         AND pg_catalog.translate(pg_catalog.lower(n.linked_record_id), '{}-', '') = pg_catalog.replace(p_donor_id::text, '-', '')
         AND pg_catalog.pg_input_is_valid(n.linked_record_id, 'uuid')
         AND (n.linked_record_type IN ('donor_profile', 'organization')
              OR (n.linked_record_type IS NULL AND NOT EXISTS (
                SELECT 1 FROM public.missionaries AS m
                 WHERE m.tenant_id = v_tenant_id AND m.id = p_donor_id
              )))
         AND (n.visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
    ) AS e
   ORDER BY e.date DESC, e.id, e.title NULLS FIRST
   LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.crm_notes_page(p_tenant_id uuid, p_search text, p_sort text, p_descending boolean, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
  workers AS MATERIALIZED (
    SELECT w.id FROM public.missionaries AS w WHERE w.tenant_id = p_tenant_id
  ),
  named AS MATERIALIZED (
    SELECT d.id
      FROM term AS t
      JOIN public.donors AS d ON d.tenant_id = p_tenant_id
     WHERE t.plain IS NOT NULL
       AND authz.search_matches(d.name, t.plain, t.pattern)
  ),
  filtered AS (
    SELECT n.*,
           CASE
             WHEN n.author_profile_id IS NULL THEN COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control')
             ELSE COALESCE(a.name, 'Name not set')
           END AS shown_author,
           person.id AS linked_person_id
      FROM public.crm_notes AS n
     CROSS JOIN LATERAL (
       SELECT CASE
                WHEN (n.linked_record_type IS NULL OR n.linked_record_type IN ('donor_profile', 'organization'))
                 AND pg_catalog.pg_input_is_valid(n.linked_record_id, 'uuid')
                THEN n.linked_record_id::uuid
              END AS id
     ) AS person
      LEFT JOIN authz.crm_note_author_names() AS a ON a.profile_id = n.author_profile_id
     CROSS JOIN term AS t
     WHERE n.tenant_id = p_tenant_id
       AND (n.visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
       AND (
         t.plain IS NULL
         OR authz.search_matches(n.title, t.plain, t.pattern)
         OR authz.search_matches(n.body, t.plain, t.pattern)
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g')) AS words OFFSET 0) AS shown)
         OR authz.search_matches(CASE
              WHEN n.author_profile_id IS NULL THEN COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control')
              ELSE COALESCE(a.name, 'Name not set')
            END, t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_id, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_label, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_type, ''), t.plain, t.pattern)
         OR (NULLIF(pg_catalog.btrim(n.linked_record_label), '') IS NULL
             AND person.id IN (SELECT m.id FROM named AS m)
             AND (n.linked_record_type IS NOT NULL OR person.id NOT IN (SELECT id FROM workers)))
       )
  ),
  ordered AS (
    SELECT f.*,
           pg_catalog.row_number() OVER (
             ORDER BY
               CASE WHEN p_sort = 'title' AND NOT p_descending THEN f.title END ASC,
               CASE WHEN p_sort = 'title' AND p_descending THEN f.title END DESC,
               CASE WHEN p_sort = 'createdAt' AND NOT p_descending THEN f.created_at END ASC,
               CASE WHEN p_sort = 'createdAt' AND p_descending THEN f.created_at END DESC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('title', 'createdAt') AND NOT p_descending THEN f.updated_at END ASC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('title', 'createdAt') AND p_descending THEN f.updated_at END DESC,
               f.id
           ) AS position
      FROM filtered AS f
  ),
  page AS (
    SELECT o.*
      FROM ordered AS o
     WHERE o.position > GREATEST(COALESCE(p_offset, 0), 0)::BIGINT
       AND o.position <= GREATEST(COALESCE(p_offset, 0), 0)::BIGINT + LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
     ORDER BY o.position
     LIMIT 100
  )
  SELECT pg_catalog.jsonb_build_object(
    'totalCount', (SELECT pg_catalog.count(*) FROM filtered),
    'rows', COALESCE(
      (SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'id', o.id,
                  'tenant_id', o.tenant_id,
                  'title', o.title,
                  'body', o.body,
                  'visibility', o.visibility,
                  'linked_record_id', COALESCE(person.id::text, o.linked_record_id),
                  'linked_record_type', COALESCE(o.linked_record_type, CASE WHEN person.id IS NOT NULL THEN 'donor_profile' END),
                  'linked_record_label', COALESCE(NULLIF(pg_catalog.btrim(o.linked_record_label), ''), person.name),
                  'author_name', o.shown_author,
                  'created_at', o.created_at,
                  'updated_at', o.updated_at
                )
                ORDER BY o.position)
         FROM page AS o
         LEFT JOIN LATERAL (
           SELECT d.id, pg_catalog.btrim(d.name) AS name
             FROM public.donors AS d
            WHERE d.tenant_id = p_tenant_id
              AND d.id = o.linked_person_id
              AND (NULLIF(pg_catalog.btrim(o.linked_record_label), '') IS NOT NULL
                   OR NULLIF(pg_catalog.btrim(d.name), '') IS NOT NULL)
              AND (o.linked_record_type IS NOT NULL OR d.id NOT IN (SELECT id FROM workers))
            LIMIT 1
         ) AS person ON true),
      '[]'::jsonb
    )
  );
$function$;

COMMIT;
