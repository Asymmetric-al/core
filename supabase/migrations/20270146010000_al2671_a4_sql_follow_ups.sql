-- EXPAND-EXCEPTION: public.missionary_own_partners is dropped and created again in one transaction to add the named_to_worker column; the signature, owner, grants and every earlier column stay issue=AL-2671
-- AL-2671 lane A4: SQL follow-ups from audit C1, WP3a and the plan-gap review.
-- Expand-only apart from the exception above. It adds four private helpers,
-- one reader, one derived field policy and one delivery state, replaces three
-- functions in place with the same signatures, owners and grants, and
-- replaces the partner reader with one more column:
--   * private.legacy_split_share(bigint, numeric[], boolean[]): the cents of
--     a total that one worker's designation lines receive, by the split rule
--     Home, Analytics and staff metrics use (splitCents in
--     packages/api/src/shared/effective-legacy-gifts.ts: floor of each
--     weighted part, the remainder one cent at a time from the heaviest line,
--     earlier lines first on a tie, everything to the first line when no
--     line has weight). No grants.
--   * private.legacy_visible_fund_id(uuid, text, uuid): a fund in the tenant
--     that is general or the worker's own, else null. No grants.
--   * private.legacy_gift_worker_view(uuid, uuid, uuid): a legacy gift as one
--     worker holds it now, from the gift and its applied corrections in
--     order (latest amount, fund, worker, status, currency and non-empty
--     designation lines). The worker holds it while a current line names
--     them; amount and refund are their share of the net and of the refund
--     split separately, so the net is the share the app computed before.
--     Whether another line exists is returned as shared. No grants.
--   * private.donor_named_to_worker(donors, uuid): the one naming rule, the
--     donor's ministry worker is the worker, the donor is not a restricted
--     party and has explicitly not chosen anonymity to recipients. No grants.
--   * public.missionary_own_legacy_gifts(): the calling worker's legacy gifts
--     they hold now (audit C1 #4; fix round B3), with their own amount,
--     refund and fund (B1). The donor is named only on a gift stored on the
--     worker, not anonymous, from a donor named to them (B2). Another
--     worker's id or fund leaves as null.
--   * public.missionary_own_legacy_adjustments(uuid[]): the corrections of a
--     gift the caller holds now (B3), with only the caller's own designation
--     lines and no gross amount or fund while another line exists (B1).
--   * public.missionary_own_partners(uuid[], integer, integer): returns
--     named_to_worker from private.donor_named_to_worker and no preferences
--     object (fix round N2); the identity columns use the same rule.
--   * public.field_policies: the five baseline rows of the derived field
--     missionary_partner_naming.named_to_worker, as the manifest records.
--   * platform.set_tenant_status: refuses any isolation but READ COMMITTED
--     (WP3a #1), and a legacy refund the gift already records, whole or
--     partial, no longer blocks closure (WP3a #3b).
--   * platform.operator_handoff_target: drops the always-true
--     core_completed_at IS NOT NULL test (WP3a #3c); the provisioning-row
--     join stays the check.
--   * public.support_messages: the check admits delivery state 'stored'
--     (plan-gap miss 7), so the reader ships first. The writer keeps writing
--     'queued'; it switches in the release-12 contract set (fix round N4).
--
-- Mixed builds: the previous build reads giving_preferences from the partner
-- reader; it is null now, so that build names no partner (fail closed) until
-- the new build is live. The previous build never meets 'stored'.
--
-- Locks: support_messages is ACCESS EXCLUSIVE while its check constraint is
-- swapped NOT VALID, then SHARE UPDATE EXCLUSIVE while it is validated;
-- field_policies takes ROW EXCLUSIVE; the replaced functions take catalog
-- locks only.
--
-- Check begins
-- SELECT
--   to_regprocedure('private.legacy_split_share(bigint,numeric[],boolean[])') IS NOT NULL AS split_share,
--   to_regprocedure('private.legacy_visible_fund_id(uuid,text,uuid)') IS NOT NULL AS visible_fund,
--   to_regprocedure('private.legacy_gift_worker_view(uuid,uuid,uuid)') IS NOT NULL AS worker_view,
--   to_regprocedure('private.donor_named_to_worker(public.donors,uuid)') IS NOT NULL AS named_to_worker,
--   to_regprocedure('public.missionary_own_legacy_gifts()') IS NOT NULL AS own_legacy_gifts,
--   pg_catalog.pg_get_functiondef('public.missionary_own_legacy_adjustments(uuid[])'::regprocedure) LIKE '%legacy_gift_worker_view%' AS held_adjustments,
--   pg_catalog.pg_get_function_result('public.missionary_own_partners(uuid[],integer,integer)'::regprocedure) LIKE '%named_to_worker boolean%' AS partner_flag,
--   (SELECT pg_catalog.count(*) FROM public.field_policies AS p
--     WHERE p.tenant_id IS NULL AND p.record_type = 'missionary_partner_naming'
--       AND p.field_key = 'named_to_worker') = 5 AS partner_flag_policy,
--   pg_catalog.pg_get_functiondef('platform.set_tenant_status(uuid,text,text)'::regprocedure) LIKE '%read_committed_required%' AS status_isolation_guard,
--   pg_catalog.pg_get_functiondef('platform.operator_handoff_target(uuid,uuid,text,text)'::regprocedure) NOT LIKE '%core_completed_at%' AS handoff_check,
--   pg_catalog.pg_get_functiondef('tenant_guard.support_send_reply(uuid,text,text,jsonb,text,text,jsonb)'::regprocedure) NOT LIKE '%''stored''%' AS reply_still_queued,
--   (SELECT c.convalidated AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''stored''%'
--      FROM pg_catalog.pg_constraint AS c
--     WHERE c.conrelid = 'public.support_messages'::regclass
--       AND c.conname = 'support_messages_delivery_state_chk') AS stored_state;
-- Check ends
--
-- Down (only after the build that reads missionary_own_legacy_gifts, the
-- naming flag and the stored state is rolled back) restores the
-- 20270141010000, 20270139010000 and 20270138500000 definitions, moves any
-- stored reply back to queued, restores the constraint, deletes the naming
-- field policy and drops the reader and the helpers.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_legacy_adjustments(
--   p_donation_ids UUID[]
-- )
-- RETURNS TABLE(
--   id UUID,
--   donation_id UUID,
--   status TEXT,
--   effective_values JSONB,
--   created_at TIMESTAMPTZ
-- )
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   IF p_donation_ids IS NULL OR pg_catalog.cardinality(p_donation_ids) = 0 THEN
--     RETURN;
--   END IF;
--   IF pg_catalog.cardinality(p_donation_ids) > 1000 THEN
--     RAISE EXCEPTION 'missionary_own_legacy_adjustments: at most 1000 gifts per call'
--       USING ERRCODE = '22023', HINT = 'too_many_donation_ids';
--   END IF;
--
--   RETURN QUERY
--   SELECT adj.id,
--          adj.donation_id,
--          adj.status,
--          (
--            SELECT COALESCE(
--                     pg_catalog.jsonb_object_agg(
--                       kv.key,
--                       CASE
--                         WHEN kv.key = 'missionaryId'
--                              AND kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
--                         WHEN kv.key = 'designationLines'
--                              AND pg_catalog.jsonb_typeof(kv.value) = 'array' THEN (
--                           SELECT COALESCE(
--                                    pg_catalog.jsonb_agg(
--                                      (
--                                        SELECT COALESCE(
--                                                 pg_catalog.jsonb_object_agg(
--                                                   line_kv.key,
--                                                   CASE
--                                                     WHEN line_kv.key = 'missionaryId'
--                                                          AND line_kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
--                                                     ELSE line_kv.value
--                                                   END
--                                                 ),
--                                                 '{}'::JSONB
--                                               )
--                                          FROM pg_catalog.jsonb_each(
--                                                 CASE
--                                                   WHEN pg_catalog.jsonb_typeof(line.value) = 'object' THEN line.value
--                                                   ELSE '{}'::JSONB
--                                                 END
--                                               ) AS line_kv
--                                         WHERE line_kv.key IN ('id', 'amountCents', 'fundId', 'missionaryId')
--                                      )
--                                      ORDER BY line.ordinality
--                                    ),
--                                    '[]'::JSONB
--                                  )
--                             FROM pg_catalog.jsonb_array_elements(kv.value)
--                                  WITH ORDINALITY AS line(value, ordinality)
--                         )
--                         ELSE kv.value
--                       END
--                     ),
--                     '{}'::JSONB
--                   )
--              FROM pg_catalog.jsonb_each(
--                     CASE
--                       WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
--                       ELSE '{}'::JSONB
--                     END
--                   ) AS kv
--             WHERE kv.key IN ('amountCents', 'currency', 'fundId', 'missionaryId', 'paymentStatus', 'designationLines')
--               AND (kv.key <> 'designationLines' OR pg_catalog.jsonb_typeof(kv.value) = 'array')
--          ),
--          adj.created_at
--     FROM public.contribution_adjustments AS adj
--     JOIN public.donations AS gift
--       ON gift.tenant_id = adj.tenant_id
--      AND gift.id = adj.donation_id
--    WHERE adj.tenant_id = v_scope.tenant_id
--      AND adj.status = 'applied'
--      AND adj.donation_id = ANY (p_donation_ids)
--      AND gift.missionary_id = v_scope.worker_id
--      AND gift.intake_format = 'legacy_header'
--    ORDER BY adj.created_at ASC, adj.id ASC;
-- END;
-- $$;
--
-- DROP FUNCTION IF EXISTS public.missionary_own_legacy_gifts();
--
-- DROP FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER);
--
-- CREATE FUNCTION public.missionary_own_partners(
--   p_donor_ids UUID[] DEFAULT NULL,
--   p_limit INTEGER DEFAULT NULL,
--   p_offset INTEGER DEFAULT 0
-- )
-- RETURNS TABLE(
--   id UUID,
--   tenant_id UUID,
--   name TEXT,
--   email TEXT,
--   phone TEXT,
--   mobile TEXT,
--   work_phone TEXT,
--   preferred_contact TEXT,
--   avatar_url TEXT,
--   location TEXT,
--   type TEXT,
--   status TEXT,
--   giving_preferences JSONB,
--   total_given BIGINT,
--   first_gift_date DATE,
--   last_gift_date TIMESTAMPTZ,
--   last_gift_amount BIGINT,
--   gift_count INTEGER,
--   frequency TEXT,
--   joined_date DATE,
--   tags TEXT[],
--   score NUMERIC,
--   address JSONB,
--   website TEXT,
--   organization TEXT,
--   title TEXT,
--   birthday DATE,
--   anniversary DATE,
--   spouse TEXT,
--   notes TEXT,
--   has_active_pledge BOOLEAN,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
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
--            pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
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
--            flags.is_restricted
--       FROM public.donors AS d
--       CROSS JOIN LATERAL (
--         SELECT public.donor_is_restricted_party(d) AS is_restricted,
--                NOT COALESCE(
--                  pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
--                  AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                  AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                  FALSE
--                ) AS anon_pref
--       ) AS raw_flags
--       CROSS JOIN LATERAL (
--         SELECT raw_flags.is_restricted,
--                raw_flags.anon_pref,
--                (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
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
--          pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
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
--          flags.is_restricted
--     FROM public.donors AS d
--     CROSS JOIN LATERAL (
--       SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
--              public.donor_is_restricted_party(d) AS is_restricted,
--              NOT COALESCE(
--                pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
--                AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                FALSE
--              ) AS anon_pref
--     ) AS raw_flags
--     CROSS JOIN LATERAL (
--       SELECT raw_flags.own_ministry,
--              raw_flags.is_restricted,
--              raw_flags.anon_pref,
--              (raw_flags.own_ministry AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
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
-- $$;
--
-- ALTER FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
--   TO authenticated;
--
-- DELETE FROM public.field_policies
--  WHERE tenant_id IS NULL
--    AND record_type = 'missionary_partner_naming';
--
-- DROP FUNCTION IF EXISTS private.donor_named_to_worker(public.donors, uuid);
-- DROP FUNCTION IF EXISTS private.legacy_gift_worker_view(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS private.legacy_visible_fund_id(uuid, text, uuid);
-- DROP FUNCTION IF EXISTS private.legacy_split_share(bigint, numeric[], boolean[]);
--
-- CREATE OR REPLACE FUNCTION platform.set_tenant_status(
--   p_tenant_id uuid,
--   p_status text,
--   p_reason text
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- VOLATILE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_operator uuid := platform.require_operator();
--   v_reason text;
--   v_previous_status text;
--   v_updated_at timestamptz;
-- BEGIN
--   IF p_tenant_id IS NULL THEN
--     RAISE EXCEPTION 'platform: tenant id is required'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'closed') THEN
--     RAISE EXCEPTION 'platform: status must be active, suspended, or closed'
--       USING ERRCODE = '22023';
--   END IF;
--
--   v_reason := pg_catalog.btrim(
--     p_reason,
--     E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
--   );
--   IF p_reason IS NULL OR (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
--     RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required'
--       USING ERRCODE = '22023';
--   END IF;
--
--   PERFORM 1
--      FROM authz.platform_operators AS o
--     WHERE o.user_id = v_operator
--       FOR SHARE;
--   PERFORM platform.require_operator();
--
--   SELECT t.status, t.updated_at
--     INTO v_previous_status, v_updated_at
--     FROM public.tenants AS t
--    WHERE t.id = p_tenant_id
--      FOR UPDATE;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'platform: organization not found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   IF v_previous_status = p_status THEN
--     RETURN pg_catalog.jsonb_build_object(
--       'tenantId', p_tenant_id,
--       'previousStatus', v_previous_status,
--       'status', v_previous_status,
--       'changed', false,
--       'updatedAt', v_updated_at
--     );
--   END IF;
--
--   IF v_previous_status = 'closed' THEN
--     RAISE EXCEPTION 'tenant_closed_is_terminal'
--       USING ERRCODE = '40001';
--   END IF;
--
--   IF p_status = 'closed' THEN
--     IF EXISTS (
--          SELECT 1
--            FROM public.donor_pledges AS dp
--           WHERE dp.tenant_id = p_tenant_id
--             AND dp.status IN ('active', 'past_due', 'paused')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.donations AS d
--           WHERE d.tenant_id = p_tenant_id AND d.status IN ('pending', 'processing')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.donation_saga_outbox AS dso
--           WHERE dso.tenant_id = p_tenant_id
--             AND ((dso.kind = 'legacy_saga' AND dso.status <> 'completed')
--               OR (dso.kind = 'provider_request' AND (dso.outcome_unknown OR
--                   dso.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.stripe_connect_events AS e
--           WHERE e.tenant_id = p_tenant_id
--             AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.stripe_raw_events AS e
--           WHERE e.tenant_id = p_tenant_id
--             AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.staged_gifts AS sg
--           WHERE sg.tenant_id = p_tenant_id
--             AND sg.status IN ('received', 'needs_review', 'ready_to_post')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.contribution_correction_requests AS ccr
--           WHERE ccr.tenant_id = p_tenant_id
--             AND ccr.status IN ('pending', 'decision_pending')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.contribution_refund_attempts AS cra
--           WHERE cra.tenant_id = p_tenant_id
--             AND (
--               cra.state = 'claimed'
--               OR cra.provider_outcome ->> 'status' IN ('pending', 'requires_action')
--               OR (cra.provider_outcome ->> 'status' = 'local_update_failed' AND NOT EXISTS (
--                 SELECT 1 FROM public.donations AS d
--                  WHERE d.tenant_id = cra.tenant_id AND d.id = cra.donation_id
--                    AND ((d.intake_format = 'legacy_header' AND d.status = 'refunded'
--                          AND d.refund_amount = d.amount AND cra.provider_reference_id = ANY(d.stripe_refund_ids))
--                      OR EXISTS (
--                        SELECT 1 FROM private.gift_refunds AS f
--                         WHERE f.tenant_id = d.tenant_id AND f.donation_id = d.id
--                           AND f.account = d.provider_account_ref AND f.livemode = d.livemode
--                           AND f.currency = d.currency AND f.refund_id = cra.provider_reference_id
--                           AND f.amount = cra.requested_amount AND f.state = 'confirmed'
--                      ))
--               ))
--             )
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM private.gift_refunds AS gr
--           WHERE gr.tenant_id = p_tenant_id
--             AND (gr.state = 'pending' OR (gr.state = 'confirmed' AND NOT gr.posted AND NOT EXISTS (
--               SELECT 1 FROM public.staged_gifts AS sg
--                 JOIN public.donations AS d ON d.tenant_id = sg.tenant_id AND d.id = sg.donation_id
--                WHERE sg.tenant_id = gr.tenant_id AND sg.donation_id = gr.donation_id
--                  AND d.intake_format = 'line_based' AND sg.status = 'refunded' AND NOT EXISTS (
--                    SELECT 1 FROM public.posted_gifts AS pg
--                     WHERE pg.tenant_id = sg.tenant_id AND pg.donation_id = sg.donation_id
--                  )
--             )))
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM private.posted_refund_reservations AS prr
--           WHERE prr.tenant_id = p_tenant_id
--             AND prr.state = 'held'
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.gift_disputes AS gd
--           WHERE gd.tenant_id = p_tenant_id
--             AND (gd.status IN ('warning', 'open') OR (gd.status = 'lost' AND NOT gd.loss_posted))
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.payment_repair_cases AS prc
--           WHERE prc.tenant_id = p_tenant_id
--             AND prc.resolved_at IS NULL
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.payment_event_cases AS pec
--           WHERE pec.tenant_id = p_tenant_id
--             AND pec.resolved_at IS NULL
--        ) THEN
--       RAISE EXCEPTION 'tenant_has_active_obligations'
--         USING ERRCODE = '40001';
--     END IF;
--   END IF;
--
--   UPDATE public.tenants
--      SET status = p_status,
--          updated_at = pg_catalog.now()
--    WHERE id = p_tenant_id
--   RETURNING updated_at INTO v_updated_at;
--
--   INSERT INTO public.audit_logs (
--     tenant_id,
--     user_id,
--     action,
--     resource_type,
--     resource_id,
--     details
--   )
--   VALUES (
--     p_tenant_id,
--     v_operator,
--     'tenant_status_changed',
--     'tenant',
--     p_tenant_id::text,
--     pg_catalog.jsonb_build_object(
--       'operator_user_id', v_operator,
--       'tenant_id', p_tenant_id,
--       'previous_status', v_previous_status,
--       'new_status', p_status,
--       'reason', v_reason
--     )
--   );
--
--   RETURN pg_catalog.jsonb_build_object(
--     'tenantId', p_tenant_id,
--     'previousStatus', v_previous_status,
--     'status', p_status,
--     'changed', true,
--     'updatedAt', v_updated_at
--   );
-- END;
-- $$;
--
-- CREATE OR REPLACE FUNCTION platform.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
-- DECLARE
--   actor uuid := platform.require_operator();
--   mailbox text := public.normalize_email(p_email);
--   login uuid;
--   surface text;
--   invitation_selector text;
--   expires timestamptz;
-- BEGIN
--   PERFORM 1 FROM public.tenants WHERE id=p_tenant_id AND status='active' FOR NO KEY UPDATE;
--   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
--   PERFORM 1 FROM authz.platform_operators WHERE user_id=actor FOR SHARE;
--   PERFORM platform.require_operator();
--   login := private.login_by_email(mailbox);
--   IF p_kind='invitation' THEN
--     SELECT i.selector, i.expires_at, i.role::text INTO invitation_selector, expires, surface
--       FROM platform.tenant_provisioning p JOIN public.membership_invitations i
--         ON i.tenant_id=p.tenant_id
--      WHERE p.tenant_id=p_tenant_id AND p.core_completed_at IS NOT NULL
--        AND i.id=p_target_id AND i.status='issued' AND i.revoked_at IS NULL AND i.accepted_at IS NULL
--        AND i.expires_at>clock_timestamp()+interval '1 minute'
--        AND i.email_normalized=mailbox AND i.is_tenant_admin AND i.purpose='operator_admin_invite'
--        AND i.delivery_mode='operator_handoff' AND i.role='staff'
--        AND NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p.tenant_id
--            AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL)
--      FOR UPDATE OF i;
--   ELSIF p_kind='recovery' THEN
--     SELECT CASE WHEN m.role='donor' THEN 'donor_account' ELSE m.role::text END INTO surface
--       FROM authz.memberships m
--      WHERE m.tenant_id=p_tenant_id AND m.id=p_target_id AND m.user_id=login
--        AND m.is_active AND m.revoked_at IS NULL AND private.recovery_recipient_eligible(p_tenant_id,login)
--        AND NOT EXISTS (SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id
--          AND s.is_connected AND s.domain_authenticated AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
--          AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
--      FOR SHARE OF m;
--   END IF;
--   IF surface IS NULL OR private.protected_link_host(p_tenant_id,0,surface) IS NULL THEN
--     RAISE insufficient_privilege;
--   END IF;
--   RETURN jsonb_build_object('email',mailbox,'user_id',login,'surface',surface,
--     'invitation_selector',invitation_selector,'expires_at',expires);
-- END;
-- $$;
--
-- UPDATE public.support_messages SET delivery_state = 'queued' WHERE delivery_state = 'stored';
-- ALTER TABLE public.support_messages
--   DROP CONSTRAINT support_messages_delivery_state_chk,
--   ADD CONSTRAINT support_messages_delivery_state_chk
--     CHECK (delivery_state IN ('draft', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'failed')) NOT VALID;
-- ALTER TABLE public.support_messages VALIDATE CONSTRAINT support_messages_delivery_state_chk;
--
-- COMMIT;
--
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. A legacy gift as one worker holds it now (audit C1 #4; fix round B1, B2,
--    B3, N2): the worker's own share by the split rule Home, Analytics and
--    staff metrics use (splitCents, packages/api/src/shared/effective-legacy-gifts.ts),
--    the calling worker's legacy gifts and corrections by that view, and the
--    partner reader's naming flag.
-- =============================================================================

CREATE FUNCTION private.legacy_split_share(
  p_total BIGINT,
  p_weights NUMERIC[],
  p_mine BOOLEAN[]
)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS (
    SELECT u.weight, COALESCE(u.mine, FALSE) AS mine, u.ord
      FROM ROWS FROM (pg_catalog.unnest(p_weights), pg_catalog.unnest(p_mine))
           WITH ORDINALITY AS u(weight, mine, ord)
  ),
  total AS (
    SELECT COALESCE(pg_catalog.sum(l.weight), 0) AS weight_sum,
           pg_catalog.count(*) AS lines
      FROM line AS l
  ),
  part AS (
    SELECT l.mine,
           CASE
             WHEN t.weight_sum <= 0 THEN CASE WHEN l.ord = 1 THEN p_total ELSE 0 END
             ELSE pg_catalog.floor(p_total * l.weight / t.weight_sum)::BIGINT
           END AS base,
           pg_catalog.row_number() OVER (ORDER BY l.weight DESC, l.ord ASC) - 1 AS rank,
           t.weight_sum,
           t.lines
      FROM line AS l
      CROSS JOIN total AS t
  ),
  remainder AS (
    SELECT (p_total - COALESCE(pg_catalog.sum(p.base), 0))::BIGINT AS cents
      FROM part AS p
  )
  SELECT COALESCE(
           pg_catalog.sum(
             p.base + CASE
               WHEN p.weight_sum > 0 AND r.cents > 0
                 THEN r.cents / p.lines + CASE WHEN p.rank < r.cents % p.lines THEN 1 ELSE 0 END
               ELSE 0
             END
           ) FILTER (WHERE p.mine),
           0
         )::BIGINT
    FROM part AS p
    CROSS JOIN remainder AS r;
$$;

ALTER FUNCTION private.legacy_split_share(BIGINT, NUMERIC[], BOOLEAN[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legacy_split_share(BIGINT, NUMERIC[], BOOLEAN[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.legacy_visible_fund_id(
  p_tenant_id UUID,
  p_fund TEXT,
  p_worker_id UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT f.id
    FROM public.funds AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.id = CASE
       WHEN p_fund ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_fund::UUID
     END
     AND (f.missionary_id IS NULL OR f.missionary_id = p_worker_id);
$$;

ALTER FUNCTION private.legacy_visible_fund_id(UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legacy_visible_fund_id(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.legacy_gift_worker_view(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_worker_id UUID
)
RETURNS TABLE(
  holds BOOLEAN,
  shared BOOLEAN,
  amount BIGINT,
  refund_amount BIGINT,
  fund_id UUID,
  status TEXT,
  currency TEXT
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH gift AS (
    SELECT g.amount, g.refund_amount, g.fund_id, g.missionary_id, g.status, g.currency
      FROM public.donations AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_donation_id
       AND g.intake_format = 'legacy_header'
  ),
  applied AS (
    SELECT adj.id,
           adj.created_at,
           CASE
             WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
             ELSE '{}'::JSONB
           END AS ev
      FROM public.contribution_adjustments AS adj
     WHERE adj.tenant_id = p_tenant_id
       AND adj.donation_id = p_donation_id
       AND adj.status = 'applied'
  ),
  latest AS (
    SELECT (SELECT a.ev -> 'amountCents' FROM applied AS a WHERE a.ev ? 'amountCents'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS amount_value,
           (SELECT a.ev -> 'fundId' FROM applied AS a WHERE a.ev ? 'fundId'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS fund_value,
           (SELECT a.ev -> 'missionaryId' FROM applied AS a WHERE a.ev ? 'missionaryId'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS worker_value,
           (SELECT a.ev -> 'paymentStatus' FROM applied AS a WHERE a.ev ? 'paymentStatus'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS status_value,
           (SELECT a.ev -> 'currency' FROM applied AS a WHERE a.ev ? 'currency'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS currency_value,
           (SELECT a.ev -> 'designationLines' FROM applied AS a WHERE a.ev ? 'designationLines'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS lines_value
  ),
  effective AS (
    SELECT COALESCE(g.refund_amount, 0) AS refund,
           CASE
             WHEN l.amount_value IS NULL THEN COALESCE(g.amount, 0)
             WHEN pg_catalog.jsonb_typeof(l.amount_value) = 'number'
               THEN pg_catalog.round((l.amount_value #>> '{}')::NUMERIC)::BIGINT
             ELSE 0
           END AS amount,
           CASE
             WHEN l.fund_value IS NULL THEN g.fund_id::TEXT
             WHEN pg_catalog.jsonb_typeof(l.fund_value) = 'string' THEN l.fund_value #>> '{}'
           END AS fund,
           CASE
             WHEN l.worker_value IS NULL THEN g.missionary_id::TEXT
             WHEN pg_catalog.jsonb_typeof(l.worker_value) = 'string' THEN l.worker_value #>> '{}'
           END AS worker,
           CASE
             WHEN l.status_value IS NULL THEN g.status
             WHEN pg_catalog.jsonb_typeof(l.status_value) = 'string' THEN l.status_value #>> '{}'
           END AS status,
           CASE
             WHEN l.currency_value IS NULL THEN g.currency
             WHEN pg_catalog.jsonb_typeof(l.currency_value) = 'string'
                  AND EXISTS (
                    SELECT 1
                      FROM public.currency_metadata AS m
                     WHERE m.code = pg_catalog.lower(pg_catalog.btrim(l.currency_value #>> '{}'))
                  )
               THEN pg_catalog.lower(pg_catalog.btrim(l.currency_value #>> '{}'))
           END AS currency,
           CASE
             WHEN pg_catalog.jsonb_typeof(l.lines_value) = 'array'
                  AND pg_catalog.jsonb_array_length(l.lines_value) > 0 THEN l.lines_value
           END AS lines
      FROM gift AS g
      CROSS JOIN latest AS l
  ),
  designation AS (
    SELECT d.ord,
           d.weight,
           COALESCE(d.worker = p_worker_id::TEXT, FALSE) AS mine,
           d.fund
      FROM effective AS e
      CROSS JOIN LATERAL (
        SELECT line.ord,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'amountCents') = 'number'
                   THEN GREATEST(0, (line.value ->> 'amountCents')::NUMERIC)
                 ELSE 0
               END AS weight,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'missionaryId') = 'string'
                   THEN line.value ->> 'missionaryId'
               END AS worker,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'fundId') = 'string'
                   THEN line.value ->> 'fundId'
               END AS fund
          FROM pg_catalog.jsonb_array_elements(e.lines) WITH ORDINALITY AS line(value, ord)
         WHERE e.lines IS NOT NULL
        UNION ALL
        SELECT 1::BIGINT, GREATEST(0, e.amount)::NUMERIC, e.worker, e.fund
         WHERE e.lines IS NULL
      ) AS d
  ),
  money AS (
    SELECT e.status,
           e.currency,
           pg_catalog.lower(pg_catalog.btrim(COALESCE(e.status, ''))) IN ('completed', 'succeeded', 'success') AS settled,
           GREATEST(0, e.amount - GREATEST(0, e.refund)) AS net,
           LEAST(GREATEST(0, e.refund), GREATEST(0, e.amount)) AS refund_applied,
           ARRAY(SELECT d.weight FROM designation AS d ORDER BY d.ord) AS weights,
           ARRAY(SELECT d.mine FROM designation AS d ORDER BY d.ord) AS mine,
           (
             SELECT CASE WHEN pg_catalog.count(DISTINCT d.fund) = 1 THEN pg_catalog.min(d.fund) END
               FROM designation AS d
              WHERE d.mine
           ) AS own_fund
      FROM effective AS e
  ),
  share AS (
    SELECT m.status,
           m.currency,
           m.settled,
           m.net,
           m.own_fund,
           private.legacy_split_share(m.net, m.weights, m.mine) AS net_share,
           private.legacy_split_share(m.refund_applied, m.weights, m.mine) AS refund_share,
           TRUE = ANY (m.mine) AS holds_line,
           FALSE = ANY (m.mine) AS other_line
      FROM money AS m
  )
  SELECT s.holds_line AND NOT (s.settled AND s.net > 0 AND s.net_share = 0),
         s.other_line,
         s.net_share + s.refund_share,
         s.refund_share,
         private.legacy_visible_fund_id(p_tenant_id, s.own_fund, p_worker_id),
         CASE WHEN s.settled THEN 'completed' ELSE s.status END,
         s.currency
    FROM share AS s;
$$;

ALTER FUNCTION private.legacy_gift_worker_view(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legacy_gift_worker_view(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.donor_named_to_worker(
  p_donor public.donors,
  p_worker_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_worker_id IS NOT NULL
     AND p_donor.id IS NOT NULL
     AND p_donor.ministry_assignment_id IS NOT DISTINCT FROM p_worker_id
     AND public.donor_is_restricted_party(p_donor) IS FALSE
     AND COALESCE(
           pg_catalog.jsonb_typeof(p_donor.giving_preferences) = 'object'
           AND pg_catalog.jsonb_typeof(p_donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
           AND (p_donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
           FALSE
         );
$$;

ALTER FUNCTION private.donor_named_to_worker(public.donors, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_named_to_worker(public.donors, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.missionary_own_legacy_gifts()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  amount BIGINT,
  refund_amount BIGINT,
  fund_id UUID,
  missionary_id UUID,
  currency TEXT,
  status TEXT,
  donation_type TEXT,
  is_recurring BOOLEAN,
  gift_date DATE,
  created_at TIMESTAMPTZ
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
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT gift.id,
         gift.tenant_id,
         CASE
           WHEN gift.missionary_id = v_scope.worker_id
                AND gift.is_anonymous IS NOT TRUE
                AND private.donor_named_to_worker(donor, v_scope.worker_id)
             THEN gift.donor_id
         END,
         own.amount,
         own.refund_amount,
         own.fund_id,
         CASE WHEN gift.missionary_id = v_scope.worker_id THEN gift.missionary_id END,
         own.currency,
         own.status,
         gift.donation_type,
         gift.is_recurring,
         gift.gift_date,
         gift.created_at
    FROM public.donations AS gift
    CROSS JOIN LATERAL private.legacy_gift_worker_view(gift.tenant_id, gift.id, v_scope.worker_id) AS own
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = gift.tenant_id
     AND donor.id = gift.donor_id
   WHERE gift.tenant_id = v_scope.tenant_id
     AND gift.intake_format = 'legacy_header'
     AND gift.id IN (
       SELECT stored.id
         FROM public.donations AS stored
        WHERE stored.tenant_id = v_scope.tenant_id
          AND stored.missionary_id = v_scope.worker_id
          AND stored.intake_format = 'legacy_header'
       UNION
       SELECT adj.donation_id
         FROM public.contribution_adjustments AS adj
        WHERE adj.tenant_id = v_scope.tenant_id
          AND adj.status = 'applied'
          AND (
            adj.effective_values -> 'missionaryId' = pg_catalog.to_jsonb(v_scope.worker_id::TEXT)
            OR adj.effective_values -> 'designationLines' @> pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('missionaryId', v_scope.worker_id::TEXT)
            )
          )
     )
     AND own.holds;
END;
$$;

ALTER FUNCTION public.missionary_own_legacy_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_legacy_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_legacy_gifts()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_legacy_adjustments(
  p_donation_ids UUID[]
)
RETURNS TABLE(
  id UUID,
  donation_id UUID,
  status TEXT,
  effective_values JSONB,
  created_at TIMESTAMPTZ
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
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donation_ids IS NULL OR pg_catalog.cardinality(p_donation_ids) = 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(p_donation_ids) > 1000 THEN
    RAISE EXCEPTION 'missionary_own_legacy_adjustments: at most 1000 gifts per call'
      USING ERRCODE = '22023', HINT = 'too_many_donation_ids';
  END IF;

  RETURN QUERY
  SELECT adj.id,
         adj.donation_id,
         adj.status,
         (
           SELECT COALESCE(pg_catalog.jsonb_object_agg(kv.key, kv.value), '{}'::JSONB)
             FROM (
               SELECT src.key,
                      CASE
                        WHEN src.key = 'missionaryId' THEN
                          CASE
                            WHEN src.value = pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN src.value
                            ELSE 'null'::JSONB
                          END
                        WHEN src.key = 'fundId' THEN COALESCE(
                          pg_catalog.to_jsonb(
                            private.legacy_visible_fund_id(
                              v_scope.tenant_id,
                              CASE WHEN pg_catalog.jsonb_typeof(src.value) = 'string' THEN src.value #>> '{}' END,
                              v_scope.worker_id
                            )::TEXT
                          ),
                          'null'::JSONB
                        )
                        WHEN src.key = 'designationLines' THEN (
                          SELECT COALESCE(
                                   pg_catalog.jsonb_agg(
                                     (
                                       SELECT COALESCE(
                                                pg_catalog.jsonb_object_agg(
                                                  line_kv.key,
                                                  CASE
                                                    WHEN line_kv.key = 'fundId' THEN COALESCE(
                                                      pg_catalog.to_jsonb(
                                                        private.legacy_visible_fund_id(
                                                          v_scope.tenant_id,
                                                          CASE WHEN pg_catalog.jsonb_typeof(line_kv.value) = 'string' THEN line_kv.value #>> '{}' END,
                                                          v_scope.worker_id
                                                        )::TEXT
                                                      ),
                                                      'null'::JSONB
                                                    )
                                                    ELSE line_kv.value
                                                  END
                                                ),
                                                '{}'::JSONB
                                              )
                                         FROM pg_catalog.jsonb_each(line.value) AS line_kv
                                        WHERE line_kv.key IN ('id', 'amountCents', 'fundId', 'missionaryId')
                                     )
                                     ORDER BY line.ordinality
                                   ),
                                   '[]'::JSONB
                                 )
                            FROM pg_catalog.jsonb_array_elements(src.value)
                                 WITH ORDINALITY AS line(value, ordinality)
                           WHERE pg_catalog.jsonb_typeof(line.value) = 'object'
                             AND line.value -> 'missionaryId' = pg_catalog.to_jsonb(v_scope.worker_id::TEXT)
                        )
                        ELSE src.value
                      END AS value
                 FROM pg_catalog.jsonb_each(
                        CASE
                          WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
                          ELSE '{}'::JSONB
                        END
                      ) AS src
                WHERE src.key IN ('amountCents', 'currency', 'fundId', 'missionaryId', 'paymentStatus', 'designationLines')
                  AND (src.key <> 'designationLines' OR pg_catalog.jsonb_typeof(src.value) = 'array')
                  AND (src.key NOT IN ('amountCents', 'fundId') OR NOT held.shared)
             ) AS kv
         ),
         adj.created_at
    FROM (
      SELECT gift.tenant_id,
             gift.id,
             own.shared
        FROM public.donations AS gift
        CROSS JOIN LATERAL private.legacy_gift_worker_view(gift.tenant_id, gift.id, v_scope.worker_id) AS own
       WHERE gift.tenant_id = v_scope.tenant_id
         AND gift.id = ANY (p_donation_ids)
         AND gift.intake_format = 'legacy_header'
         AND own.holds
    ) AS held
    JOIN public.contribution_adjustments AS adj
      ON adj.tenant_id = held.tenant_id
     AND adj.donation_id = held.id
   WHERE adj.status = 'applied'
   ORDER BY adj.created_at ASC, adj.id ASC;
END;
$$;

DROP FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER);

CREATE FUNCTION public.missionary_own_partners(
  p_donor_ids UUID[] DEFAULT NULL,
  p_limit INTEGER DEFAULT NULL,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  mobile TEXT,
  work_phone TEXT,
  preferred_contact TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  giving_preferences JSONB,
  total_given BIGINT,
  first_gift_date DATE,
  last_gift_date TIMESTAMPTZ,
  last_gift_amount BIGINT,
  gift_count INTEGER,
  frequency TEXT,
  joined_date DATE,
  tags TEXT[],
  score NUMERIC,
  address JSONB,
  website TEXT,
  organization TEXT,
  title TEXT,
  birthday DATE,
  anniversary DATE,
  spouse TEXT,
  notes TEXT,
  has_active_pledge BOOLEAN,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_is_restricted_party BOOLEAN,
  named_to_worker BOOLEAN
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
           flags.is_restricted,
           flags.visible
      FROM public.donors AS d
      CROSS JOIN LATERAL (
        SELECT public.donor_is_restricted_party(d) AS is_restricted,
               private.donor_named_to_worker(d, v_scope.worker_id) AS visible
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
         flags.is_restricted,
         flags.visible
    FROM public.donors AS d
    CROSS JOIN LATERAL (
      SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
             public.donor_is_restricted_party(d) AS is_restricted,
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
$$;

ALTER FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  TO authenticated;

DO $policy$
DECLARE
  v_rows BIGINT;
BEGIN
  INSERT INTO public.field_policies
    (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
  SELECT 'missionary_partner_naming', 'named_to_worker', surfaces.surface, NULL,
         surfaces.surface = 'missionary', FALSE, FALSE,
         'financial'::public.field_sensitivity_category
    FROM (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export'))
      AS surfaces(surface);
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type = 'missionary_partner_naming'
     AND p.field_key = 'named_to_worker'
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category::TEXT = 'financial'
     AND p.visible = (p.surface = 'missionary')
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 5 THEN
    RAISE EXCEPTION 'Partner naming field policy: % of 5 baseline rows are as the manifest records', v_rows;
  END IF;
END
$policy$;

-- =============================================================================
-- 2. Organization status: READ COMMITTED only (WP3a #1), and a legacy refund
--    the gift already records no longer blocks closure (WP3a #3b).
-- =============================================================================

CREATE OR REPLACE FUNCTION platform.set_tenant_status(
  p_tenant_id uuid,
  p_status text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_previous_status text;
  v_updated_at timestamptz;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Changing an organization''s status runs only at READ COMMITTED, so its closure check sees every checkout that commits while it waits.';
  END IF;

  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'closed') THEN
    RAISE EXCEPTION 'platform: status must be active, suspended, or closed'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF p_reason IS NULL OR (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT t.status, t.updated_at
    INTO v_previous_status, v_updated_at
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: organization not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_previous_status = p_status THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenantId', p_tenant_id,
      'previousStatus', v_previous_status,
      'status', v_previous_status,
      'changed', false,
      'updatedAt', v_updated_at
    );
  END IF;

  IF v_previous_status = 'closed' THEN
    RAISE EXCEPTION 'tenant_closed_is_terminal'
      USING ERRCODE = '40001';
  END IF;

  IF p_status = 'closed' THEN
    IF EXISTS (
         SELECT 1
           FROM public.donor_pledges AS dp
          WHERE dp.tenant_id = p_tenant_id
            AND dp.status IN ('active', 'past_due', 'paused')
       )
       OR EXISTS (
         SELECT 1 FROM public.donations AS d
          WHERE d.tenant_id = p_tenant_id AND d.status IN ('pending', 'processing')
       )
       OR EXISTS (
         SELECT 1 FROM public.donation_saga_outbox AS dso
          WHERE dso.tenant_id = p_tenant_id
            AND ((dso.kind = 'legacy_saga' AND dso.status <> 'completed')
              OR (dso.kind = 'provider_request' AND (dso.outcome_unknown OR
                  dso.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_connect_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_raw_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
       )
       OR EXISTS (
         SELECT 1
           FROM public.staged_gifts AS sg
          WHERE sg.tenant_id = p_tenant_id
            AND sg.status IN ('received', 'needs_review', 'ready_to_post')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_correction_requests AS ccr
          WHERE ccr.tenant_id = p_tenant_id
            AND ccr.status IN ('pending', 'decision_pending')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_refund_attempts AS cra
          WHERE cra.tenant_id = p_tenant_id
            AND (
              cra.state = 'claimed'
              OR cra.provider_outcome ->> 'status' IN ('pending', 'requires_action')
              OR (cra.provider_outcome ->> 'status' = 'local_update_failed' AND NOT EXISTS (
                SELECT 1 FROM public.donations AS d
                 WHERE d.tenant_id = cra.tenant_id AND d.id = cra.donation_id
                   AND ((d.intake_format = 'legacy_header'
                         AND cra.provider_reference_id = ANY(d.stripe_refund_ids)
                         AND d.refund_amount >= cra.requested_amount)
                     OR EXISTS (
                       SELECT 1 FROM private.gift_refunds AS f
                        WHERE f.tenant_id = d.tenant_id AND f.donation_id = d.id
                          AND f.account = d.provider_account_ref AND f.livemode = d.livemode
                          AND f.currency = d.currency AND f.refund_id = cra.provider_reference_id
                          AND f.amount = cra.requested_amount AND f.state = 'confirmed'
                     ))
              ))
            )
       )
       OR EXISTS (
         SELECT 1
           FROM private.gift_refunds AS gr
          WHERE gr.tenant_id = p_tenant_id
            AND (gr.state = 'pending' OR (gr.state = 'confirmed' AND NOT gr.posted AND NOT EXISTS (
              SELECT 1 FROM public.staged_gifts AS sg
                JOIN public.donations AS d ON d.tenant_id = sg.tenant_id AND d.id = sg.donation_id
               WHERE sg.tenant_id = gr.tenant_id AND sg.donation_id = gr.donation_id
                 AND d.intake_format = 'line_based' AND sg.status = 'refunded' AND NOT EXISTS (
                   SELECT 1 FROM public.posted_gifts AS pg
                    WHERE pg.tenant_id = sg.tenant_id AND pg.donation_id = sg.donation_id
                 )
            )))
       )
       OR EXISTS (
         SELECT 1
           FROM private.posted_refund_reservations AS prr
          WHERE prr.tenant_id = p_tenant_id
            AND prr.state = 'held'
       )
       OR EXISTS (
         SELECT 1
           FROM public.gift_disputes AS gd
          WHERE gd.tenant_id = p_tenant_id
            AND (gd.status IN ('warning', 'open') OR (gd.status = 'lost' AND NOT gd.loss_posted))
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_repair_cases AS prc
          WHERE prc.tenant_id = p_tenant_id
            AND prc.resolved_at IS NULL
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_event_cases AS pec
          WHERE pec.tenant_id = p_tenant_id
            AND pec.resolved_at IS NULL
       ) THEN
      RAISE EXCEPTION 'tenant_has_active_obligations'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.tenants
     SET status = p_status,
         updated_at = pg_catalog.now()
   WHERE id = p_tenant_id
  RETURNING updated_at INTO v_updated_at;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    p_tenant_id,
    v_operator,
    'tenant_status_changed',
    'tenant',
    p_tenant_id::text,
    pg_catalog.jsonb_build_object(
      'operator_user_id', v_operator,
      'tenant_id', p_tenant_id,
      'previous_status', v_previous_status,
      'new_status', p_status,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenantId', p_tenant_id,
    'previousStatus', v_previous_status,
    'status', p_status,
    'changed', true,
    'updatedAt', v_updated_at
  );
END;
$$;

-- =============================================================================
-- 3. Operator handoff target without the always-true completion test
--    (WP3a #3c).
-- =============================================================================

CREATE OR REPLACE FUNCTION platform.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := platform.require_operator();
  mailbox text := public.normalize_email(p_email);
  login uuid;
  surface text;
  invitation_selector text;
  expires timestamptz;
BEGIN
  PERFORM 1 FROM public.tenants WHERE id=p_tenant_id AND status='active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM authz.platform_operators WHERE user_id=actor FOR SHARE;
  PERFORM platform.require_operator();
  login := private.login_by_email(mailbox);
  IF p_kind='invitation' THEN
    SELECT i.selector, i.expires_at, i.role::text INTO invitation_selector, expires, surface
      FROM platform.tenant_provisioning p JOIN public.membership_invitations i
        ON i.tenant_id=p.tenant_id
     WHERE p.tenant_id=p_tenant_id
       AND i.id=p_target_id AND i.status='issued' AND i.revoked_at IS NULL AND i.accepted_at IS NULL
       AND i.expires_at>clock_timestamp()+interval '1 minute'
       AND i.email_normalized=mailbox AND i.is_tenant_admin AND i.purpose='operator_admin_invite'
       AND i.delivery_mode='operator_handoff' AND i.role='staff'
       AND NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p.tenant_id
           AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL)
     FOR UPDATE OF i;
  ELSIF p_kind='recovery' THEN
    SELECT CASE WHEN m.role='donor' THEN 'donor_account' ELSE m.role::text END INTO surface
      FROM authz.memberships m
     WHERE m.tenant_id=p_tenant_id AND m.id=p_target_id AND m.user_id=login
       AND m.is_active AND m.revoked_at IS NULL AND private.recovery_recipient_eligible(p_tenant_id,login)
       AND NOT EXISTS (SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id
         AND s.is_connected AND s.domain_authenticated AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
         AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
     FOR SHARE OF m;
  END IF;
  IF surface IS NULL OR private.protected_link_host(p_tenant_id,0,surface) IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  RETURN jsonb_build_object('email',mailbox,'user_id',login,'surface',surface,
    'invitation_selector',invitation_selector,'expires_at',expires);
END;
$$;

-- =============================================================================
-- 4. Delivery state 'stored' is admitted (plan-gap miss 7) so the reader
--    ships before the writer; 'queued' stays what a sent reply is written as.
-- =============================================================================

ALTER TABLE public.support_messages
  DROP CONSTRAINT support_messages_delivery_state_chk,
  ADD CONSTRAINT support_messages_delivery_state_chk
    CHECK (delivery_state IN ('draft', 'queued', 'stored', 'sending', 'sent', 'delivered', 'bounced', 'failed')) NOT VALID;
ALTER TABLE public.support_messages VALIDATE CONSTRAINT support_messages_delivery_state_chk;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
