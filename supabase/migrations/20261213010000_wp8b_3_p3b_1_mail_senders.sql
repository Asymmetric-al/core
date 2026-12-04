-- WP8b pull request 3, P3b-1 (AL-2681): the claim of a delivery record knows
-- when a gift's first receipt was replaced by its corrected receipt, and
-- when the gift was refunded after the receipt was checked; a test send and
-- an operator notification each have a kind of delivery record.
--
-- 1. public.mail_delivery_claim(tenant, record, digest, consent, refusal
--    message, withhold) is dropped and replaced by the same function with a
--    seventh argument, take_up (default false), with the same mode and
--    grants. For a record of purpose receipt it first reads the gift's row
--    FOR KEY SHARE, after the record's own row lock and before its clock: a
--    correction holds that row FOR UPDATE until it commits, so a claim and a
--    correction of the same gift never pass each other. On the mail
--    schedule's take-up (take_up true) a gift that reads refunded is
--    withheld under gift_refunded, however late the refund came after the
--    take-up's own check; a staff send keeps its own rule and may still send
--    it. Once the gift's donation has a corrected receipt (a row of
--    contribution_receipt_snapshots, e-mail or PDF, made for an applied
--    correction of that donation), the first receipt is never sent: the
--    claim withholds it under receipt_superseded. A correction that made no
--    corrected receipt (one from a build before this file, or one that
--    needed none) withholds nothing, and the first receipt goes when it
--    falls due. A withheld record that was pending becomes not_sent and one
--    left submitting becomes unknown; the gift is left as it is. The
--    corrected receipt is the donor's mail. A claim that is granted also
--    answers its claimed_at.
-- 2. public.mail_delivery_settle(tenant, record, outcome, message id, error
--    code, error message) is dropped and replaced by the same function with
--    a seventh argument, claimed_at (default NULL), with the same mode and
--    grants. A settle answers only for the claim that made its call: failed,
--    unknown and uncertain change the record only while it is submitting
--    under that claimed_at, so a first call that stalled past ten minutes,
--    while the take-up claimed the record again and called under the same
--    key, cannot end the record with its late answer. A settle with no
--    claimed_at changes nothing but a sent. Sent is kept from any caller, as
--    before: the provider accepted the key's one mail.
-- 3. The checks email_send_logs_purpose_check and
--    email_send_logs_gateway_record_check are dropped and added again,
--    each allowing what it allowed before and two more kinds of record.
--    A test send (purpose test_send) comes from a test request (source
--    kind test_request) and names the asking staff member as a typed
--    recipient (recipient kind typed): the address was typed for the one
--    send and is never stored. Only a test send has a typed recipient, and
--    the mail schedule never takes one up, since it asks only for receipts;
--    an unanswered test send expires unknown like any other record. An
--    operator notification (purpose operator_notification) comes from the
--    assistant's notification record (source kind operator_notification)
--    and names the recipient's profile.
-- 4. public.defer_eve_notification_attempt(tenant, notification, lease
--    token, next attempt, response class) is new, SECURITY INVOKER, and
--    executable by service_role only. It puts a notification that the
--    current sweep leased back as it was before the lease (pending when it
--    has made no attempt yet, retryable_failed otherwise), due at the time
--    given, without counting an attempt and without an attempt row. The
--    delivery calls it only when the mail claim refused the notification's
--    record because the earlier call is still inside the claim's ten
--    minutes: nothing was called, and the next attempt is the record's
--    take-up under the same key. It changes only a row still leased under
--    that token, and raises stale_eve_notification_lease otherwise, as
--    public.complete_eve_notification_attempt does.
--
-- Locks: CREATE OR REPLACE FUNCTION and DROP FUNCTION take no table lock.
-- The two ALTER TABLE statements take ACCESS EXCLUSIVE on email_send_logs
-- until COMMIT, through one scan of its rows against the added checks,
-- which every row already meets. lock_timeout = '5s'. A build from before
-- this file calls the claim and the settle with named arguments only, which
-- reach the new functions with take_up false and claimed_at NULL: its
-- claims behave as before, its sent is kept, and its other outcomes leave
-- the record to the take-up. It opens neither of the two new kinds and
-- never calls the deferral.
--
-- Recovery. Every statement can run again. This file has committed when this
-- read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261213010000.
--
-- Down, an operator's last resort, only after the build that reads
-- receipt_superseded, passes take_up and claimed_at, and opens test sends
-- and operator notifications is rolled back:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.defer_eve_notification_attempt(uuid, uuid, uuid, timestamptz, text);
--   DROP FUNCTION public.mail_delivery_settle(uuid, uuid, text, text, text, text, timestamptz);
--   DROP FUNCTION public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean);
--   ALTER TABLE public.email_send_logs
--     DROP CONSTRAINT email_send_logs_purpose_check,
--     DROP CONSTRAINT email_send_logs_gateway_record_check;
-- then the CREATE FUNCTION public.mail_delivery_claim and CREATE FUNCTION
-- public.mail_delivery_settle statements of
-- 20261211010000_wp8b_3_p3_mail_gateway.sql and their REVOKE and GRANT
-- statements, each unchanged, then its two ADD CONSTRAINT clauses for
-- email_send_logs_purpose_check and email_send_logs_gateway_record_check,
-- each with NOT VALID added, then COMMIT. Records already withheld keep
-- their status and code; records of the two new kinds stay as they are,
-- and no new one can be opened. A notification put back by the deferral
-- is an ordinary pending or retryable_failed notification.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT);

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

  IF v_withhold IS NULL AND p_take_up IS TRUE AND v_gift_status = 'refunded' THEN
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
    'repeat', v_repeat, 'submission_key', v_row.idempotency_key,
    'claimed_at', v_row.claimed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT, BOOLEAN) TO service_role;

