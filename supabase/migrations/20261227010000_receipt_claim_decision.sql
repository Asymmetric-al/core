-- Apply the migration before promoting the application. The 13-argument adjustment
-- command keeps its defaults and result for the older build. Both builds record the
-- decision under the donation and staged-gift locks. The new 14-argument call also
-- rejects a changed preview before committing. Old snapshot callers understand the
-- existing_not_sent outcome when a refund wins. No provider is contacted here.
-- ACCESS EXCLUSIVE on contribution_adjustments covers the two nullable columns and
-- the historical update. Only applied receipt-visible adjustments with dated evidence
-- are classified. A lock or statement timeout rolls back the file. Dispatch Release
-- anew from production after contention clears.
-- Recovery: SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE
-- table_schema='public' AND table_name='contribution_adjustments' AND column_name='receipt_decision');
-- Down: redeploy the previous application first. As postgres in one transaction,
-- drop the 14-argument apply_contribution_adjustment_locked overload, restore the
-- 13-argument command from 20261202020000, claim/settle and snapshot claim from
-- 20261221010100, and open/repair from 20261221010200. Then drop
-- public.receipt_attempt_can_project(uuid,uuid). Before real data, drop the two
-- columns; after any receipt decision is recorded use a forward repair to retain it.
-- Restore the event projector and entry from 20261221010200 before removing
-- email_events.failure_reason. Restore the posting worker from 20261221010000
-- and latest-attempt reader from 20261221010100. Drop mail_receipt_clock()
-- and mail_receipt_donation_refunded(uuid) only after the application is drained.
BEGIN;
SET LOCAL ROLE postgres;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE public.contribution_adjustments
  ADD COLUMN receipt_decision text CHECK (receipt_decision IN ('not_due','replace_first','follow_up')),
  ADD COLUMN receipt_action text CHECK (receipt_action IN ('email','pdf','defer'));

-- A unique, successful original attempt timestamps a legacy receipt. An uncertain
-- or competing history stays unresolved. Existing snapshots remain evidence of their own delivery.
WITH first_receipts AS (
  SELECT l.tenant_id, l.staged_gift_id, min(l.id::text)::uuid AS log_id, min(l.sent_at) AS sent_at
    FROM public.email_send_logs AS l
   WHERE l.purpose = 'receipt' AND l.source_kind = 'staged_gift'
     AND l.staged_gift_id = l.source_id
   GROUP BY l.tenant_id, l.staged_gift_id
  HAVING count(*) = 1 AND bool_and(l.status = 'sent' AND l.sent_at IS NOT NULL)
     AND NOT bool_or(EXISTS (
       SELECT 1 FROM public.email_events AS e WHERE e.tenant_id = l.tenant_id
         AND e.resend_message_id = l.resend_message_id AND e.event_type = 'email.failed'
     ))
), historical AS (
  SELECT a.id, CASE
    WHEN f.sent_at < a.created_at THEN 'follow_up'
    WHEN f.sent_at > a.created_at AND pg_catalog.lower(pg_catalog.btrim(
      previous.payment_status
    )) NOT IN ('completed','succeeded','success') THEN 'not_due'
  END AS decision
    FROM public.contribution_adjustments AS a
    JOIN public.donations AS d ON d.id = a.donation_id AND d.tenant_id = a.tenant_id
    JOIN public.staged_gifts AS g ON g.donation_id = d.id AND g.tenant_id = d.tenant_id
    JOIN first_receipts AS f ON f.tenant_id = g.tenant_id AND f.staged_gift_id = g.id
      AND f.log_id = g.receipt_send_log_id AND g.receipt_status = 'sent'
    LEFT JOIN LATERAL (
      SELECT prior.effective_values->>'paymentStatus' AS payment_status
        FROM public.contribution_adjustments AS prior
       WHERE prior.tenant_id = a.tenant_id AND prior.donation_id = a.donation_id
         AND prior.status = 'applied' AND prior.effective_values->>'paymentStatus' IS NOT NULL
         AND (prior.created_at,prior.id) < (a.created_at,a.id)
       ORDER BY prior.created_at DESC,prior.id DESC LIMIT 1
    ) AS previous ON true
   WHERE a.status = 'applied' AND a.receipt_decision IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.email_send_logs AS other
        WHERE other.tenant_id = g.tenant_id AND other.staged_gift_id = g.id AND other.id <> f.log_id
     )
     AND a.effective_values ?| ARRAY['amountCents','fundId','missionaryId','designationLines','paymentStatus']
)
UPDATE public.contribution_adjustments AS a SET receipt_decision = h.decision
  FROM historical AS h WHERE a.id = h.id AND h.decision IS NOT NULL;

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
        AND NOT (COALESCE(v_donation.refund_amount,0) > 0 AND v_donation.refund_amount >= v_donation.amount) THEN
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
    created_at,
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
    GREATEST(pg_catalog.clock_timestamp(), (
      SELECT max(older.created_at) + interval '1 microsecond'
        FROM public.contribution_adjustments AS older
       WHERE older.tenant_id = p_tenant_id AND older.donation_id = p_donation_id
    )),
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

