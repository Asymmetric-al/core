-- Rollback of 20270357366456_al2671_person_record_notes.sql. The person record's
-- timeline reader and the notes list return, byte for byte, to the text in
-- force before it, with their owners and grants, and the author-name reader
-- and the index are dropped. No stored row changes.
--
-- Either order with the application works: the release that shows notes on the
-- person's record then shows the record without them, and the notes list shows
-- the stored label and the stored author name again.
--
-- Run it before the rollback of an earlier migration that defines either
-- function: this file stops unless both texts are the ones its migration
-- wrote, and the rollback of the accent-free search stops while this
-- migration's notes list is in force.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.staff_donor_activities(uuid,integer)', '5a910a244b44cfd5e51cf10945b01f09'),
      ('public.crm_notes_page(uuid,text,text,boolean,integer,integer)', '10981d61458e05426980dac22e7e9562')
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

CREATE OR REPLACE FUNCTION public.crm_notes_page(p_tenant_id uuid, p_search text, p_sort text, p_descending boolean, p_offset integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
  filtered AS (
    SELECT n.*
      FROM public.crm_notes AS n, term AS t
     WHERE n.tenant_id = p_tenant_id
       AND (n.visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
       AND (
         t.plain IS NULL
         OR authz.search_matches(n.title, t.plain, t.pattern)
         OR authz.search_matches(n.body, t.plain, t.pattern)
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.btrim(pg_catalog.regexp_replace(n.body, '[[:space:]]+', ' ', 'g')) AS words OFFSET 0) AS shown)
         OR authz.search_matches(COALESCE(NULLIF(pg_catalog.btrim(n.author_name), ''), 'Mission Control'), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_id, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_label, ''), t.plain, t.pattern)
         OR authz.search_matches(COALESCE(n.linked_record_type, ''), t.plain, t.pattern)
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
                  'linked_record_id', o.linked_record_id,
                  'linked_record_type', o.linked_record_type,
                  'linked_record_label', o.linked_record_label,
                  'author_name', o.author_name,
                  'created_at', o.created_at,
                  'updated_at', o.updated_at
                )
                ORDER BY o.position)
         FROM ordered AS o
        WHERE o.position > GREATEST(COALESCE(p_offset, 0), 0)::BIGINT
          AND o.position <= GREATEST(COALESCE(p_offset, 0), 0)::BIGINT + LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)),
      '[]'::jsonb
    )
  );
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
  SELECT a.id, a.type, a.title, a.description, a.amount, a.date, a.created_at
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
   ORDER BY a.date DESC, a.id
   LIMIT p_limit;
END;
$function$;

DROP INDEX public.crm_notes_tenant_linked_record_idx;

DROP FUNCTION authz.crm_note_author_names();

COMMIT;
