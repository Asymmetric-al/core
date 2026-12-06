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

  IF v_row.purpose = 'receipt' AND v_row.staged_gift_id IS NOT NULL THEN
    SELECT g.donation_id, g.status INTO v_donation, v_gift_status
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

  IF v_withhold IS NULL AND v_gift_status = 'refunded' THEN
    v_withhold := 'gift_refunded';
  END IF;

  IF v_withhold IS NULL AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation
       AND a.status = 'applied' AND a.receipt_decision IN ('replace_first','follow_up')
       AND a.receipt_action IN ('email','pdf')
  ) THEN
    v_withhold := 'receipt_superseded';
  END IF;

  IF v_withhold IS NULL AND v_donation IS NOT NULL AND EXISTS (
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

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
