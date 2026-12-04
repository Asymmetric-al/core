-- WP8b pull request 3, P3 (AL-2681): the mail gateway. Every mail Core sends
-- about a gift or a correction has one delivery record in
-- public.email_send_logs, committed before the provider is called; the
-- provider's answer and its later webhooks attach to that record, and there
-- is no second history.
--
-- 1. public.email_send_logs gains the record's columns: purpose, source_kind
--    and source_id (what the mail is about), staged_gift_id (the gift whose
--    receipt status follows the record), recipient_kind and recipient_id
--    (the recipient by kind and id: the record holds no transport address,
--    in no column and not in metadata; ADR 0217), artifact_id (the stored
--    file, from P4), consent (the verdict and its inputs, frozen at open; a
--    refusal decided afresh when the record is taken up becomes its verdict
--    and keeps the one from open, unchanged, under at_open; ADR 0220),
--    resend_of (the record this one follows), request_digest
--    (SHA-256 of the whole request, the address included, so a repeat is
--    sent only when it is the same request) and claimed_at. A row whose
--    purpose is NULL was written outside the gateway (the two test senders)
--    and keeps its old shape.
-- 2. Constraints: the status is one of nine; a gateway row names its source,
--    its recipient, its verdict and its digest, a receipt row its gift, and
--    neither its metadata nor its verdict holds an address.
-- 3. A unique index on resend_message_id alone, where it is not NULL. One
--    provider account serves every organization, so a message id is unique
--    within the one verified connection; an event finds its record by that
--    id, and the organization always comes from the record, never from the
--    event (ADR 0219).
-- 4. Six functions, SECURITY INVOKER, executable by service_role alone:
--    - public.mail_delivery_open(tenant, request): one record per
--      submission. It commits pending, or suppressed when the verdict
--      refuses (the gift's status in the same transaction, never over
--      sent), or not_sent when no sender is connected. On an existing
--      record it answers that record and repairs a gift whose sent record
--      it did not follow. With follow_up, a record that failed, was not
--      sent or was suppressed is followed by a new attempt with its own
--      key; with resend_of, an ended record is followed on request.
--    - public.mail_delivery_claim(tenant, record, digest, consent,
--      refusal message, withhold): within 23 hours of a record's request,
--      one caller moves it from pending to submitting, or takes it back
--      when it was left submitting for ten minutes; the clock is read once
--      the record's row is locked. A withhold code (the gift was refunded, or is
--      line-based and not posted) makes no call and ends the record: pending
--      becomes not_sent and submitting becomes unknown, under that code, and
--      the gift is left as it is. A digest that is not the record's makes
--      no call, and the record becomes unknown: a changed address is never
--      sent under the verdict of the old one. The caller decides consent
--      afresh (ADR 0220:
--      an earlier allow grants no later permission); a refusal makes no
--      call. A pending record then becomes suppressed by the road a refusal
--      at open takes, the gift with it, never over sent; a submitting
--      record, whose earlier call may have reached the provider, becomes
--      unknown (refused_after_call) and its gift is left as it is.
--    - public.mail_delivery_settle(tenant, record, outcome, ...): sent
--      (the provider accepted), failed (the provider answered and refused),
--      uncertain (no answer: the record stays submitting) or unknown (the
--      provider says the key was used for another body). The gift
--      follows in the same transaction; a gift that reads sent is never
--      moved off it.
--    - public.mail_delivery_apply_event(event): one transaction per signed
--      event: the event row, the record's status (sent never goes back;
--      bounced and complained never change), a suppression for the event's
--      own recipient in the record's organization (only when the record and
--      the event each name exactly one recipient), and the gift into sent.
--    - public.mail_delivery_sweep(limit, purpose, source kind): records
--      of every purpose left pending or submitting for 23 hours become
--      unknown and are never called again (the provider keeps a key for 24
--      hours); the records of the purpose and source kind named that the
--      mail schedule may take up are listed, oldest first, up to the limit.
--    - public.mail_delivery_repair(tenant, purpose, source kind, source):
--      a gift whose latest sent record it does not read as sent is set to
--      sent, and nothing is sent.
-- 5. email_send_logs becomes a classified record type: its 29 columns get
--    their 145 baseline rows in public.field_policies.
--
-- Locks: ALTER TABLE takes ACCESS EXCLUSIVE on public.email_send_logs for
-- the column additions (no rewrite: every new column is NULL) and the
-- validation of three CHECK constraints, a scan of a table that holds no row
-- on either hosted database (read 3 December 2026). The two foreign keys
-- take SHARE ROW EXCLUSIVE on public.staged_gifts and on the table itself.
-- The field-policy rows take ROW EXCLUSIVE on public.field_policies.
-- lock_timeout = '5s' stops a run rather than let it queue behind live
-- traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at ALTER TABLE ... ADD COLUMN purpose (42701, column already exists),
-- rolling back and changing nothing. This file has committed when this
-- read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.mail_delivery_open(uuid,jsonb)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261211010000.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back. Records the gateway wrote stay rows of
-- email_send_logs with their old columns; their new columns are dropped. The
-- full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DELETE FROM public.field_policies WHERE record_type = 'email_send_logs';
--   DROP FUNCTION public.mail_delivery_repair(uuid, text, text, uuid);
--   DROP FUNCTION public.mail_delivery_sweep(integer, text, text);
--   DROP FUNCTION public.mail_delivery_apply_event(jsonb);
--   DROP FUNCTION public.mail_delivery_settle(uuid, uuid, text, text, text, text);
--   DROP FUNCTION public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text);
--   DROP FUNCTION public.mail_delivery_open(uuid, jsonb);
--   DROP INDEX public.email_send_logs_open_work_idx;
--   DROP INDEX public.email_send_logs_chain_idx;
--   DROP INDEX public.email_send_logs_resend_message_id_key;
--   ALTER TABLE public.email_send_logs
--     DROP CONSTRAINT email_send_logs_gateway_record_check,
--     DROP CONSTRAINT email_send_logs_purpose_check,
--     DROP CONSTRAINT email_send_logs_status_check,
--     DROP COLUMN claimed_at, DROP COLUMN request_digest, DROP COLUMN resend_of,
--     DROP COLUMN consent, DROP COLUMN artifact_id, DROP COLUMN recipient_id,
--     DROP COLUMN recipient_kind, DROP COLUMN staged_gift_id,
--     DROP COLUMN source_id, DROP COLUMN source_kind, DROP COLUMN purpose;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_send_logs
  ADD COLUMN purpose TEXT,
  ADD COLUMN source_kind TEXT,
  ADD COLUMN source_id UUID,
  ADD COLUMN staged_gift_id UUID REFERENCES public.staged_gifts(id),
  ADD COLUMN recipient_kind TEXT,
  ADD COLUMN recipient_id UUID,
  ADD COLUMN artifact_id UUID,
  ADD COLUMN consent JSONB,
  ADD COLUMN resend_of UUID REFERENCES public.email_send_logs(id),
  ADD COLUMN request_digest TEXT,
  ADD COLUMN claimed_at TIMESTAMPTZ;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_status_check
    CHECK (status IN (
      'pending', 'submitting', 'sent', 'failed', 'unknown',
      'suppressed', 'not_sent', 'bounced', 'complained'
    )),
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice'
    )),
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_kind IN (
          'staged_gift', 'receipt_snapshot', 'operation_audit_event',
          'correction_request'
        )
        AND source_id IS NOT NULL
        AND recipient_kind IN ('donor', 'profile')
        AND recipient_id IS NOT NULL
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
      )
    );

