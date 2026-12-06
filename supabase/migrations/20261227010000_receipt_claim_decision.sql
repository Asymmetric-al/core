-- Apply before promoting the application. The adjustment command records its receipt
-- decision while holding the donation and staged gift. Previous callers keep the
-- same signature and return columns. Existing rows retain their historical evidence.
-- ACCESS EXCLUSIVE on contribution_adjustments adds nullable metadata without a
-- rewrite. A timeout aborts this file; dispatch Release anew after contention clears.
-- Recovery: SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE
-- table_schema='public' AND table_name='contribution_adjustments' AND column_name='receipt_decision');
-- Down: first redeploy the previous application. Restore apply_contribution_adjustment_locked
-- from 20261202020000 and the receipt functions from 20261221010100 as postgres.
-- Retain the decision columns for forward recovery after any real adjustment is recorded.
BEGIN;
SET LOCAL ROLE postgres;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.contribution_adjustments
  ADD COLUMN receipt_decision text CHECK (receipt_decision IN ('not_due','replace_first','follow_up')),
  ADD COLUMN receipt_action text CHECK (receipt_action IN ('email','pdf','defer'));

CREATE OR REPLACE FUNCTION public.apply_contribution_adjustment_locked(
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
  p_decision_reason TEXT DEFAULT NULL,
  p_confirmed_receipt_delivery JSONB DEFAULT NULL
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
  v_gift_receipt text;
  v_before_payment text;
  v_decision text := 'not_due';
  v_action text := p_confirmed_receipt_delivery->>'choice';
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

  SELECT d.id, d.intake_format, d.status, d.amount, d.refund_amount
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'contribution_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT g.status, g.receipt_status
    INTO v_staged_status, v_gift_receipt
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
               payload = r.payload || pg_catalog.jsonb_build_object('confirmedReceiptDelivery', p_confirmed_receipt_delivery),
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

  IF p_effective_values ?| ARRAY['amountCents','fundId','missionaryId','designationLines','paymentStatus'] THEN
    IF v_gift_receipt = 'sent' THEN
      v_decision := 'follow_up';
    ELSIF v_staged_status IS NOT NULL AND v_staged_status <> 'refunded'
        AND COALESCE(v_gift_receipt, 'pending') NOT IN ('not_required','suppressed')
        AND NOT (v_donation.refund_amount > 0 AND v_donation.refund_amount >= v_donation.amount) THEN
      SELECT a.effective_values->>'paymentStatus' INTO v_before_payment
        FROM public.contribution_adjustments AS a
       WHERE a.tenant_id = p_tenant_id AND a.donation_id = p_donation_id
         AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
       ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
      v_before_payment := COALESCE(v_before_payment, v_donation.status);
      IF pg_catalog.lower(pg_catalog.btrim(v_before_payment)) IN ('completed','succeeded','success')
         AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p_effective_values->>'paymentStatus', v_before_payment))) IN ('completed','succeeded','success') THEN
        v_decision := 'replace_first';
      END IF;
    END IF;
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
    receipt_decision,
    receipt_action,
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
    v_decision,
    CASE WHEN v_decision <> 'not_due' THEN v_action END,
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
           payload = r.payload || pg_catalog.jsonb_build_object('confirmedReceiptDelivery', p_confirmed_receipt_delivery),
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

