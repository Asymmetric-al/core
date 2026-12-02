\set ON_ERROR_STOP on
-- AL-2681 (WP8b pull request 2b): the Down of 20261201000300_wp8b_2b_effective_view_and_readers.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this one is never applied by it. An operator's last resort, only after
-- the build of the release before is back, only while 20261201000300 is the
-- newest migration applied, and only when no release job and no preview
-- rebuild is running and none can start: the coordinator holds releases for
-- its length. A release commits the Up and only then does its CLI write the
-- ledger row; a Down started between the two finds no row to delete, and the
-- CLI then records a version whose schema is gone, so the next release skips
-- it. No lock on the ledger can see that interval. Run it as postgres by this
-- command line, never pasted into an interactive session:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201000300_wp8b_2b_effective_view_and_readers.sql
-- The file sets ON_ERROR_STOP itself too: a refusal or any error ends psql at
-- once with a non-zero status, and nothing after it runs.
--
-- It refuses (wp8b_2b_readers_down_refused, 55000) when a later migration is
-- in the ledger, or when public.posted_gift_effective_lines is missing.
-- Dropping recovery_context makes live attempts pre-release claims on reapplication.
-- Otherwise, in one transaction, it drops the functions and the view added
-- by 20261201000300, restores all 7 replaced functions with their pre-20261201000300
-- definitions, owners, and EXECUTE privileges, and deletes 20261201000300 from
-- supabase_migrations.schema_migrations in the same transaction, so the ledger
-- agrees with the schema and the next release counts the version as pending
-- and applies it again.
--
-- Locks: never waits for a lock while holding one. Takes
-- public.posted_gift_effective_lines ACCESS EXCLUSIVE (when present) and
-- supabase_migrations.schema_migrations EXCLUSIVE (when the ledger exists), in
-- one step with ACCESS SHARE on the restored SQL functions' table dependencies.
-- Every lock is NOWAIT. On contention the subtransaction gives all locks back,
-- sleeps 0.10 to 0.25 seconds and tries again, and after 40 tries stops with
-- 55P03 wp8b_2b_readers_down_busy, having changed nothing.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.contribution_refund_attempts IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donors, public.donations, public.donation_intake_contacts,
                 public.donation_intake_lines, public.funds IN ACCESS SHARE MODE NOWAIT;
      IF pg_catalog.to_regclass('public.posted_gift_effective_lines') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.posted_gift_effective_lines IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8b_2b_readers_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a relation this Down needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the file again.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

DO $refuse$
DECLARE
  v_later TEXT;
BEGIN
  IF pg_catalog.to_regclass('public.posted_gift_effective_lines') IS NULL THEN
    RAISE EXCEPTION 'wp8b_2b_readers_down_refused'
      USING ERRCODE = '55000',
            DETAIL = 'public.posted_gift_effective_lines is missing: 20261201000300 is not applied, or its Down has already run.';
  END IF;
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261201000300'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'wp8b_2b_readers_down_refused'
        USING ERRCODE = '55000',
              DETAIL = pg_catalog.format('A later migration is applied (%s); this Down is only for 20261201000300 as the newest.', v_later);
    END IF;
  END IF;
END;
$refuse$;

