-- Migration: 20261201000300_wp8b_2b_effective_view_and_readers.sql
-- Issue: AL-2681 (WP8b PR 2b — effective-amount view, reviewed readers, item 17, never line 6)
-- Locks: CREATE VIEW public.posted_gift_effective_lines; CREATE FUNCTION
--   public.posted_gift_effective_lines_for_staff,
--   public.posted_gift_anonymity_for_staff,
--   public.posted_gift_effective_lines_for_tenant,
--   public.crm_donor_posted_summaries, public.crm_donors_list,
--   public.claim_correction_receipt_snapshot,
--   public.check_correction_receipt_claim_current,
--   public.release_unstarted_receipt_snapshot_claim,
--   public.claim_contribution_refund_attempt_locked,
--   public.finalize_contribution_refund_attempt_locked,
--   public.release_contribution_refund_claim_locked,
--   public.converge_contribution_refund_attempt_locked, and
--   public.apply_contribution_adjustment_locked;
--   CREATE OR REPLACE FUNCTION public.line_based_gift_lines,
--   public.donor_portal_login_lifetime, public.admin_contributions_summary,
--   public.search_crm_donors, public.crm_donor_text_page,
--   public.missionary_workspace_follower_requests, and
--   tenant_guard.approve_and_post_staged_gift.
--   Metadata-only DDL; no table rewrites; SET LOCAL lock_timeout = '5s'.
-- Recovery check (ledger version 20261201000300; returns one boolean, false
--   before commit and true after; second-run replay stops at CREATE VIEW with
--   ERROR: 42P07: relation "posted_gift_effective_lines" already exists):
--   SELECT (
--     to_regclass('public.posted_gift_effective_lines') IS NOT NULL
--     AND to_regprocedure('public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)') IS NOT NULL
--     AND to_regprocedure('public.posted_gift_anonymity_for_staff(uuid[])') IS NOT NULL
--     AND to_regprocedure('public.posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)') IS NOT NULL
--     AND to_regprocedure('public.crm_donor_posted_summaries(uuid,uuid[])') IS NOT NULL
--     AND to_regprocedure('public.crm_donors_list(uuid)') IS NOT NULL
--     AND to_regprocedure('public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)') IS NOT NULL
--     AND to_regprocedure('public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)') IS NOT NULL
--     AND to_regprocedure('public.release_unstarted_receipt_snapshot_claim(uuid,uuid,uuid)') IS NOT NULL
--     AND to_regprocedure('public.claim_contribution_refund_attempt_locked(uuid,uuid,bigint,text,uuid,uuid,text)') IS NOT NULL
--     AND to_regprocedure('public.finalize_contribution_refund_attempt_locked(uuid,text,timestamptz,jsonb,text)') IS NOT NULL
--     AND to_regprocedure('public.release_contribution_refund_claim_locked(uuid,text,timestamptz,uuid)') IS NOT NULL
--     AND to_regprocedure('public.converge_contribution_refund_attempt_locked(uuid,uuid,jsonb,uuid)') IS NOT NULL
--     AND to_regprocedure('public.apply_contribution_adjustment_locked(uuid,uuid,text,jsonb,text,uuid,text,text,text,uuid,uuid,text)') IS NOT NULL
--   ) AS applied;
--   Then follow docs/ops/release-job.md ("If the migration committed but its
--   ledger row is missing") with version 20261201000300.
-- Guarded Down (manual rollback only; directly runnable SQL, no loops):
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- DROP FUNCTION IF EXISTS public.apply_contribution_adjustment_locked(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, TEXT, TEXT, UUID, UUID, TEXT);
-- DROP FUNCTION IF EXISTS public.converge_contribution_refund_attempt_locked(UUID, UUID, JSONB, UUID);
-- DROP FUNCTION IF EXISTS public.release_contribution_refund_claim_locked(UUID, TEXT, TIMESTAMPTZ, UUID);
-- DROP FUNCTION IF EXISTS public.finalize_contribution_refund_attempt_locked(UUID, TEXT, TIMESTAMPTZ, JSONB, TEXT);
-- DROP FUNCTION IF EXISTS public.claim_contribution_refund_attempt_locked(UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT);
-- DROP FUNCTION IF EXISTS public.release_unstarted_receipt_snapshot_claim(UUID, UUID, UUID);
-- DROP FUNCTION IF EXISTS public.check_correction_receipt_claim_current(UUID, UUID, UUID, UUID);
-- DROP FUNCTION IF EXISTS public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER);
-- DROP FUNCTION IF EXISTS public.posted_gift_anonymity_for_staff(UUID[]);
--
-- DROP FUNCTION IF EXISTS public.search_crm_donors(uuid, text);
-- CREATE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
-- RETURNS TABLE (
--   tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid,
--   name text, email text, phone text, avatar_url text,
--   location text, type text, status text, total_given bigint,
--   last_gift_date timestamptz, tags text[], organization text, title text,
--   notes text, created_at timestamptz, updated_at timestamptz,
--   ministry_assignment_id uuid
-- )
-- LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
-- BEGIN ATOMIC
--   SELECT d.tenant_id, d.id, d.profile_id, d.missionary_id, d.name,
--          d.email, d.phone, d.avatar_url, d.location, d.type,
--          d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
--          d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
--     FROM public.donors d
--    WHERE d.tenant_id = p_tenant_id
--      AND d.tenant_id = (SELECT authz.current_tenant_id())
--      AND (SELECT authz.assignment_is('staff'))
--      AND (pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
--        OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
--        OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
--        OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%');
-- END;
-- REVOKE ALL ON FUNCTION public.search_crm_donors(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid,text) TO authenticated;
-- ALTER FUNCTION public.search_crm_donors(uuid, text) OWNER TO postgres;
--
-- CREATE OR REPLACE FUNCTION public.crm_donor_text_page(
--   p_tenant_id uuid, p_column text, p_descending boolean, p_limit integer
-- )
-- RETURNS SETOF public.donors
-- LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
-- AS $$
-- DECLARE
--   sort_direction text := CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END;
-- BEGIN
--   IF p_column IS NULL OR p_column NOT IN ('name', 'type', 'status')
--      OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
--     RAISE EXCEPTION 'Invalid CRM page order or limit' USING ERRCODE = '22023';
--   END IF;
--   IF p_tenant_id IS DISTINCT FROM (SELECT authz.current_tenant_id())
--      OR NOT COALESCE((SELECT authz.assignment_is('staff')), false) THEN
--     RETURN;
--   END IF;
--
--   -- The best N from the union must be in the best N of one of its two
--   -- ranges. Keep both limits inside the query so the ordinary range can
--   -- stop at its Nth index entry even when the tenant has very long keys.
--   RETURN QUERY EXECUTE format($page$
--     WITH scoped AS NOT MATERIALIZED (
--       SELECT d.* FROM public.donors d WHERE d.tenant_id = $1
--     ), oversized AS MATERIALIZED (
--       SELECT * FROM scoped
--        WHERE GREATEST(octet_length(name), octet_length(type), octet_length(status), 0) > 1536
--     )
--     SELECT candidates.* FROM (
--       (SELECT * FROM scoped
--         WHERE GREATEST(octet_length(name), octet_length(type), octet_length(status), 0) <= 1536
--         ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
--       UNION ALL
--       (SELECT * FROM oversized
--         ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
--     ) candidates
--     ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2
--   $page$, p_column, sort_direction) USING p_tenant_id, p_limit;
-- END;
-- $$;
-- REVOKE ALL ON FUNCTION public.crm_donor_text_page(uuid,text,boolean,integer) FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.crm_donor_text_page(uuid,text,boolean,integer) TO authenticated;
-- ALTER FUNCTION public.crm_donor_text_page(uuid, text, boolean, integer) OWNER TO postgres;
--
-- DROP FUNCTION IF EXISTS public.crm_donors_list(UUID);
-- DROP FUNCTION IF EXISTS public.crm_donor_posted_summaries(UUID, UUID[]);
--
-- CREATE OR REPLACE FUNCTION public.missionary_workspace_follower_requests(p_tenant_id UUID, p_assignment_id UUID)
-- RETURNS TABLE (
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
-- SECURITY INVOKER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
-- BEGIN
--   IF v_worker IS NULL THEN
--     RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
--       USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
--   END IF;
--   RETURN QUERY
--   SELECT request.id, request.donor_id, request.status, request.access_level,
--          request.created_at, request.updated_at,
--          donor.name, donor.avatar_url, donor.total_given,
--          donor.giving_preferences, public.donor_is_restricted_party(donor)
--     FROM public.follower_requests AS request
--     JOIN public.donors AS donor
--       ON donor.id = request.donor_id
--      AND donor.tenant_id = request.tenant_id
--    WHERE request.tenant_id = p_tenant_id
--      AND request.ministry_assignment_id = v_worker;
-- END;
-- $$;
-- ALTER FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) TO service_role;
--
-- CREATE OR REPLACE FUNCTION public.line_based_gift_lines(
--   p_tenant_id UUID,
--   p_donation_ids UUID[]
-- )
-- RETURNS TABLE (
--   donation_id UUID,
--   line_number INTEGER,
--   fund_id UUID,
--   fund_name TEXT,
--   missionary_id UUID,
--   worker_public_name TEXT,
--   is_fee_cover BOOLEAN,
--   amount BIGINT
-- )
-- LANGUAGE sql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $fn$
--   SELECT l.donation_id,
--          l.line_number,
--          l.fund_id,
--          f.name,
--          l.missionary_id,
--          CASE WHEN l.missionary_id IS NOT NULL
--               THEN private.worker_public_name_for(l.tenant_id, l.missionary_id) END,
--          l.is_fee_cover,
--          l.amount
--     FROM public.donation_intake_lines AS l
--     LEFT JOIN public.funds AS f
--       ON f.tenant_id = l.tenant_id
--      AND f.id = l.fund_id
--    WHERE l.tenant_id = p_tenant_id
--      AND l.donation_id = ANY (p_donation_ids)
--    ORDER BY l.donation_id, l.line_number;
-- $fn$;
--
-- ALTER FUNCTION public.line_based_gift_lines(UUID, UUID[]) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.line_based_gift_lines(UUID, UUID[])
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(UUID, UUID[]) TO service_role;
--
-- CREATE OR REPLACE FUNCTION public.admin_contributions_summary(p_tenant_id UUID)
-- RETURNS TABLE (
--     total_received BIGINT,
--     successful_count BIGINT,
--     pending_amount BIGINT,
--     pending_count BIGINT,
--     average_gift NUMERIC,
--     recurring_count BIGINT
-- )
-- LANGUAGE sql
-- STABLE
-- SET search_path = ''
-- AS $$
--   SELECT
--     COALESCE(SUM(amount) FILTER (WHERE status IN ('completed', 'succeeded', 'success')), 0)::BIGINT AS total_received,
--     COUNT(*) FILTER (WHERE status IN ('completed', 'succeeded', 'success'))::BIGINT AS successful_count,
--     COALESCE(SUM(amount) FILTER (WHERE status IN ('pending', 'processing')), 0)::BIGINT AS pending_amount,
--     COUNT(*) FILTER (WHERE status IN ('pending', 'processing'))::BIGINT AS pending_count,
--     COALESCE(AVG(amount) FILTER (WHERE status IN ('completed', 'succeeded', 'success')), 0)::NUMERIC AS average_gift,
--     COUNT(*) FILTER (WHERE COALESCE(is_recurring, FALSE) OR donation_type = 'recurring')::BIGINT AS recurring_count
--   FROM public.donations
--   WHERE tenant_id = p_tenant_id
--     AND (intake_format <> 'line_based'
--          OR status IN ('processing', 'completed', 'failed', 'refunded'));
-- $$;
-- ALTER FUNCTION public.admin_contributions_summary(UUID) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.admin_contributions_summary(UUID)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.admin_contributions_summary(UUID) TO service_role;
--
-- CREATE OR REPLACE FUNCTION public.donor_portal_login_lifetime(
--   p_tenant_id UUID,
--   p_donor_id UUID,
--   p_login_id UUID
-- )
-- RETURNS TABLE (
--   given_cents BIGINT,
--   gift_count BIGINT
-- )
-- LANGUAGE sql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $fn$
--   SELECT COALESCE(pg_catalog.sum(d.amount), 0)::BIGINT,
--          pg_catalog.count(*)::BIGINT
--     FROM public.donations AS d
--    WHERE d.tenant_id = p_tenant_id
--      AND (d.donor_id = p_donor_id
--           OR (d.donor_id IS NULL
--               AND d.intake_format = 'line_based'
--               AND EXISTS (
--                 SELECT 1
--                   FROM public.donation_intake_contacts AS c
--                  WHERE c.tenant_id = d.tenant_id
--                    AND c.donation_id = d.id
--                    AND c.actor_user_id = p_login_id
--               )))
--      AND pg_catalog.lower(d.status) IN ('completed', 'succeeded', 'success')
--      AND (d.intake_format <> 'line_based' OR d.status = 'completed');
-- $fn$;
--
-- ALTER FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) TO service_role;
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(
--   p_tenant_id UUID,
--   p_staged_gift_id UUID,
--   p_expected_updated_at TIMESTAMPTZ,
--   p_idempotency_key UUID,
--   p_reason TEXT
-- )
-- RETURNS JSONB
-- LANGUAGE plpgsql
-- VOLATILE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_tenant_status TEXT;
--   v_assignment RECORD;
--   v_assignment_found BOOLEAN;
--   v_capability_held BOOLEAN;
--   v_reason TEXT;
--   v_key TEXT;
--   v_payload JSONB;
--   v_digest TEXT;
--   v_reason_digest TEXT;
--   v_donation_id UUID;
--   v_donation RECORD;
--   v_gift RECORD;
--   v_gift_found BOOLEAN;
--   v_log RECORD;
--   v_entity RECORD;
--   v_donor RECORD;
--   v_alloc RECORD;
--   v_fund_name TEXT;
--   v_label TEXT;
--   v_line_count BIGINT;
--   v_line_total BIGINT;
--   v_fee_total BIGINT;
--   v_lines_snapshot JSONB;
--   v_eligibility TEXT;
--   v_ineligibility TEXT;
--   v_gift_date DATE;
--   v_now TIMESTAMPTZ;
--   v_profile_id UUID;
--   v_posted_gift_id UUID;
--   v_receipt_fact_id UUID;
--   v_receipt_number BIGINT;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');
--
--   IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--     RAISE EXCEPTION 'read_committed_required'
--       USING ERRCODE = '25001';
--   END IF;
--
--   v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
--
--   SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
--     INTO v_assignment
--     FROM authz.memberships AS m
--    WHERE m.tenant_id = v_ctx.tenant_id
--      AND m.id = v_ctx.assignment_id
--      FOR SHARE;
--   v_assignment_found := FOUND;
--
--   v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));
--
--   IF (v_tenant_status = 'active') IS NOT TRUE
--      OR (
--        v_assignment_found
--        AND v_assignment.user_id = v_ctx.actor_id
--        AND v_assignment.tenant_id = v_ctx.tenant_id
--        AND v_assignment.is_active
--        AND v_assignment.revoked_at IS NULL
--      ) IS NOT TRUE
--      OR v_capability_held IS NOT TRUE THEN
--     RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
--       USING ERRCODE = '42501';
--   END IF;
--
--   v_reason := pg_catalog.btrim(
--     COALESCE(p_reason, ''),
--     E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
--   );
--   IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
--     RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_staged_gift_id IS NULL
--      OR p_expected_updated_at IS NULL
--      OR p_idempotency_key IS NULL THEN
--     RAISE EXCEPTION 'staged_gift_approve_input_invalid'
--       USING ERRCODE = '22023';
--   END IF;
--
--   v_key := p_idempotency_key::TEXT;
--   v_payload := pg_catalog.jsonb_build_object(
--     'staged_gift_id', p_staged_gift_id,
--     'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
--     'reason', v_reason
--   );
--   v_digest := pg_catalog.encode(
--     pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
--     'hex'
--   );
--   v_reason_digest := pg_catalog.encode(
--     pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
--     'hex'
--   );
--
--   SELECT g.donation_id
--     INTO v_donation_id
--     FROM public.staged_gifts AS g
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id;
--
--   IF NOT FOUND THEN
--     IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
--       RAISE EXCEPTION 'legacy_staged_gift_refused'
--         USING ERRCODE = '23514';
--     END IF;
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT d.id,
--          d.status,
--          d.amount,
--          d.currency,
--          d.legal_entity_id,
--          d.payment_account_binding_id,
--          d.provider_account_ref,
--          d.livemode,
--          d.stripe_payment_intent_id,
--          d.is_anonymous,
--          d.gift_date,
--          d.created_at,
--          d.refund_amount,
--          d.site_id,
--          d.entry_surface,
--          d.source_code_id
--     INTO v_donation
--     FROM public.donations AS d
--    WHERE d.tenant_id = v_ctx.tenant_id
--      AND d.id = v_donation_id
--      FOR NO KEY UPDATE;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT g.id,
--          g.donation_id,
--          g.donor_id,
--          g.legal_entity_id,
--          g.amount,
--          g.currency,
--          g.status,
--          g.updated_at
--     INTO v_gift
--     FROM public.staged_gifts AS g
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id
--      FOR UPDATE;
--   v_gift_found := FOUND;
--
--   IF NOT v_gift_found THEN
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
--     INTO v_log
--     FROM public.crm_command_logs AS l
--    WHERE l.tenant_id = v_ctx.tenant_id
--      AND l.idempotency_key = v_key;
--
--   IF FOUND THEN
--     IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
--        OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
--        OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
--        OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
--       RAISE EXCEPTION 'approve_idempotency_key_conflict'
--         USING ERRCODE = '23505';
--     END IF;
--
--     RETURN pg_catalog.jsonb_build_object(
--       'tenant_id', tenant_guard.current_tenant_id(),
--       'staged_gift_id', p_staged_gift_id,
--       'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
--       'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
--       'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
--       'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
--       'duplicate', true
--     );
--   END IF;
--
--   IF v_gift.status = 'posted'
--      OR EXISTS (
--        SELECT 1
--          FROM public.posted_gifts AS pg
--         WHERE pg.tenant_id = v_ctx.tenant_id
--           AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
--      ) THEN
--     RAISE EXCEPTION 'staged_gift_already_posted'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_gift.status IN ('refunded', 'voided', 'failed')
--      OR v_donation.status = 'refunded'
--      OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
--     RAISE EXCEPTION 'staged_gift_refunded_or_closed'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_donation.status IS DISTINCT FROM 'completed' THEN
--     RAISE EXCEPTION 'staged_gift_unpaid'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
--     RAISE EXCEPTION 'staged_gift_stale_revision'
--       USING ERRCODE = '40001';
--   END IF;
--
--   IF v_gift.donor_id IS NULL THEN
--     RAISE EXCEPTION 'staged_gift_donor_required'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--       FROM public.staged_gift_holds AS h
--      WHERE h.tenant_id = v_ctx.tenant_id
--        AND h.staged_gift_id = p_staged_gift_id
--        AND h.resolved_at IS NULL
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_held'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--       FROM public.contribution_refund_attempts AS r
--      WHERE r.tenant_id = v_ctx.tenant_id
--        AND r.donation_id = v_donation.id
--        AND (
--          r.state = 'claimed'
--          OR (r.state = 'finalized' AND r.provider_outcome ->> 'status' = 'pending')
--        )
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_refund_reserved'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF (
--     v_donation.stripe_payment_intent_id IS NOT NULL
--     AND EXISTS (
--       SELECT 1
--         FROM public.stripe_connect_events AS e
--        WHERE e.tenant_id = v_ctx.tenant_id
--          AND e.processing_status NOT IN ('processed', 'ignored')
--          AND e.provider_account_id = v_donation.provider_account_ref
--          AND e.livemode = v_donation.livemode
--          AND (
--            e.event_type LIKE 'charge.refund%'
--            OR e.event_type LIKE 'refund.%'
--            OR e.event_type LIKE 'charge.dispute.%'
--          )
--          AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
--     )
--   ) OR EXISTS (
--     SELECT 1
--       FROM public.mission_control_task_links AS l
--       JOIN public.mission_control_tasks AS t
--         ON t.id = l.task_id
--        AND t.tenant_id = v_ctx.tenant_id
--      WHERE l.tenant_id = v_ctx.tenant_id
--        AND l.record_type = 'donation'
--        AND l.record_id = v_donation.id::TEXT
--        AND t.issue_type = 'payment_event_deferred'
--        AND t.status NOT IN ('resolved', 'closed', 'completed')
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_deferred_event'
--       USING ERRCODE = '23514';
--   END IF;
--
--   SELECT pg_catalog.count(*),
--          COALESCE(pg_catalog.sum(a.amount), 0),
--          COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
--     INTO v_line_count, v_line_total, v_fee_total
--     FROM public.staged_gift_allocations AS a
--    WHERE a.tenant_id = v_ctx.tenant_id
--      AND a.staged_gift_id = p_staged_gift_id;
--
--   IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
--     RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
--       USING ERRCODE = '23514';
--   END IF;
--
--   SELECT le.legal_name, le.country_code, le.tax_id
--     INTO v_entity
--     FROM public.legal_entities AS le
--    WHERE le.tenant_id = v_ctx.tenant_id
--      AND le.id = v_gift.legal_entity_id;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'legal_entity_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT dn.name, dn.address
--     INTO v_donor
--     FROM public.donors AS dn
--    WHERE dn.tenant_id = v_ctx.tenant_id
--      AND dn.id = v_gift.donor_id;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'donor_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   IF v_entity.country_code IS DISTINCT FROM 'US' THEN
--     v_eligibility := 'issuer_not_supported';
--     v_ineligibility := 'issuer_not_supported';
--   ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
--     v_eligibility := 'issuer_tax_id_missing';
--     v_ineligibility := 'issuer_tax_id_missing';
--   ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
--     v_eligibility := 'donor_legal_name_missing';
--     v_ineligibility := 'donor_legal_name_missing';
--   ELSE
--     v_eligibility := 'eligible';
--     v_ineligibility := NULL;
--   END IF;
--
--   v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
--   v_now := pg_catalog.clock_timestamp();
--   v_profile_id := private.caller_profile_id();
--
--   INSERT INTO public.posted_gifts (
--     tenant_id,
--     donation_id,
--     staged_gift_id,
--     source_occurrence_key,
--     posting_kind,
--     donor_id,
--     legal_entity_id,
--     payment_account_binding_id,
--     is_anonymous,
--     amount,
--     fee_cover_amount_cents,
--     currency,
--     gift_date,
--     site_id,
--     entry_surface,
--     source_code_id,
--     recorded_outside_asym,
--     import_batch_id,
--     receipt_eligibility,
--     receipt_ineligibility_reason,
--     posted_by_mode,
--     posted_by_user_id,
--     posted_by_assignment_id,
--     auto_posting_policy_version,
--     posted_at
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_donation.id,
--     p_staged_gift_id,
--     'donation:' || v_donation.id::TEXT,
--     'online_intake',
--     v_gift.donor_id,
--     v_gift.legal_entity_id,
--     v_donation.payment_account_binding_id,
--     COALESCE(v_donation.is_anonymous, false),
--     v_gift.amount,
--     v_fee_total,
--     v_gift.currency,
--     v_gift_date,
--     v_donation.site_id,
--     v_donation.entry_surface,
--     v_donation.source_code_id,
--     false,
--     NULL,
--     v_eligibility,
--     v_ineligibility,
--     'human',
--     v_ctx.actor_id,
--     v_ctx.assignment_id,
--     NULL,
--     v_now
--   )
--   RETURNING id INTO v_posted_gift_id;
--
--   INSERT INTO public.posted_gift_lines (
--     tenant_id,
--     posted_gift_id,
--     legal_entity_id,
--     currency,
--     line_number,
--     fund_id,
--     missionary_id,
--     is_fee_cover,
--     amount
--   )
--   SELECT v_ctx.tenant_id,
--          v_posted_gift_id,
--          v_gift.legal_entity_id,
--          v_gift.currency,
--          a.line_number,
--          a.fund_id,
--          a.missionary_id,
--          a.is_fee_cover,
--          a.amount
--     FROM public.staged_gift_allocations AS a
--    WHERE a.tenant_id = v_ctx.tenant_id
--      AND a.staged_gift_id = p_staged_gift_id
--    ORDER BY a.line_number;
--
--   v_receipt_fact_id := NULL;
--   v_receipt_number := NULL;
--
--   IF v_eligibility = 'eligible' THEN
--     v_lines_snapshot := '[]'::JSONB;
--     FOR v_alloc IN
--       SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
--         FROM public.staged_gift_allocations AS a
--        WHERE a.tenant_id = v_ctx.tenant_id
--          AND a.staged_gift_id = p_staged_gift_id
--        ORDER BY a.line_number
--     LOOP
--       IF v_alloc.fund_id IS NOT NULL THEN
--         SELECT f.name
--           INTO v_fund_name
--           FROM public.funds AS f
--          WHERE f.tenant_id = v_ctx.tenant_id
--            AND f.id = v_alloc.fund_id;
--         v_label := v_fund_name;
--       ELSE
--         v_label := private.worker_public_name_in_tenant(v_ctx.tenant_id, v_alloc.missionary_id);
--       END IF;
--
--       v_lines_snapshot := v_lines_snapshot || pg_catalog.jsonb_build_array(
--         pg_catalog.jsonb_build_object(
--           'line_number', v_alloc.line_number,
--           'amount_cents', v_alloc.amount,
--           'is_fee_cover', v_alloc.is_fee_cover,
--           'fund_id', v_alloc.fund_id,
--           'missionary_id', v_alloc.missionary_id,
--           'label', v_label
--         )
--       );
--     END LOOP;
--
--     INSERT INTO public.legal_entity_receipt_sequences (
--       tenant_id,
--       legal_entity_id,
--       next_number,
--       updated_at
--     )
--     VALUES (
--       v_ctx.tenant_id,
--       v_gift.legal_entity_id,
--       2,
--       v_now
--     )
--     ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
--       SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
--           updated_at = v_now
--     RETURNING next_number - 1 INTO v_receipt_number;
--
--     INSERT INTO public.gift_receipt_facts (
--       tenant_id,
--       posted_gift_id,
--       legal_entity_id,
--       donor_id,
--       receipt_number,
--       facts_version,
--       fact_reason,
--       donor_legal_name,
--       donor_address,
--       issuer_legal_name,
--       issuer_country_code,
--       issuer_tax_id,
--       currency,
--       gift_date,
--       total_amount_cents,
--       tax_deductible_amount_cents,
--       lines_snapshot,
--       issued_at
--     )
--     VALUES (
--       v_ctx.tenant_id,
--       v_posted_gift_id,
--       v_gift.legal_entity_id,
--       v_gift.donor_id,
--       v_receipt_number,
--       1,
--       'initial',
--       pg_catalog.btrim(v_donor.name),
--       v_donor.address,
--       v_entity.legal_name,
--       v_entity.country_code,
--       v_entity.tax_id,
--       v_gift.currency,
--       v_gift_date,
--       v_gift.amount,
--       v_gift.amount,
--       v_lines_snapshot,
--       v_now
--     )
--     RETURNING id INTO v_receipt_fact_id;
--   END IF;
--
--   UPDATE public.staged_gifts AS g
--      SET status = 'posted',
--          posted_at = v_now,
--          posted_by_profile_id = v_profile_id,
--          reviewed_at = COALESCE(g.reviewed_at, v_now),
--          reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
--          updated_at = v_now
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id;
--
--   INSERT INTO public.crm_command_logs (
--     tenant_id,
--     actor_user_id,
--     actor_profile_id,
--     action,
--     resource_type,
--     resource_id,
--     idempotency_key,
--     status,
--     command_payload,
--     result_summary
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_ctx.actor_id,
--     v_profile_id,
--     'contributions.staged_gift.approve_and_post',
--     'staged_gift',
--     p_staged_gift_id::TEXT,
--     v_key,
--     'succeeded',
--     pg_catalog.jsonb_build_object('sha256', v_digest),
--     pg_catalog.jsonb_build_object(
--       'posted_gift_id', v_posted_gift_id,
--       'receipt_eligibility', v_eligibility,
--       'receipt_fact_id', v_receipt_fact_id,
--       'receipt_number', v_receipt_number
--     )
--   );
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
--     v_ctx.tenant_id,
--     v_ctx.actor_id,
--     'staged_gift_posted',
--     'posted_gift',
--     v_posted_gift_id::TEXT,
--     pg_catalog.jsonb_build_object(
--       'assignment_id', v_ctx.assignment_id,
--       'staged_gift_id', p_staged_gift_id,
--       'receipt_eligibility', v_eligibility,
--       'receipt_fact_id', v_receipt_fact_id,
--       'receipt_number', v_receipt_number,
--       'reason_sha256', v_reason_digest
--     )
--   );
--
--   RETURN pg_catalog.jsonb_build_object(
--     'tenant_id', tenant_guard.current_tenant_id(),
--     'staged_gift_id', p_staged_gift_id,
--     'posted_gift_id', v_posted_gift_id,
--     'receipt_eligibility', v_eligibility,
--     'receipt_fact_id', v_receipt_fact_id,
--     'receipt_number', v_receipt_number,
--     'duplicate', false
--   );
-- END;
-- $$;
-- REVOKE ALL ON FUNCTION tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
--   TO authenticated;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE);
-- DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE);
-- DROP VIEW IF EXISTS public.posted_gift_effective_lines;
--
-- SELECT pg_notify('pgrst', 'reload schema');
-- COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE VIEW public.posted_gift_effective_lines AS
WITH line_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         e.posted_gift_line_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NOT NULL
   GROUP BY e.tenant_id, e.posted_gift_id, e.posted_gift_line_id
),
gift_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NULL
   GROUP BY e.tenant_id, e.posted_gift_id
),
non_fee_lines AS (
  SELECT g.tenant_id,
         g.id AS posted_gift_id,
         l.id AS posted_gift_line_id,
         l.line_number,
         l.fund_id,
         l.missionary_id,
         g.legal_entity_id,
         g.donor_id,
         g.gift_date,
         g.currency,
         g.recorded_outside_asym,
         GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))::BIGINT AS line_after_direct_cents,
         COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
    FROM public.posted_gifts AS g
    JOIN public.posted_gift_lines AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
    LEFT JOIN line_entries AS le
      ON le.tenant_id = l.tenant_id
     AND le.posted_gift_id = l.posted_gift_id
     AND le.posted_gift_line_id = l.id
    LEFT JOIN gift_entries AS ge
      ON ge.tenant_id = g.tenant_id
     AND ge.posted_gift_id = g.id
   WHERE NOT l.is_fee_cover
),
weighted AS (
  SELECT n.*,
         pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT AS gift_base_cents,
         GREATEST(
           0::BIGINT,
           pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT + n.gift_delta_cents
         )::BIGINT AS gift_target_cents
    FROM non_fee_lines AS n
),
allocated AS (
  SELECT w.*,
         CASE
           WHEN w.gift_delta_cents = 0 THEN w.line_after_direct_cents
           WHEN w.gift_base_cents <= 0 THEN 0::BIGINT
           ELSE pg_catalog.floor(
             (w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC) / w.gift_base_cents::NUMERIC
           )::BIGINT
         END AS base_share_cents,
         CASE
           WHEN w.gift_delta_cents = 0 OR w.gift_base_cents <= 0 THEN 0::NUMERIC
           ELSE pg_catalog.mod(
             w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC,
             w.gift_base_cents::NUMERIC
           )
         END AS share_remainder
    FROM weighted AS w
),
ranked AS (
  SELECT a.*,
         (a.gift_target_cents - pg_catalog.sum(a.base_share_cents) OVER (PARTITION BY a.tenant_id, a.posted_gift_id))::BIGINT AS leftover_cents,
         pg_catalog.row_number() OVER (
           PARTITION BY a.tenant_id, a.posted_gift_id
           ORDER BY a.share_remainder DESC, a.line_after_direct_cents DESC, a.line_number ASC
         ) AS share_rank
    FROM allocated AS a
)
SELECT r.tenant_id,
       r.posted_gift_id,
       r.fund_id,
       r.missionary_id,
       r.legal_entity_id,
       r.donor_id,
       r.gift_date,
       r.currency,
       CASE
         WHEN r.gift_delta_cents = 0 THEN r.line_after_direct_cents
         WHEN r.gift_base_cents <= 0 THEN 0::BIGINT
         WHEN r.share_rank <= r.leftover_cents THEN (r.base_share_cents + 1::BIGINT)::BIGINT
         ELSE r.base_share_cents
       END AS effective_amount_cents,
       r.recorded_outside_asym
  FROM ranked AS r;