CREATE OR REPLACE FUNCTION public.mail_delivery_claim(
  p_tenant_id UUID,
  p_id UUID,
  p_request_digest TEXT,
  p_consent JSONB DEFAULT NULL,
  p_refusal_message TEXT DEFAULT NULL,
  p_withhold TEXT DEFAULT NULL,
  p_take_up BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_repeat BOOLEAN;
  v_error TEXT;
  v_withhold TEXT := p_withhold;
  v_donation UUID;
  v_gift_status TEXT;
  v_receipt_status TEXT;
  v_snapshot_adjustment UUID;
  v_corrected_payment TEXT;
BEGIN
  IF (p_consent IS NOT NULL AND (
    pg_catalog.jsonb_typeof(p_consent) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(p_consent->'allowed') IS DISTINCT FROM 'boolean'
  )) OR (
    p_withhold IS NOT NULL AND p_withhold NOT IN ('gift_refunded', 'gift_not_posted')
  ) THEN
    RAISE EXCEPTION 'mail_request_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT l.* INTO v_row
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.id = p_id
     AND l.purpose IS NOT NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mail_record_not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_row.purpose = 'updated_receipt' THEN
    SELECT g.donation_id, s.adjustment_id INTO v_donation, v_snapshot_adjustment
      FROM public.staged_gifts AS g
      JOIN public.contribution_receipt_snapshots AS s
        ON s.tenant_id = g.tenant_id AND s.donation_id = g.donation_id
       AND s.id = v_row.source_id AND s.kind = 'email'
     WHERE g.tenant_id = p_tenant_id AND g.id = v_row.staged_gift_id
       AND v_row.source_kind = 'receipt_snapshot';
    IF NOT FOUND OR NOT public.check_correction_receipt_claim_current(
         p_tenant_id, v_donation, v_snapshot_adjustment, v_row.source_id) THEN
      v_withhold := 'receipt_superseded';
    END IF;
  END IF;

  IF v_row.purpose IN ('receipt','updated_receipt') AND v_row.staged_gift_id IS NOT NULL THEN
    SELECT g.donation_id, g.status, g.receipt_status INTO v_donation, v_gift_status, v_receipt_status
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = v_row.staged_gift_id
       FOR NO KEY UPDATE;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF NOT (
    v_row.requested_at > v_now - INTERVAL '23 hours'
    AND (
      v_row.status = 'pending'
      OR (
        v_row.status = 'submitting'
        AND v_row.claimed_at < v_now - INTERVAL '10 minutes'
      )
    )
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'status', v_row.status,
      'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
    );
  END IF;

  v_repeat := v_row.status = 'submitting';

  IF v_donation IS NOT NULL THEN
    SELECT a.effective_values->>'paymentStatus' INTO v_corrected_payment
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation
       AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
     ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
  END IF;
  IF (v_gift_status = 'refunded' OR v_corrected_payment = 'refunded')
     AND (v_row.purpose = 'receipt' OR v_receipt_status IS DISTINCT FROM 'sent') THEN
    v_withhold := 'gift_refunded';
  END IF;

  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation
       AND a.status = 'applied' AND a.receipt_decision IN ('replace_first','follow_up')
       AND a.receipt_action IN ('email','pdf')
  ) THEN
    v_withhold := 'receipt_superseded';
  END IF;

  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.contribution_receipt_snapshots AS s
      JOIN public.contribution_adjustments AS a
        ON a.tenant_id = s.tenant_id
       AND a.id = s.adjustment_id
     WHERE s.tenant_id = p_tenant_id
       AND s.donation_id = v_donation
       AND a.donation_id = v_donation
       AND a.status = 'applied'
  ) THEN
    v_withhold := 'receipt_superseded';
  END IF;

  IF v_withhold IS NOT NULL THEN
    UPDATE public.email_send_logs AS l
       SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'not_sent' END,
           error_code = v_withhold,
           error_message = NULL
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'withheld', true,
      'status', v_row.status, 'error_code', v_row.error_code,
      'message_id', v_row.resend_message_id
    );
  END IF;

  IF p_request_digest IS DISTINCT FROM v_row.request_digest THEN
    UPDATE public.email_send_logs AS l
       SET status = 'unknown',
           error_code = 'request_changed',
           error_message = NULL
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'status', v_row.status,
      'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
    );
  END IF;

  IF (p_consent->>'allowed')::BOOLEAN IS FALSE THEN
    v_error := CASE
      WHEN v_repeat THEN 'refused_after_call'
      ELSE COALESCE(p_consent->>'reason', 'consent_refused')
    END;
    UPDATE public.email_send_logs AS l
       SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'suppressed' END,
           error_code = v_error,
           error_message = NULL,
           consent = p_consent || pg_catalog.jsonb_build_object('at_open', l.consent)
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    IF NOT v_repeat AND v_row.staged_gift_id IS NOT NULL THEN
      UPDATE public.staged_gifts AS g
         SET receipt_status = 'suppressed',
             receipt_send_log_id = NULL,
             last_error_code = v_error,
             last_error_message = NULLIF(p_refusal_message, ''),
             updated_at = pg_catalog.clock_timestamp()
       WHERE g.tenant_id = p_tenant_id
         AND g.id = v_row.staged_gift_id
         AND g.receipt_status IS DISTINCT FROM 'sent'
         AND g.last_error_code IS DISTINCT FROM 'email.failed';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'refused', true,
      'status', v_row.status, 'error_code', v_row.error_code,
      'message_id', v_row.resend_message_id
    );
  END IF;

  UPDATE public.email_send_logs AS l
     SET status = 'submitting',
         claimed_at = v_now,
         retry_count = l.retry_count + CASE WHEN v_repeat THEN 1 ELSE 0 END
   WHERE l.id = v_row.id
  RETURNING l.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id, 'claimed', true, 'status', v_row.status,
    'repeat', v_repeat, 'submission_key', v_row.idempotency_key,
    'address_format', v_row.metadata->'address_format',
    'claimed_at', v_row.claimed_at
  );
