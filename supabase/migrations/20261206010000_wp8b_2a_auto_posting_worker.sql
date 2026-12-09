-- WP8b pull request 2a, the posting worker (AL-2681): while an organization's
-- automatic-posting setting is on, the money schedule posts its clean, paid,
-- line-based gifts with no person involved.
--
-- 1. tenant_guard.auto_post_staged_gift(tenant, staged gift) enters the tenant
--    as a worker and posts one gift in approval's own transaction: the same
--    locks in the same order (the organization, then the donation, then the
--    gift), the same refusals and the same posted gift, lines, receipt fact
--    and audit row as tenant_guard.approve_and_post_staged_gift, with
--    posted_by_mode 'auto', no user, no assignment and the version of the
--    setting it posted under, read FOR SHARE so a change of the setting waits
--    for the post or the post sees the change. It writes no command log.
--    Only the gift's own organization's setting counts; with none, or off,
--    it answers auto_posting_off and writes nothing.
--    A gift that has ever had a hold, open or resolved, is a person's: the
--    worker answers held and writes nothing. A gift whose worker (named on a
--    line, or owning a line's fund) is no longer standard or sensitive, or
--    whose amount reaches the threshold, gets the hold intake would have
--    recorded, is marked held and is not posted. A gift that only waits (a
--    payment not final, an open refund reservation, an open dispute or a
--    deferred event) gets no hold.
-- 2. public.auto_post_staged_gift(staged gift), the worker wrapper: one
--    read of the gift's organization, unknown_anchor when there is none.
-- 3. public.money_due_work gains a fifth list, 'auto_post': the oldest clean
--    gifts of organizations whose setting is on, within the same limit.
--
-- Locks: none on any table. CREATE FUNCTION and CREATE OR REPLACE take each
-- function's object lock; GRANT and REVOKE take the schema's and the
-- functions' catalog rows. lock_timeout = '5s' stops a run rather than let it
-- queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION tenant_guard.auto_post_staged_gift (42723, function
-- already exists), rolling back and changing nothing. This file has committed
-- when this read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.auto_post_staged_gift(uuid)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261206010000.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back and every organization's setting is off. Gifts
-- the worker posted stay posted; they are ordinary posted gifts. The full
-- Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM public.contribution_approval_policies WHERE auto_posting_enabled) THEN
--       RAISE EXCEPTION 'auto_posting_still_on'
--         USING DETAIL = 'Turn automatic posting off for every organization before the worker is removed.';
--     END IF;
--   END $$;
--   re-run, verbatim, the CREATE OR REPLACE FUNCTION public.money_due_work(integer)
--     from 20261128080000, with its REVOKE and GRANT;
--   DROP FUNCTION public.auto_post_staged_gift(uuid);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.auto_post_staged_gift(uuid, uuid);
--   RESET ROLE;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.auto_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_policy RECORD;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_alloc RECORD;
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
  v_fund_name TEXT;
  v_fund_kind TEXT;
  v_fund_restriction_class TEXT;
  v_label TEXT;
  v_line_obj JSONB;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Automatic posting runs only at READ COMMITTED.';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);

  IF (v_tenant_status = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'organization_inactive',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT cp.auto_posting_enabled,
         cp.auto_posting_version,
         cp.large_gift_threshold_cents
    INTO v_policy
    FROM public.contribution_approval_policies AS cp
   WHERE cp.tenant_id = p_tenant_id
     FOR SHARE;

  IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'auto_posting_off',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT d.id,
         d.status,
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
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = p_tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_posted',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_refunded_or_closed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'payment_not_final',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_donor_required',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.staged_gift_id = p_staged_gift_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', '[]'::JSONB,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'refund_reserved',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_refunded_or_closed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_tenant_id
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
       AND t.tenant_id = p_tenant_id
     WHERE l.tenant_id = p_tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'deferred_event',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT pg_catalog.sum(a.amount),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_allocations_unbalanced',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM public.staged_gift_allocations AS a
    LEFT JOIN public.funds AS f
      ON f.tenant_id = a.tenant_id
     AND f.id = a.fund_id
   CROSS JOIN LATERAL (SELECT COALESCE(a.missionary_id, f.missionary_id) AS missionary_id) AS w
   WHERE a.tenant_id = p_tenant_id
     AND a.staged_gift_id = p_staged_gift_id
     AND w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = p_tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
    INTO v_restricted
    FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = p_tenant_id
     AND m.id = w.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

  v_holds := '[]'::JSONB;
  IF pg_catalog.cardinality(v_restricted) > 0 THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'restricted_worker',
      'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
  END IF;

  v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
  IF v_large IS NOT NULL THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', v_large,
      'details', pg_catalog.jsonb_build_object(
        'amount', v_gift.amount,
        'currency', v_gift.currency,
        'threshold_cents', v_policy.large_gift_threshold_cents)));
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
    INSERT INTO public.staged_gift_holds (
      tenant_id,
      staged_gift_id,
      donation_id,
      legal_entity_id,
      reason,
      details
    )
    SELECT p_tenant_id,
           p_staged_gift_id,
           v_donation.id,
           v_gift.legal_entity_id,
           h.value ->> 'reason',
           h.value -> 'details'
      FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

    UPDATE public.staged_gifts AS g
       SET review_reason = 'held',
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
      INTO v_recorded
      FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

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
      NULL,
      'staged_gift_held',
      'staged_gift',
      p_staged_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'held_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'reasons', v_recorded
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', v_recorded,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'legal_entity_not_found',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = p_tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'donor_not_found',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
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
    p_tenant_id,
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
    'auto',
    NULL,
    NULL,
    v_policy.auto_posting_version,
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
  SELECT p_tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := '[]'::JSONB;
    FOR v_alloc IN
      SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.staged_gift_id = p_staged_gift_id
       ORDER BY a.line_number
    LOOP
      v_fund_kind := NULL;
      v_fund_restriction_class := NULL;
      IF v_alloc.fund_id IS NOT NULL THEN
        SELECT f.name, f.fund_kind, f.restriction_class
          INTO v_fund_name, v_fund_kind, v_fund_restriction_class
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.id = v_alloc.fund_id;
        v_label := v_fund_name;
      ELSE
        v_label := private.worker_public_name_in_tenant(p_tenant_id, v_alloc.missionary_id);
      END IF;

      v_line_obj := pg_catalog.jsonb_build_object(
        'line_number', v_alloc.line_number,
        'amount_cents', v_alloc.amount,
        'is_fee_cover', v_alloc.is_fee_cover,
        'fund_id', v_alloc.fund_id,
        'missionary_id', v_alloc.missionary_id,
        'label', v_label
      );
      IF v_alloc.fund_id IS NOT NULL
         AND NOT v_alloc.is_fee_cover
         AND v_fund_kind = 'organization' THEN
        v_line_obj := v_line_obj || pg_catalog.jsonb_build_object(
          'restriction_class', v_fund_restriction_class
        );
      END IF;

      v_lines_snapshot := v_lines_snapshot || pg_catalog.jsonb_build_array(v_line_obj);
    END LOOP;

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      p_tenant_id,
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
      p_tenant_id,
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
         updated_at = v_now
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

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
    NULL,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'posted_by_mode', 'auto',
      'auto_posting_policy_version', v_policy.auto_posting_version,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'posted',
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'auto_posting_policy_version', v_policy.auto_posting_version,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number
  );
