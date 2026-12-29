-- Rollback of 20270357366584_al2671_note_author_on_record.sql. The timeline reader of
-- a person's CRM record and the author-name reader return, byte for byte, to the
-- texts of 20270357366546, with their owners and grants, and the private name
-- rule is dropped. No stored row changes.
--
-- Either order with the application works: the release that shows a note's author
-- then shows the note without one.
--
-- Run it before the rollback of 20270357366546, which stops while these texts are
-- in force.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.staff_donor_activities(uuid,integer)', 'bceb01292098b83a8dc23f2762625a3b'),
      ('authz.crm_note_author_names()', 'b67002bb997d181b10ab669f3f98b80f'),
      ('private.crm_note_author_names(uuid,uuid[])', 'a18075b20afcae01e1c73e63baffb9fb')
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

CREATE OR REPLACE FUNCTION authz.crm_note_author_names()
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

DROP FUNCTION private.crm_note_author_names(uuid, uuid[]);

COMMIT;
