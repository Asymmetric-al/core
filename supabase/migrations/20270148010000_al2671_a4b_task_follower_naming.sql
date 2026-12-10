-- EXPAND-EXCEPTION: public.missionary_own_tasks, public.missionary_own_follower_requests, tenant_guard.decide_follower_request and its public wrapper are dropped and created again in one transaction to add the donor_named_to_worker column; each keeps its signature, owner, grants, security, volatility, parallel mark, search path and every earlier column issue=AL-2671
-- AL-2671 lane A4b: the task and follower-request readers stop returning why
-- a donor is withheld. Expand-only apart from the exception above.
--
-- A missionary who called these functions with their own session read, for
-- a donor the function withholds, the donor's own anonymity choice
-- (donor_giving_preferences, a derived {"defaultAnonymousToRecipient": bool})
-- and the restricted-party mark (donor_is_restricted_party). Each function
-- now returns one more column, donor_named_to_worker, true exactly in the rows
-- where it returns the donor's name and false in every other row, and returns
-- both old columns as NULL in every row. Who is named does not change:
--   * public.missionary_own_tasks(): the donor belongs to the task's own
--     worker, is not a restricted party and has explicitly not chosen
--     anonymity to recipients. That is exactly private.donor_named_to_worker
--     (20270146010000), which it now calls instead of its inline copy. The
--     donor id of every own donor is still returned.
--   * public.missionary_own_follower_requests(): the donor is not a
--     restricted party and has explicitly not chosen anonymity to recipients,
--     with no own-donor condition (a follower request can come from any
--     donor). It keeps that rule of its own, inline.
--   * tenant_guard.decide_follower_request(uuid, text, uuid, text, text) and
--     its SECURITY INVOKER wrapper public.decide_follower_request: the same
--     rule as the follower-request reader, from the by-id helpers it already
--     calls, as tenant_guard reads no donor preferences itself.
--
-- Mixed builds: the previous build reads the two old columns; they are NULL
-- now, so that build names no donor on a task or a follower request (fail
-- closed, as the partner reader since 20270146010000) until the new build is
-- live. The new build names a donor only when donor_named_to_worker is
-- exactly true: on a database without this migration its task routes name
-- nobody, and its follower-request routes, which select the column by name,
-- answer an error and name nobody.
--
-- Release 12 (contract): drop donor_giving_preferences and
-- donor_is_restricted_party from the four results, once no live build reads
-- them.
--
-- Locks: catalog locks on the four functions only.
--
-- Check begins
-- SELECT
--   pg_catalog.pg_get_function_result('public.missionary_own_tasks()'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean' AS task_flag,
--   pg_catalog.pg_get_function_result('public.missionary_own_follower_requests()'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean' AS follower_flag,
--   pg_catalog.pg_get_function_result('tenant_guard.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean' AS decide_flag,
--   pg_catalog.pg_get_function_result('public.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean' AS decide_wrapper_flag,
--   pg_catalog.pg_get_functiondef('public.missionary_own_tasks()'::regprocedure) LIKE '%private.donor_named_to_worker(donor, task.ministry_assignment_id)%' AS task_rule,
--   (SELECT pg_catalog.pg_get_userbyid(p.proowner)
--      FROM pg_catalog.pg_proc AS p
--     WHERE p.oid = 'tenant_guard.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) = 'tenant_guard' AS decide_owner;
-- Check ends
--
-- Down (only after the build that reads donor_named_to_worker is rolled back)
-- restores the 20270138010000 definitions with the same owners, grants and
-- marks.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- DROP FUNCTION public.missionary_own_tasks();
--
-- CREATE FUNCTION public.missionary_own_tasks()
-- RETURNS TABLE(
--   id UUID,
--   tenant_id UUID,
--   donor_id UUID,
--   title TEXT,
--   description TEXT,
--   task_type TEXT,
--   status TEXT,
--   priority TEXT,
--   sort_key DOUBLE PRECISION,
--   due_date TIMESTAMPTZ,
--   completed_at TIMESTAMPTZ,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
--   donor_name TEXT,
--   donor_email TEXT,
--   donor_avatar_url TEXT,
--   donor_giving_preferences JSONB,
--   donor_is_restricted_party BOOLEAN
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_user_id AS user_id,
--          s.out_assignment_id AS assignment_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   RETURN QUERY
--   SELECT task.id,
--          task.tenant_id,
--          CASE WHEN flags.own_donor THEN donor.id END,
--          task.title::TEXT,
--          task.description,
--          task.task_type::TEXT,
--          task.status::TEXT,
--          task.priority::TEXT,
--          task.sort_key,
--          task.due_date,
--          task.completed_at,
--          task.created_at,
--          task.updated_at,
--          CASE WHEN flags.visible THEN donor.name END,
--          CASE WHEN flags.visible THEN donor.email END,
--          CASE WHEN flags.visible THEN donor.avatar_url END,
--          CASE
--            WHEN flags.own_donor THEN pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref)
--          END,
--          CASE WHEN flags.own_donor THEN flags.is_restricted END
--     FROM public.missionary_tasks AS task
--     LEFT JOIN public.donors AS donor
--       ON donor.id = task.donor_id
--      AND donor.tenant_id = task.tenant_id
--     CROSS JOIN LATERAL (
--       SELECT (donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id) AS own_donor,
--              CASE
--                WHEN donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id
--                  THEN public.donor_is_restricted_party(donor)
--                ELSE NULL
--              END AS is_restricted,
--              CASE
--                WHEN donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id
--                  THEN NOT COALESCE(
--                    pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
--                    AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                    AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                    FALSE
--                  )
--                ELSE TRUE
--              END AS anon_pref
--     ) AS raw_flags
--     CROSS JOIN LATERAL (
--       SELECT raw_flags.own_donor,
--              raw_flags.is_restricted,
--              raw_flags.anon_pref,
--              (raw_flags.own_donor AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
--     ) AS flags
--    WHERE task.tenant_id = v_scope.tenant_id
--      AND task.ministry_assignment_id = v_scope.worker_id
--    ORDER BY task.sort_key ASC, task.due_date ASC NULLS LAST, task.created_at DESC;
-- END;
-- $$;
--
-- ALTER FUNCTION public.missionary_own_tasks() OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_tasks()
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_tasks()
--   TO authenticated;
--
-- DROP FUNCTION public.missionary_own_follower_requests();
--
-- CREATE FUNCTION public.missionary_own_follower_requests()
-- RETURNS TABLE(
--   id UUID,
--   donor_id UUID,
--   status TEXT,
--   access_level TEXT,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
--   donor_name TEXT,
--   donor_avatar_url TEXT,
--   donor_total_given BIGINT,
--   donor_giving_preferences JSONB,
--   donor_is_restricted_party BOOLEAN
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_user_id AS user_id,
--          s.out_assignment_id AS assignment_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   RETURN QUERY
--   WITH posted_named AS (
--     SELECT v.donor_id,
--            COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
--       FROM public.posted_gift_effective_lines_for_tenant(v_scope.tenant_id, NULL, NULL, v_scope.worker_id) AS v
--      WHERE NOT v.is_anonymous
--        AND v.donor_id IS NOT NULL
--      GROUP BY v.donor_id
--   ),
--   legacy_named AS (
--     SELECT d.donor_id,
--            COALESCE(
--              pg_catalog.sum(
--                GREATEST(0::BIGINT, d.amount::BIGINT - COALESCE(d.refund_amount, 0)::BIGINT)
--              ),
--              0
--            )::BIGINT AS legacy_cents
--       FROM public.donations AS d
--      WHERE d.tenant_id = v_scope.tenant_id
--        AND d.missionary_id = v_scope.worker_id
--        AND d.donor_id IS NOT NULL
--        AND d.intake_format <> 'line_based'
--        AND d.status IN ('completed', 'succeeded', 'success')
--        AND COALESCE(d.is_anonymous, FALSE) = FALSE
--      GROUP BY d.donor_id
--   )
--   SELECT request.id,
--          CASE WHEN flags.visible THEN request.donor_id ELSE NULL END,
--          request.status,
--          request.access_level,
--          request.created_at,
--          request.updated_at,
--          CASE WHEN flags.visible THEN donor.name ELSE NULL END,
--          CASE WHEN flags.visible THEN donor.avatar_url ELSE NULL END,
--          (COALESCE(lg.legacy_cents, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
--          pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
--          flags.is_restricted
--     FROM public.follower_requests AS request
--     JOIN public.donors AS donor
--       ON donor.id = request.donor_id
--      AND donor.tenant_id = request.tenant_id
--     CROSS JOIN LATERAL (
--       SELECT public.donor_is_restricted_party(donor) AS is_restricted,
--              NOT COALESCE(
--                pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
--                AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                FALSE
--              ) AS anon_pref
--     ) AS raw_flags
--     CROSS JOIN LATERAL (
--       SELECT raw_flags.is_restricted,
--              raw_flags.anon_pref,
--              (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
--     ) AS flags
--     LEFT JOIN legacy_named AS lg
--       ON lg.donor_id = donor.id
--     LEFT JOIN posted_named AS pt
--       ON pt.donor_id = donor.id
--    WHERE request.tenant_id = v_scope.tenant_id
--      AND request.ministry_assignment_id = v_scope.worker_id
--    ORDER BY request.created_at DESC, request.id;
-- END;
-- $$;
--
-- ALTER FUNCTION public.missionary_own_follower_requests() OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_follower_requests()
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_follower_requests()
--   TO authenticated;
--
-- DROP FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT);
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
--
-- DROP FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT);
--
-- CREATE FUNCTION tenant_guard.decide_follower_request(
--   p_tenant_id UUID,
--   p_operation TEXT,
--   p_request_id UUID,
--   p_status TEXT,
--   p_access_level TEXT
-- )
-- RETURNS TABLE(
--   id UUID,
--   donor_id UUID,
--   status TEXT,
--   access_level TEXT,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
--   donor_name TEXT,
--   donor_avatar_url TEXT,
--   donor_giving_preferences JSONB,
--   donor_is_restricted_party BOOLEAN
-- )
-- LANGUAGE plpgsql
-- VOLATILE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_worker UUID;
--   v_request public.follower_requests;
--   v_donor_name TEXT;
--   v_donor_avatar_url TEXT;
--   v_is_restricted BOOLEAN;
--   v_anon_pref BOOLEAN;
--   v_visible BOOLEAN;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
--   PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
--   v_worker := tenant_guard.own_ministry(v_ctx);
--
--   IF p_operation = 'update' AND p_status IN ('approved', 'rejected') THEN
--     UPDATE public.follower_requests AS request
--        SET status = p_status,
--            resolved_at = pg_catalog.now(),
--            updated_at = pg_catalog.now(),
--            access_level = CASE
--              WHEN p_access_level IN ('view', 'comment') THEN p_access_level
--              ELSE request.access_level
--            END
--      WHERE request.id = p_request_id
--        AND request.tenant_id = p_tenant_id
--        AND request.ministry_assignment_id = v_worker
--        AND EXISTS (
--          SELECT 1
--            FROM public.donors AS donor
--           WHERE donor.id = request.donor_id
--             AND donor.tenant_id = request.tenant_id
--        )
--     RETURNING request.* INTO v_request;
--   ELSIF p_operation = 'delete' THEN
--     DELETE FROM public.follower_requests AS request
--      WHERE request.id = p_request_id
--        AND request.tenant_id = p_tenant_id
--        AND request.ministry_assignment_id = v_worker
--        AND EXISTS (
--          SELECT 1
--            FROM public.donors AS donor
--           WHERE donor.id = request.donor_id
--             AND donor.tenant_id = request.tenant_id
--        )
--     RETURNING request.* INTO v_request;
--   ELSE
--     RAISE EXCEPTION 'invalid follower request operation' USING ERRCODE = '22023';
--   END IF;
--
--   IF v_request.id IS NULL THEN
--     RETURN;
--   END IF;
--
--   SELECT donor.name,
--          donor.avatar_url,
--          private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id),
--          private.donor_is_restricted_by_id(p_tenant_id, donor.id)
--     INTO v_donor_name,
--          v_donor_avatar_url,
--          v_anon_pref,
--          v_is_restricted
--     FROM public.donors AS donor
--    WHERE donor.id = v_request.donor_id
--      AND donor.tenant_id = v_request.tenant_id;
--
--   IF NOT FOUND THEN
--     RETURN;
--   END IF;
--
--   v_visible := (v_is_restricted IS FALSE AND NOT v_anon_pref);
--
--   RETURN QUERY
--   SELECT v_request.id,
--          CASE WHEN v_visible THEN v_request.donor_id ELSE NULL END,
--          v_request.status,
--          v_request.access_level,
--          v_request.created_at,
--          v_request.updated_at,
--          CASE WHEN v_visible THEN v_donor_name ELSE NULL END,
--          CASE WHEN v_visible THEN v_donor_avatar_url ELSE NULL END,
--          pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', v_anon_pref),
--          v_is_restricted;
-- END;
-- $$;
--
-- REVOKE ALL ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
--   TO authenticated;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- CREATE FUNCTION public.decide_follower_request(
--   p_tenant_id UUID,
--   p_operation TEXT,
--   p_request_id UUID,
--   p_status TEXT DEFAULT NULL,
--   p_access_level TEXT DEFAULT NULL
-- )
-- RETURNS TABLE(
--   id UUID,
--   donor_id UUID,
--   status TEXT,
--   access_level TEXT,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
--   donor_name TEXT,
--   donor_avatar_url TEXT,
--   donor_giving_preferences JSONB,
--   donor_is_restricted_party BOOLEAN
-- )
-- LANGUAGE sql
-- VOLATILE
-- PARALLEL UNSAFE
-- SECURITY INVOKER
-- SET search_path = ''
-- AS $$
--   SELECT * FROM tenant_guard.decide_follower_request(
--     p_tenant_id, p_operation, p_request_id, p_status, p_access_level
--   );
-- $$;
--
-- ALTER FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
--   TO authenticated;
--
-- COMMIT;
--
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. The task reader names by private.donor_named_to_worker and returns only
--    that flag; the donor id of every own donor stays.
-- =============================================================================

DROP FUNCTION public.missionary_own_tasks();

CREATE FUNCTION public.missionary_own_tasks()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  title TEXT,
  description TEXT,
  task_type TEXT,
  status TEXT,
  priority TEXT,
  sort_key DOUBLE PRECISION,
  due_date TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_email TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN,
  donor_named_to_worker BOOLEAN
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;

ALTER FUNCTION public.missionary_own_tasks() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_tasks()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_tasks()
  TO authenticated;

-- =============================================================================
-- 2. The follower-request reader keeps its own rule (no own-donor condition)
--    and returns only the flag.
-- =============================================================================

DROP FUNCTION public.missionary_own_follower_requests();

CREATE FUNCTION public.missionary_own_follower_requests()
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_total_given BIGINT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN,
  donor_named_to_worker BOOLEAN
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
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
  WITH posted_named AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
      FROM public.posted_gift_effective_lines_for_tenant(v_scope.tenant_id, NULL, NULL, v_scope.worker_id) AS v
     WHERE NOT v.is_anonymous
       AND v.donor_id IS NOT NULL
     GROUP BY v.donor_id
  ),
  legacy_named AS (
    SELECT d.donor_id,
           COALESCE(
             pg_catalog.sum(
               GREATEST(0::BIGINT, d.amount::BIGINT - COALESCE(d.refund_amount, 0)::BIGINT)
             ),
             0
           )::BIGINT AS legacy_cents
      FROM public.donations AS d
     WHERE d.tenant_id = v_scope.tenant_id
       AND d.missionary_id = v_scope.worker_id
       AND d.donor_id IS NOT NULL
       AND d.intake_format <> 'line_based'
       AND d.status IN ('completed', 'succeeded', 'success')
       AND COALESCE(d.is_anonymous, FALSE) = FALSE
     GROUP BY d.donor_id
  )
  SELECT request.id,
         CASE WHEN flags.named THEN request.donor_id ELSE NULL END,
         request.status,
         request.access_level,
         request.created_at,
         request.updated_at,
         CASE WHEN flags.named THEN donor.name ELSE NULL END,
         CASE WHEN flags.named THEN donor.avatar_url ELSE NULL END,
         (COALESCE(lg.legacy_cents, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
         NULL::JSONB,
         NULL::BOOLEAN,
         flags.named
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
    CROSS JOIN LATERAL (
      SELECT (
               public.donor_is_restricted_party(donor) IS FALSE
               AND COALESCE(
                 pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
                 AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                 AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                 FALSE
               )
             ) AS named
    ) AS flags
    LEFT JOIN legacy_named AS lg
      ON lg.donor_id = donor.id
    LEFT JOIN posted_named AS pt
      ON pt.donor_id = donor.id
   WHERE request.tenant_id = v_scope.tenant_id
     AND request.ministry_assignment_id = v_scope.worker_id
   ORDER BY request.created_at DESC, request.id;
END;
$$;

ALTER FUNCTION public.missionary_own_follower_requests() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_follower_requests()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_follower_requests()
  TO authenticated;

-- =============================================================================
-- 3. Deciding a follower request returns only the flag. The command is
--    replaced as tenant_guard, which owns it; its public wrapper follows.
-- =============================================================================

DROP FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT);

CREATE FUNCTION tenant_guard.decide_follower_request(
  p_tenant_id UUID,
  p_operation TEXT,
  p_request_id UUID,
  p_status TEXT,
  p_access_level TEXT
)
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN,
  donor_named_to_worker BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_request public.follower_requests;
  v_donor_name TEXT;
  v_donor_avatar_url TEXT;
  v_is_restricted BOOLEAN;
  v_anon_pref BOOLEAN;
  v_visible BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_operation = 'update' AND p_status IN ('approved', 'rejected') THEN
    UPDATE public.follower_requests AS request
       SET status = p_status,
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now(),
           access_level = CASE
             WHEN p_access_level IN ('view', 'comment') THEN p_access_level
             ELSE request.access_level
           END
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.follower_requests AS request
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSE
    RAISE EXCEPTION 'invalid follower request operation' USING ERRCODE = '22023';
  END IF;

  IF v_request.id IS NULL THEN
    RETURN;
  END IF;

  SELECT donor.name,
         donor.avatar_url,
         private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id),
         private.donor_is_restricted_by_id(p_tenant_id, donor.id)
    INTO v_donor_name,
         v_donor_avatar_url,
         v_anon_pref,
         v_is_restricted
    FROM public.donors AS donor
   WHERE donor.id = v_request.donor_id
     AND donor.tenant_id = v_request.tenant_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_visible := (v_is_restricted IS FALSE AND NOT v_anon_pref);

  RETURN QUERY
  SELECT v_request.id,
         CASE WHEN v_visible THEN v_request.donor_id ELSE NULL END,
         v_request.status,
         v_request.access_level,
         v_request.created_at,
         v_request.updated_at,
         CASE WHEN v_visible THEN v_donor_name ELSE NULL END,
         CASE WHEN v_visible THEN v_donor_avatar_url ELSE NULL END,
         NULL::JSONB,
         NULL::BOOLEAN,
         v_visible IS TRUE;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.decide_follower_request(
  p_tenant_id UUID,
  p_operation TEXT,
  p_request_id UUID,
  p_status TEXT DEFAULT NULL,
  p_access_level TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN,
  donor_named_to_worker BOOLEAN
)
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.decide_follower_request(
    p_tenant_id, p_operation, p_request_id, p_status, p_access_level
  );
$$;

ALTER FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