END;
$$;

CREATE FUNCTION public.auto_post_staged_gift(p_staged_gift_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT g.tenant_id INTO v_tenant FROM public.staged_gifts AS g WHERE g.id = p_staged_gift_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'staged_gift_id', p_staged_gift_id);
  END IF;

  RETURN tenant_guard.auto_post_staged_gift(v_tenant, p_staged_gift_id);
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.auto_post_staged_gift(UUID, UUID),
  public.auto_post_staged_gift(UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.auto_post_staged_gift(UUID, UUID),
  public.auto_post_staged_gift(UUID)
  TO service_role;

ALTER FUNCTION tenant_guard.auto_post_staged_gift(UUID, UUID) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit INTEGER)
RETURNS TABLE (kind TEXT, id UUID, tenant_id UUID, detail TEXT)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  (SELECT 'operation'::TEXT, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND b.status = 'active'
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND COALESCE(d.refund_amount, 0) = 0
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'account'::TEXT, a.id, a.tenant_id, a.provider_account_id
     FROM public.payment_provider_accounts AS a
     JOIN public.payment_account_bindings AS b
       ON b.tenant_id = a.tenant_id
      AND b.legal_entity_id = a.legal_entity_id
      AND b.provider_account_ref = a.provider_account_id
      AND b.livemode = a.livemode
    WHERE a.livemode = false
      AND b.status IN ('pending', 'active', 'restricted')
    ORDER BY a.reconciled_at NULLS FIRST, a.id
    LIMIT p_limit);
$fn$;

REVOKE ALL ON FUNCTION public.money_due_work(INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.money_due_work(INTEGER) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
