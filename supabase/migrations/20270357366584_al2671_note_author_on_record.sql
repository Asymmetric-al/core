-- AL-2671 (foundation review FR-206): a note on a person's CRM record says who
-- wrote it.
--
-- public.staff_donor_activities returns a note as JSON with its title and body.
-- This adds the key 'author', with the rule of the notes list
-- (public.crm_notes_page, 20270357366546): an author is named by
-- authz.crm_note_author_names(), or as 'Name not set'; a note without an author
-- keeps its stored author_name, or 'Mission Control'. So an author whose name
-- the list withholds is withheld here as well.
--
-- The helper is read only for a request that asks for notes, and only when the
-- person has a note with an author; PostgreSQL then reads it once for all notes.
-- Nothing else changes: the same rows, order, limit, conditions, signature,
-- owner, grants, SECURITY DEFINER and search path. No stored row changes.
--
-- Either order with the application works. The release that reads only the title
-- and the body ignores the new key, and the release that shows the author shows
-- none while the key is absent.
--
-- Locks: a catalog lock on the one function.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check below is
-- true only once this file has committed. Then follow docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'authz.crm_note_author_names()') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('public.staff_donor_activities(uuid,integer)');
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-note-author-on-record.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop when the function is no longer the text this file was written from.
DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('public.staff_donor_activities(uuid,integer)')) IS DISTINCT FROM 'd9891adbe484cd908962e7523c6ef531' THEN
    RAISE EXCEPTION 'Unexpected definition of public.staff_donor_activities(uuid,integer)';
  END IF;
END
$check$;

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
             NULL::text, pg_catalog.jsonb_build_object(
               'title', n.title,
               'body', n.body,
               'author', CASE
                 WHEN n.author_profile_id IS NULL THEN COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control')
                 ELSE COALESCE((SELECT a.name FROM authz.crm_note_author_names() AS a WHERE a.profile_id = n.author_profile_id), 'Name not set')
               END
             )::text,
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

COMMIT;
