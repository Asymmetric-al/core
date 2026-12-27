-- AL-2562 (P30-E18). Phase 30: the read behind the Imports list of Data Tools.
--
-- tenant_guard.read_data_imports and its public wrapper. One statement answers
-- with one page of the list, the number of imports found and the values the
-- filters offer, so the three always agree.
--
-- What is listed is decided here, from a closed list of kinds: People import,
-- Gift file and Switch run. A Practice run, an import that lives on another
-- owner's screen and a kind nobody has decided about are in no row, no count and
-- no filter. "Needs attention" is a set of statuses, also decided here. An import
-- that waits for its first plan counts as being checked, as on its own page.
--
-- The caller gets no file name, no column header and no cell, and can't filter by
-- one. The name of who started an import is the name staff see for that login. No
-- name gives NULL: an ID is never given in its place. A person whose own record is
-- restricted or high risk is not named either: the row gives NULL, the filter
-- leaves the person out, and their ID is no filter. The ID of a person who started
-- none of the listed imports is no filter, whoever's ID it is.
--
-- The counts come from the import record. Together they are every row of an import
-- that has finished. Nothing fills in people yet, so those rows are not filled in.
--
-- A date means a day in the ministry's own time zone. A page past the end gives
-- the last page. Newest first; the import ID decides between two of one moment.
--
-- The reversal deadline is always NULL: no import stores one yet.
--
-- The function is VOLATILE like the other reads of the human lane; it takes no row
-- lock.
--
-- Locks of this file: none on a table. No table, policy or existing function changes.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)') IS NOT NULL;
-- Down: rollback_20270357365565_al2562_imports_list.sql, after the application is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_data_imports(
  p_tenant_id uuid,
  p_needs_attention boolean,
  p_kind text,
  p_status text,
  p_started_by uuid,
  p_from date,
  p_to date,
  p_page integer,
  p_page_size integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_zone text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF (p_needs_attention IS NOT NULL AND p_page >= 1 AND p_page_size BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this page of the list cannot be read'
      USING ERRCODE = '22023';
  END IF;

  v_zone := private.imports_ministry_time_zone(v_ctx.tenant_id);

  WITH listed AS MATERIALIZED (
    SELECT i.id, i.kind, i.name, i.created_by, i.created_at, i.row_count,
           CASE WHEN i.status = 'ready_to_review' AND i.plan_revision IS NULL THEN 'checking_file'
                ELSE i.status END AS status,
           CASE WHEN i.confirmed_at IS NOT NULL THEN
             pg_catalog.jsonb_build_object(
               'added', i.written_count,
               'not_added', i.not_written_count,
               'not_filled_in', coalesce(i.fill_in_count, 0),
               'no_change', coalesce(i.no_change_count, 0),
               'kept', coalesce(i.kept_count, 0),
               'left_out', coalesce(i.left_out_count, 0),
               'held', coalesce(i.held_count, 0))
           END AS outcomes
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = private.imports_environment()
       AND i.kind IN ('people_import', 'gift_file', 'switch_run')
  ), starters AS MATERIALIZED (
    SELECT s.created_by AS id, r.is_protected,
           CASE WHEN r.is_protected THEN NULL
                ELSE NULLIF(private.profile_display_name(s.created_by), s.created_by::text) END AS name
      FROM (SELECT DISTINCT l.created_by FROM listed AS l) AS s
     CROSS JOIN LATERAL (
       SELECT EXISTS (
                SELECT FROM public.account_links AS a
                  JOIN public.parties AS p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
                 WHERE a.tenant_id = v_ctx.tenant_id
                   AND a.user_id = s.created_by
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) AS is_protected
     ) AS r
  ), matched AS MATERIALIZED (
    SELECT l.*
      FROM listed AS l
     WHERE (NOT p_needs_attention OR l.status IN ('needs_attention'))
       AND (p_kind IS NULL OR l.kind = p_kind)
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_started_by IS NULL
            OR l.created_by = p_started_by
            OR NOT EXISTS (
                 SELECT FROM starters AS s WHERE s.id = p_started_by AND NOT s.is_protected))
       AND (p_from IS NULL OR (l.created_at AT TIME ZONE v_zone)::date >= p_from)
       AND (p_to IS NULL OR (l.created_at AT TIME ZONE v_zone)::date <= p_to)
  ), counted AS (
    SELECT pg_catalog.count(*)::integer AS total FROM matched
  ), asked AS (
    SELECT c.total,
           LEAST(p_page, GREATEST(1, pg_catalog.ceil(c.total::numeric / p_page_size)::integer)) AS page
      FROM counted AS c
  ), shown AS (
    SELECT m.*
      FROM matched AS m
     ORDER BY m.created_at DESC, m.id DESC
    OFFSET (SELECT (a.page - 1)::bigint * p_page_size FROM asked AS a)
     LIMIT p_page_size
  )
  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', v_ctx.tenant_id,
           'time_zone', v_zone,
           'any', EXISTS (SELECT FROM listed),
           'total', a.total,
           'page', a.page,
           'kinds', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.kind), '[]'::jsonb) FROM listed AS l),
           'statuses', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.status), '[]'::jsonb) FROM listed AS l),
           'people', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object('id', s.id, 'name', s.name)
                      ORDER BY pg_catalog.lower(s.name) NULLS LAST, s.id), '[]'::jsonb)
               FROM starters AS s
              WHERE NOT s.is_protected),
           'imports', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', p.id,
                        'kind', p.kind,
                        'name', p.name,
                        'status', p.status,
                        'started_by_name', s.name,
                        'created_at', p.created_at,
                        'row_count', p.row_count,
                        'outcomes', p.outcomes,
                        'reversal_deadline', NULL)
                      ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
               FROM shown AS p
               JOIN starters AS s ON s.id = p.created_by))
    INTO STRICT v_answer
    FROM asked AS a;

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_data_imports(
  p_tenant_id uuid,
  p_needs_attention boolean,
  p_kind text,
  p_status text,
  p_started_by uuid,
  p_from date,
  p_to date,
  p_page integer,
  p_page_size integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_imports(
    p_tenant_id, p_needs_attention, p_kind, p_status, p_started_by, p_from, p_to, p_page, p_page_size);
$$;

ALTER FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