ALTER VIEW public.posted_gift_effective_lines OWNER TO postgres;
REVOKE ALL ON TABLE public.posted_gift_effective_lines
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.posted_gift_effective_lines_for_staff(
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         v.recorded_outside_asym
    FROM public.posted_gift_effective_lines AS v
   WHERE v.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.staff_read())
     AND (p_donor_id IS NULL OR v.donor_id = p_donor_id)
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

ALTER FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE) TO authenticated;

CREATE FUNCTION public.posted_gift_anonymity_for_staff(
  p_posted_gift_ids UUID[]
)
RETURNS TABLE (
  posted_gift_id UUID,
  is_anonymous BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT g.id AS posted_gift_id,
         g.is_anonymous
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.staff_read())
     AND g.id = ANY(COALESCE(p_posted_gift_ids, ARRAY[]::UUID[]));
$fn$;

ALTER FUNCTION public.posted_gift_anonymity_for_staff(UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_anonymity_for_staff(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_anonymity_for_staff(UUID[]) TO authenticated;

CREATE FUNCTION public.posted_gift_effective_lines_for_tenant(
  p_tenant_id UUID,
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  donation_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  is_anonymous BOOLEAN,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  fee_cover_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN,
  posted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         g.donation_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         g.is_anonymous,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         g.fee_cover_amount_cents,
         v.recorded_outside_asym,
         g.posted_at
    FROM public.posted_gift_effective_lines AS v
    JOIN public.posted_gifts AS g
      ON g.tenant_id = v.tenant_id
     AND g.id = v.posted_gift_id
   WHERE v.tenant_id = p_tenant_id
     AND (p_donor_id IS NULL OR v.donor_id = p_donor_id)
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

ALTER FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE) TO service_role;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(
  p_tenant_id UUID,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  line_number INTEGER,
  fund_id UUID,
  fund_name TEXT,
  missionary_id UUID,
  worker_public_name TEXT,
  is_fee_cover BOOLEAN,
  amount BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH requested AS (
    SELECT DISTINCT id AS donation_id
      FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
  ),
  posted_hits AS (
    SELECT g.donation_id, g.id AS posted_gift_id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
  ),
  staged_hits AS (
    SELECT sg.donation_id, sg.id AS staged_gift_id
      FROM public.staged_gifts AS sg
      JOIN requested AS r
        ON r.donation_id = sg.donation_id
     WHERE sg.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = sg.donation_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_allocations AS sa
          WHERE sa.tenant_id = p_tenant_id
            AND sa.staged_gift_id = sg.id
       )
  ),
  combined AS (
    SELECT ph.donation_id,
           pl.line_number,
           pl.fund_id,
           f.name AS fund_name,
           pl.missionary_id,
           CASE
             WHEN pl.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
           END AS worker_public_name,
           pl.is_fee_cover,
           pl.amount
      FROM posted_hits AS ph
      JOIN public.posted_gift_lines AS pl
        ON pl.tenant_id = p_tenant_id
       AND pl.posted_gift_id = ph.posted_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = pl.fund_id

    UNION ALL

    SELECT sh.donation_id,
           COALESCE(
             sa.line_number,
             pg_catalog.row_number() OVER (
               PARTITION BY sh.donation_id
               ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
             )::INTEGER
           ) AS line_number,
           sa.fund_id,
           f.name AS fund_name,
           sa.missionary_id,
           CASE
             WHEN sa.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
           END AS worker_public_name,
           COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
           sa.amount
      FROM staged_hits AS sh
      JOIN public.staged_gift_allocations AS sa
        ON sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = sh.staged_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = sa.fund_id

    UNION ALL

    SELECT l.donation_id,
           l.line_number,
           l.fund_id,
           f.name AS fund_name,
           l.missionary_id,
           CASE
             WHEN l.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
           END AS worker_public_name,
           l.is_fee_cover,
           l.amount
      FROM public.donation_intake_lines AS l
      JOIN requested AS r
        ON r.donation_id = l.donation_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
     WHERE l.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = l.donation_id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM staged_hits AS sh
          WHERE sh.donation_id = l.donation_id
       )
  )
  SELECT c.donation_id,
         c.line_number,
         c.fund_id,
         c.fund_name,
         c.missionary_id,
         c.worker_public_name,
         c.is_fee_cover,
         c.amount
    FROM combined AS c
   ORDER BY c.donation_id, c.line_number;
$fn$;

ALTER FUNCTION public.line_based_gift_lines(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.line_based_gift_lines(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(UUID, UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.donor_portal_login_lifetime(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_login_id UUID
)
RETURNS TABLE (
  given_cents BIGINT,
  gift_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH legacy_settled AS (
    SELECT COALESCE(pg_catalog.sum(d.amount), 0)::BIGINT AS given_cents,
           pg_catalog.count(*)::BIGINT AS gift_count
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.donor_id = p_donor_id
       AND d.intake_format <> 'line_based'
       AND pg_catalog.lower(d.status) IN ('completed', 'succeeded', 'success')
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           CASE
             WHEN COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT > 0
             THEN (
               COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT
               + COALESCE(g.fee_cover_amount_cents, 0)::BIGINT
             )::BIGINT
             ELSE 0::BIGINT
           END AS gift_cents
      FROM public.posted_gift_effective_lines AS v
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v.tenant_id
       AND g.id = v.posted_gift_id
     WHERE v.tenant_id = p_tenant_id
       AND v.donor_id = p_donor_id
     GROUP BY v.posted_gift_id, g.fee_cover_amount_cents
  ),
  posted_settled AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS given_cents,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS gift_count
      FROM posted_per_gift AS p
  )
  SELECT (l.given_cents + p.given_cents)::BIGINT AS given_cents,
         (l.gift_count + p.gift_count)::BIGINT AS gift_count
    FROM legacy_settled AS l
   CROSS JOIN posted_settled AS p;
$fn$;

ALTER FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_contributions_summary(p_tenant_id UUID)
RETURNS TABLE (
  total_received BIGINT,
  successful_count BIGINT,
  pending_amount BIGINT,
  pending_count BIGINT,
  average_gift NUMERIC,
  recurring_count BIGINT
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
  WITH donation_stats AS (
    SELECT
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE d.intake_format <> 'line_based'
            AND d.status IN ('completed', 'succeeded', 'success')
        ),
        0
      )::BIGINT AS legacy_received,
      pg_catalog.count(*) FILTER (
        WHERE d.intake_format <> 'line_based'
          AND d.status IN ('completed', 'succeeded', 'success')
      )::BIGINT AS legacy_count,
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
             OR (d.intake_format = 'line_based' AND d.status = 'processing')
        ),
        0
      )::BIGINT AS pending_amount,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
           OR (d.intake_format = 'line_based' AND d.status = 'processing')
      )::BIGINT AS pending_count,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' OR d.status IN ('processing', 'completed', 'failed', 'refunded'))
          AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
      )::BIGINT AS recurring_count
    FROM public.donations AS d
    WHERE d.tenant_id = p_tenant_id
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT AS gift_cents
      FROM public.posted_gift_effective_lines_for_tenant(p_tenant_id) AS v
     GROUP BY v.posted_gift_id
  ),
  posted_stats AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS posted_received,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS posted_count
      FROM posted_per_gift AS p
  )
  SELECT (d.legacy_received + p.posted_received)::BIGINT AS total_received,
         (d.legacy_count + p.posted_count)::BIGINT AS successful_count,
         d.pending_amount,
         d.pending_count,
         CASE
           WHEN (d.legacy_count + p.posted_count) > 0
           THEN ((d.legacy_received + p.posted_received)::NUMERIC / (d.legacy_count + p.posted_count)::NUMERIC)
           ELSE 0::NUMERIC
         END AS average_gift,
         d.recurring_count
    FROM donation_stats AS d
   CROSS JOIN posted_stats AS p;
