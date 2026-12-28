-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the readers is no longer
-- serving. The release before it does not call them.
--
-- The two task readers get back their texts of 20270357313000
-- (missionary_own_tasks) and 20270357366405 (missionary_task_page): a task then
-- names only assigned partners who show their name. When 20270357366405 is taken
-- back as well, run this file first: its rollback works on the text it wrote.
--
-- missionary_monthly_support gets back its text of 20270357295000. When that file
-- is taken back as well, run this file first.
--
-- The two functions of 20270357366576 get back the texts that file wrote: a
-- missionary then decides about assigned partners only. Every removal stays in
-- force, also one of a giver who is not an assigned partner. When 20270357366576
-- is taken back as well, run this file first.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.missionary_monthly_support(p_donor_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_answer jsonb;
BEGIN
  SELECT scope.out_tenant_id, scope.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS scope;

  WITH lines AS MATERIALIZED (
    SELECT * FROM private.worker_monthly_lines(v_tenant_id, v_worker_id)
  ), named AS MATERIALIZED (
    SELECT donor.id, private.donor_named_to_worker(donor, v_worker_id) AS is_named
      FROM (
        SELECT DISTINCT line.donor_id
          FROM lines AS line
         WHERE NOT line.unnamed_gift
           AND (line.standing <> 'current' OR p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
      ) AS giver
      JOIN public.donors AS donor
        ON donor.tenant_id = v_tenant_id
       AND donor.id = giver.donor_id
  ), givers AS (
    SELECT line.standing,
           count(DISTINCT (line.unnamed_gift, line.giver_id)) AS giver_count,
           pg_catalog.bool_and(NOT line.unnamed_gift AND named.is_named IS TRUE) AS all_named
      FROM lines AS line
      LEFT JOIN named ON named.id = line.donor_id
     GROUP BY line.standing
  ), totals AS (
    SELECT line.standing,
           line.currency,
           pg_catalog.div(pg_catalog.sum(line.annual_cents) + 6, 12) AS cents
      FROM lines AS line
     GROUP BY line.standing, line.currency
  ), amounts AS (
    SELECT total.standing,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('currency', total.currency, 'cents', total.cents)
             ORDER BY total.currency COLLATE "C"
           ) AS monthly
      FROM totals AS total
     GROUP BY total.standing
  )
  SELECT pg_catalog.jsonb_object_agg(kind.standing, pg_catalog.jsonb_build_object(
           'giver_count', COALESCE(giver.giver_count, 0),
           'monthly', CASE
             WHEN giver.standing IS NULL THEN '[]'::jsonb
             WHEN kind.standing = 'current' OR giver.all_named THEN amount.monthly
           END
         )) || pg_catalog.jsonb_build_object('named_donor_ids', (
           SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT line.donor_id), '[]'::jsonb)
             FROM lines AS line
             JOIN named ON named.id = line.donor_id AND named.is_named
            WHERE line.standing = 'current'
              AND NOT line.unnamed_gift
              AND (p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
         ))
    INTO v_answer
    FROM pg_catalog.unnest(ARRAY['current', 'paused', 'uncollected']) AS kind (standing)
    LEFT JOIN givers AS giver ON giver.standing = kind.standing
    LEFT JOIN amounts AS amount ON amount.standing = kind.standing;

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION public.missionary_own_tasks()
 RETURNS TABLE(id uuid, tenant_id uuid, donor_id uuid, title text, description text, task_type text, status text, priority text, sort_key double precision, due_date timestamp with time zone, completed_at timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone, donor_name text, donor_email text, donor_avatar_url text, donor_giving_preferences jsonb, donor_is_restricted_party boolean, donor_named_to_worker boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT task.id,
         task.tenant_id,
         CASE WHEN flags.own_donor THEN donor.id END,
         task.title::TEXT,
         task.description,
         task.task_type::TEXT,
         task.status::TEXT,
         task.priority::TEXT,
         task.sort_key,
         task.due_date,
         task.completed_at,
         task.created_at,
         task.updated_at,
         CASE WHEN flags.named THEN donor.name END,
         CASE WHEN flags.named THEN donor.email END,
         CASE WHEN flags.named THEN donor.avatar_url END,
         NULL::JSONB,
         NULL::BOOLEAN,
         flags.named
    FROM public.missionary_tasks AS task
    LEFT JOIN public.donors AS donor
      ON donor.id = task.donor_id
     AND donor.tenant_id = task.tenant_id
    CROSS JOIN LATERAL (
      SELECT (donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id) AS own_donor,
             private.donor_named_to_worker(donor, task.ministry_assignment_id) AS named
    ) AS flags
   WHERE task.tenant_id = v_scope.tenant_id
     AND task.ministry_assignment_id = v_scope.worker_id
     AND task.deleted_at IS NULL
   ORDER BY task.sort_key ASC, task.due_date ASC NULLS LAST, task.created_at DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.missionary_task_page(p_view text DEFAULT 'open'::text, p_day_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_day_end timestamp with time zone DEFAULT NULL::timestamp with time zone, p_status text DEFAULT NULL::text, p_type text DEFAULT NULL::text, p_priority text DEFAULT NULL::text, p_donor_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_after jsonb DEFAULT NULL::jsonb, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_board boolean;
  v_take integer;
  v_plain text;
  v_pattern text;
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
  IF pg_catalog.char_length(p_search) > 500 THEN
    RAISE EXCEPTION 'task_search_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT s.plain, s.pattern
    INTO v_plain, v_pattern
    FROM authz.search_term(NULLIF(p_search, '')) AS s;
  v_label_found := COALESCE(authz.search_matches('Anonymous partner', v_plain, v_pattern), FALSE);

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
     WHERE v_plain IS NOT NULL
       AND d.tenant_id = v_tenant_id
       AND d.ministry_assignment_id = v_worker_id
       AND CASE
             WHEN private.donor_named_to_worker(d, v_worker_id)
               THEN authz.search_matches(COALESCE(NULLIF(d.name, ''), 'Donor'), v_plain, v_pattern)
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
       AND t.deleted_at IS NULL
       AND private.task_in_view(p_view, private.task_status_of(t.status), t.due_date, p_day_start, p_day_end)
       AND (p_status IS NULL OR private.task_status_of(t.status) = p_status)
       AND (p_type IS NULL OR private.task_type_of(t.task_type) = p_type)
       AND (p_priority IS NULL OR private.task_priority_of(t.priority) = p_priority)
       AND (p_donor_id IS NULL OR t.donor_id = (SELECT o.id FROM own_donor AS o))
       AND (v_plain IS NULL
            OR authz.search_matches(t.title, v_plain, v_pattern)
            OR authz.search_matches(t.description, v_plain, v_pattern)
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
                      'row_version', t.row_version,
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
$function$;

CREATE OR REPLACE FUNCTION public.missionary_removed_update_readers(p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Ask about at most 250 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT donor.id
    FROM public.follows AS follow
    JOIN public.donors AS donor
      ON donor.tenant_id = follow.tenant_id
     AND donor.id = follow.donor_id
   WHERE follow.tenant_id = v_tenant_id
     AND follow.ministry_assignment_id = v_worker_id
     AND follow.status = 'removed'
     AND follow.donor_id = ANY (p_donor_ids)
     AND private.donor_named_to_worker(donor, v_worker_id)
     AND private.worker_may_know_removal(v_tenant_id, v_worker_id, donor.id);
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_partner_update_access(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the partner is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  -- What is decided below about a removal still holds when it is written.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'update_reader:' || v_ctx.tenant_id::text || ':' || v_worker::text || ':' || p_donor_id::text, 0));

  IF NOT EXISTS (
    SELECT 1
      FROM public.donors AS donor
     WHERE donor.id = p_donor_id
       AND donor.tenant_id = v_ctx.tenant_id
       AND donor.ministry_assignment_id = v_worker
       AND private.donor_is_anonymous_to_recipient_by_id(v_ctx.tenant_id, donor.id) IS FALSE
       AND private.donor_is_restricted_by_id(v_ctx.tenant_id, donor.id) IS FALSE
  ) THEN
    RETURN NULL;
  END IF;

  -- To a missionary who may not know of a removal, the person is not removed, so
  -- letting them in is a repeat.
  IF p_removed OR private.worker_may_know_removal(v_ctx.tenant_id, v_worker, p_donor_id) THEN
    PERFORM tenant_guard.write_update_reader(v_ctx, v_worker, p_donor_id, p_removed, FALSE);
  END IF;

  RETURN TRUE;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.missionary_supporter_requests();
DROP FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer);
RESET ROLE;
DROP FUNCTION public.missionary_supporter_monthly(uuid[]);
DROP FUNCTION private.worker_monthly_support_lines(uuid, uuid);
DROP FUNCTION public.missionary_supporter_summary(timestamptz, date);
DROP FUNCTION public.missionary_supporter_gifts(uuid);
DROP FUNCTION public.missionary_supporter_recent_gifts();
DROP FUNCTION public.missionary_supporter_names(uuid[]);
DROP FUNCTION public.missionary_supporters(integer, integer);
DROP FUNCTION private.worker_seen_donors(uuid, uuid, uuid[]);
DROP FUNCTION private.worker_named_givers(uuid, uuid, uuid[]);

NOTIFY pgrst, 'reload schema';

COMMIT;