CREATE UNIQUE INDEX email_send_logs_resend_message_id_key
  ON public.email_send_logs (resend_message_id)
  WHERE resend_message_id IS NOT NULL;

CREATE INDEX email_send_logs_chain_idx
  ON public.email_send_logs (tenant_id, purpose, source_kind, source_id, requested_at DESC)
  WHERE purpose IS NOT NULL;

CREATE INDEX email_send_logs_open_work_idx
  ON public.email_send_logs (requested_at)
  WHERE purpose IS NOT NULL AND status IN ('pending', 'submitting');

CREATE FUNCTION public.mail_delivery_open(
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
           AND g.receipt_status IS DISTINCT FROM 'sent';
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
       AND g.receipt_status IS DISTINCT FROM 'sent';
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

CREATE FUNCTION public.mail_delivery_claim(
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

  IF p_withhold IS NOT NULL THEN
    UPDATE public.email_send_logs AS l
       SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'not_sent' END,
           error_code = p_withhold,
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

CREATE FUNCTION public.mail_delivery_settle(
  p_tenant_id UUID,
  p_id UUID,
  p_outcome TEXT,
  p_message_id TEXT,
  p_error_code TEXT,
  p_error_message TEXT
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
    IF v_row.status = 'submitting' THEN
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
    IF v_row.status = 'submitting' THEN
      UPDATE public.email_send_logs AS l
         SET status = 'unknown',
             error_code = p_error_code,
             error_message = p_error_message
       WHERE l.id = v_row.id
      RETURNING l.* INTO v_row;
    END IF;
  ELSE
    IF v_row.status = 'submitting' THEN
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

CREATE FUNCTION public.mail_delivery_apply_event(
  p_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_message TEXT := NULLIF(p_event->>'message_id', '');
  v_type TEXT := p_event->>'type';
  v_occurred TIMESTAMPTZ := COALESCE(
    NULLIF(p_event->>'occurred_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_recipients TEXT[];
  v_row public.email_send_logs%ROWTYPE;
  v_target TEXT;
  v_suppression_type TEXT;
  v_suppression TEXT;
  v_inserted UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF v_message IS NULL OR v_type IS NULL THEN
    RAISE EXCEPTION 'mail_event_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(r.value)
    INTO v_recipients
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(p_event->'recipients', '[]'::JSONB)
    ) AS r(value);
  v_recipients := COALESCE(v_recipients, ARRAY[]::TEXT[]);

  SELECT l.* INTO v_row
    FROM public.email_send_logs AS l
   WHERE l.resend_message_id = v_message
     AND l.purpose IS NOT NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('attached', false);
  END IF;

  INSERT INTO public.email_events (
    tenant_id, resend_event_id, resend_message_id, event_type,
    recipient_email, occurred_at, bounce_type, bounce_reason, click_url,
    user_agent, ip_address, raw_event
  )
  VALUES (
    v_row.tenant_id,
    NULLIF(p_event->>'event_id', ''),
    v_message,
    v_type,
    COALESCE(v_recipients[1], 'unknown@example.invalid'),
    v_occurred,
    NULLIF(p_event->>'bounce_type', ''),
    NULLIF(p_event->>'reason', ''),
    NULLIF(p_event->>'click_url', ''),
    NULLIF(p_event->>'user_agent', ''),
    NULLIF(p_event->>'ip_address', ''),
    COALESCE(p_event->'raw', '{}'::JSONB)
  )
  ON CONFLICT (tenant_id, resend_event_id) WHERE resend_event_id IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_inserted;

  IF v_inserted IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'attached', true, 'duplicate', true,
      'tenant_id', v_row.tenant_id, 'id', v_row.id, 'status', v_row.status
    );
  END IF;

  v_target := CASE v_type
    WHEN 'email.sent' THEN 'sent'
    WHEN 'email.delivered' THEN 'sent'
    WHEN 'email.delivery_delayed' THEN 'sent'
    WHEN 'email.opened' THEN 'sent'
    WHEN 'email.clicked' THEN 'sent'
    WHEN 'email.bounced' THEN 'bounced'
    WHEN 'email.suppressed' THEN 'bounced'
    WHEN 'email.complained' THEN 'complained'
  END;

  IF v_target = 'sent' AND v_row.status IN ('pending', 'submitting', 'unknown', 'failed') THEN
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
         AND g.receipt_status IS DISTINCT FROM 'sent';
    END IF;
  ELSIF v_target IN ('bounced', 'complained')
        AND v_row.status NOT IN ('bounced', 'complained') THEN
    UPDATE public.email_send_logs AS l
       SET status = v_target,
           error_code = v_type,
           error_message = NULLIF(p_event->>'reason', '')
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
  END IF;

  v_suppression_type := CASE v_type
    WHEN 'email.bounced' THEN 'bounce'
    WHEN 'email.complained' THEN 'spam'
    WHEN 'email.suppressed' THEN 'manual'
  END;

  IF v_suppression_type IS NOT NULL THEN
    IF v_row.recipient_count = 1
       AND pg_catalog.cardinality(v_recipients) = 1
       AND pg_catalog.length(pg_catalog.btrim(v_recipients[1])) > 0 THEN
      INSERT INTO public.email_suppressions (
        tenant_id, email, suppression_type, source, reason
      )
      VALUES (
        v_row.tenant_id,
        pg_catalog.btrim(v_recipients[1]),
        v_suppression_type,
        'resend',
        NULLIF(p_event->>'reason', '')
      )
      ON CONFLICT (tenant_id, email, suppression_type) DO NOTHING;
      v_suppression := 'written';
    ELSE
      v_suppression := 'skipped_recipients';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'attached', true, 'duplicate', false,
    'tenant_id', v_row.tenant_id, 'id', v_row.id, 'status', v_row.status,
    'suppression', v_suppression
  );
END;
$$;

CREATE FUNCTION public.mail_delivery_sweep(
  p_limit INTEGER,
  p_purpose TEXT,
  p_source_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_expired INTEGER;
  v_rows JSONB;
BEGIN
  UPDATE public.email_send_logs AS l
     SET status = 'unknown',
         error_code = CASE l.status
           WHEN 'submitting' THEN 'outcome_unknown'
           ELSE 'not_taken_up'
         END,
         error_message = NULL
   WHERE l.purpose IS NOT NULL
     AND l.status IN ('pending', 'submitting')
     AND l.requested_at <= v_now - INTERVAL '23 hours';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) ORDER BY w.requested_at, w.id), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
             l.staged_gift_id, l.recipient_kind, l.recipient_id,
             l.idempotency_key AS submission_key, l.status, l.requested_at,
             l.resend_of
        FROM public.email_send_logs AS l
       WHERE l.purpose = p_purpose
         AND l.source_kind = p_source_kind
         AND (
           (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
           OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
         )
       ORDER BY l.requested_at, l.id
       LIMIT GREATEST(COALESCE(p_limit, 25), 0)
    ) AS w;

  RETURN pg_catalog.jsonb_build_object('expired', v_expired, 'rows', v_rows);
END;
$$;

CREATE FUNCTION public.mail_delivery_repair(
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
       AND g.receipt_status IS DISTINCT FROM 'sent';
    v_repaired := FOUND;
  END IF;

  RETURN pg_catalog.jsonb_build_object('repaired', v_repaired, 'id', v_row.id);
END;
$$;

REVOKE ALL ON FUNCTION public.mail_delivery_open(UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_settle(UUID, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_apply_event(JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_sweep(INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_repair(UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.mail_delivery_open(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_claim(UUID, UUID, TEXT, JSONB, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_settle(UUID, UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_apply_event(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_sweep(INTEGER, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_repair(UUID, TEXT, TEXT, UUID) TO service_role;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT 'email_send_logs',
       f.field_key,
       s.surface,
       pg_catalog.substr(s.flags, 1, 1) = 'v',
       pg_catalog.substr(s.flags, 2, 1) = 'e',
       pg_catalog.substr(s.flags, 3, 1) = 'x',
       f.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('id', 'internal', 'v--'),
      ('tenant_id', 'internal', 'v--'),
      ('idempotency_key', 'internal', 'v--'),
      ('correlation_id', 'internal', 'v--'),
      ('status', 'care', 'v--'),
      ('resend_message_id', 'internal', 'v--'),
      ('recipient_count', 'internal', 'v--'),
      ('message_type', 'internal', 'v--'),
      ('template_id', 'internal', 'v--'),
      ('campaign_id', 'internal', 'v--'),
      ('requested_at', 'internal', 'v--'),
      ('sent_at', 'internal', 'v--'),
      ('error_code', 'security', 'v--'),
      ('error_message', 'security', 'v--'),
      ('retry_count', 'financial', 'v--'),
      ('metadata', 'internal', '---'),
      ('template_version_id', 'internal', 'v--'),
      ('template_builder', 'internal', 'v--'),
      ('purpose', 'internal', 'v--'),
      ('source_kind', 'internal', 'v--'),
      ('source_id', 'internal', 'v--'),
      ('staged_gift_id', 'internal', 'v--'),
      ('recipient_kind', 'internal', 'v--'),
      ('recipient_id', 'internal', 'v--'),
      ('artifact_id', 'internal', 'v--'),
      ('consent', 'internal', 'v--'),
      ('resend_of', 'internal', 'v--'),
      ('request_digest', 'security', '---'),
      ('claimed_at', 'internal', 'v--')
  ) AS f(field_key, category, mc)
 CROSS JOIN LATERAL (
   VALUES
     ('mission_control', f.mc),
     ('donor', '---'),
     ('missionary', '---'),
     ('public', '---'),
     ('export', '---')
 ) AS s(surface, flags);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