-- The service role can read a donation but cannot lock it directly. Use only
-- the donation reached through this receipt record. No money columns are writable.
CREATE FUNCTION public.mail_receipt_donation_refunded(p_record_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT d.status='refunded' OR (d.refund_amount > 0 AND d.refund_amount >= d.amount)
    FROM public.email_send_logs l
    JOIN public.staged_gifts g ON (g.tenant_id,g.id)=(l.tenant_id,l.staged_gift_id)
    JOIN public.donations d ON (d.tenant_id,d.id)=(g.tenant_id,g.donation_id)
   WHERE l.id=p_record_id AND l.purpose IN ('receipt','updated_receipt') FOR NO KEY UPDATE OF d;
$$;
REVOKE ALL ON FUNCTION public.mail_receipt_donation_refunded(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mail_receipt_donation_refunded(uuid) TO service_role;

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
  v_donor uuid;
  v_fully_refunded boolean;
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
    -- Lock the donation before the staged gift, also for an ordinary receipt.
    v_fully_refunded := public.mail_receipt_donation_refunded(v_row.id);
    SELECT g.donation_id, g.status, g.receipt_status, g.donor_id INTO v_donation, v_gift_status, v_receipt_status, v_donor
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = v_row.staged_gift_id
       FOR NO KEY UPDATE;
    -- A changed digest already ends as unknown below, including an abandoned take-up.
    IF (NOT FOUND OR v_row.recipient_kind IS DISTINCT FROM 'donor' OR v_donor IS DISTINCT FROM v_row.recipient_id)
       AND p_request_digest IS NOT DISTINCT FROM v_row.request_digest THEN
      v_withhold := 'receipt_recipient_changed';
    END IF;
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
  IF (v_fully_refunded OR v_gift_status = 'refunded' OR v_corrected_payment = 'refunded')
     AND (v_row.purpose = 'receipt' OR v_receipt_status IS DISTINCT FROM 'sent') THEN
    v_withhold := 'gift_refunded';
  END IF;

  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1 FROM (
      SELECT a.receipt_decision,a.receipt_action FROM public.contribution_adjustments AS a
       WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_donation AND a.status='applied'
       ORDER BY a.created_at DESC,a.id DESC LIMIT 1
    ) AS latest WHERE latest.receipt_decision IN ('replace_first','follow_up') AND latest.receipt_action IN ('email','pdf')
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
         AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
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

CREATE FUNCTION public.mail_receipt_clock() RETURNS text LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  SELECT pg_catalog.to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$$;
REVOKE ALL ON FUNCTION public.mail_receipt_clock() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mail_receipt_clock() TO service_role;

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

  IF v_purpose IN ('receipt','updated_receipt') AND (v_recipient_kind <> 'donor' OR NOT EXISTS (
    SELECT 1 FROM public.staged_gifts g WHERE g.tenant_id=p_tenant_id AND g.id=v_gift AND g.donor_id=v_recipient_id
  )) THEN
    RAISE EXCEPTION 'mail_recipient_not_found' USING ERRCODE='42501';
  END IF;
  IF v_source_kind = 'staged_gift' AND v_source_id IS DISTINCT FROM v_gift THEN
    RAISE EXCEPTION 'mail_request_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_source_kind = 'receipt_snapshot' AND NOT EXISTS (
    SELECT 1 FROM public.contribution_receipt_snapshots AS s
     JOIN public.staged_gifts g ON g.tenant_id=s.tenant_id AND g.donation_id=s.donation_id
     WHERE s.tenant_id = p_tenant_id AND s.id = v_source_id AND g.id=v_gift AND s.kind='email'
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
           AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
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

CREATE OR REPLACE FUNCTION public.correction_receipt_latest_attempt(p_tenant_id uuid, p_snapshot_id uuid)
RETURNS TABLE(status text, requested_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
    SELECT CASE WHEN l.status='not_sent' AND l.error_code='receipt_superseded' THEN 'superseded' ELSE l.status END, l.requested_at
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
  v_fully_refunded boolean;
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

  SELECT d.id, d.status='refunded' OR (d.refund_amount > 0 AND d.refund_amount >= d.amount)
    INTO v_locked, v_fully_refunded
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

    IF v_last_status='superseded' THEN
      RETURN QUERY SELECT 'superseded'::text, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, true;
      RETURN;
    END IF;
    IF v_last_status IN ('sent', 'suppressed', 'bounced', 'complained') THEN
      RETURN QUERY SELECT 'existing_terminal'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF (v_last_status IS NULL OR v_last_status IN ('pending','not_sent','failed','submitting','unknown'))
       AND EXISTS (
         SELECT 1 FROM public.staged_gifts AS g
          WHERE g.tenant_id = p_tenant_id AND g.donation_id = p_donation_id
            AND g.receipt_status IS DISTINCT FROM 'sent'
            AND (v_fully_refunded OR g.status = 'refunded' OR (
              SELECT a.effective_values->>'paymentStatus' FROM public.contribution_adjustments AS a
               WHERE a.tenant_id = p_tenant_id AND a.donation_id = p_donation_id
                 AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
               ORDER BY a.created_at DESC,a.id DESC LIMIT 1
            ) = 'refunded')
          FOR NO KEY UPDATE OF g
       ) THEN
      IF v_last_status IN ('submitting','unknown') THEN
        RETURN QUERY SELECT 'existing_unrecognized'::text, v_snap.id, v_snap.created_at, v_snap.content, 'unknown'::text, v_has_newer;
      ELSE
        RETURN QUERY SELECT 'existing_not_sent'::text, v_snap.id, v_snap.created_at, v_snap.content, 'withheld'::text, v_has_newer;
      END IF;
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

-- Required fourteenth argument distinguishes the new caller. The prior arity keeps
-- its defaults. Both use the same locked write. A stale preview rolls back that write.
CREATE OR REPLACE FUNCTION public.apply_contribution_adjustment_locked(
  p_tenant_id uuid, p_donation_id uuid, p_adjustment_type text, p_effective_values jsonb,
  p_reason text, p_actor_profile_id uuid, p_source_surface text, p_base_revision text,
  p_idempotency_key text, p_correction_request_id uuid, p_decider_profile_id uuid,
  p_decision_reason text, p_confirmed_receipt_delivery jsonb, p_expected_receipt_decision text
)
RETURNS TABLE (adjustment_id uuid, reused boolean, existing_donation_id uuid,
  existing_adjustment_type text, existing_effective_values jsonb, decision_recorded boolean,
  stored_receipt_decision text)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE
  v_result record;
  v_decision text;
BEGIN
  SELECT r.* INTO STRICT v_result FROM public.apply_contribution_adjustment_locked(
    p_tenant_id, p_donation_id, p_adjustment_type, p_effective_values,
    p_reason, p_actor_profile_id, p_source_surface, p_base_revision, p_idempotency_key,
    p_correction_request_id, p_decider_profile_id, p_decision_reason, p_confirmed_receipt_delivery
  ) AS r;
  SELECT a.receipt_decision INTO STRICT v_decision FROM public.contribution_adjustments AS a
   WHERE a.tenant_id = p_tenant_id AND a.id = v_result.adjustment_id;
  IF NOT v_result.reused AND v_decision IS DISTINCT FROM p_expected_receipt_decision THEN
    RAISE EXCEPTION 'receipt_decision_changed' USING ERRCODE = '40001';
  END IF;
  RETURN QUERY SELECT v_result.adjustment_id, v_result.reused, v_result.existing_donation_id,
    v_result.existing_adjustment_type, v_result.existing_effective_values, v_result.decision_recorded, v_decision;
END;
$fn$;
REVOKE ALL ON FUNCTION public.apply_contribution_adjustment_locked(uuid,uuid,text,jsonb,text,uuid,text,text,text,uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_contribution_adjustment_locked(uuid,uuid,text,jsonb,text,uuid,text,text,text,uuid,uuid,text,jsonb,text) TO service_role;

-- NULL predates reason capture or belongs to sign-in mail. An empty token
-- records that a new non-auth failure had no safe reason to retain.
ALTER TABLE public.email_events ADD COLUMN failure_reason text
  CHECK (failure_reason IS NULL OR (event_type='email.failed' AND (failure_reason='' OR failure_reason COLLATE pg_catalog."C" ~ '^[a-z][a-z0-9_]{0,63}$')));

CREATE OR REPLACE FUNCTION private.mail_delivery_apply_status(
  p_tenant UUID, p_log UUID, v_message TEXT, v_type TEXT, v_occurred TIMESTAMPTZ, v_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_initial_status TEXT;
  v_initial_code TEXT;
  v_initial_reason text;
  v_target TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_evidence RECORD;
  v_receipt_event RECORD;
  v_receipt_failed BOOLEAN := false;
  v_terminal_receipt_sent BOOLEAN := false;
  v_receipt_reason TEXT;
  v_receipt_changed BOOLEAN := false;
  v_receipt_reason_unrecorded boolean := false;
BEGIN
  SELECT l.* INTO v_row FROM public.email_send_logs AS l
   WHERE l.id = p_log AND l.tenant_id = p_tenant AND l.resend_message_id = v_message FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_initial_status := v_row.status;
  v_initial_code := v_row.error_code;
  v_initial_reason := v_row.error_message;
  IF v_type = 'email.failed' OR (
    v_row.staged_gift_id IS NOT NULL
    AND v_type IN ('email.delivered', 'email.opened', 'email.clicked',
                   'email.bounced', 'email.suppressed', 'email.complained')
    AND EXISTS (SELECT 1 FROM public.email_events AS e
                 WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
                   AND e.event_type = 'email.failed')
  ) THEN
    SELECT e.event_type, e.occurred_at, e.bounce_reason,
           COALESCE(e.failure_reason, CASE WHEN pg_catalog.jsonb_typeof(e.raw_event #> '{data,failed,reason}') = 'string'
                THEN e.raw_event #>> '{data,failed,reason}' END) AS failure_reason
      INTO v_evidence
      FROM public.email_events AS e
     WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
       AND e.event_type IN ('email.failed', 'email.delivered', 'email.opened', 'email.clicked',
                            'email.bounced', 'email.suppressed', 'email.complained')
     ORDER BY (e.event_type IN ('email.bounced', 'email.suppressed', 'email.complained')) DESC,
              CASE WHEN e.event_type IN ('email.bounced', 'email.suppressed', 'email.complained')
                   THEN e.occurred_at END ASC,
              e.occurred_at DESC, (e.event_type <> 'email.failed') DESC, e.resend_event_id COLLATE pg_catalog."C", e.id
     LIMIT 1;
    IF FOUND THEN
      IF v_row.staged_gift_id IS NOT NULL AND
         v_evidence.event_type IN ('email.bounced', 'email.suppressed', 'email.complained') THEN
        -- A terminal bounce retains the receipt state reached before it.
        SELECT e.event_type, e.occurred_at,
               COALESCE(e.failure_reason, CASE WHEN pg_catalog.jsonb_typeof(e.raw_event #> '{data,failed,reason}') = 'string'
                    THEN e.raw_event #>> '{data,failed,reason}' END) AS failure_reason
          INTO v_receipt_event
          FROM public.email_events AS e
         WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
           AND e.occurred_at < v_evidence.occurred_at
           AND e.event_type IN ('email.failed', 'email.delivered', 'email.opened', 'email.clicked')
         ORDER BY e.occurred_at DESC, (e.event_type <> 'email.failed') DESC, e.resend_event_id COLLATE pg_catalog."C", e.id
         LIMIT 1;
        v_receipt_failed := FOUND AND v_receipt_event.event_type = 'email.failed';
        v_terminal_receipt_sent := NOT v_receipt_failed;
        v_receipt_reason_unrecorded := v_receipt_event.failure_reason IS NULL;
        v_receipt_reason := NULLIF(v_receipt_event.failure_reason,'');
      END IF;
      v_reason := CASE WHEN v_evidence.event_type = 'email.failed' THEN
        NULLIF(COALESCE(v_evidence.failure_reason,
          CASE WHEN v_type='email.failed' AND v_evidence.occurred_at=v_occurred THEN v_reason END,
          CASE WHEN v_initial_code='email.failed' THEN v_initial_reason END),'')
        ELSE private.mail_reason_tokens(v_evidence.bounce_reason) END;
      v_type := v_evidence.event_type;
      v_occurred := v_evidence.occurred_at;
    END IF;
    IF v_type = 'email.failed' AND v_reason COLLATE pg_catalog."C" !~ '^[a-z][a-z0-9_]{0,63}$' THEN
      v_reason := NULL;
    END IF;
  END IF;

  v_target := CASE v_type
    WHEN 'email.sent' THEN 'sent'
    WHEN 'email.delivered' THEN 'sent'
    WHEN 'email.delivery_delayed' THEN 'sent'
    WHEN 'email.opened' THEN 'sent'
    WHEN 'email.clicked' THEN 'sent'
    WHEN 'email.failed' THEN 'failed'
    WHEN 'email.bounced' THEN 'bounced'
    WHEN 'email.suppressed' THEN 'bounced'
    WHEN 'email.complained' THEN 'complained'
  END;

  IF v_target = 'failed'
     AND v_row.status IN ('pending', 'submitting', 'unknown', 'sent', 'failed')
     THEN
    IF (v_row.status,v_row.error_code,v_row.error_message) IS DISTINCT FROM ('failed','email.failed',v_reason) THEN
      UPDATE public.email_send_logs AS l
         SET status = 'failed', error_code = 'email.failed', error_message = v_reason
       WHERE l.id = v_row.id RETURNING l.* INTO v_row;
    END IF;
    v_receipt_failed := true;
    v_receipt_reason := v_reason;
  ELSIF v_target = 'sent' AND v_row.status IN ('pending', 'submitting', 'unknown', 'failed')
     AND (v_row.error_code IS DISTINCT FROM 'email.failed' OR
          (v_type IN ('email.delivered', 'email.opened', 'email.clicked') AND NOT EXISTS (
            SELECT 1 FROM public.email_events AS e
             WHERE e.tenant_id = v_row.tenant_id AND e.resend_message_id = v_message
               AND e.event_type = 'email.failed' AND e.occurred_at > v_occurred
          ))) THEN
    UPDATE public.email_send_logs AS l
       SET status = 'sent',
           sent_at = COALESCE(l.sent_at, v_occurred),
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
       WHERE g.tenant_id = v_row.tenant_id
         AND g.id = v_row.staged_gift_id
         AND (g.receipt_send_log_id IS NULL OR g.receipt_send_log_id = v_row.id)
         AND g.receipt_status IS DISTINCT FROM 'sent';
    END IF;
  ELSIF v_target IN ('bounced', 'complained')
        AND v_row.status NOT IN ('bounced', 'complained') THEN
    UPDATE public.email_send_logs AS l
       SET status = v_target,
           error_code = v_type,
           error_message = v_reason
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
  END IF;

  IF v_receipt_failed AND v_row.staged_gift_id IS NOT NULL THEN
    IF v_receipt_reason_unrecorded THEN
      SELECT g.last_error_message INTO v_receipt_reason FROM public.staged_gifts g
       WHERE g.id=v_row.staged_gift_id AND g.tenant_id=v_row.tenant_id
         AND g.receipt_send_log_id=v_row.id AND g.last_error_code='email.failed'
       FOR NO KEY UPDATE;
    END IF;
    IF v_receipt_reason COLLATE pg_catalog."C" !~ '^[a-z][a-z0-9_]{0,63}$' THEN v_receipt_reason := NULL; END IF;
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'failed', receipt_send_log_id = v_row.id,
           last_error_code = 'email.failed',
           last_error_message = v_receipt_reason,
           updated_at = v_now
     WHERE g.tenant_id = v_row.tenant_id AND g.id = v_row.staged_gift_id
       AND (g.receipt_send_log_id = v_row.id OR g.receipt_send_log_id IS NULL)
       AND (g.receipt_status, g.receipt_send_log_id, g.last_error_code, g.last_error_message)
           IS DISTINCT FROM ('failed', v_row.id, 'email.failed',v_receipt_reason);
    v_receipt_changed := FOUND;
  ELSIF v_terminal_receipt_sent THEN
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'sent', last_error_code = NULL, last_error_message = NULL, updated_at = v_now
     WHERE g.tenant_id = v_row.tenant_id AND g.id = v_row.staged_gift_id
       AND g.receipt_send_log_id = v_row.id AND g.receipt_status = 'failed'
       AND g.last_error_code = 'email.failed';
    v_receipt_changed := FOUND;
  END IF;
  RETURN v_receipt_changed OR (v_row.status, v_row.error_code,v_row.error_message) IS DISTINCT FROM (v_initial_status, v_initial_code,v_initial_reason);
END;
$$;

CREATE OR REPLACE FUNCTION public.mail_delivery_apply_event(
  p_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_message TEXT := NULLIF(p_event->>'message_id', '');
  v_type TEXT := NULLIF(p_event->>'type', '');
  v_event TEXT := NULLIF(p_event->>'event_id', '');
  v_legacy TEXT := COALESCE(NULLIF(p_event->>'legacy_event_id', ''), NULLIF(p_event->>'event_id', ''));
  v_cause TEXT;
  v_occurred TIMESTAMPTZ := COALESCE(
    NULLIF(p_event->>'occurred_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_reason TEXT := private.mail_reason_tokens(pg_catalog.concat_ws(' ',
    p_event->>'bounce_type', p_event->>'bounce_sub_type', p_event->>'reason'
  ));
  v_failure_reason TEXT := CASE WHEN pg_catalog.jsonb_typeof(p_event->'failure_reason') = 'string'
    AND (p_event->>'failure_reason') COLLATE pg_catalog."C" ~ '^[a-z][a-z0-9_]{0,63}$'
    THEN p_event->>'failure_reason' END;
  v_recipients TEXT[];
  v_row public.email_send_logs%ROWTYPE;
  v_sign_in BOOLEAN;
  v_suppression_type TEXT;
  v_suppression TEXT;
  v_suppressed_address TEXT;
  v_inserted UUID;
  v_duplicate BOOLEAN;
  v_held UUID;
BEGIN
  IF v_type IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_event_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-mail-provider-event:' || v_event, 0)
  );

  IF v_type = 'email.received' AND v_message IS NULL THEN
    v_cause := 'no_message';
  ELSIF v_type = 'email.received' THEN
    v_cause := NULLIF(p_event->>'hold_cause', '');
    IF v_cause IS NULL
       OR v_cause NOT IN (
         'inbound_no_organization', 'inbound_many_organizations',
         'inbound_domain_unproved'
       ) THEN
      RAISE EXCEPTION 'mail_event_invalid'
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_message IS NULL THEN
    v_cause := 'no_message';
  ELSE
    SELECT l.* INTO v_row
      FROM public.email_send_logs AS l
     WHERE l.resend_message_id = v_message
       FOR UPDATE;
    IF NOT FOUND THEN
      v_cause := 'no_record';
    END IF;
  END IF;

  IF v_cause IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.mail_event_holds AS h
       WHERE h.provider_event_id = v_event
          OR (h.provider_event_id = v_legacy AND h.event_type = v_type)
    ) THEN
      INSERT INTO private.mail_event_holds (
        provider_event_id, message_id, event_type, cause, occurred_at
      )
      VALUES (v_event, v_message, v_type, v_cause, v_occurred)
      ON CONFLICT (provider_event_id) DO NOTHING
      RETURNING id INTO v_held;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'attached', false, 'held', true, 'duplicate', v_held IS NULL,
      'cause', v_cause
    );
  END IF;

  DELETE FROM private.mail_event_holds AS h
   WHERE h.provider_event_id = v_event
      OR (h.provider_event_id = v_legacy AND h.event_type = v_type);

  v_sign_in := pg_catalog.starts_with(COALESCE(v_row.purpose, ''), 'auth_');

  SELECT pg_catalog.array_agg(r.value)
    INTO v_recipients
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(p_event->'recipients', '[]'::JSONB)
    ) AS r(value);
  v_recipients := COALESCE(v_recipients, ARRAY[]::TEXT[]);

  v_duplicate := EXISTS (
    SELECT 1 FROM public.email_events AS e
     WHERE e.tenant_id = v_row.tenant_id
       AND (e.resend_event_id = v_event
            OR (e.resend_event_id = v_legacy AND e.event_type = v_type))
  );

  IF NOT v_duplicate THEN
    INSERT INTO public.email_events (
      tenant_id, resend_event_id, resend_message_id, event_type,
      recipient_email, occurred_at, bounce_type, bounce_reason, click_url,
      user_agent, ip_address, failure_reason, raw_event
    )
    VALUES (
      v_row.tenant_id,
      v_event,
      v_message,
      v_type,
      NULL,
      v_occurred,
      CASE WHEN v_sign_in THEN NULL ELSE NULLIF(p_event->>'bounce_type', '') END,
      CASE WHEN v_sign_in THEN NULL ELSE v_reason END,
      NULL,
      NULL,
      NULL,
      CASE WHEN v_type='email.failed' AND NOT v_sign_in THEN COALESCE(v_failure_reason,'') END,
      '{}'::JSONB
    )
    ON CONFLICT (tenant_id, resend_event_id) WHERE resend_event_id IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_inserted;
    v_duplicate := v_inserted IS NULL;
  END IF;

  PERFORM private.mail_delivery_apply_status(
    v_row.tenant_id, v_row.id, v_message, v_type, v_occurred,
    CASE WHEN v_type = 'email.failed' THEN v_failure_reason ELSE v_reason END
  );
  SELECT l.* INTO STRICT v_row FROM public.email_send_logs AS l WHERE l.id = v_row.id;

  v_suppression_type := CASE v_type
    WHEN 'email.bounced' THEN 'bounce'
    WHEN 'email.complained' THEN 'spam'
    WHEN 'email.suppressed' THEN 'manual'
  END;

  IF v_suppression_type IS NOT NULL THEN
    IF v_row.recipient_count = 1 THEN
      SELECT CASE WHEN pg_catalog.count(k.key) = pg_catalog.count(*)
                   AND pg_catalog.count(DISTINCT k.key) = 1 THEN pg_catalog.min(k.key) END
        INTO v_suppressed_address
        FROM pg_catalog.unnest(v_recipients) AS r(address)
        CROSS JOIN LATERAL (SELECT public.mail_suppression_key(r.address) AS key) AS k;
    END IF;
    IF v_suppressed_address IS NOT NULL THEN
      INSERT INTO public.email_suppressions (
        tenant_id, email, suppression_type, source, reason
      )
      VALUES (
        v_row.tenant_id,
        v_suppressed_address,
        v_suppression_type,
        'resend',
        v_reason
      )
      ON CONFLICT (tenant_id, email, suppression_type) DO NOTHING;
      v_suppression := 'written';
    ELSE
      v_suppression := 'skipped_recipients';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'attached', true, 'held', false, 'duplicate', v_duplicate,
    'tenant_id', v_row.tenant_id, 'id', v_row.id, 'status', v_row.status,
    'suppression', v_suppression
  );
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(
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
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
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
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_runs INTEGER;
  v_count_only BOOLEAN;
  v_lock_timeout TEXT;
  v_deadline TIMESTAMPTZ;
  v_answer JSONB;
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

  v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);

  BEGIN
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

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      RETURN v_answer;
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
      FROM (
        SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
      ) AS w
     WHERE w.missionary_id IS NOT NULL;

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
      v_lines_snapshot := private.receipt_fact_lines(p_tenant_id, p_staged_gift_id);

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
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      GET STACKED DIAGNOSTICS v_failed_sqlstate = RETURNED_SQLSTATE;
  END;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  v_deadline := pg_catalog.clock_timestamp() + LEAST(
    INTERVAL '3 seconds', NULLIF(v_lock_timeout::INTERVAL, INTERVAL '0')
  );

  <<recover>>
  BEGIN
    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_count_only := v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2;
    IF NOT v_count_only THEN
      PERFORM private.limit_auto_post_lock_wait(v_deadline);
      PERFORM 1
         FROM public.donations AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.id = v_donation_id
          FOR NO KEY UPDATE;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    -- Recompute the remaining budget before each locking statement. PostgreSQL
    -- applies lock_timeout separately to each wait within that statement.
    SELECT g.id,
           g.legal_entity_id,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
       ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    SELECT d.status, d.refund_amount INTO v_donation FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donation_id;
    IF v_gift.status IN ('refunded', 'voided', 'failed') OR v_donation.status = 'refunded'
       OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused', 'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', p_tenant_id, 'staged_gift_id', p_staged_gift_id);
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id),
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_failed_runs := private.count_auto_post_failure(
      p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

    IF v_count_only THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'failed',
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.staged_gift_holds (
      tenant_id,
      staged_gift_id,
      donation_id,
      legal_entity_id,
      reason,
      details
    )
    VALUES (
      p_tenant_id,
      p_staged_gift_id,
      v_donation_id,
      v_gift.legal_entity_id,
      'auto_post_failed',
      pg_catalog.jsonb_build_object(
        'sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_now := pg_catalog.clock_timestamp();

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    UPDATE public.staged_gifts AS g
       SET review_reason = 'held',
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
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
        'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
      'failed_sqlstate', v_failed_sqlstate,
      'failed_runs', v_failed_runs,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );


  END recover;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  RETURN v_answer;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