DROP FUNCTION IF EXISTS public.mail_delivery_settle(UUID, UUID, TEXT, TEXT, TEXT, TEXT);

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

  v_own := v_row.status = 'submitting'
    AND p_claimed_at IS NOT NULL
    AND v_row.claimed_at = p_claimed_at;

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
    'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mail_delivery_settle(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_settle(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

ALTER TABLE public.email_send_logs
  DROP CONSTRAINT IF EXISTS email_send_logs_purpose_check,
  DROP CONSTRAINT IF EXISTS email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification'
    )),
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_kind IN (
          'staged_gift', 'receipt_snapshot', 'operation_audit_event',
          'correction_request', 'test_request', 'operator_notification'
        )
        AND source_id IS NOT NULL
        AND recipient_kind IN ('donor', 'profile', 'typed')
        AND recipient_id IS NOT NULL
        AND (purpose = 'test_send') = (recipient_kind = 'typed')
        AND (purpose = 'test_send') = (source_kind = 'test_request')
        AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
        AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
      )
    );

CREATE OR REPLACE FUNCTION public.defer_eve_notification_attempt(
  p_tenant_id UUID,
  p_notification_id UUID,
  p_lease_token UUID,
  p_next_attempt_at TIMESTAMPTZ,
  p_provider_response_class TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_notification_id IS NULL OR p_lease_token IS NULL
     OR p_next_attempt_at IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_deferral' USING ERRCODE = '22023';
  END IF;
  UPDATE public.eve_notification_records AS r
     SET status = CASE WHEN r.attempt_count = 0 THEN 'pending' ELSE 'retryable_failed' END,
         next_attempt_at = p_next_attempt_at,
         provider_response_class = pg_catalog.left(p_provider_response_class, 100),
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_notification_id
     AND r.status = 'sending'
     AND r.lease_token = p_lease_token;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stale_eve_notification_lease';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.defer_eve_notification_attempt(UUID, UUID, UUID, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.defer_eve_notification_attempt(UUID, UUID, UUID, TIMESTAMPTZ, TEXT) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
