-- AL-2671 (foundation review FR-206): a note on a person's CRM record says who
-- wrote it.
--
-- 1. private.crm_note_author_names(uuid, uuid[]): new. The one rule that names
--    a note's author, word for word from 20270357366546, for the profiles it is
--    given: one row for each distinct ID that is not null. It decides nothing
--    about who may read; its callers do. Only its owner, postgres, may execute
--    it. It is SECURITY INVOKER, like the other name readers in private that
--    only postgres may run (private.worker_public_name_for,
--    private.approved_worker_profile): both callers already run as postgres,
--    so it needs no rights of its own.
-- 2. authz.crm_note_author_names(): takes the names from 1. The same authors
--    for the same callers: active staff, and only a profile that wrote a note
--    the caller may read.
-- 3. public.staff_donor_activities: a note's JSON gains the key 'author', named
--    as the notes list (public.crm_notes_page) names it: through 1, or as 'Name
--    not set'; a note without an author keeps its stored author_name, or
--    'Mission Control'. It picks its rows first and then names the authors of
--    those rows once, so opening a person reads that person's notes and not
--    every note of the organization. The picked notes have already passed the
--    condition for restricted notes.
--
-- Nothing else changes: the same rows, order, limit, conditions, signatures,
-- owners, grants, SECURITY DEFINER and search paths. No stored row changes.
--
-- Either order with the application works. The release that reads only the title
-- and the body ignores the new key, and the release that shows the author shows
-- none while the key is absent.
--
-- Locks: catalog locks on the functions.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check below is
-- true only once this file has committed. Then follow docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.crm_note_author_names(uuid,uuid[])') IS NOT NULL AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-note-author-on-record.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop when a function is no longer the text this file was written from.
DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.staff_donor_activities(uuid,integer)', 'd9891adbe484cd908962e7523c6ef531'),
      ('authz.crm_note_author_names()', '337fb392b84ce7d0f710570a2c5511eb')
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

CREATE FUNCTION private.crm_note_author_names(p_tenant_id uuid, p_profile_ids uuid[])
RETURNS TABLE (profile_id uuid, name text)
LANGUAGE sql
STABLE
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
    FROM (
      SELECT DISTINCT given.id AS profile_id
        FROM pg_catalog.unnest(p_profile_ids) AS given (id)
       WHERE given.id IS NOT NULL
    ) AS w
    LEFT JOIN public.profiles AS p ON p.id = w.profile_id
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*) > 0 AS is_restricted,
             pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')) AS alias
        FROM public.account_links AS a
        JOIN public.parties AS t ON t.tenant_id = a.tenant_id AND t.id = a.party_id
       WHERE a.tenant_id = p_tenant_id
         AND a.user_id = COALESCE(p.user_id, w.profile_id)
         AND (t.security_level IN ('standard', 'sensitive')) IS NOT TRUE
    ) AS r;
$function$;

ALTER FUNCTION private.crm_note_author_names(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_note_author_names(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.crm_note_author_names(uuid, uuid[]) IS
  'AL-2671: the name to show for each given profile as the author of a CRM note of the organization. An author whose own record there is not standard or sensitive is named by the public alias or as Name withheld. Its callers decide who may read the answer.';

CREATE OR REPLACE FUNCTION authz.crm_note_author_names()
RETURNS TABLE (profile_id uuid, name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT a.profile_id, a.name
    FROM private.crm_note_author_names(
      (SELECT authz.current_tenant_id()),
      ARRAY(
        SELECT DISTINCT n.author_profile_id
          FROM public.crm_notes AS n
         WHERE (SELECT authz.staff_read())
           AND n.tenant_id = (SELECT authz.current_tenant_id())
           AND n.author_profile_id IS NOT NULL
           AND (n.visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
      )
    ) AS a;
$function$;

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
  WITH shown AS MATERIALIZED (
    SELECT e.*
      FROM (
        SELECT a.id, a.type, a.title, a.description, a.amount,
               CASE WHEN v_include_notes THEN COALESCE(a.date, a.created_at, 'epoch'::timestamptz)
                    ELSE a.date END AS date,
               a.created_at,
               NULL::jsonb AS note, NULL::uuid AS author_profile_id, NULL::text AS author_name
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
               NULL::text, NULL::text, NULL::bigint, n.created_at, n.created_at,
               pg_catalog.jsonb_build_object('title', n.title, 'body', n.body), n.author_profile_id, n.author_name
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
     LIMIT p_limit
  ),
  authors AS MATERIALIZED (
    SELECT a.profile_id, a.name
      FROM private.crm_note_author_names(
        v_tenant_id,
        ARRAY(SELECT DISTINCT s.author_profile_id FROM shown AS s WHERE s.author_profile_id IS NOT NULL)
      ) AS a
  )
  SELECT s.id, s.type, s.title,
         CASE
           WHEN s.note IS NULL THEN s.description
           ELSE (s.note || pg_catalog.jsonb_build_object(
             'author', CASE
               WHEN s.author_profile_id IS NULL THEN COALESCE(NULLIF(pg_catalog.btrim(s.author_name), ''), 'Mission Control')
               ELSE COALESCE(a.name, 'Name not set')
             END
           ))::text
         END,
         s.amount, s.date, s.created_at
    FROM shown AS s
    LEFT JOIN authors AS a ON a.profile_id = s.author_profile_id
   ORDER BY s.date DESC, s.id, s.title NULLS FIRST;
END;
$function$;

COMMIT;
