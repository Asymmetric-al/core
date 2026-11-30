-- AL-2681 (WP8b PR 2a, M3; plan lines 430, 431, 1147, 1151, 1152, 1175; rulings
-- W8-R14, Plan 431 amendment): caller-token human commands for reviewing
-- line-based staged gift allocations (W8-R14, keeping 4-arg
-- public.replace_staged_gift_allocations callable), relinking a staged gift's
-- donor before posting, and approving/posting a paid line-based staged gift
-- atomically into posted_gifts, posted_gift_lines, and (when eligible)
-- gift_receipt_facts with sequential per-entity receipt numbering and
-- private.worker_public_name_for labels.
--
-- Locks, taken first in writer order and held to COMMIT:
--   SHARE ROW EXCLUSIVE on public.contribution_refund_attempts (new guard policy).
--   Object grants on donations, staged_gifts, staged_gift_allocations, funds,
--   contribution_refund_attempts.
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- CREATE POLICY tenant_guard_isolation ON public.contribution_refund_attempts
-- (42710: policy "tenant_guard_isolation" for table "contribution_refund_attempts" already exists).
-- This file has committed when this read-only check returns true:
--   SELECT to_regprocedure('public.approve_and_post_staged_gift(uuid,uuid,timestamp with time zone,uuid,text)') IS NOT NULL AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261130051200.
--
-- Down (operator last resort, in one transaction):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text),
--                 public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text),
--                 public.review_staged_gift_allocations(uuid, uuid, jsonb, timestamptz, text);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text),
--                 tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text),
--                 tenant_guard.review_staged_gift_allocations(uuid, uuid, jsonb, timestamptz, text);
--   RESET ROLE;
--   DROP FUNCTION private.worker_public_name_in_tenant(uuid, uuid),
--                 private.staged_gift_is_legacy(uuid, uuid);
--   DROP POLICY tenant_guard_isolation ON public.contribution_refund_attempts;
--   REVOKE SELECT ON TABLE public.contribution_refund_attempts FROM tenant_guard;
--   REVOKE SELECT (name) ON TABLE public.funds FROM tenant_guard;
--   REVOKE SELECT (memo), INSERT (memo), DELETE ON TABLE public.staged_gift_allocations FROM tenant_guard;
--   REVOKE SELECT (donor_id, donor_match_status, allocation_status, review_reason, posted_at, posted_by_profile_id, reviewed_at, reviewed_by_profile_id, updated_at),
--          UPDATE (status, donor_id, donor_match_status, allocation_status, review_reason, posted_at, posted_by_profile_id, reviewed_at, reviewed_by_profile_id)
--     ON TABLE public.staged_gifts FROM tenant_guard;
--   REVOKE SELECT (gift_date, refund_amount, site_id, entry_surface, source_code_id, updated_at)
--     ON TABLE public.donations FROM tenant_guard;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.contribution_refund_attempts IN SHARE ROW EXCLUSIVE MODE;

GRANT SELECT (gift_date, refund_amount, site_id, entry_surface, source_code_id, updated_at)
  ON TABLE public.donations TO tenant_guard;

GRANT SELECT (
    donor_id,
    donor_match_status,
    allocation_status,
    review_reason,
    posted_at,
    posted_by_profile_id,
    reviewed_at,
    reviewed_by_profile_id,
    updated_at
  ),
  UPDATE (
    status,
    donor_id,
    donor_match_status,
    allocation_status,
    review_reason,
    posted_at,
    posted_by_profile_id,
    reviewed_at,
    reviewed_by_profile_id
  )
  ON TABLE public.staged_gifts TO tenant_guard;

GRANT SELECT (memo), INSERT (memo), DELETE
  ON TABLE public.staged_gift_allocations TO tenant_guard;

GRANT SELECT (name) ON TABLE public.funds TO tenant_guard;

GRANT SELECT (id, tenant_id, donation_id, state, provider_outcome)
  ON TABLE public.contribution_refund_attempts TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.contribution_refund_attempts
  FOR SELECT
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.staged_gift_is_legacy(
  p_tenant_id UUID,
  p_staged_gift_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       AND g.intake_format = 'legacy_header'
  );
