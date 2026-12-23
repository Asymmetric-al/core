-- AL-2671. A missionary's task list is read one page at a time.
--
-- The Tasks page, the partner's task tab, Home and the sidebar each loaded
-- every task the worker has. Three readers replace that:
--   missionary_task_page      at most 100 tasks of one view, and the place to
--                             go on from; the board view holds the first 25 of
--                             each column with the column's count.
--   missionary_task_counts    tasks by status, overdue, due today, and the
--                             oldest overdue title.
--   missionary_task_sort_key  where a new or moved task goes, worked out from
--                             the whole column.
--
-- The tenant and the worker come only from
-- private.require_caller_missionary_worker(). A donor's id is returned only for
-- the worker's own donor, and a name, email or picture only when
-- private.donor_named_to_worker allows it. Search never compares a hidden
-- donor's stored name: such a donor matches by the label the page shows.
--
-- Every text is cut to a fixed length, so 100 tasks stay under 2 MB whatever
-- the stored texts hold. description_cut says the stored description is longer.
--
-- private.task_status_of, task_type_of and task_priority_of answer what
-- mapMissionaryTask answers, white space and letter case included. They have
-- no SET clause so that Postgres can inline them: 12,000 calls cost 36 ms with
-- one and 9 ms without. Their bodies are parsed here, so no search path is
-- used when they run.
--
-- The page is chosen from keys alone. Texts and donors are then read by id for
-- the chosen tasks only, in a sub-select and behind a LIMIT that no page can
-- reach, because the planner cannot tell how few rows row_number() keeps and
-- would check every donor of the worker.
--
-- Nothing is replaced, no row is rewritten and no table is locked. The running
-- release does not call any of these.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)') IS NOT NULL
--   AND to_regprocedure('public.missionary_task_counts(timestamptz,timestamptz,uuid)') IS NOT NULL
--   AND to_regprocedure('public.missionary_task_sort_key(text,uuid,uuid,uuid)') IS NOT NULL
--   AND (SELECT count(*) = 7
--               AND bool_and(pg_get_userbyid(p.proowner) = 'postgres')
--               AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') = (n.nspname = 'public'))
--               AND bool_and(NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--          FROM pg_proc AS p
--          JOIN pg_namespace AS n ON n.oid = p.pronamespace
--         WHERE (n.nspname = 'public' AND p.proname IN ('missionary_task_page', 'missionary_task_counts', 'missionary_task_sort_key'))
--            OR (n.nspname = 'private' AND p.proname IN ('task_status_of', 'task_type_of', 'task_priority_of', 'task_in_view')));
-- Check ends
-- Expected: true.
--
-- Recovery. The migration is one transaction: either the check above answers
-- true or nothing was created. If it answers false, run this file again.
-- Down: run rollback_20270339010000_al2671_missionary_task_pages.sql as the
-- migrating postgres role, after the release that calls these functions is no
-- longer serving. It drops the seven functions and touches no row.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE FUNCTION private.task_status_of(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
RETURN CASE
    pg_catalog.translate(
      pg_catalog.btrim(p_value, E' \t\n\r\f\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'),
      E'ABCDEFGHIJKLMNOPQRSTUVWXYZ\u212A',
      'abcdefghijklmnopqrstuvwxyzk'
    )
    WHEN 'not_started' THEN 'not_started'
    WHEN 'in_progress' THEN 'in_progress'
    WHEN 'waiting' THEN 'waiting'
    WHEN 'completed' THEN 'completed'
    WHEN 'deferred' THEN 'deferred'
    WHEN 'pending' THEN 'not_started'
    WHEN 'cancelled' THEN 'deferred'
    WHEN 'canceled' THEN 'deferred'
    ELSE 'not_started'
  END;

CREATE FUNCTION private.task_type_of(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
RETURN CASE
    pg_catalog.translate(
      pg_catalog.btrim(p_value, E' \t\n\r\f\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'),
      E'ABCDEFGHIJKLMNOPQRSTUVWXYZ\u212A',
      'abcdefghijklmnopqrstuvwxyzk'
    )
    WHEN 'call' THEN 'call'
    WHEN 'email' THEN 'email'
    WHEN 'to_do' THEN 'to_do'
    WHEN 'follow_up' THEN 'follow_up'
    WHEN 'thank_you' THEN 'thank_you'
    WHEN 'meeting' THEN 'meeting'
    ELSE 'to_do'
  END;

CREATE FUNCTION private.task_priority_of(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
RETURN CASE
    pg_catalog.translate(
      pg_catalog.btrim(p_value, E' \t\n\r\f\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'),
      E'ABCDEFGHIJKLMNOPQRSTUVWXYZ\u212A',
      'abcdefghijklmnopqrstuvwxyzk'
    )
    WHEN 'none' THEN 'none'
    WHEN 'low' THEN 'low'
    WHEN 'medium' THEN 'medium'
    WHEN 'high' THEN 'high'
    WHEN 'urgent' THEN 'high'
    ELSE 'none'
  END;

CREATE FUNCTION private.task_in_view(
  p_view text,
  p_status text,
  p_due timestamptz,
  p_day_start timestamptz,
  p_day_end timestamptz
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
RETURN CASE p_view
    WHEN 'open' THEN p_status NOT IN ('completed', 'deferred')
    WHEN 'overdue' THEN p_status NOT IN ('completed', 'deferred')
      AND COALESCE(p_due < p_day_start, FALSE)
    WHEN 'today' THEN p_status NOT IN ('completed', 'deferred')
      AND COALESCE(p_due >= p_day_start AND p_due < p_day_end, FALSE)
    WHEN 'completed' THEN p_status = 'completed'
    WHEN 'deferred' THEN p_status = 'deferred'
    ELSE p_view IN ('all', 'board')
  END;

CREATE FUNCTION public.missionary_task_page(
  p_view text DEFAULT 'open',
  p_day_start timestamptz DEFAULT NULL,
  p_day_end timestamptz DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_type text DEFAULT NULL,
  p_priority text DEFAULT NULL,
  p_donor_id uuid DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_after jsonb DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_board boolean;
  v_take integer;
  v_search text;
  v_label_found boolean;
  v_done boolean;
  v_sort double precision;
  v_created timestamptz;
  v_id uuid;
  v_lanes jsonb;
  v_deferred bigint;
  v_empty constant jsonb := '{"tasks": [], "next": null, "total": 0}'::jsonb;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_view IS NULL
     OR p_view NOT IN ('open', 'overdue', 'today', 'completed', 'deferred', 'all', 'board') THEN
    RAISE EXCEPTION 'task_view_invalid' USING ERRCODE = '22023';
  END IF;

  IF p_view IN ('overdue', 'today')
     AND (p_day_start IS NULL OR p_day_end IS NULL OR p_day_end <= p_day_start) THEN
    RAISE EXCEPTION 'task_day_invalid' USING ERRCODE = '22023';
  END IF;

  v_board := p_view = 'board';

  IF p_after IS NOT NULL THEN
    BEGIN
      v_done := (p_after ->> 'done')::boolean;
      v_sort := (p_after ->> 'sort')::double precision;
      v_created := (p_after ->> 'created')::timestamptz;
      v_id := (p_after ->> 'id')::uuid;
    EXCEPTION WHEN data_exception THEN
      v_id := NULL;
    END;

    IF v_board OR v_done IS NULL OR v_sort IS NULL OR v_created IS NULL OR v_id IS NULL THEN
      RAISE EXCEPTION 'task_cursor_invalid' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_take := LEAST(GREATEST(COALESCE(p_limit, 50), 1), CASE WHEN v_board THEN 25 ELSE 100 END);
  v_search := NULLIF(pg_catalog.lower(p_search), '');
  v_label_found := COALESCE(pg_catalog.strpos(pg_catalog.lower('Anonymous partner'), v_search) > 0, FALSE);

  WITH own_donor AS MATERIALIZED (
    SELECT d.id
      FROM public.donors AS d
     WHERE d.tenant_id = v_tenant_id
       AND d.ministry_assignment_id = v_worker_id
       AND d.id = p_donor_id
  ),
  donor_found AS MATERIALIZED (
    SELECT d.id
      FROM public.donors AS d
     WHERE v_search IS NOT NULL
       AND d.tenant_id = v_tenant_id
       AND d.ministry_assignment_id = v_worker_id
       AND (v_label_found
            OR pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0)
       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN pg_catalog.strpos(pg_catalog.lower(COALESCE(NULLIF(d.name, ''), 'Donor')), v_search) > 0
             ELSE v_label_found
           END
  ),
  matching AS (
    SELECT t.id,
           private.task_status_of(t.status) AS status,
           private.task_status_of(t.status) = 'completed' AS done,
           COALESCE(t.sort_key, 0) AS sort,
           COALESCE(t.created_at, '-infinity'::timestamptz) AS created
      FROM public.missionary_tasks AS t
     WHERE t.tenant_id = v_tenant_id
       AND t.ministry_assignment_id = v_worker_id
       AND private.task_in_view(p_view, private.task_status_of(t.status), t.due_date, p_day_start, p_day_end)
       AND (p_status IS NULL OR private.task_status_of(t.status) = p_status)
       AND (p_type IS NULL OR private.task_type_of(t.task_type) = p_type)
       AND (p_priority IS NULL OR private.task_priority_of(t.priority) = p_priority)
       AND (p_donor_id IS NULL OR t.donor_id = (SELECT o.id FROM own_donor AS o))
       AND (v_search IS NULL
            OR pg_catalog.strpos(pg_catalog.lower(t.title), v_search) > 0
            OR pg_catalog.strpos(pg_catalog.lower(t.description), v_search) > 0
            OR t.donor_id IN (SELECT f.id FROM donor_found AS f))
  ),
  placed AS (
    SELECT m.id,
           m.done,
           m.sort,
           m.created,
           CASE WHEN v_board THEN m.status ELSE 'list' END AS lane,
           pg_catalog.row_number() OVER (
             PARTITION BY CASE WHEN v_board THEN m.status ELSE 'list' END
             ORDER BY m.done, m.sort, m.created DESC, m.id
           ) AS place,
           pg_catalog.count(*) OVER (
             PARTITION BY CASE WHEN v_board THEN m.status ELSE 'list' END
           ) AS total
      FROM matching AS m
     WHERE p_after IS NULL
        OR (m.done, m.sort) > (v_done, v_sort)
        OR (m.done = v_done AND m.sort = v_sort
            AND (m.created < v_created OR (m.created = v_created AND m.id > v_id)))
  ),
  taken AS MATERIALIZED (
    SELECT p.*
      FROM placed AS p
     WHERE p.place <= v_take
     LIMIT 5 * v_take
  ),
  cards AS (
    SELECT k.*,
           (
             SELECT pg_catalog.jsonb_build_object(
                      'id', t.id,
                      'donor_id', d.id,
                      'title', pg_catalog.left(t.title, 240),
                      'description', pg_catalog.left(t.description, 2000),
                      'description_cut', COALESCE(pg_catalog.char_length(t.description) > 2000, FALSE),
                      'task_type', private.task_type_of(t.task_type),
                      'status', private.task_status_of(t.status),
                      'priority', private.task_priority_of(t.priority),
                      'sort_key', k.sort,
                      'due_date', t.due_date,
                      'completed_at', t.completed_at,
                      'created_at', t.created_at,
                      'updated_at', t.updated_at,
                      'donor_named', COALESCE(who.named, FALSE),
                      'donor_name', CASE WHEN who.named THEN pg_catalog.left(d.name, 240) END,
                      'donor_email', CASE WHEN who.named THEN pg_catalog.left(d.email, 320) END,
                      'donor_avatar_url', CASE
                        WHEN who.named
                             AND pg_catalog.octet_length(pg_catalog.to_json(d.avatar_url)::text) <= 2050
                          THEN d.avatar_url
                      END
                    )
               FROM public.missionary_tasks AS t
               LEFT JOIN public.donors AS d
                 ON d.tenant_id = v_tenant_id
                AND d.id = t.donor_id
                AND d.ministry_assignment_id = v_worker_id
               LEFT JOIN LATERAL (
                 SELECT private.donor_named_to_worker(d, v_worker_id) AS named OFFSET 0
               ) AS who
                 ON d.id IS NOT NULL
              WHERE t.id = k.id
           ) AS card
      FROM taken AS k
     WHERE k.lane <> 'deferred'
  ),
  lanes AS (
    SELECT k.lane,
           pg_catalog.jsonb_build_object(
             'tasks', pg_catalog.jsonb_agg(k.card ORDER BY k.place),
             'next', (pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('done', k.done, 'sort', k.sort, 'created', k.created, 'id', k.id)
             ) FILTER (WHERE k.place = v_take AND k.total > v_take)) -> 0,
             'total', pg_catalog.max(k.total)
           ) AS lane_page
      FROM cards AS k
     GROUP BY k.lane
  )
  SELECT COALESCE((SELECT pg_catalog.jsonb_object_agg(l.lane, l.lane_page) FROM lanes AS l), '{}'::jsonb),
         COALESCE((SELECT k.total FROM taken AS k WHERE k.lane = 'deferred' LIMIT 1), 0)
    INTO v_lanes, v_deferred;

  IF NOT v_board THEN
    RETURN pg_catalog.jsonb_build_object(
      'tasks', COALESCE(v_lanes #> '{list,tasks}', '[]'::jsonb),
      'next', v_lanes #> '{list,next}'
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'columns', pg_catalog.jsonb_build_object(
      'not_started', v_empty, 'in_progress', v_empty, 'waiting', v_empty, 'completed', v_empty
    ) || v_lanes,
    'deferred', v_deferred
  );
END;
$$;

CREATE FUNCTION public.missionary_task_counts(
  p_day_start timestamptz,
  p_day_end timestamptz,
  p_donor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_counts jsonb;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_day_start IS NULL OR p_day_end IS NULL OR p_day_end <= p_day_start THEN
    RAISE EXCEPTION 'task_day_invalid' USING ERRCODE = '22023';
  END IF;

  WITH mine AS MATERIALIZED (
    SELECT t.id,
           private.task_status_of(t.status) AS status,
           t.due_date,
           COALESCE(t.sort_key, 0) AS sort,
           COALESCE(t.created_at, '-infinity'::timestamptz) AS created
      FROM public.missionary_tasks AS t
     WHERE t.tenant_id = v_tenant_id
       AND t.ministry_assignment_id = v_worker_id
       AND (p_donor_id IS NULL
            OR t.donor_id = (
              SELECT d.id
                FROM public.donors AS d
               WHERE d.tenant_id = v_tenant_id
                 AND d.ministry_assignment_id = v_worker_id
                 AND d.id = p_donor_id
            ))
  )
  SELECT pg_catalog.jsonb_build_object(
           'by_status', pg_catalog.jsonb_build_object(
             'not_started', pg_catalog.count(*) FILTER (WHERE m.status = 'not_started'),
             'in_progress', pg_catalog.count(*) FILTER (WHERE m.status = 'in_progress'),
             'waiting', pg_catalog.count(*) FILTER (WHERE m.status = 'waiting'),
             'completed', pg_catalog.count(*) FILTER (WHERE m.status = 'completed'),
             'deferred', pg_catalog.count(*) FILTER (WHERE m.status = 'deferred')
           ),
           'overdue', pg_catalog.count(*) FILTER (
             WHERE private.task_in_view('overdue', m.status, m.due_date, p_day_start, p_day_end)
           ),
           'due_today', pg_catalog.count(*) FILTER (
             WHERE private.task_in_view('today', m.status, m.due_date, p_day_start, p_day_end)
           ),
           'oldest_overdue', (
             SELECT pg_catalog.jsonb_build_object(
                      'id', t.id,
                      'title', pg_catalog.left(t.title, 240),
                      'due_date', t.due_date
                    )
               FROM public.missionary_tasks AS t
              WHERE t.id = (
                SELECT o.id
                  FROM mine AS o
                 WHERE private.task_in_view('overdue', o.status, o.due_date, p_day_start, p_day_end)
                 ORDER BY o.due_date, o.sort, o.created DESC, o.id
                 LIMIT 1
              )
           )
         )
    INTO v_counts
    FROM mine AS m;

  RETURN v_counts;
END;
$$;

CREATE FUNCTION public.missionary_task_sort_key(
  p_status text,
  p_task_id uuid DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
)
RETURNS double precision
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_previous double precision;
  v_next double precision;
  v_found boolean;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_status IS NULL
     OR p_status NOT IN ('not_started', 'in_progress', 'waiting', 'completed', 'deferred') THEN
    RAISE EXCEPTION 'task_status_invalid' USING ERRCODE = '22023';
  END IF;

  IF p_before_id IS NULL AND p_after_id IS NULL THEN
    SELECT pg_catalog.max(COALESCE(t.sort_key, 0))
      INTO v_previous
      FROM public.missionary_tasks AS t
     WHERE t.tenant_id = v_tenant_id
       AND t.ministry_assignment_id = v_worker_id
       AND t.id IS DISTINCT FROM p_task_id
       AND (p_task_id IS NULL OR private.task_status_of(t.status) = p_status);

    RETURN COALESCE(
      v_previous + 100,
      pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.statement_timestamp()))
    );
  END IF;

  WITH lane AS (
    SELECT t.id,
           COALESCE(t.sort_key, 0) AS sort,
           pg_catalog.lag(COALESCE(t.sort_key, 0)) OVER shown AS previous,
           pg_catalog.lead(COALESCE(t.sort_key, 0)) OVER shown AS next
      FROM public.missionary_tasks AS t
     WHERE t.tenant_id = v_tenant_id
       AND t.ministry_assignment_id = v_worker_id
       AND t.id IS DISTINCT FROM p_task_id
       AND private.task_status_of(t.status) = p_status
    WINDOW shown AS (
      ORDER BY COALESCE(t.sort_key, 0), COALESCE(t.created_at, '-infinity'::timestamptz) DESC, t.id
    )
  )
  SELECT TRUE,
         CASE WHEN l.id = p_after_id THEN l.previous ELSE l.sort END,
         CASE WHEN l.id = p_after_id THEN l.sort ELSE l.next END
    INTO v_found, v_previous, v_next
    FROM lane AS l
   WHERE l.id IN (p_before_id, p_after_id)
   ORDER BY l.id = p_after_id DESC NULLS LAST
   LIMIT 1;

  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'task_place_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN COALESCE(v_previous / 2 + v_next / 2, v_previous + 100, v_next - 100);
END;
$$;

ALTER FUNCTION private.task_status_of(text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.task_status_of(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.task_type_of(text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.task_type_of(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.task_priority_of(text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.task_priority_of(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.task_in_view(text, text, timestamptz, timestamptz, timestamptz)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.task_in_view(text, text, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)
  TO authenticated;

ALTER FUNCTION public.missionary_task_counts(timestamptz, timestamptz, uuid)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_task_counts(timestamptz, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_task_counts(timestamptz, timestamptz, uuid)
  TO authenticated;

ALTER FUNCTION public.missionary_task_sort_key(text, uuid, uuid, uuid)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_task_sort_key(text, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_task_sort_key(text, uuid, uuid, uuid)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