END;
$$;

CREATE FUNCTION public.receipt_attempt_can_project(p_candidate uuid, p_current uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT p_current IS NULL OR p_current = p_candidate OR EXISTS (
    SELECT 1 FROM public.email_send_logs AS incoming
    JOIN public.email_send_logs AS prior ON prior.tenant_id = incoming.tenant_id
    LEFT JOIN public.contribution_receipt_snapshots AS ns
      ON ns.tenant_id = incoming.tenant_id AND ns.id = incoming.source_id AND incoming.purpose = 'updated_receipt'
    LEFT JOIN public.contribution_receipt_snapshots AS os
      ON os.tenant_id = prior.tenant_id AND os.id = prior.source_id AND prior.purpose = 'updated_receipt'
    LEFT JOIN public.contribution_adjustments AS na ON na.tenant_id = ns.tenant_id AND na.id = ns.adjustment_id
    LEFT JOIN public.contribution_adjustments AS oa ON oa.tenant_id = os.tenant_id AND oa.id = os.adjustment_id
    WHERE incoming.id = p_candidate AND prior.id = p_current
      AND CASE
        WHEN prior.purpose IS NULL THEN true
        WHEN prior.staged_gift_id IS DISTINCT FROM incoming.staged_gift_id THEN false
        WHEN incoming.source_id = prior.source_id AND incoming.source_kind = prior.source_kind THEN
          EXISTS (
            WITH RECURSIVE parents(id) AS (
              SELECT incoming.resend_of
              UNION
              SELECT l.resend_of FROM public.email_send_logs AS l JOIN parents ON parents.id = l.id
               WHERE l.tenant_id = incoming.tenant_id AND l.resend_of IS NOT NULL
            )
            SELECT 1 FROM parents WHERE id = prior.id
          )
        WHEN ns.id IS NOT NULL AND os.id IS NOT NULL THEN
          (COALESCE(na.created_at,ns.created_at),COALESCE(na.id,ns.id)) >
          (COALESCE(oa.created_at,os.created_at),COALESCE(oa.id,os.id))
        ELSE ns.id IS NOT NULL AND prior.purpose = 'receipt'
      END
  );
$$;
REVOKE ALL ON FUNCTION public.receipt_attempt_can_project(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.receipt_attempt_can_project(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mail_delivery_settle(
  p_tenant_id UUID,
  p_id UUID,
  p_outcome TEXT,
  p_message_id TEXT,
  p_error_code TEXT,
  p_error_message TEXT,
  p_claimed_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_current_claim BOOLEAN;
  v_own BOOLEAN;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown') THEN
    RAISE EXCEPTION 'mail_outcome_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT l.* INTO v_row
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.id = p_id
     AND l.purpose IS NOT NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mail_record_not_found'
      USING ERRCODE = '42501';
  END IF;

  v_current_claim := p_claimed_at IS NOT NULL
    AND v_row.claimed_at IS NOT DISTINCT FROM p_claimed_at;
  v_own := v_row.status = 'submitting' AND v_current_claim;

  IF p_outcome = 'sent' THEN
    IF v_row.status IN ('submitting', 'unknown') THEN
      UPDATE public.email_send_logs AS l
         SET status = 'sent',
             resend_message_id = COALESCE(p_message_id, l.resend_message_id),
             sent_at = COALESCE(l.sent_at, v_now),
             error_code = NULL,
             error_message = NULL
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
      IF v_row.staged_gift_id IS NOT NULL THEN
        UPDATE public.staged_gifts AS g
           SET receipt_status = 'sent',
               receipt_send_log_id = v_row.id,
               last_error_code = NULL,
               last_error_message = NULL,
               updated_at = v_now
         WHERE g.tenant_id = p_tenant_id
           AND g.id = v_row.staged_gift_id
           AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id);
      END IF;
    ELSIF v_row.resend_message_id IS NULL AND p_message_id IS NOT NULL
          AND v_row.status IN ('sent', 'bounced', 'complained') THEN
      UPDATE public.email_send_logs AS l
         SET resend_message_id = p_message_id
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
    END IF;
  ELSIF p_outcome = 'failed' THEN
    IF v_own THEN
      UPDATE public.email_send_logs AS l
         SET status = 'failed',
             error_code = p_error_code,
             error_message = p_error_message
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
      IF v_row.staged_gift_id IS NOT NULL THEN
        UPDATE public.staged_gifts AS g
           SET receipt_status = 'failed',
               receipt_send_log_id = v_row.id,
               last_error_code = p_error_code,
               last_error_message = p_error_message,
               updated_at = v_now
         WHERE g.tenant_id = p_tenant_id
           AND g.id = v_row.staged_gift_id
           AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
           AND g.receipt_status IS DISTINCT FROM 'sent';
      END IF;
    END IF;
  ELSIF p_outcome = 'unknown' THEN
    IF v_own THEN
      UPDATE public.email_send_logs AS l
         SET status = 'unknown',
             error_code = p_error_code,
             error_message = p_error_message
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
    END IF;
  ELSE
    IF v_own THEN
      UPDATE public.email_send_logs AS l
         SET error_code = p_error_code,
             error_message = p_error_message
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id, 'status', v_row.status,
    'error_code', v_row.error_code, 'message_id', v_row.resend_message_id,
    'error_message', v_row.error_message, 'current_claim', v_current_claim
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mail_delivery_open(
  p_tenant_id UUID,
  p_request JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_purpose TEXT := p_request->>'purpose';
  v_base TEXT := p_request->>'submission_key';
  v_source_kind TEXT := p_request->>'source_kind';
  v_source_id UUID := NULLIF(p_request->>'source_id', '')::UUID;
  v_gift UUID := NULLIF(p_request->>'staged_gift_id', '')::UUID;
  v_recipient_kind TEXT := p_request->>'recipient_kind';
  v_recipient_id UUID := NULLIF(p_request->>'recipient_id', '')::UUID;
  v_follow BOOLEAN := COALESCE((p_request->>'follow_up')::BOOLEAN, false);
  v_resend_of UUID := NULLIF(p_request->>'resend_of', '')::UUID;
  v_consent JSONB := p_request->'consent';
  v_sender_ready BOOLEAN := COALESCE((p_request->>'sender_ready')::BOOLEAN, false);
  v_requested_at TIMESTAMPTZ := COALESCE(
    NULLIF(p_request->>'requested_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_key TEXT;
  v_prior public.email_send_logs%ROWTYPE;
  v_row public.email_send_logs%ROWTYPE;
  v_status TEXT;
  v_error TEXT;
  v_created BOOLEAN := false;
  v_repaired BOOLEAN := false;
  v_answer_prior BOOLEAN := false;
BEGIN
  IF p_tenant_id IS NULL
     OR v_purpose IS NULL
     OR v_base IS NULL OR pg_catalog.length(v_base) = 0
     OR v_source_kind IS NULL OR v_source_id IS NULL
     OR v_recipient_kind IS NULL OR v_recipient_id IS NULL
     OR pg_catalog.jsonb_typeof(v_consent) IS DISTINCT FROM 'object'
     OR (v_consent->>'allowed') IS NULL THEN
    RAISE EXCEPTION 'mail_request_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_gift IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.id = v_gift
  ) THEN
    RAISE EXCEPTION 'mail_gift_not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_source_kind = 'staged_gift' AND v_source_id IS DISTINCT FROM v_gift THEN
    RAISE EXCEPTION 'mail_request_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_source_kind = 'receipt_snapshot' AND NOT EXISTS (
    SELECT 1 FROM public.contribution_receipt_snapshots AS s
     WHERE s.tenant_id = p_tenant_id AND s.id = v_source_id
  ) THEN
    RAISE EXCEPTION 'mail_source_not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_recipient_kind = 'donor' AND NOT EXISTS (
    SELECT 1 FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_recipient_id
  ) THEN
    RAISE EXCEPTION 'mail_recipient_not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_resend_of IS NOT NULL THEN
    SELECT l.* INTO v_prior
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.id = v_resend_of
       AND l.purpose = v_purpose
       AND l.source_kind = v_source_kind
       AND l.source_id = v_source_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'mail_resend_of_not_found'
        USING ERRCODE = '42501';
    END IF;
    IF v_prior.status IN ('pending', 'submitting') THEN
      v_row := v_prior;
      v_answer_prior := true;
    ELSE
      v_key := v_base || '/resend/' || v_prior.id::TEXT;
    END IF;
  ELSIF v_follow THEN
    SELECT l.* INTO v_prior
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.purpose = v_purpose
       AND l.source_kind = v_source_kind
       AND l.source_id = v_source_id
       AND NOT EXISTS (
         SELECT 1 FROM public.email_send_logs AS n
          WHERE n.tenant_id = l.tenant_id AND n.resend_of = l.id
       )
     ORDER BY l.requested_at DESC, l.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      v_key := v_base;
    ELSIF v_prior.status IN ('failed', 'not_sent', 'suppressed') THEN
      v_key := v_base || '/after/' || v_prior.id::TEXT;
      v_resend_of := v_prior.id;
    ELSE
      v_row := v_prior;
      v_answer_prior := true;
    END IF;
  ELSE
    v_key := v_base;
  END IF;

  IF NOT v_answer_prior THEN
    IF pg_catalog.length(v_key) > 256 THEN
      RAISE EXCEPTION 'mail_key_too_long'
        USING ERRCODE = '22023';
    END IF;

    v_status := CASE
      WHEN (v_consent->>'allowed')::BOOLEAN IS NOT TRUE THEN 'suppressed'
      WHEN NOT v_sender_ready THEN 'not_sent'
      ELSE 'pending'
    END;
    v_error := CASE v_status
      WHEN 'suppressed' THEN COALESCE(v_consent->>'reason', 'consent_refused')
      WHEN 'not_sent' THEN 'sender_missing'
    END;

    INSERT INTO public.email_send_logs (
      tenant_id, idempotency_key, correlation_id, status, recipient_count,
      message_type, template_id, template_version_id, requested_at,
      error_code, error_message, retry_count, metadata, purpose, source_kind,
      source_id, staged_gift_id, recipient_kind, recipient_id, artifact_id,
      consent, resend_of, request_digest
    )
    VALUES (
      p_tenant_id,
      v_key,
      pg_catalog.gen_random_uuid()::TEXT,
      v_status,
      1,
      COALESCE(p_request->>'message_type', 'transactional'),
      NULLIF(p_request->>'template_id', ''),
      NULLIF(p_request->>'template_version_id', '')::UUID,
      v_requested_at,
      v_error,
      CASE WHEN v_status = 'not_sent' THEN 'No sender is connected for this organization.' END,
      0,
      COALESCE(p_request->'metadata', '{}'::JSONB),
      v_purpose,
      v_source_kind,
      v_source_id,
      v_gift,
      v_recipient_kind,
      v_recipient_id,
      NULLIF(p_request->>'artifact_id', '')::UUID,
      v_consent,
      v_resend_of,
      p_request->>'request_digest'
    )
    ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
    RETURNING * INTO v_row;

    IF FOUND THEN
      v_created := true;
      IF v_status = 'suppressed' AND v_gift IS NOT NULL THEN
        UPDATE public.staged_gifts AS g
           SET receipt_status = 'suppressed',
               receipt_send_log_id = NULL,
               last_error_code = v_error,
               last_error_message = NULLIF(p_request->>'refusal_message', ''),
               updated_at = pg_catalog.clock_timestamp()
         WHERE g.tenant_id = p_tenant_id
           AND g.id = v_gift
           AND g.receipt_status IS DISTINCT FROM 'sent'
           AND g.last_error_code IS DISTINCT FROM 'email.failed';
      END IF;
    ELSE
      SELECT l.* INTO v_row
        FROM public.email_send_logs AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.idempotency_key = v_key;
      IF v_row.purpose IS DISTINCT FROM v_purpose
         OR v_row.source_kind IS DISTINCT FROM v_source_kind
         OR v_row.source_id IS DISTINCT FROM v_source_id THEN
        RAISE EXCEPTION 'mail_key_conflict'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  IF NOT v_created
     AND v_row.status IN ('sent', 'bounced', 'complained')
     AND v_row.staged_gift_id IS NOT NULL THEN
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'sent',
           receipt_send_log_id = v_row.id,
           last_error_code = NULL,
           last_error_message = NULL,
           updated_at = pg_catalog.clock_timestamp()
     WHERE g.tenant_id = p_tenant_id
       AND g.id = v_row.staged_gift_id
       AND g.receipt_status IS DISTINCT FROM 'sent'
       AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
       AND g.last_error_code IS DISTINCT FROM 'email.failed';
    v_repaired := FOUND;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id,
    'status', v_row.status,
    'created', v_created,
    'repaired', v_repaired,
    'submission_key', v_row.idempotency_key,
    'resend_of', v_row.resend_of,
    'request_digest', v_row.request_digest,
    'error_code', v_row.error_code,
    'message_id', v_row.resend_message_id,
    'requested_at', v_row.requested_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mail_delivery_repair(
  p_tenant_id UUID,
  p_purpose TEXT,
  p_source_kind TEXT,
  p_source_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_repaired BOOLEAN := false;
BEGIN
  SELECT l.* INTO v_row
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.purpose = p_purpose
     AND l.source_kind = p_source_kind
     AND l.source_id = p_source_id
     AND l.status IN ('sent', 'bounced', 'complained')
   ORDER BY l.requested_at DESC, l.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('repaired', false, 'id', NULL);
  END IF;

  IF v_row.staged_gift_id IS NOT NULL THEN
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'sent',
           receipt_send_log_id = v_row.id,
           last_error_code = NULL,
           last_error_message = NULL,
           updated_at = pg_catalog.clock_timestamp()
     WHERE g.tenant_id = p_tenant_id
       AND g.id = v_row.staged_gift_id
       AND g.receipt_status IS DISTINCT FROM 'sent'
       AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
       AND g.last_error_code IS DISTINCT FROM 'email.failed';
    v_repaired := FOUND;
  END IF;

  RETURN pg_catalog.jsonb_build_object('repaired', v_repaired, 'id', v_row.id);
END;
$$;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