$fn$;

ALTER FUNCTION public.admin_contributions_summary(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_contributions_summary(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_contributions_summary(UUID) TO service_role;

CREATE FUNCTION public.crm_donor_posted_summaries(
  p_tenant_id UUID,
  p_donor_ids UUID[]
)
RETURNS TABLE (
  donor_id UUID,
  posted_cents BIGINT,
  last_posted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH target_gifts AS (
    SELECT g.tenant_id,
           g.id AS posted_gift_id,
           g.donor_id,
           g.gift_date
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND g.donor_id = ANY(COALESCE(p_donor_ids, ARRAY[]::UUID[]))
  ),
  line_entries AS (
    SELECT e.posted_gift_id,
           e.posted_gift_line_id,
           COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = tg.tenant_id
       AND e.posted_gift_id = tg.posted_gift_id
     WHERE e.posted_gift_line_id IS NOT NULL
     GROUP BY e.posted_gift_id, e.posted_gift_line_id
  ),
  gift_entries AS (
    SELECT e.posted_gift_id,
           COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = tg.tenant_id
       AND e.posted_gift_id = tg.posted_gift_id
     WHERE e.posted_gift_line_id IS NULL
     GROUP BY e.posted_gift_id
  ),
  gift_bases AS (
    SELECT tg.posted_gift_id,
           tg.donor_id,
           tg.gift_date,
           COALESCE(
             pg_catalog.sum(GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))),
             0::BIGINT
           )::BIGINT AS gift_base_cents,
           COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = tg.tenant_id
       AND l.posted_gift_id = tg.posted_gift_id
      LEFT JOIN line_entries AS le
        ON le.posted_gift_id = l.posted_gift_id
       AND le.posted_gift_line_id = l.id
      LEFT JOIN gift_entries AS ge
        ON ge.posted_gift_id = tg.posted_gift_id
     WHERE NOT l.is_fee_cover
     GROUP BY tg.posted_gift_id, tg.donor_id, tg.gift_date, ge.gift_delta_cents
  ),
  gift_effective AS (
    SELECT gb.donor_id,
           gb.gift_date,
           CASE
             WHEN gb.gift_base_cents <= 0 THEN 0::BIGINT
             ELSE GREATEST(0::BIGINT, gb.gift_base_cents + gb.gift_delta_cents)::BIGINT
           END AS gift_effective_cents
      FROM gift_bases AS gb
  )
  SELECT ge.donor_id,
         COALESCE(pg_catalog.sum(ge.gift_effective_cents), 0)::BIGINT AS posted_cents,
         pg_catalog.max(ge.gift_date::TIMESTAMP AT TIME ZONE 'UTC') FILTER (WHERE ge.gift_effective_cents > 0) AS last_posted_at
    FROM gift_effective AS ge
   GROUP BY ge.donor_id;
$fn$;

ALTER FUNCTION public.crm_donor_posted_summaries(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_posted_summaries(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donor_posted_summaries(UUID, UUID[]) TO authenticated;

CREATE FUNCTION public.crm_donors_list(p_tenant_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  id UUID,
  profile_id UUID,
  missionary_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  total_given BIGINT,
  last_gift_date TIMESTAMPTZ,
  tags TEXT[],
  organization TEXT,
  title TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  ministry_assignment_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  WITH posted_totals AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents,
           pg_catalog.max(v.gift_date::TIMESTAMP AT TIME ZONE 'UTC') FILTER (WHERE v.effective_amount_cents > 0) AS last_posted_at
      FROM public.posted_gift_effective_lines_for_staff() AS v
     GROUP BY v.donor_id
  )
  SELECT d.tenant_id,
         d.id,
         d.profile_id,
         d.missionary_id,
         d.name,
         d.email,
         d.phone,
         d.avatar_url,
         d.location,
         d.type,
         d.status,
         (COALESCE(d.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(d.last_gift_date, p.last_posted_at) AS last_gift_date,
         d.tags,
         d.organization,
         d.title,
         d.notes,
         d.created_at,
         d.updated_at,
         d.ministry_assignment_id
    FROM public.donors AS d
    LEFT JOIN posted_totals AS p
      ON p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'));
$fn$;

ALTER FUNCTION public.crm_donors_list(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donors_list(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donors_list(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id UUID, p_term TEXT)
RETURNS TABLE (
  tenant_id UUID,
  id UUID,
  profile_id UUID,
  missionary_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  total_given BIGINT,
  last_gift_date TIMESTAMPTZ,
  tags TEXT[],
  organization TEXT,
  title TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  ministry_assignment_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  WITH matched AS MATERIALIZED (
    SELECT d.tenant_id, d.id, d.profile_id, d.missionary_id, d.name,
           d.email, d.phone, d.avatar_url, d.location, d.type,
           d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
           d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (
         pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%'
       )
  ),
  posted AS (
    SELECT s.donor_id, s.posted_cents, s.last_posted_at
      FROM public.crm_donor_posted_summaries(
             p_tenant_id,
             ARRAY(SELECT m.id FROM matched AS m)
           ) AS s
  )
  SELECT m.tenant_id, m.id, m.profile_id, m.missionary_id, m.name,
         m.email, m.phone, m.avatar_url, m.location, m.type,
         m.status,
         (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
         m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
         m.ministry_assignment_id
    FROM matched AS m
    LEFT JOIN posted AS p
      ON p.donor_id = m.id;
$fn$;

ALTER FUNCTION public.search_crm_donors(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_crm_donors(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_crm_donors(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.crm_donor_text_page(
  p_tenant_id UUID,
  p_column TEXT,
  p_descending BOOLEAN,
  p_limit INTEGER
)
RETURNS SETOF public.donors
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  sort_direction TEXT := CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END;
BEGIN
  IF p_column IS NULL OR p_column NOT IN ('name', 'type', 'status')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'Invalid CRM page order or limit' USING ERRCODE = '22023';
  END IF;
  IF p_tenant_id IS DISTINCT FROM (SELECT authz.current_tenant_id())
     OR NOT COALESCE((SELECT authz.assignment_is('staff')), false) THEN
    RETURN;
  END IF;

  RETURN QUERY EXECUTE pg_catalog.format($page$
    WITH scoped AS NOT MATERIALIZED (
      SELECT d.* FROM public.donors AS d WHERE d.tenant_id = $1
    ), oversized AS MATERIALIZED (
      SELECT * FROM scoped
       WHERE GREATEST(pg_catalog.octet_length(name), pg_catalog.octet_length(type), pg_catalog.octet_length(status), 0) > 1536
    ), top_rows AS MATERIALIZED (
      SELECT candidates.* FROM (
        (SELECT * FROM scoped
          WHERE GREATEST(pg_catalog.octet_length(name), pg_catalog.octet_length(type), pg_catalog.octet_length(status), 0) <= 1536
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
        UNION ALL
        (SELECT * FROM oversized
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
      ) AS candidates
      ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2
    ), posted AS (
      SELECT s.donor_id, s.posted_cents, s.last_posted_at
        FROM public.crm_donor_posted_summaries($1, ARRAY(SELECT id FROM top_rows)) AS s
    )
    SELECT (pg_catalog.jsonb_populate_record(
             d,
             pg_catalog.jsonb_build_object(
               'total_given',
               (COALESCE(d.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT,
               'last_gift_date',
               GREATEST(d.last_gift_date, p.last_posted_at)
             )
           )).*
      FROM top_rows AS t
      JOIN public.donors AS d
        ON d.id = t.id
       AND d.tenant_id = $1
      LEFT JOIN posted AS p
        ON p.donor_id = d.id
     ORDER BY d.%1$I %2$s NULLS LAST, d.id %2$s
  $page$, p_column, sort_direction) USING p_tenant_id, p_limit;
END;
$fn$;

ALTER FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_workspace_follower_requests(p_tenant_id UUID, p_assignment_id UUID)
RETURNS TABLE (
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
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  WITH posted_named AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
      FROM public.posted_gift_effective_lines_for_tenant(p_tenant_id, NULL, NULL, v_worker) AS v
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
     WHERE d.tenant_id = p_tenant_id
       AND d.missionary_id = v_worker
       AND d.donor_id IS NOT NULL
       AND d.intake_format <> 'line_based'
       AND d.status IN ('completed', 'succeeded', 'success')
       AND COALESCE(d.is_anonymous, FALSE) = FALSE
     GROUP BY d.donor_id
  )
  SELECT request.id, request.donor_id, request.status, request.access_level,
         request.created_at, request.updated_at,
         donor.name, donor.avatar_url,
         (COALESCE(lg.legacy_cents, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
         donor.giving_preferences, public.donor_is_restricted_party(donor)
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
    LEFT JOIN legacy_named AS lg
      ON lg.donor_id = donor.id
    LEFT JOIN posted_named AS pt
      ON pt.donor_id = donor.id
   WHERE request.tenant_id = p_tenant_id
     AND request.ministry_assignment_id = v_worker;
END;
$$;

ALTER FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) TO service_role;

CREATE FUNCTION public.claim_correction_receipt_snapshot(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_adjustment_id UUID,
  p_kind TEXT,
  p_content JSONB,
  p_allow_resend BOOLEAN DEFAULT false,
  p_in_flight_ms INTEGER DEFAULT 300000
)
RETURNS TABLE (
  outcome TEXT,
  snapshot_id UUID,
  snapshot_created_at TIMESTAMPTZ,
  snapshot_content JSONB,
  last_send_status TEXT,
  is_superseded BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_locked UUID;
  v_own_created_at TIMESTAMPTZ;
  v_has_newer BOOLEAN := false;
  v_snap RECORD;
  v_last_status TEXT := NULL;
  v_last_requested_at TIMESTAMPTZ := NULL;
  v_now TIMESTAMPTZ;
  v_in_flight BOOLEAN := false;
  v_in_flight_interval INTERVAL := pg_catalog.make_interval(
    secs => GREATEST(0, COALESCE(p_in_flight_ms, 300000)) / 1000.0
  );
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('email', 'pdf') THEN
    RAISE EXCEPTION 'Invalid receipt snapshot kind' USING ERRCODE = '22023';
  END IF;

  SELECT d.id
    INTO v_locked
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR UPDATE;

  IF v_locked IS NULL THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_adjustment_id IS NOT NULL THEN
    SELECT a.created_at
      INTO v_own_created_at
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.donation_id = p_donation_id
       AND a.id = p_adjustment_id
       AND a.status = 'applied';

    IF v_own_created_at IS NULL THEN
      v_has_newer := true;
    ELSE
      SELECT EXISTS (
        SELECT 1
          FROM public.contribution_adjustments AS other
         WHERE other.tenant_id = p_tenant_id
           AND other.donation_id = p_donation_id
           AND other.status = 'applied'
           AND other.id <> p_adjustment_id
           AND (
             other.created_at > v_own_created_at
             OR (other.created_at = v_own_created_at AND other.id > p_adjustment_id)
           )
      ) INTO v_has_newer;
    END IF;

    SELECT s.id, s.created_at, s.content
      INTO v_snap
      FROM public.contribution_receipt_snapshots AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.adjustment_id = p_adjustment_id
       AND s.kind = p_kind
     LIMIT 1;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_snap.id IS NOT NULL THEN
    IF p_kind = 'pdf' THEN
      RETURN QUERY SELECT 'existing_pdf'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, NULL::TEXT, v_has_newer;
      RETURN;
    END IF;

    SELECT l.status, l.requested_at
      INTO v_last_status, v_last_requested_at
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.metadata->>'receiptSnapshotId' = v_snap.id::TEXT
     ORDER BY l.requested_at DESC
     LIMIT 1;

    IF v_last_status IN ('sent', 'suppressed', 'bounced', 'complained') THEN
      RETURN QUERY SELECT 'existing_terminal'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_last_status IS NOT NULL AND v_last_status NOT IN ('pending', 'failed') THEN
      RETURN QUERY SELECT 'existing_unrecognized'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_last_status IS NULL AND v_has_newer THEN
      RETURN QUERY SELECT 'superseded'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::JSONB, NULL::TEXT, true;
      RETURN;
    END IF;

    IF v_last_status IS NULL OR v_last_status = 'pending' THEN
      v_in_flight := (v_now - v_snap.created_at) < v_in_flight_interval;
    ELSE
      v_in_flight :=
        v_last_requested_at IS NOT NULL
        AND v_snap.created_at > v_last_requested_at
        AND (v_now - v_snap.created_at) < v_in_flight_interval;
    END IF;

    IF v_in_flight THEN
      RETURN QUERY SELECT 'existing_in_flight'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF NOT COALESCE(p_allow_resend, false) THEN
      RETURN QUERY SELECT 'existing_not_sent'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_has_newer THEN
      RETURN QUERY SELECT 'superseded'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::JSONB, v_last_status, true;
      RETURN;
    END IF;

    UPDATE public.contribution_receipt_snapshots AS s
       SET created_at = GREATEST(
             v_now,
             COALESCE(v_last_requested_at + interval '1 microsecond', v_now)
           )
     WHERE s.id = v_snap.id
       AND s.tenant_id = p_tenant_id
     RETURNING s.created_at INTO v_snap.created_at;

    RETURN QUERY SELECT 'proceed'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, false;
    RETURN;
  END IF;

  IF v_has_newer THEN
    RETURN QUERY SELECT 'superseded'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::JSONB, NULL::TEXT, true;
    RETURN;
  END IF;

  INSERT INTO public.contribution_receipt_snapshots (
    tenant_id,
    donation_id,
    adjustment_id,
    kind,
    content,
    created_at
  )
  VALUES (
    p_tenant_id,
    p_donation_id,
    p_adjustment_id,
    p_kind,
    COALESCE(p_content, '{}'::JSONB),
    v_now
  )
  RETURNING id, created_at, content INTO v_snap;

  RETURN QUERY SELECT 'proceed'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, NULL::TEXT, false;
END;
$fn$;

ALTER FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  TO service_role;

CREATE FUNCTION public.check_correction_receipt_claim_current(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_adjustment_id UUID,
  p_snapshot_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_locked UUID;
  v_own_created_at TIMESTAMPTZ;
  v_snap_exists BOOLEAN := false;
  v_has_newer BOOLEAN := false;
BEGIN
  SELECT d.id
    INTO v_locked
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR UPDATE;

  IF v_locked IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.contribution_receipt_snapshots AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.donation_id = p_donation_id
       AND s.id = p_snapshot_id
       AND s.kind = 'email'
       AND (p_adjustment_id IS NULL OR s.adjustment_id = p_adjustment_id)
  ) INTO v_snap_exists;

  IF NOT v_snap_exists THEN
    RETURN false;
  END IF;

  IF p_adjustment_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.contribution_adjustments AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.donation_id = p_donation_id
         AND a.status = 'applied'
    ) INTO v_has_newer;
    RETURN NOT v_has_newer;
  END IF;

  SELECT a.created_at
    INTO v_own_created_at
    FROM public.contribution_adjustments AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.donation_id = p_donation_id
     AND a.id = p_adjustment_id
     AND a.status = 'applied';

  IF v_own_created_at IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.contribution_adjustments AS other
     WHERE other.tenant_id = p_tenant_id
       AND other.donation_id = p_donation_id
       AND other.status = 'applied'
       AND other.id <> p_adjustment_id
       AND (
         other.created_at > v_own_created_at
         OR (other.created_at = v_own_created_at AND other.id > p_adjustment_id)
       )
  ) INTO v_has_newer;

  RETURN NOT v_has_newer;
END;
$fn$;

ALTER FUNCTION public.check_correction_receipt_claim_current(UUID, UUID, UUID, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_correction_receipt_claim_current(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_correction_receipt_claim_current(UUID, UUID, UUID, UUID)
  TO service_role;

CREATE FUNCTION public.release_unstarted_receipt_snapshot_claim(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_snapshot_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_locked UUID;
BEGIN
  SELECT d.id
    INTO v_locked
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR UPDATE;

  IF v_locked IS NULL THEN
    RETURN false;
  END IF;

  DELETE FROM public.contribution_receipt_snapshots AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.donation_id = p_donation_id
     AND s.id = p_snapshot_id
     AND s.kind = 'email'
     AND NOT EXISTS (
       SELECT 1
         FROM public.email_send_logs AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.metadata->>'receiptSnapshotId' = p_snapshot_id::TEXT
     );

  RETURN FOUND;
END;
$fn$;

ALTER FUNCTION public.release_unstarted_receipt_snapshot_claim(UUID, UUID, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_unstarted_receipt_snapshot_claim(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_unstarted_receipt_snapshot_claim(UUID, UUID, UUID)
  TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_alloc RECORD;
  v_fund_name TEXT;
  v_label TEXT;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := '[]'::JSONB;
    FOR v_alloc IN
      SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
       ORDER BY a.line_number
    LOOP
      IF v_alloc.fund_id IS NOT NULL THEN
        SELECT f.name
          INTO v_fund_name
          FROM public.funds AS f
         WHERE f.tenant_id = v_ctx.tenant_id
           AND f.id = v_alloc.fund_id;
        v_label := v_fund_name;
      ELSE
        v_label := private.worker_public_name_in_tenant(v_ctx.tenant_id, v_alloc.missionary_id);
      END IF;

      v_lines_snapshot := v_lines_snapshot || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'line_number', v_alloc.line_number,
          'amount_cents', v_alloc.amount,
          'is_fee_cover', v_alloc.is_fee_cover,
          'fund_id', v_alloc.fund_id,
          'missionary_id', v_alloc.missionary_id,
          'label', v_label
        )
      );
    END LOOP;

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.amount,
      v_gift.amount,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.claim_contribution_refund_attempt_locked(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_requested_amount BIGINT,
  p_idempotency_key TEXT,
  p_correction_request_id UUID DEFAULT NULL,
  p_decider_profile_id UUID DEFAULT NULL,
  p_decision_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  donation_id UUID,
  idempotency_key TEXT,
  requested_amount BIGINT,
  state TEXT,
  provider_outcome JSONB,
  provider_reference_id TEXT,
  correction_id UUID,
  claimed_at TIMESTAMPTZ,
  finalized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  reused BOOLEAN,
  decision_recorded BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_req RECORD;
  v_donation RECORD;
  v_staged_status TEXT := NULL;
  v_attempt RECORD;
  v_now TIMESTAMPTZ;
  v_decision_recorded BOOLEAN := false;
BEGIN
  IF p_correction_request_id IS NOT NULL THEN
    SELECT r.id, r.status, r.donation_id, r.action_type
      INTO v_req
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'correction_request_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_req.donation_id IS DISTINCT FROM p_donation_id
       OR v_req.action_type IS DISTINCT FROM 'refund' THEN
      RAISE EXCEPTION 'correction_request_mismatch' USING ERRCODE = '23514';
    END IF;
    IF v_req.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'correction_request_already_decided' USING ERRCODE = '40001';
    END IF;
  END IF;

  SELECT d.id, d.intake_format
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'contribution_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT g.status
    INTO v_staged_status
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.donation_id = p_donation_id
   FOR UPDATE;

  SELECT a.*
    INTO v_attempt
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.idempotency_key = p_idempotency_key
   FOR UPDATE;

  IF FOUND THEN
    IF v_attempt.donation_id IS DISTINCT FROM p_donation_id
       OR v_attempt.requested_amount IS DISTINCT FROM p_requested_amount THEN
      RAISE EXCEPTION 'refund_attempt_conflict' USING ERRCODE = '23505';
    END IF;

    IF v_attempt.state = 'claimed' THEN
      v_now := GREATEST(
        pg_catalog.clock_timestamp(),
        v_attempt.updated_at + interval '1 microsecond'
      );
      UPDATE public.contribution_refund_attempts AS a
         SET updated_at = v_now
       WHERE a.id = v_attempt.id
      RETURNING * INTO v_attempt;
    END IF;

    IF p_correction_request_id IS NOT NULL THEN
      IF v_req.status = 'pending' THEN
        v_now := pg_catalog.clock_timestamp();
        UPDATE public.contribution_correction_requests AS r
           SET status = 'approved',
               decided_by_profile_id = p_decider_profile_id,
               decided_at = v_now,
               decision_reason = p_decision_reason,
               updated_at = v_now
         WHERE r.tenant_id = p_tenant_id
           AND r.id = p_correction_request_id
           AND r.status = 'pending';
        v_decision_recorded := FOUND;
      ELSE
        v_decision_recorded := true;
      END IF;
    END IF;

    RETURN QUERY SELECT
      v_attempt.id,
      v_attempt.tenant_id,
      v_attempt.donation_id,
      v_attempt.idempotency_key,
      v_attempt.requested_amount,
      v_attempt.state,
      v_attempt.provider_outcome,
      v_attempt.provider_reference_id,
      v_attempt.correction_id,
      v_attempt.claimed_at,
      v_attempt.finalized_at,
      v_attempt.created_at,
      v_attempt.updated_at,
      true,
      v_decision_recorded;
    RETURN;
  END IF;

  IF p_correction_request_id IS NOT NULL THEN
    IF v_req.status IS DISTINCT FROM 'pending' THEN
      RAISE EXCEPTION 'correction_request_already_decided' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF v_donation.intake_format = 'line_based'
     AND (
       v_staged_status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND pg.donation_id = p_donation_id
       )
     ) THEN
    RAISE EXCEPTION 'posted_gift_mutation_refused' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.contribution_refund_attempts (
    tenant_id,
    donation_id,
    requested_amount,
    idempotency_key,
    state
  )
  VALUES (
    p_tenant_id,
    p_donation_id,
    p_requested_amount,
    p_idempotency_key,
    'claimed'
  )
  RETURNING * INTO v_attempt;

  IF p_correction_request_id IS NOT NULL THEN
    v_now := pg_catalog.clock_timestamp();
    UPDATE public.contribution_correction_requests AS r
       SET status = 'approved',
           decided_by_profile_id = p_decider_profile_id,
           decided_at = v_now,
           decision_reason = p_decision_reason,
           updated_at = v_now
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
       AND r.status = 'pending';
    v_decision_recorded := FOUND;
  END IF;

  RETURN QUERY SELECT
    v_attempt.id,
    v_attempt.tenant_id,
    v_attempt.donation_id,
    v_attempt.idempotency_key,
    v_attempt.requested_amount,
    v_attempt.state,
    v_attempt.provider_outcome,
    v_attempt.provider_reference_id,
    v_attempt.correction_id,
    v_attempt.claimed_at,
    v_attempt.finalized_at,
    v_attempt.created_at,
    v_attempt.updated_at,
    false,
    v_decision_recorded;
END;
$fn$;

ALTER FUNCTION public.claim_contribution_refund_attempt_locked(UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_contribution_refund_attempt_locked(UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_contribution_refund_attempt_locked(UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT)
  TO service_role;

CREATE FUNCTION public.finalize_contribution_refund_attempt_locked(
  p_tenant_id UUID,
  p_idempotency_key TEXT,
  p_expected_updated_at TIMESTAMPTZ,
  p_provider_outcome JSONB,
  p_provider_reference_id TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  donation_id UUID,
  idempotency_key TEXT,
  requested_amount BIGINT,
  state TEXT,
  provider_outcome JSONB,
  provider_reference_id TEXT,
  correction_id UUID,
  claimed_at TIMESTAMPTZ,
  finalized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  applied BOOLEAN,
  reason TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_attempt RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  SELECT a.*
    INTO v_attempt
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.idempotency_key = p_idempotency_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'contribution_refund_attempt_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_attempt.state = 'finalized' THEN
    RETURN QUERY SELECT
      v_attempt.id,
      v_attempt.tenant_id,
      v_attempt.donation_id,
      v_attempt.idempotency_key,
      v_attempt.requested_amount,
      v_attempt.state,
      v_attempt.provider_outcome,
      v_attempt.provider_reference_id,
      v_attempt.correction_id,
      v_attempt.claimed_at,
      v_attempt.finalized_at,
      v_attempt.created_at,
      v_attempt.updated_at,
      false,
      'already_finalized'::TEXT;
    RETURN;
  END IF;

  IF p_provider_reference_id IS NULL
     AND v_attempt.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN QUERY SELECT
      v_attempt.id,
      v_attempt.tenant_id,
      v_attempt.donation_id,
      v_attempt.idempotency_key,
      v_attempt.requested_amount,
      v_attempt.state,
      v_attempt.provider_outcome,
      v_attempt.provider_reference_id,
      v_attempt.correction_id,
      v_attempt.claimed_at,
      v_attempt.finalized_at,
      v_attempt.created_at,
      v_attempt.updated_at,
      false,
      'claim_superseded'::TEXT;
    RETURN;
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_attempt.updated_at + interval '1 microsecond'
  );
  UPDATE public.contribution_refund_attempts AS a
     SET state = 'finalized',
         provider_outcome = p_provider_outcome,
         provider_reference_id = p_provider_reference_id,
         finalized_at = v_now,
         updated_at = v_now
   WHERE a.id = v_attempt.id
     AND a.state = 'claimed'
  RETURNING * INTO v_attempt;

  RETURN QUERY SELECT
    v_attempt.id,
    v_attempt.tenant_id,
    v_attempt.donation_id,
    v_attempt.idempotency_key,
    v_attempt.requested_amount,
    v_attempt.state,
    v_attempt.provider_outcome,
    v_attempt.provider_reference_id,
    v_attempt.correction_id,
    v_attempt.claimed_at,
    v_attempt.finalized_at,
    v_attempt.created_at,
    v_attempt.updated_at,
    true,
    'finalized'::TEXT;
END;
$fn$;

ALTER FUNCTION public.finalize_contribution_refund_attempt_locked(UUID, TEXT, TIMESTAMPTZ, JSONB, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finalize_contribution_refund_attempt_locked(UUID, TEXT, TIMESTAMPTZ, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finalize_contribution_refund_attempt_locked(UUID, TEXT, TIMESTAMPTZ, JSONB, TEXT)
  TO service_role;

CREATE FUNCTION public.release_contribution_refund_claim_locked(
  p_tenant_id UUID,
  p_idempotency_key TEXT,
  p_expected_updated_at TIMESTAMPTZ,
  p_correction_request_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_donation_id UUID;
  v_attempt RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  SELECT a.donation_id
    INTO v_donation_id
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.idempotency_key = p_idempotency_key;

  IF v_donation_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_correction_request_id IS NOT NULL THEN
    PERFORM 1
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
     FOR UPDATE;
  END IF;

  PERFORM 1
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_donation_id
   FOR NO KEY UPDATE;

  PERFORM 1
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.donation_id = v_donation_id
   FOR UPDATE;

  SELECT a.*
    INTO v_attempt
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.idempotency_key = p_idempotency_key
   FOR UPDATE;

  IF NOT FOUND
     OR v_attempt.state IS DISTINCT FROM 'claimed'
     OR v_attempt.provider_reference_id IS NOT NULL
     OR v_attempt.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN false;
  END IF;

  DELETE FROM public.contribution_refund_attempts AS a
   WHERE a.id = v_attempt.id
     AND a.state = 'claimed'
     AND a.updated_at = p_expected_updated_at;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF p_correction_request_id IS NOT NULL THEN
    v_now := pg_catalog.clock_timestamp();
    UPDATE public.contribution_correction_requests AS r
       SET status = 'pending',
           decided_by_profile_id = NULL,
           decided_at = NULL,
           decision_reason = NULL,
           updated_at = v_now
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
       AND r.status = 'approved';
  END IF;

  RETURN true;
END;
$fn$;

ALTER FUNCTION public.release_contribution_refund_claim_locked(UUID, TEXT, TIMESTAMPTZ, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_contribution_refund_claim_locked(UUID, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_contribution_refund_claim_locked(UUID, TEXT, TIMESTAMPTZ, UUID)
  TO service_role;

CREATE FUNCTION public.converge_contribution_refund_attempt_locked(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_provider_outcome JSONB,
  p_correction_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_donation_id UUID;
  v_attempt RECORD;
  v_current_status TEXT;
  v_next_status TEXT;
  v_correction_id UUID;
  v_corr_status TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  SELECT a.donation_id
    INTO v_donation_id
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id;

  IF v_donation_id IS NULL THEN
    RETURN false;
  END IF;

  PERFORM 1
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_donation_id
   FOR NO KEY UPDATE;

  PERFORM 1
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.donation_id = v_donation_id
   FOR UPDATE;

  SELECT a.*
    INTO v_attempt
    FROM public.contribution_refund_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id
   FOR UPDATE;

  IF NOT FOUND OR v_attempt.state IS DISTINCT FROM 'finalized' THEN
    RETURN false;
  END IF;

  v_current_status := COALESCE(v_attempt.provider_outcome ->> 'status', '');
  v_next_status := COALESCE(p_provider_outcome ->> 'status', '');

  IF v_current_status NOT IN ('pending', 'requires_action') THEN
    RETURN false;
  END IF;

  IF v_next_status = 'requires_action' THEN
    IF v_current_status <> 'pending' THEN
      RETURN false;
    END IF;
  ELSIF v_next_status NOT IN ('succeeded', 'failed', 'canceled') THEN
    RETURN false;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_correction_id := COALESCE(p_correction_id, v_attempt.correction_id);

  IF v_correction_id IS NOT NULL AND v_next_status IN ('succeeded', 'failed', 'canceled') THEN
    v_corr_status := CASE WHEN v_next_status = 'succeeded' THEN 'applied' ELSE 'failed' END;
    UPDATE public.contribution_corrections AS c
       SET status = v_corr_status,
           provider_outcome = p_provider_outcome,
           applied_at = CASE WHEN v_corr_status = 'applied' THEN v_now ELSE NULL END,
           failed_at = CASE WHEN v_corr_status = 'failed' THEN v_now ELSE NULL END,
           updated_at = v_now
     WHERE c.id = v_correction_id
       AND c.tenant_id = p_tenant_id
       AND c.donation_id = v_attempt.donation_id
       AND (
         c.status = 'pending'
         OR (
           c.status = 'failed'
           AND COALESCE(c.provider_outcome ->> 'status', '') = 'requires_action'
         )
       );
  END IF;

  UPDATE public.contribution_refund_attempts AS a
     SET provider_outcome = p_provider_outcome,
         updated_at = GREATEST(v_now, a.updated_at + interval '1 microsecond')
   WHERE a.id = v_attempt.id
     AND a.state = 'finalized'
     AND COALESCE(a.provider_outcome ->> 'status', '') IN ('pending', 'requires_action');

  RETURN FOUND;
END;
$fn$;

ALTER FUNCTION public.converge_contribution_refund_attempt_locked(UUID, UUID, JSONB, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.converge_contribution_refund_attempt_locked(UUID, UUID, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.converge_contribution_refund_attempt_locked(UUID, UUID, JSONB, UUID)
  TO service_role;

CREATE FUNCTION public.apply_contribution_adjustment_locked(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_adjustment_type TEXT,
  p_effective_values JSONB,
  p_reason TEXT,
  p_actor_profile_id UUID,
  p_source_surface TEXT,
  p_base_revision TEXT,
  p_idempotency_key TEXT DEFAULT NULL,
  p_correction_request_id UUID DEFAULT NULL,
  p_decider_profile_id UUID DEFAULT NULL,
  p_decision_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  adjustment_id UUID,
  reused BOOLEAN,
  existing_donation_id UUID,
  existing_adjustment_type TEXT,
  existing_effective_values JSONB,
  decision_recorded BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_req RECORD;
  v_donation RECORD;
  v_staged_status TEXT := NULL;
  v_existing RECORD;
  v_adjustment_id UUID;
  v_now TIMESTAMPTZ;
  v_decision_recorded BOOLEAN := false;
BEGIN
  IF p_correction_request_id IS NOT NULL THEN
    SELECT r.id, r.status, r.donation_id, r.action_type
      INTO v_req
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'correction_request_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_req.donation_id IS DISTINCT FROM p_donation_id
       OR v_req.action_type IS DISTINCT FROM p_adjustment_type THEN
      RAISE EXCEPTION 'correction_request_mismatch' USING ERRCODE = '23514';
    END IF;
    IF v_req.status IS DISTINCT FROM 'pending' THEN
      RAISE EXCEPTION 'correction_request_already_decided' USING ERRCODE = '40001';
    END IF;
  END IF;

  SELECT d.id, d.intake_format
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'contribution_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT g.status
    INTO v_staged_status
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.donation_id = p_donation_id
   FOR UPDATE;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT a.id, a.donation_id, a.adjustment_type, a.effective_values
      INTO v_existing
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF p_correction_request_id IS NOT NULL
         AND v_existing.donation_id = p_donation_id
         AND v_existing.adjustment_type = p_adjustment_type THEN
        v_now := pg_catalog.clock_timestamp();
        UPDATE public.contribution_correction_requests AS r
           SET status = 'approved',
               decided_by_profile_id = p_decider_profile_id,
               decided_at = v_now,
               decision_reason = p_decision_reason,
               applied_adjustment_id = v_existing.id,
               updated_at = v_now
         WHERE r.tenant_id = p_tenant_id
           AND r.id = p_correction_request_id
           AND r.status = 'pending';
        v_decision_recorded := FOUND;
      END IF;

      RETURN QUERY SELECT
        v_existing.id,
        true,
        v_existing.donation_id,
        v_existing.adjustment_type,
        v_existing.effective_values,
        v_decision_recorded;
      RETURN;
    END IF;
  END IF;

  IF v_donation.intake_format = 'line_based' THEN
    IF v_staged_status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND pg.donation_id = p_donation_id
       ) THEN
      RAISE EXCEPTION 'posted_gift_mutation_refused' USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'line_based_unposted_correction_refused' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.contribution_adjustments (
    tenant_id,
    donation_id,
    adjustment_type,
    status,
    effective_values,
    reason,
    actor_profile_id,
    source_surface,
    base_revision,
    idempotency_key
  )
  VALUES (
    p_tenant_id,
    p_donation_id,
    p_adjustment_type,
    'applied',
    COALESCE(p_effective_values, '{}'::JSONB),
    p_reason,
    p_actor_profile_id,
    p_source_surface,
    p_base_revision,
    p_idempotency_key
  )
  RETURNING id INTO v_adjustment_id;

  IF p_correction_request_id IS NOT NULL THEN
    v_now := pg_catalog.clock_timestamp();
    UPDATE public.contribution_correction_requests AS r
       SET status = 'approved',
           decided_by_profile_id = p_decider_profile_id,
           decided_at = v_now,
           decision_reason = p_decision_reason,
           applied_adjustment_id = v_adjustment_id,
           updated_at = v_now
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_correction_request_id
       AND r.status = 'pending';
    v_decision_recorded := FOUND;
  END IF;

  RETURN QUERY SELECT
    v_adjustment_id,
    false,
    p_donation_id,
    p_adjustment_type,
    COALESCE(p_effective_values, '{}'::JSONB),
    v_decision_recorded;
END;
$fn$;

ALTER FUNCTION public.apply_contribution_adjustment_locked(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, TEXT, TEXT, UUID, UUID, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_contribution_adjustment_locked(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, TEXT, TEXT, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_contribution_adjustment_locked(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, TEXT, TEXT, UUID, UUID, TEXT)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
