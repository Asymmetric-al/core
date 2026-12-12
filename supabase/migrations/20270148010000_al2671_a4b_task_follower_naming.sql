-- EXPAND-EXCEPTION: public.missionary_own_tasks, public.missionary_own_follower_requests, tenant_guard.decide_follower_request and its public wrapper are dropped and created again in one transaction to add the donor_named_to_worker column; each keeps its signature, owner, grants, security, volatility, parallel mark, search path and every earlier column issue=AL-2671
-- AL-2671 lane A4b: the task, follower-request and partner readers stop
-- returning why a donor is withheld, and the partner update refuses a name
-- the HTTP edit contract refuses. Expand-only apart from the exception above.
--
-- A missionary who called these functions with their own session read, for
-- a donor the function withholds, the donor's own anonymity choice
-- (donor_giving_preferences, a derived {"defaultAnonymousToRecipient": bool})
-- and the restricted-party mark (donor_is_restricted_party). Each function
-- now returns one more column, donor_named_to_worker, and returns both old
-- columns as NULL in every row. The flag means the donor is not withheld from
-- this worker: it is true exactly in the rows where the function returns the
-- donor's identifying columns, and false in every other row. A donor with no
-- name on file can be named: the flag is true and the name column is NULL,
-- and the product shows its fallback label, as before. Who is named does not
-- change:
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
-- The partner reader public.missionary_own_partners(uuid[], integer, integer)
-- (20270146010000) returned the restricted-party mark beside the donor id in
-- both projections, so a worker could tell a restricted party from an
-- anonymous donor. It is replaced in place from its catalog definition with
-- one change in each projection: donor_is_restricted_party is FALSE where the
-- donor is named to this worker (private.donor_named_to_worker is true only
-- for a donor who is not a restricted party) and NULL for every withheld
-- donor, whatever the reason. Its signature, columns, owner, grants,
-- security, volatility, parallel mark and search path do not change.
--
-- The partner update tenant_guard.update_missionary_partner(uuid, uuid, jsonb)
-- (20270141010000) stored SQL NULL for "name": null. It now refuses, with
-- 22023 and before any write, each name the HTTP edit contract
-- (packages/api/src/missionary-portal/donor.ts) refuses: a value that is not
-- text, or one under 2 or over 240 characters once trimmed as JavaScript
-- trims. The contract counts Unicode code points, and so does char_length on
-- this database, whose encoding is UTF8. The update stores the trimmed name,
-- which is the name the HTTP route sends. A patch without the name key leaves
-- the name alone, and the other fields stay clearable. A donor who already
-- has no name is not changed.
--
-- Mixed builds: the previous build reads the two old columns; they are NULL
-- now, so that build names no donor on a task or a follower request (fail
-- closed, as the partner reader since 20270146010000) until the new build is
-- live. The new build names a donor only when donor_named_to_worker is
-- exactly true: on a database without this migration its task routes name
-- nobody, and its follower-request routes, which select the column by name,
-- answer an error and name nobody. Every build decides a partner's naming
-- with the restricted-party mark tested against FALSE beside the naming
-- flag, so a build of any age names exactly the partners it named before;
-- the partner update refuses only what every build's HTTP route refuses, and
-- stores the name every build's route sends, which is already trimmed.
--
-- Release 12 (contract): drop donor_giving_preferences and
-- donor_is_restricted_party from the four results, once no live build reads
-- them.
--
-- Locks: catalog locks on the six functions only.
--
-- Check begins
-- SELECT
--   pg_catalog.pg_get_function_result('public.missionary_own_tasks()'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean)' AS task_flag,
--   pg_catalog.pg_get_function_result('public.missionary_own_follower_requests()'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean)' AS follower_flag,
--   (pg_catalog.pg_get_function_result('tenant_guard.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean)'
--     AND (SELECT pg_catalog.pg_get_userbyid(p.proowner)
--            FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'tenant_guard.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) = 'tenant_guard') AS decide_flag,
--   pg_catalog.pg_get_function_result('public.decide_follower_request(uuid,text,uuid,text,text)'::regprocedure) LIKE '%donor_is_restricted_party boolean, donor_named_to_worker boolean)' AS decide_wrapper_flag,
--   pg_catalog.pg_get_functiondef('public.missionary_own_tasks()'::regprocedure) LIKE '%private.donor_named_to_worker(donor, task.ministry_assignment_id)%' AS task_rule,
--   (pg_catalog.pg_get_functiondef('public.missionary_own_partners(uuid[],integer,integer)'::regprocedure) LIKE '%CASE WHEN flags.visible THEN FALSE ELSE NULL END,%'
--     AND pg_catalog.pg_get_functiondef('public.missionary_own_partners(uuid[],integer,integer)'::regprocedure) NOT LIKE '%flags.is_restricted%') AS partner_mark,
--   (pg_catalog.pg_get_functiondef('tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) LIKE '%RAISE EXCEPTION ''a partner name must be text'' USING ERRCODE = ''22023''%'
--     AND pg_catalog.pg_get_functiondef('tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) LIKE '%IF pg_catalog.char_length(v_name) < 2 OR pg_catalog.char_length(v_name) > 240 THEN%'
--     AND pg_catalog.pg_get_functiondef('tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) LIKE '%SET name = CASE WHEN v_patch ? ''name'' THEN v_name ELSE donor.name END,%'
--     AND (SELECT pg_catalog.pg_get_userbyid(p.proowner)
--            FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) = 'tenant_guard') AS partner_name_refusal;
-- Check ends
--
-- Down (only after the build that reads donor_named_to_worker is rolled back)
-- restores the 20270138010000 definitions of the first four functions, the
-- 20270146010000 partner reader and the 20270141010000 partner update, with
-- the same owners, grants and marks.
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
-- CREATE OR REPLACE FUNCTION public.missionary_own_partners(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0)
--  RETURNS TABLE(id uuid, tenant_id uuid, name text, email text, phone text, mobile text, work_phone text, preferred_contact text, avatar_url text, location text, type text, status text, giving_preferences jsonb, total_given bigint, first_gift_date date, last_gift_date timestamp with time zone, last_gift_amount bigint, gift_count integer, frequency text, joined_date date, tags text[], score numeric, address jsonb, website text, organization text, title text, birthday date, anniversary date, spouse text, notes text, has_active_pledge boolean, created_at timestamp with time zone, updated_at timestamp with time zone, donor_is_restricted_party boolean, named_to_worker boolean)
--  LANGUAGE plpgsql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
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
--   IF p_donor_ids IS NULL THEN
--     RETURN QUERY
--     SELECT d.id,
--            d.tenant_id,
--            CASE WHEN flags.visible THEN d.name ELSE NULL END,
--            CASE WHEN flags.visible THEN d.email ELSE NULL END,
--            CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--            CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--            CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--            CASE WHEN flags.visible THEN d.location ELSE NULL END,
--            NULL::TEXT,
--            NULL::TEXT,
--            NULL::JSONB,
--            d.total_given,
--            d.first_gift_date,
--            d.last_gift_date,
--            d.last_gift_amount,
--            d.gift_count,
--            d.frequency,
--            NULL::DATE,
--            NULL::TEXT[],
--            NULL::NUMERIC,
--            NULL::JSONB,
--            CASE WHEN flags.visible THEN d.website ELSE NULL END,
--            CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--            NULL::TEXT,
--            CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--            CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--            CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--            NULL::TEXT,
--            EXISTS (
--              SELECT 1
--                FROM public.donor_pledges AS pl
--               WHERE pl.tenant_id = v_scope.tenant_id
--                 AND pl.missionary_id = v_scope.worker_id
--                 AND pl.donor_id = d.id
--                 AND pg_catalog.lower(pl.status) = 'active'
--            ),
--            d.created_at,
--            NULL::TIMESTAMPTZ,
--            flags.is_restricted,
--            flags.visible
--       FROM public.donors AS d
--       CROSS JOIN LATERAL (
--         SELECT public.donor_is_restricted_party(d) AS is_restricted,
--                private.donor_named_to_worker(d, v_scope.worker_id) AS visible
--       ) AS flags
--      WHERE d.tenant_id = v_scope.tenant_id
--        AND d.ministry_assignment_id = v_scope.worker_id
--      ORDER BY d.created_at DESC NULLS LAST, d.id ASC
--      LIMIT CASE
--        WHEN p_limit IS NULL THEN NULL
--        ELSE GREATEST(0, LEAST(p_limit, 250))
--      END
--      OFFSET GREATEST(0, COALESCE(p_offset, 0));
--     RETURN;
--   END IF;
--
--   RETURN QUERY
--   SELECT d.id,
--          d.tenant_id,
--          CASE WHEN flags.visible THEN d.name ELSE NULL END,
--          CASE WHEN flags.visible THEN d.email ELSE NULL END,
--          CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--          CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--          CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--          CASE WHEN flags.visible THEN d.location ELSE NULL END,
--          NULL::TEXT,
--          NULL::TEXT,
--          NULL::JSONB,
--          CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
--          NULL::DATE,
--          NULL::TEXT[],
--          NULL::NUMERIC,
--          NULL::JSONB,
--          CASE WHEN flags.visible THEN d.website ELSE NULL END,
--          CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--          NULL::TEXT,
--          CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--          CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--          CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--          NULL::TEXT,
--          CASE WHEN flags.own_ministry THEN EXISTS (
--            SELECT 1
--              FROM public.donor_pledges AS pl
--             WHERE pl.tenant_id = v_scope.tenant_id
--               AND pl.missionary_id = v_scope.worker_id
--               AND pl.donor_id = d.id
--               AND pg_catalog.lower(pl.status) = 'active'
--          ) ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
--          NULL::TIMESTAMPTZ,
--          flags.is_restricted,
--          flags.visible
--     FROM public.donors AS d
--     CROSS JOIN LATERAL (
--       SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
--              public.donor_is_restricted_party(d) AS is_restricted,
--              private.donor_named_to_worker(d, v_scope.worker_id) AS visible
--     ) AS flags
--    WHERE d.tenant_id = v_scope.tenant_id
--      AND d.id = ANY (p_donor_ids)
--      AND (
--        d.ministry_assignment_id = v_scope.worker_id
--        OR EXISTS (
--          SELECT 1
--            FROM public.donations AS g
--           WHERE g.tenant_id = v_scope.tenant_id
--             AND g.missionary_id = v_scope.worker_id
--             AND g.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.donor_pledges AS pl
--           WHERE pl.tenant_id = v_scope.tenant_id
--             AND pl.missionary_id = v_scope.worker_id
--             AND pl.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.posted_gift_effective_lines_for_tenant(
--              v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
--            ) AS pg_line
--           WHERE pg_line.donor_id = d.id
--        )
--      )
--    ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
-- END;
-- $function$;
--
-- ALTER FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
--   TO authenticated;
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- CREATE OR REPLACE FUNCTION tenant_guard.update_missionary_partner(p_tenant_id uuid, p_donor_id uuid, p_patch jsonb)
--  RETURNS uuid
--  LANGUAGE plpgsql
--  VOLATILE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_worker UUID;
--   v_patch JSONB;
--   v_donor UUID;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
--   PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
--   v_worker := tenant_guard.own_ministry(v_ctx);
--   v_patch := COALESCE(p_patch, '{}'::JSONB);
--
--   UPDATE public.donors AS donor
--      SET name = CASE WHEN v_patch ? 'name' THEN v_patch->>'name' ELSE donor.name END,
--          phone = CASE WHEN v_patch ? 'phone' THEN v_patch->>'phone' ELSE donor.phone END,
--          mobile = CASE WHEN v_patch ? 'mobile' THEN v_patch->>'mobile' ELSE donor.mobile END,
--          work_phone = CASE WHEN v_patch ? 'work_phone' THEN v_patch->>'work_phone' ELSE donor.work_phone END,
--          preferred_contact = CASE WHEN v_patch ? 'preferred_contact' THEN v_patch->>'preferred_contact' ELSE donor.preferred_contact END,
--          location = CASE WHEN v_patch ? 'location' THEN v_patch->>'location' ELSE donor.location END,
--          website = CASE WHEN v_patch ? 'website' THEN v_patch->>'website' ELSE donor.website END,
--          organization = CASE WHEN v_patch ? 'organization' THEN v_patch->>'organization' ELSE donor.organization END,
--          spouse = CASE WHEN v_patch ? 'spouse' THEN v_patch->>'spouse' ELSE donor.spouse END,
--          birthday = CASE
--            WHEN v_patch ? 'birthday' THEN NULLIF(v_patch->>'birthday', '')::DATE
--            ELSE donor.birthday
--          END,
--          anniversary = CASE
--            WHEN v_patch ? 'anniversary' THEN NULLIF(v_patch->>'anniversary', '')::DATE
--            ELSE donor.anniversary
--          END,
--          updated_at = pg_catalog.now()
--    WHERE donor.id = p_donor_id
--      AND donor.tenant_id = p_tenant_id
--      AND donor.ministry_assignment_id = v_worker
--      AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
--      AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
--   RETURNING donor.id INTO v_donor;
--
--   RETURN v_donor;
-- END;
-- $function$;
--
-- REVOKE ALL ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
--   TO authenticated;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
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

CREATE OR REPLACE FUNCTION public.missionary_own_partners(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, tenant_id uuid, name text, email text, phone text, mobile text, work_phone text, preferred_contact text, avatar_url text, location text, type text, status text, giving_preferences jsonb, total_given bigint, first_gift_date date, last_gift_date timestamp with time zone, last_gift_amount bigint, gift_count integer, frequency text, joined_date date, tags text[], score numeric, address jsonb, website text, organization text, title text, birthday date, anniversary date, spouse text, notes text, has_active_pledge boolean, created_at timestamp with time zone, updated_at timestamp with time zone, donor_is_restricted_party boolean, named_to_worker boolean)
 LANGUAGE plpgsql
 STABLE PARALLEL UNSAFE SECURITY DEFINER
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

  IF p_donor_ids IS NULL THEN
    RETURN QUERY
    SELECT d.id,
           d.tenant_id,
           CASE WHEN flags.visible THEN d.name ELSE NULL END,
           CASE WHEN flags.visible THEN d.email ELSE NULL END,
           CASE WHEN flags.visible THEN d.phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
           CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
           CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
           CASE WHEN flags.visible THEN d.location ELSE NULL END,
           NULL::TEXT,
           NULL::TEXT,
           NULL::JSONB,
           d.total_given,
           d.first_gift_date,
           d.last_gift_date,
           d.last_gift_amount,
           d.gift_count,
           d.frequency,
           NULL::DATE,
           NULL::TEXT[],
           NULL::NUMERIC,
           NULL::JSONB,
           CASE WHEN flags.visible THEN d.website ELSE NULL END,
           CASE WHEN flags.visible THEN d.organization ELSE NULL END,
           NULL::TEXT,
           CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
           CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
           CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
           NULL::TEXT,
           EXISTS (
             SELECT 1
               FROM public.donor_pledges AS pl
              WHERE pl.tenant_id = v_scope.tenant_id
                AND pl.missionary_id = v_scope.worker_id
                AND pl.donor_id = d.id
                AND pg_catalog.lower(pl.status) = 'active'
           ),
           d.created_at,
           NULL::TIMESTAMPTZ,
           CASE WHEN flags.visible THEN FALSE ELSE NULL END,
           flags.visible
      FROM public.donors AS d
      CROSS JOIN LATERAL (
        SELECT private.donor_named_to_worker(d, v_scope.worker_id) AS visible
      ) AS flags
     WHERE d.tenant_id = v_scope.tenant_id
       AND d.ministry_assignment_id = v_scope.worker_id
     ORDER BY d.created_at DESC NULLS LAST, d.id ASC
     LIMIT CASE
       WHEN p_limit IS NULL THEN NULL
       ELSE GREATEST(0, LEAST(p_limit, 250))
     END
     OFFSET GREATEST(0, COALESCE(p_offset, 0));
    RETURN;
  END IF;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         CASE WHEN flags.visible THEN d.name ELSE NULL END,
         CASE WHEN flags.visible THEN d.email ELSE NULL END,
         CASE WHEN flags.visible THEN d.phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
         CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
         CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
         CASE WHEN flags.visible THEN d.location ELSE NULL END,
         NULL::TEXT,
         NULL::TEXT,
         NULL::JSONB,
         CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
         NULL::DATE,
         NULL::TEXT[],
         NULL::NUMERIC,
         NULL::JSONB,
         CASE WHEN flags.visible THEN d.website ELSE NULL END,
         CASE WHEN flags.visible THEN d.organization ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
         CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
         CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.own_ministry THEN EXISTS (
           SELECT 1
             FROM public.donor_pledges AS pl
            WHERE pl.tenant_id = v_scope.tenant_id
              AND pl.missionary_id = v_scope.worker_id
              AND pl.donor_id = d.id
              AND pg_catalog.lower(pl.status) = 'active'
         ) ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
         NULL::TIMESTAMPTZ,
         CASE WHEN flags.visible THEN FALSE ELSE NULL END,
         flags.visible
    FROM public.donors AS d
    CROSS JOIN LATERAL (
      SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
             private.donor_named_to_worker(d, v_scope.worker_id) AS visible
    ) AS flags
   WHERE d.tenant_id = v_scope.tenant_id
     AND d.id = ANY (p_donor_ids)
     AND (
       d.ministry_assignment_id = v_scope.worker_id
       OR EXISTS (
         SELECT 1
           FROM public.donations AS g
          WHERE g.tenant_id = v_scope.tenant_id
            AND g.missionary_id = v_scope.worker_id
            AND g.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.donor_pledges AS pl
          WHERE pl.tenant_id = v_scope.tenant_id
            AND pl.missionary_id = v_scope.worker_id
            AND pl.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.posted_gift_effective_lines_for_tenant(
             v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
           ) AS pg_line
          WHERE pg_line.donor_id = d.id
       )
     )
   ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
END;
$function$;

ALTER FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.update_missionary_partner(p_tenant_id uuid, p_donor_id uuid, p_patch jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_patch JSONB;
  v_donor UUID;
  v_name TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_patch := COALESCE(p_patch, '{}'::JSONB);

  IF v_patch ? 'name' THEN
    IF pg_catalog.jsonb_typeof(v_patch -> 'name') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'a partner name must be text' USING ERRCODE = '22023';
    END IF;
    v_name := pg_catalog.regexp_replace(
      v_patch ->> 'name',
      '^[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
      '',
      'g'
    );
    IF pg_catalog.char_length(v_name) < 2 OR pg_catalog.char_length(v_name) > 240 THEN
      RAISE EXCEPTION 'a partner name must be 2 to 240 characters once trimmed' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.donors AS donor
     SET name = CASE WHEN v_patch ? 'name' THEN v_name ELSE donor.name END,
         phone = CASE WHEN v_patch ? 'phone' THEN v_patch->>'phone' ELSE donor.phone END,
         mobile = CASE WHEN v_patch ? 'mobile' THEN v_patch->>'mobile' ELSE donor.mobile END,
         work_phone = CASE WHEN v_patch ? 'work_phone' THEN v_patch->>'work_phone' ELSE donor.work_phone END,
         preferred_contact = CASE WHEN v_patch ? 'preferred_contact' THEN v_patch->>'preferred_contact' ELSE donor.preferred_contact END,
         location = CASE WHEN v_patch ? 'location' THEN v_patch->>'location' ELSE donor.location END,
         website = CASE WHEN v_patch ? 'website' THEN v_patch->>'website' ELSE donor.website END,
         organization = CASE WHEN v_patch ? 'organization' THEN v_patch->>'organization' ELSE donor.organization END,
         spouse = CASE WHEN v_patch ? 'spouse' THEN v_patch->>'spouse' ELSE donor.spouse END,
         birthday = CASE
           WHEN v_patch ? 'birthday' THEN NULLIF(v_patch->>'birthday', '')::DATE
           ELSE donor.birthday
         END,
         anniversary = CASE
           WHEN v_patch ? 'anniversary' THEN NULLIF(v_patch->>'anniversary', '')::DATE
           ELSE donor.anniversary
         END,
         updated_at = pg_catalog.now()
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
     AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
  RETURNING donor.id INTO v_donor;

  RETURN v_donor;
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
