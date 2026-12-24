-- Down for 20270357195000_al2070_missionary_task_commands.sql. Run it after the
-- release that calls missionary_task_command is rolled back.
--
-- A task a person deleted is hidden by deleted_at, and the earlier release
-- knows no hidden task: it removes the row. So this file removes the hidden
-- rows; without that, every deleted task would come back. The receipts in
-- crm_command_logs stay: they hold IDs, versions and digests.
--
-- After this file the policy that kept those receipts from staff is gone. Staff
-- who may read the command log can then see who created, completed, deferred or
-- deleted which task ID, and when. They see no title and no name.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.missionary_task_command(uuid, uuid, text, uuid, integer, jsonb, jsonb, uuid);
DROP FUNCTION public.missionary_task_receipt(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.missionary_task_command(uuid, uuid, text, uuid, integer, jsonb, jsonb, uuid);
DROP FUNCTION tenant_guard.missionary_task_receipt(uuid, uuid);
RESET ROLE;
DROP FUNCTION private.missionary_task_now(uuid, uuid, uuid);
DROP POLICY "missionary task receipts no signed-in read" ON public.crm_command_logs;

DELETE FROM public.missionary_tasks WHERE deleted_at IS NOT NULL;

DROP TRIGGER count_missionary_task_change ON public.missionary_tasks;
DROP FUNCTION private.count_missionary_task_change();
DELETE FROM public.field_policies
 WHERE record_type = 'missionary_tasks'
   AND field_key IN ('row_version', 'meaning_revision', 'deleted_at');
ALTER TABLE public.missionary_tasks
  DROP COLUMN row_version,
  DROP COLUMN meaning_revision,
  DROP COLUMN deleted_at;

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
$function$;

CREATE OR REPLACE FUNCTION public.missionary_task_counts(p_day_start timestamp with time zone, p_day_end timestamp with time zone, p_donor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.missionary_task_sort_key(p_status text, p_task_id uuid DEFAULT NULL::uuid, p_before_id uuid DEFAULT NULL::uuid, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS double precision
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.missionary_owned_tasks(p_profile_id uuid, p_tenant_id uuid, p_assignment_id uuid)
 RETURNS SETOF missionary_tasks
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT task.id, task.missionary_id,
    CASE WHEN donor.missionary_id = p_profile_id THEN donor.id END AS donor_id,
    task.title, task.description, task.task_type, task.status, task.priority,
    task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
    task.tenant_id, task.ministry_assignment_id
  FROM public.missionary_tasks AS task
  LEFT JOIN public.donors AS donor
    ON donor.id = task.donor_id
   AND donor.tenant_id = task.tenant_id
  WHERE task.missionary_id = p_profile_id
    AND task.tenant_id = p_tenant_id
    AND authz.selected_missionary(p_profile_id, p_tenant_id, p_assignment_id);
$function$;

CREATE OR REPLACE FUNCTION public.missionary_workspace_tasks(p_tenant_id uuid, p_assignment_id uuid)
 RETURNS SETOF missionary_tasks
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  SELECT task.id, task.missionary_id,
    CASE WHEN donor.ministry_assignment_id = task.ministry_assignment_id THEN donor.id END AS donor_id,
    task.title, task.description, task.task_type, task.status, task.priority,
    task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
    task.tenant_id, task.ministry_assignment_id
    FROM public.missionary_tasks AS task
    LEFT JOIN public.donors AS donor
      ON donor.id = task.donor_id
     AND donor.tenant_id = task.tenant_id
   WHERE task.tenant_id = p_tenant_id
     AND task.ministry_assignment_id = v_worker;
END;
$function$;

CREATE OR REPLACE FUNCTION public.missionary_task_write(p_profile_id uuid, p_tenant_id uuid, p_assignment_id uuid, p_operation text, p_id uuid, p_patch jsonb)
 RETURNS SETOF missionary_tasks
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF p_operation = 'create' THEN
    RETURN QUERY
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT
      p_tenant_id, p_profile_id, patch.donor_id, patch.title, patch.description, patch.task_type,
      COALESCE(patch.status, 'pending'), COALESCE(patch.priority, 'medium'),
      COALESCE(patch.sort_key, 0), patch.due_date, patch.completed_at
    FROM jsonb_populate_record(NULL::public.missionary_tasks, p_patch - 'ministry_assignment_id') AS patch
    LEFT JOIN public.donors AS donor
      ON donor.id = patch.donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.missionary_id = p_profile_id
    WHERE authz.selected_missionary(p_profile_id, p_tenant_id, p_assignment_id)
      AND (donor.id IS NOT NULL OR patch.donor_id IS NULL)
    RETURNING task.*;

  ELSIF p_operation = 'update' THEN
    RETURN QUERY
    WITH hidden_donors AS NOT MATERIALIZED (
      SELECT donor.id
      FROM public.donors AS donor
      WHERE donor.tenant_id = p_tenant_id
        AND donor.missionary_id IS DISTINCT FROM p_profile_id
    )
    UPDATE public.missionary_tasks AS task
    SET (
      donor_id, title, description, task_type, status,
      priority, sort_key, due_date, completed_at
    ) = (
      SELECT
        COALESCE(patch.donor_id, (SELECT id FROM hidden_donors WHERE id = task.donor_id)),
        patch.title, patch.description, patch.task_type, patch.status,
        patch.priority, patch.sort_key, patch.due_date, patch.completed_at
      FROM jsonb_populate_record(task, p_patch - 'ministry_assignment_id') AS patch
    ),
    updated_at = now()
    WHERE task.id = p_id
      AND task.missionary_id = p_profile_id
      AND task.tenant_id = p_tenant_id
      AND authz.selected_missionary(p_profile_id, p_tenant_id, p_assignment_id)
      AND (
        NOT (p_patch ? 'donor_id')
        OR (p_patch->>'donor_id') IS NULL
        OR EXISTS (
          SELECT 1
          FROM public.donors AS donor
          WHERE donor.id = (p_patch->>'donor_id')::uuid
            AND donor.tenant_id = p_tenant_id
            AND donor.missionary_id = p_profile_id
        )
      )
    RETURNING task.id, task.missionary_id,
      (
        SELECT donor.id
        FROM public.donors AS donor
        WHERE donor.id = task.donor_id
          AND donor.tenant_id = p_tenant_id
          AND donor.missionary_id = p_profile_id
      ) AS donor_id,
      task.title, task.description, task.task_type, task.status, task.priority,
      task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
      task.tenant_id, task.ministry_assignment_id;

  ELSIF p_operation = 'delete' THEN
    RETURN QUERY
    DELETE FROM public.missionary_tasks AS task
    WHERE task.id = p_id
      AND task.missionary_id = p_profile_id
      AND task.tenant_id = p_tenant_id
      AND authz.selected_missionary(p_profile_id, p_tenant_id, p_assignment_id)
    RETURNING task.*;

  ELSE
    RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.missionary_workspace_task_write(p_tenant_id uuid, p_assignment_id uuid, p_operation text, p_id uuid, p_patch jsonb)
 RETURNS SETOF missionary_tasks
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_worker UUID;
  v_login UUID;
  -- A key in a patch is ignored; the command writes the resolved worker key
  -- directly alongside missionary_id for Release 10 compatibility.
  v_patch JSONB := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
  v_task public.missionary_tasks;
BEGIN
  SELECT placed.worker, placed.login
    INTO v_worker, v_login
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;

  IF p_operation = 'create' THEN
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, ministry_assignment_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT
      p_tenant_id, v_login, v_worker, patch.donor_id, patch.title, patch.description, patch.task_type,
      COALESCE(patch.status, 'pending'), COALESCE(patch.priority, 'medium'),
      COALESCE(patch.sort_key, 0), patch.due_date, patch.completed_at
      FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
      LEFT JOIN public.donors AS donor
        ON donor.id = patch.donor_id
       AND donor.tenant_id = p_tenant_id
       AND donor.ministry_assignment_id = v_worker
     WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
    RETURNING task.* INTO v_task;

  ELSIF p_operation = 'update' THEN
    WITH hidden_donors AS NOT MATERIALIZED (
      SELECT donor.id
        FROM public.donors AS donor
       WHERE donor.tenant_id = p_tenant_id
         AND donor.ministry_assignment_id IS DISTINCT FROM v_worker
    )
    UPDATE public.missionary_tasks AS task
       SET (
         donor_id, title, description, task_type, status,
         priority, sort_key, due_date, completed_at
       ) = (
         SELECT
           COALESCE(patch.donor_id, (SELECT id FROM hidden_donors WHERE id = task.donor_id)),
           patch.title, patch.description, patch.task_type, patch.status,
           patch.priority, patch.sort_key, patch.due_date, patch.completed_at
           FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
       ),
       updated_at = pg_catalog.now()
     WHERE task.id = p_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
       AND (
         NOT (v_patch ? 'donor_id')
         OR (v_patch->>'donor_id') IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.donors AS donor
            WHERE donor.id = (v_patch->>'donor_id')::UUID
              AND donor.tenant_id = p_tenant_id
              AND donor.ministry_assignment_id = v_worker
         )
       )
    RETURNING task.id, task.missionary_id,
      (
        SELECT donor.id
          FROM public.donors AS donor
         WHERE donor.id = task.donor_id
           AND donor.tenant_id = p_tenant_id
           AND donor.ministry_assignment_id = v_worker
      ),
      task.title, task.description, task.task_type, task.status, task.priority,
      task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
      task.tenant_id, task.ministry_assignment_id
    INTO v_task;

  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.missionary_tasks AS task
     WHERE task.id = p_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
    RETURNING task.* INTO v_task;

  ELSE
    RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
  END IF;

  IF v_task.id IS NULL THEN
    RETURN;
  END IF;
  RETURN NEXT v_task;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.write_missionary_task(p_tenant_id uuid, p_operation text, p_task_id uuid, p_patch jsonb)
 RETURNS SETOF missionary_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_patch JSONB;
  v_task public.missionary_tasks;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_patch := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';

  IF p_operation = 'create' THEN
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, ministry_assignment_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT p_tenant_id,
           v_ctx.actor_id,
           v_worker,
           patch.donor_id,
           patch.title,
           patch.description,
           patch.task_type,
           COALESCE(patch.status, 'pending'),
           COALESCE(patch.priority, 'medium'),
           COALESCE(patch.sort_key, 0),
           patch.due_date,
           patch.completed_at
      FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
      LEFT JOIN public.donors AS donor
        ON donor.id = patch.donor_id
       AND donor.tenant_id = p_tenant_id
       AND donor.ministry_assignment_id = v_worker
     WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
    RETURNING task.* INTO v_task;

  ELSIF p_operation = 'update' THEN
    UPDATE public.missionary_tasks AS task
       SET (
         donor_id, title, description, task_type, status,
         priority, sort_key, due_date, completed_at
       ) = (
         SELECT COALESCE(
                  patch.donor_id,
                  (
                    SELECT d.id
                      FROM public.donors AS d
                     WHERE d.tenant_id = p_tenant_id
                       AND d.id = task.donor_id
                       AND d.ministry_assignment_id IS DISTINCT FROM v_worker
                  )
                ),
                patch.title,
                patch.description,
                patch.task_type,
                patch.status,
                patch.priority,
                patch.sort_key,
                patch.due_date,
                patch.completed_at
           FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
       ),
       updated_at = pg_catalog.now()
     WHERE task.id = p_task_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
       AND (
         NOT (v_patch ? 'donor_id')
         OR (v_patch->>'donor_id') IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.donors AS donor
            WHERE donor.id = (v_patch->>'donor_id')::UUID
              AND donor.tenant_id = p_tenant_id
              AND donor.ministry_assignment_id = v_worker
         )
       )
    RETURNING task.id,
              task.missionary_id,
              (
                SELECT donor.id
                  FROM public.donors AS donor
                 WHERE donor.id = task.donor_id
                   AND donor.tenant_id = p_tenant_id
                   AND donor.ministry_assignment_id = v_worker
              ),
              task.title,
              task.description,
              task.task_type,
              task.status,
              task.priority,
              task.sort_key,
              task.due_date,
              task.completed_at,
              task.created_at,
              task.updated_at,
              task.tenant_id,
              task.ministry_assignment_id
    INTO v_task;

  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.missionary_tasks AS task
     WHERE task.id = p_task_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
    RETURNING task.* INTO v_task;

  ELSE
    RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
  END IF;

  IF v_task.id IS NULL THEN
    RETURN;
  END IF;
  RETURN NEXT v_task;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE EXECUTE ON FUNCTION private.task_status_of(text) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION public.missionary_task_sort_key(text, uuid, uuid, uuid) FROM tenant_guard;

COMMIT;
