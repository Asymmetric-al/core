-- WP8b pull request 3, P3b-1 (AL-2681): the claim of a delivery record knows
-- when a gift's first receipt was replaced by its corrected receipt, and
-- when the gift was refunded after the receipt was checked.
--
-- 1. public.mail_delivery_claim(tenant, record, digest, consent, refusal
--    message, withhold) is replaced, with the same signature and grants.
--    For a record of purpose receipt it first reads the gift's row FOR KEY
--    SHARE, after the record's own row lock and before its clock: a
--    correction holds that row FOR UPDATE until it commits, so a claim and a
--    correction of the same gift never pass each other. A gift that reads
--    refunded is withheld under gift_refunded, however late the refund came
--    after the caller's own check. Once the gift's donation has an applied
--    correction that changes what a receipt shows (its effective values name
--    amountCents, fundId, missionaryId, designationLines or paymentStatus,
--    as computeReceiptAffectedFields reads them), the first receipt is never
--    sent: the claim withholds it under receipt_superseded. A withheld
--    record that was pending becomes not_sent and one left submitting
--    becomes unknown; the gift is left as it is. The corrected receipt is
--    the donor's mail.
--
-- Locks: CREATE OR REPLACE FUNCTION takes no table lock. lock_timeout = '5s'.
--
-- Recovery. Every statement can run again. This file has committed when this
-- read-only check is true (false, never an error, before it has):
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--     'public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text)'::regprocedure),
--     'receipt_superseded') > 0
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261213010000.
--
-- Down, an operator's last resort, only after the build that reads
-- receipt_superseded is rolled back: run the CREATE OR REPLACE FUNCTION
-- public.mail_delivery_claim statement of
-- 20261211010000_wp8b_3_p3_mail_gateway.sql again, unchanged, in a
-- transaction with SET LOCAL lock_timeout = '5s'. Records already withheld
-- keep their status and code.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.mail_delivery_claim(
  p_tenant_id UUID,
  p_id UUID,
  p_request_digest TEXT,
  p_consent JSONB DEFAULT NULL,
  p_refusal_message TEXT DEFAULT NULL,
  p_withhold TEXT DEFAULT NULL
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
       FOR KEY SHARE;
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
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.donation_id = v_donation
       AND a.status = 'applied'
       AND pg_catalog.jsonb_exists_any(
         a.effective_values,
         ARRAY['amountCents', 'fundId', 'missionaryId', 'designationLines', 'paymentStatus']
       )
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
         AND g.receipt_status IS DISTINCT FROM 'sent';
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
    'repeat', v_repeat, 'submission_key', v_row.idempotency_key
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
