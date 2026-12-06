-- Both first claims and receipt take-ups serialize with a staged gift refund.
-- A settle identifies the latest claim by its timestamp, including after completion.
-- Older callers ignore the additional current_claim field.
-- A correction reads the leaf of its delivery chain even when attempts share a request time.
-- On rollback CREATE OR REPLACE public.claim_correction_receipt_snapshot from 20261202020000
-- to preserve its grants, then drop public.correction_receipt_latest_attempt(uuid,uuid).
-- Rollback: restore the seven-argument public.mail_delivery_claim and mail_delivery_settle definitions
-- from 20261213010000_wp8b_3_p3b_1_mail_senders.sql as postgres.
BEGIN;
SET LOCAL ROLE postgres;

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
           AND g.id = v_row.staged_gift_id;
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

CREATE OR REPLACE FUNCTION public.correction_receipt_latest_attempt(p_tenant_id uuid, p_snapshot_id uuid)
RETURNS TABLE(status text, requested_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT l.status, l.requested_at
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.metadata->>'receiptSnapshotId' = p_snapshot_id::TEXT
       AND NOT EXISTS (
         SELECT 1 FROM public.email_send_logs AS successor
          WHERE successor.tenant_id = l.tenant_id AND successor.resend_of = l.id
       )
     ORDER BY l.requested_at DESC, l.id DESC
     LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.correction_receipt_latest_attempt(uuid,uuid) FROM PUBLIC, anon, authenticated, tenant_guard, service_role;
GRANT EXECUTE ON FUNCTION public.correction_receipt_latest_attempt(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_correction_receipt_snapshot(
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
      FROM public.correction_receipt_latest_attempt(p_tenant_id, v_snap.id) AS l;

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

COMMIT;