END;
$$;

ALTER FUNCTION private.staged_gift_is_legacy(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staged_gift_is_legacy(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.staged_gift_is_legacy(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.worker_public_name_in_tenant(
  p_tenant_id UUID,
  p_worker_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.worker_public_name_for(p_tenant_id, p_worker_id);
END;
$$;

ALTER FUNCTION private.worker_public_name_in_tenant(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_public_name_in_tenant(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.worker_public_name_in_tenant(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.review_staged_gift_allocations(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_allocations JSONB,
  p_expected_updated_at TIMESTAMPTZ,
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
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_fee RECORD;
  v_has_fee BOOLEAN;
  v_item RECORD;
  v_fund_id UUID;
  v_missionary_id UUID;
  v_amount BIGINT;
  v_memo TEXT;
  v_line_number INTEGER;
  v_is_fee BOOLEAN;
  v_target_ok BOOLEAN;
  v_rows JSONB;
  v_total_sum BIGINT;
  v_donor_count INTEGER;
  v_fee_elements INTEGER;
  v_taken INTEGER[];
  v_next INTEGER;
  v_plan JSONB;
  v_plan_item RECORD;
  v_assigned_line INTEGER;
  v_alloc_status TEXT;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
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
    RAISE EXCEPTION 'staged_gift_review_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_allocations IS NULL
     OR pg_catalog.jsonb_typeof(p_allocations) <> 'array'
     OR pg_catalog.jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'staged_gift_review_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT g.id, g.donation_id, g.legal_entity_id, g.amount, g.status, g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_reviewable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT a.line_number, a.fund_id, a.amount
    INTO v_fee
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
     AND a.is_fee_cover;
  v_has_fee := FOUND;

  v_rows := '[]'::JSONB;
  v_total_sum := 0;
  v_donor_count := 0;
  v_fee_elements := 0;
  v_taken := ARRAY[]::INTEGER[];

  IF v_has_fee THEN
    v_taken := pg_catalog.array_append(v_taken, v_fee.line_number);
  END IF;

  FOR v_item IN
    SELECT e.ordinality AS position, e.value AS element
      FROM pg_catalog.jsonb_array_elements(p_allocations) WITH ORDINALITY AS e(value, ordinality)
     ORDER BY e.ordinality
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.element) <> 'object' THEN
      RAISE EXCEPTION 'staged_gift_allocation_invalid'
        USING ERRCODE = '22023';
    END IF;

    v_fund_id := NULLIF(v_item.element ->> 'fund_id', '')::UUID;
    v_missionary_id := NULLIF(v_item.element ->> 'missionary_id', '')::UUID;
    v_amount := (v_item.element ->> 'amount')::BIGINT;
    v_memo := v_item.element ->> 'memo';
    v_line_number := (v_item.element ->> 'line_number')::INTEGER;

    IF ((v_fund_id IS NOT NULL)::INTEGER + (v_missionary_id IS NOT NULL)::INTEGER) <> 1
       OR v_amount IS NULL
       OR v_amount <= 0 THEN
      RAISE EXCEPTION 'staged_gift_allocation_invalid'
        USING ERRCODE = '22023';
    END IF;

    IF v_line_number IS NOT NULL AND (v_line_number < 1 OR v_line_number > 100) THEN
      RAISE EXCEPTION 'staged_gift_allocation_line_number_invalid'
        USING ERRCODE = '22023';
    END IF;

    v_is_fee := false;
    IF v_fund_id IS NOT NULL THEN
      SELECT f.is_reserved_fee_cover
        INTO v_is_fee
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.id = v_fund_id
         AND f.legal_entity_id = v_gift.legal_entity_id;
      v_target_ok := FOUND;
    ELSE
      SELECT true
        INTO v_target_ok
        FROM public.missionaries AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.id = v_missionary_id
         AND m.legal_entity_id = v_gift.legal_entity_id;
      v_target_ok := FOUND;
    END IF;

    IF v_target_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_allocation_target_invalid'
        USING ERRCODE = '23514';
    END IF;

    IF v_is_fee THEN
      v_fee_elements := v_fee_elements + 1;
      IF NOT v_has_fee
         OR v_fund_id IS DISTINCT FROM v_fee.fund_id
         OR v_amount IS DISTINCT FROM v_fee.amount
         OR v_missionary_id IS NOT NULL
         OR (v_line_number IS NOT NULL AND v_line_number IS DISTINCT FROM v_fee.line_number) THEN
        RAISE EXCEPTION 'staged_gift_fee_line_fixed'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      v_donor_count := v_donor_count + 1;
      IF v_line_number IS NOT NULL THEN
        IF v_line_number = ANY (v_taken) THEN
          RAISE EXCEPTION 'staged_gift_fee_line_fixed'
            USING ERRCODE = '23514';
        END IF;
        v_taken := pg_catalog.array_append(v_taken, v_line_number);
      END IF;
    END IF;

    v_total_sum := v_total_sum + v_amount;
    v_rows := v_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'position', v_item.position,
        'fund_id', v_fund_id,
        'missionary_id', v_missionary_id,
        'amount', v_amount,
        'memo', v_memo,
        'line_number', v_line_number,
        'fee', v_is_fee
      )
    );
  END LOOP;

  IF (v_has_fee AND v_fee_elements <> 1)
     OR (NOT v_has_fee AND v_fee_elements <> 0) THEN
    RAISE EXCEPTION 'staged_gift_fee_line_fixed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donor_count < 1 OR v_total_sum <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.max(n), 0)
    INTO v_next
    FROM (
      SELECT a.line_number AS n
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
      UNION ALL
      SELECT (r.value ->> 'line_number')::INTEGER AS n
        FROM pg_catalog.jsonb_array_elements(v_rows) AS r(value)
    ) AS nums;

  v_plan := '[]'::JSONB;

  FOR v_plan_item IN
    SELECT (r.value ->> 'fund_id')::UUID AS fund_id,
           (r.value ->> 'missionary_id')::UUID AS missionary_id,
           (r.value ->> 'amount')::BIGINT AS amount,
           r.value ->> 'memo' AS memo,
           (r.value ->> 'line_number')::INTEGER AS line_number,
           (r.value ->> 'fee')::BOOLEAN AS fee
      FROM pg_catalog.jsonb_array_elements(v_rows) AS r(value)
     ORDER BY (r.value ->> 'position')::BIGINT
  LOOP
    IF v_plan_item.fee THEN
      v_assigned_line := v_fee.line_number;
    ELSIF v_plan_item.line_number IS NOT NULL THEN
      v_assigned_line := v_plan_item.line_number;
    ELSE
      SELECT a.line_number
        INTO v_assigned_line
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
         AND NOT a.is_fee_cover
         AND a.fund_id IS NOT DISTINCT FROM v_plan_item.fund_id
         AND a.missionary_id IS NOT DISTINCT FROM v_plan_item.missionary_id
         AND (a.line_number = ANY (v_taken)) IS NOT TRUE
       ORDER BY a.line_number
       LIMIT 1;
      IF NOT FOUND THEN
        v_next := v_next + 1;
        IF v_next > 100 THEN
          RAISE EXCEPTION 'staged_gift_allocation_line_number_invalid'
            USING ERRCODE = '22023';
        END IF;
        v_assigned_line := v_next;
      END IF;
      v_taken := pg_catalog.array_append(v_taken, v_assigned_line);
    END IF;

    v_plan := v_plan || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'line_number', v_assigned_line,
        'fund_id', v_plan_item.fund_id,
        'missionary_id', v_plan_item.missionary_id,
        'amount', v_plan_item.amount,
        'memo', v_plan_item.memo,
        'is_fee_cover', v_plan_item.fee
      )
    );
  END LOOP;

  DELETE FROM public.staged_gift_allocations
   WHERE tenant_id = v_ctx.tenant_id
     AND staged_gift_id = p_staged_gift_id;

  INSERT INTO public.staged_gift_allocations (
    tenant_id,
    staged_gift_id,
    legal_entity_id,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount,
    memo
  )
  SELECT v_ctx.tenant_id,
         p_staged_gift_id,
         v_gift.legal_entity_id,
         plan.line_number,
         plan.fund_id,
         plan.missionary_id,
         plan.is_fee_cover,
         plan.amount,
         plan.memo
    FROM pg_catalog.jsonb_to_recordset(v_plan) AS plan(
           line_number INTEGER,
           fund_id UUID,
           missionary_id UUID,
           amount BIGINT,
           memo TEXT,
           is_fee_cover BOOLEAN
         )
   ORDER BY plan.line_number;

  v_alloc_status := CASE WHEN v_donor_count > 1 THEN 'split' ELSE 'corrected' END;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.staged_gifts AS g
     SET allocation_status = v_alloc_status,
         reviewed_at = v_now,
         reviewed_by_profile_id = v_profile_id,
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'plan', v_plan,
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

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.review_allocations',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'allocation_status', v_alloc_status,
      'line_count', pg_catalog.jsonb_array_length(v_plan)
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
    'staged_gift_allocations_reviewed',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'allocation_status', v_alloc_status,
      'line_count', pg_catalog.jsonb_array_length(v_plan),
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'allocation_status', v_alloc_status,
    'line_count', pg_catalog.jsonb_array_length(v_plan),
    'updated_at', v_now
  );
END;
$$;

CREATE FUNCTION tenant_guard.relink_staged_gift_donor(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_donor_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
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
  v_donation_id UUID;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_donor_exists BOOLEAN;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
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
    RAISE EXCEPTION 'staged_gift_relink_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_donor_id IS NULL
     OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'staged_gift_relink_input_invalid'
      USING ERRCODE = '22023';
  END IF;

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

  PERFORM d.id
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  SELECT g.id, g.donation_id, g.donor_id, g.status, g.updated_at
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

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_relinkable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT true
    INTO v_donor_exists
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = p_donor_id;
  v_donor_exists := FOUND;

  IF v_donor_exists IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.donations AS d
     SET donor_id = p_donor_id,
         updated_at = v_now
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_gift.donation_id;

  UPDATE public.staged_gifts AS g
     SET donor_id = p_donor_id,
         donor_match_status = 'corrected',
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'donor_id', p_donor_id,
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

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.relink_donor',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'from_donor_id', v_gift.donor_id,
      'donor_id', p_donor_id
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
    'staged_gift_donor_relinked',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from_donor_id', v_gift.donor_id,
      'to_donor_id', p_donor_id,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'donation_id', v_gift.donation_id,
    'from_donor_id', v_gift.donor_id,
    'donor_id', p_donor_id,
    'updated_at', v_now
  );
END;
$$;

CREATE FUNCTION tenant_guard.approve_and_post_staged_gift(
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

REVOKE ALL ON FUNCTION
  tenant_guard.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT),
  tenant_guard.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT),
  tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT),
  tenant_guard.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT),
  tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.review_staged_gift_allocations(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_allocations JSONB,
  p_expected_updated_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.review_staged_gift_allocations(
    p_tenant_id,
    p_staged_gift_id,
    p_allocations,
    p_expected_updated_at,
    p_reason
  );
$$;

CREATE FUNCTION public.relink_staged_gift_donor(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_donor_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.relink_staged_gift_donor(
    p_tenant_id,
    p_staged_gift_id,
    p_donor_id,
    p_expected_updated_at,
    p_reason
  );
$$;

CREATE FUNCTION public.approve_and_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.approve_and_post_staged_gift(
    p_tenant_id,
    p_staged_gift_id,
    p_expected_updated_at,
    p_idempotency_key,
    p_reason
  );
$$;

ALTER FUNCTION public.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT) OWNER TO postgres;
ALTER FUNCTION public.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT) OWNER TO postgres;
ALTER FUNCTION public.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT),
  public.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT),
  public.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.review_staged_gift_allocations(UUID, UUID, JSONB, TIMESTAMPTZ, TEXT),
  public.relink_staged_gift_donor(UUID, UUID, UUID, TIMESTAMPTZ, TEXT),
  public.approve_and_post_staged_gift(UUID, UUID, TIMESTAMPTZ, UUID, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