DROP FUNCTION IF EXISTS public.note_contribution_refund_recovery(UUID, UUID, TIMESTAMPTZ, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.contribution_refund_replay_current(UUID, UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.advance_contribution_refund_attempt(UUID, UUID, TIMESTAMPTZ, JSONB, JSONB);
ALTER TABLE public.contribution_refund_attempts DROP COLUMN recovery_context;
DROP FUNCTION IF EXISTS public.apply_contribution_adjustment_locked(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, TEXT, TEXT, UUID, UUID, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.converge_contribution_refund_attempt_locked(UUID, UUID, JSONB, UUID);
DROP FUNCTION IF EXISTS public.release_contribution_refund_claim_locked(UUID, TEXT, TIMESTAMPTZ, UUID);
DROP FUNCTION IF EXISTS public.finalize_contribution_refund_attempt_locked(UUID, TEXT, TIMESTAMPTZ, JSONB, TEXT, BOOLEAN, JSONB);
DROP FUNCTION IF EXISTS public.claim_contribution_refund_attempt_locked(UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.check_correction_receipt_claim_current(UUID, UUID, UUID, UUID);
DROP FUNCTION IF EXISTS public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER);
DROP FUNCTION IF EXISTS public.posted_gift_anonymity_for_staff(UUID[]);

DROP FUNCTION IF EXISTS public.search_crm_donors(uuid, text);
CREATE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
RETURNS TABLE (
  tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid,
  name text, email text, phone text, avatar_url text,
  location text, type text, status text, total_given bigint,
  last_gift_date timestamptz, tags text[], organization text, title text,
  notes text, created_at timestamptz, updated_at timestamptz,
  ministry_assignment_id uuid
)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
BEGIN ATOMIC
  SELECT d.tenant_id, d.id, d.profile_id, d.missionary_id, d.name,
         d.email, d.phone, d.avatar_url, d.location, d.type,
         d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
         d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
    FROM public.donors d
   WHERE d.tenant_id = p_tenant_id
     AND d.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'))
     AND (pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
       OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
       OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
       OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%');
END;
ALTER FUNCTION public.search_crm_donors(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_crm_donors(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.crm_donor_text_page(
  p_tenant_id uuid, p_column text, p_descending boolean, p_limit integer
)
RETURNS SETOF public.donors
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  sort_direction text := CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END;
BEGIN
  IF p_column IS NULL OR p_column NOT IN ('name', 'type', 'status')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'Invalid CRM page order or limit' USING ERRCODE = '22023';
  END IF;
  IF p_tenant_id IS DISTINCT FROM (SELECT authz.current_tenant_id())
     OR NOT COALESCE((SELECT authz.assignment_is('staff')), false) THEN
    RETURN;
  END IF;

  -- The best N from the union must be in the best N of one of its two
  -- ranges. Keep both limits inside the query so the ordinary range can
  -- stop at its Nth index entry even when the tenant has very long keys.
  RETURN QUERY EXECUTE format($page$
    WITH scoped AS NOT MATERIALIZED (
      SELECT d.* FROM public.donors d WHERE d.tenant_id = $1
    ), oversized AS MATERIALIZED (
      SELECT * FROM scoped
       WHERE GREATEST(octet_length(name), octet_length(type), octet_length(status), 0) > 1536
    )
    SELECT candidates.* FROM (
      (SELECT * FROM scoped
        WHERE GREATEST(octet_length(name), octet_length(type), octet_length(status), 0) <= 1536
        ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
      UNION ALL
      (SELECT * FROM oversized
        ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
    ) candidates
    ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2
  $page$, p_column, sort_direction) USING p_tenant_id, p_limit;
END;
$$;
ALTER FUNCTION public.crm_donor_text_page(uuid, text, boolean, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_text_page(uuid,text,boolean,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donor_text_page(uuid,text,boolean,integer) TO authenticated;

DROP FUNCTION IF EXISTS public.crm_donors_list(UUID);
DROP FUNCTION IF EXISTS public.crm_donor_posted_summaries(UUID, UUID[]);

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
  SELECT request.id, request.donor_id, request.status, request.access_level,
         request.created_at, request.updated_at,
         donor.name, donor.avatar_url, donor.total_given,
         donor.giving_preferences, public.donor_is_restricted_party(donor)
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
   WHERE request.tenant_id = p_tenant_id
     AND request.ministry_assignment_id = v_worker;
END;
$$;
ALTER FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) TO service_role;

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
  SELECT l.donation_id,
         l.line_number,
         l.fund_id,
         f.name,
         l.missionary_id,
         CASE WHEN l.missionary_id IS NOT NULL
              THEN private.worker_public_name_for(l.tenant_id, l.missionary_id) END,
         l.is_fee_cover,
         l.amount
    FROM public.donation_intake_lines AS l
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id
     AND f.id = l.fund_id
   WHERE l.tenant_id = p_tenant_id
     AND l.donation_id = ANY (p_donation_ids)
   ORDER BY l.donation_id, l.line_number;
$fn$;

ALTER FUNCTION public.line_based_gift_lines(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.line_based_gift_lines(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(UUID, UUID[]) TO service_role;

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
AS $$
  SELECT
    COALESCE(SUM(amount) FILTER (WHERE status IN ('completed', 'succeeded', 'success')), 0)::BIGINT AS total_received,
    COUNT(*) FILTER (WHERE status IN ('completed', 'succeeded', 'success'))::BIGINT AS successful_count,
    COALESCE(SUM(amount) FILTER (WHERE status IN ('pending', 'processing')), 0)::BIGINT AS pending_amount,
    COUNT(*) FILTER (WHERE status IN ('pending', 'processing'))::BIGINT AS pending_count,
    COALESCE(AVG(amount) FILTER (WHERE status IN ('completed', 'succeeded', 'success')), 0)::NUMERIC AS average_gift,
    COUNT(*) FILTER (WHERE COALESCE(is_recurring, FALSE) OR donation_type = 'recurring')::BIGINT AS recurring_count
  FROM public.donations
  WHERE tenant_id = p_tenant_id
    AND (intake_format <> 'line_based'
         OR status IN ('processing', 'completed', 'failed', 'refunded'));
$$;
ALTER FUNCTION public.admin_contributions_summary(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_contributions_summary(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_contributions_summary(UUID) TO service_role;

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
  SELECT COALESCE(pg_catalog.sum(d.amount), 0)::BIGINT,
         pg_catalog.count(*)::BIGINT
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND (d.donor_id = p_donor_id
          OR (d.donor_id IS NULL
              AND d.intake_format = 'line_based'
              AND EXISTS (
                SELECT 1
                  FROM public.donation_intake_contacts AS c
                 WHERE c.tenant_id = d.tenant_id
                   AND c.donation_id = d.id
                   AND c.actor_user_id = p_login_id
              )))
     AND pg_catalog.lower(d.status) IN ('completed', 'succeeded', 'success')
     AND (d.intake_format <> 'line_based' OR d.status = 'completed');
$fn$;

ALTER FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) TO service_role;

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
         OR (r.state = 'finalized' AND r.provider_outcome ->> 'status' = 'pending')
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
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

DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE);
DROP VIEW IF EXISTS public.posted_gift_effective_lines;

DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version = ''20261201000300''';
  END IF;
END
$ledger$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
