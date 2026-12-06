-- Provider delivery evidence and staged receipt outcomes.
-- The earlier webhook supplies email_id but omits the nested failure reason.
-- Its held responses (200, or 503 for a marked missing record) and attached
-- response (200) are unchanged. The failure updates the delivery and current
-- receipt with a NULL reason. Delivery, open or click can restore sent.
-- A suppression requires one distinct key and a readable key for every recipient entry.
-- Both builds submit verified and legacy IDs. Only the fallback match requires
-- the event type. An owner replay preserves a different event's conflict hold.
-- The old schedule selects pending or stale submitting rows and skips failures.
-- No application reader uses the scrub result, which is owner-only.
-- The key is hashtextextended('asym-mail-provider-event:' || event_id, 0).
-- The prefix belongs to this class of locks. A collision makes two unrelated
-- events run one after the other for one short transaction and changes no
-- outcome, since the lock is there only so that two calls for the same id see
-- each other. Both paths take it first, before any row lock and before the
-- lookup, and take no second advisory lock of this class. Then two events can
-- wait on one another only one after the other (on a collision, or on a
-- shared delivery record's row), never in a cycle from these locks.
-- Release: check delivery failures and their current receipt in the record's organization.
-- As owner, read SELECT corrected, left_events FROM private.mail_failure_history_result;
-- The row preserves the first committed repair totals across retries. Corrected counts
-- delivery records. Left counts failure events without a matching eligible record.
-- Left is informational. Older staff screens show failed and the schedule skips it.
-- Candidate selection starts with stored email.failed events. Each uncorrected
-- attachment reads indexed history for that tenant and provider message. The
-- correction runs in this transaction with no error guard or provider calls.
-- The four partial indexes scan their source tables at creation, blocking writes
-- while built. The file takes an exclusive delivery-table lock first, bounded by 5s.
-- The historical correction gets at most 30s. Either timeout rolls back the entire file.
-- Migrate stops before deployment. Retry the same release after contention subsides. Scrub scans
-- then visit candidate IDs and recheck their predicates under the row locks.
-- As owner, commit the scrub before running this diagnostic in a separate transaction.
-- The count can time out without exceeding the scrub window or undoing its batches.
-- SELECT count(*) AS others_left FROM public.email_send_logs
--  WHERE purpose IS NULL AND strpos(metadata::text, '@') > 0;
-- If the Release count of unreadable suppressions from 20261218010100 is positive:
-- SELECT id, tenant_id, suppression_type, email FROM public.email_suppressions
--  WHERE public.mail_suppression_key(email) IS NULL ORDER BY tenant_id, id;
-- A Unicode-letter domain, malformed mailbox or unsupported compatibility
-- spelling blocks no sendable recipient. The owner decides which rows to retain.
-- Database push omits SELECT results. After a PostgreSQL or ICU upgrade reports
-- a change to the collation version, run interactively as owner and read all counts:
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- LOCK TABLE public.email_suppressions IN SHARE ROW EXCLUSIVE MODE;
-- ALTER COLLATION private.mail_legacy_star REFRESH VERSION;
-- REINDEX INDEX public.mail_scrub_suppressions;
-- SELECT private.mail_suppressions_normalize();
-- COMMIT;
-- Recovery: if the release ledger entry is missing, verify the installed body:
-- SELECT strpos(pg_get_functiondef('public.mail_delivery_apply_event(jsonb)'::regprocedure),
--               'asym-mail-provider-event:') > 0;
-- Follow docs/ops/release-job.md for a committed migration missing its ledger row.
-- Down: as postgres in one transaction restore public.mail_delivery_apply_event
-- and public.mail_inbound_store from 20261218010000, and private.mail_addresses_scrub
-- from 20261218010100. Use CREATE OR REPLACE to preserve the existing grants.
-- Restore public.mail_delivery_open(uuid,jsonb) and public.mail_delivery_repair(uuid,text,text,uuid)
-- from 20261211010000 with CREATE OR REPLACE.
-- Drop private.mail_failure_history_result, the four public.mail_scrub_* indexes, private.mail_error_needs_scrub(text)
-- and private.mail_delivery_apply_status(uuid,uuid,text,text,timestamptz,text).
-- Delivery evidence and changes already applied to receipt status remain recorded.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL ROLE postgres;
LOCK TABLE public.email_send_logs IN EXCLUSIVE MODE;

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
  v_target TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_evidence RECORD;
  v_receipt_event RECORD;
  v_receipt_failed BOOLEAN := false;
  v_terminal_receipt_sent BOOLEAN := false;
  v_receipt_reason TEXT;
  v_receipt_changed BOOLEAN := false;
BEGIN
  SELECT l.* INTO v_row FROM public.email_send_logs AS l
   WHERE l.id = p_log AND l.tenant_id = p_tenant AND l.resend_message_id = v_message FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_initial_status := v_row.status;
  v_initial_code := v_row.error_code;
  IF v_type = 'email.failed' OR (
    v_row.staged_gift_id IS NOT NULL
    AND v_type IN ('email.delivered', 'email.opened', 'email.clicked',
                   'email.bounced', 'email.suppressed', 'email.complained')
    AND EXISTS (SELECT 1 FROM public.email_events AS e
                 WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
                   AND e.event_type = 'email.failed')
  ) THEN
    SELECT e.event_type, e.occurred_at, e.bounce_reason,
           CASE WHEN pg_catalog.jsonb_typeof(e.raw_event #> '{data,failed,reason}') = 'string'
                THEN e.raw_event #>> '{data,failed,reason}' END AS failure_reason
      INTO v_evidence
      FROM public.email_events AS e
     WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
       AND e.event_type IN ('email.failed', 'email.delivered', 'email.opened', 'email.clicked',
                            'email.bounced', 'email.suppressed', 'email.complained')
     ORDER BY (e.event_type IN ('email.bounced', 'email.suppressed', 'email.complained')) DESC,
              CASE WHEN e.event_type IN ('email.bounced', 'email.suppressed', 'email.complained')
                   THEN e.occurred_at END ASC,
              e.occurred_at DESC, (e.event_type <> 'email.failed') DESC, e.id
     LIMIT 1;
    IF FOUND THEN
      IF v_row.staged_gift_id IS NOT NULL AND
         v_evidence.event_type IN ('email.bounced', 'email.suppressed', 'email.complained') THEN
        -- A terminal bounce retains the receipt state reached before it.
        SELECT e.event_type, e.occurred_at,
               CASE WHEN pg_catalog.jsonb_typeof(e.raw_event #> '{data,failed,reason}') = 'string'
                    THEN e.raw_event #>> '{data,failed,reason}' END AS failure_reason
          INTO v_receipt_event
          FROM public.email_events AS e
         WHERE e.tenant_id = p_tenant AND e.resend_message_id = v_message
           AND e.occurred_at < v_evidence.occurred_at
           AND e.event_type IN ('email.failed', 'email.delivered', 'email.opened', 'email.clicked')
         ORDER BY e.occurred_at DESC, (e.event_type <> 'email.failed') DESC, e.id
         LIMIT 1;
        v_receipt_failed := FOUND AND v_receipt_event.event_type = 'email.failed';
        v_terminal_receipt_sent := NOT v_receipt_failed;
        v_receipt_reason := COALESCE(CASE WHEN v_receipt_event.occurred_at = v_occurred THEN v_reason END,
                                     v_receipt_event.failure_reason);
      END IF;
      v_reason := CASE WHEN v_evidence.event_type = 'email.failed' THEN
        COALESCE(CASE WHEN v_evidence.occurred_at = v_occurred THEN v_reason END, v_evidence.failure_reason)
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
     AND v_row.error_code IS DISTINCT FROM 'email.failed' THEN
    UPDATE public.email_send_logs AS l
       SET status = 'failed', error_code = 'email.failed', error_message = v_reason
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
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
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'failed', receipt_send_log_id = v_row.id,
           last_error_code = 'email.failed',
           last_error_message = CASE WHEN v_receipt_reason COLLATE pg_catalog."C" ~ '^[a-z][a-z0-9_]{0,63}$'
                                     THEN v_receipt_reason END,
           updated_at = v_now
     WHERE g.tenant_id = v_row.tenant_id AND g.id = v_row.staged_gift_id
       AND (g.receipt_send_log_id = v_row.id OR g.receipt_send_log_id IS NULL)
       AND (g.receipt_status, g.receipt_send_log_id, g.last_error_code)
           IS DISTINCT FROM ('failed', v_row.id, 'email.failed');
    v_receipt_changed := FOUND;
  ELSIF v_terminal_receipt_sent THEN
    UPDATE public.staged_gifts AS g
       SET receipt_status = 'sent', last_error_code = NULL, last_error_message = NULL, updated_at = v_now
     WHERE g.tenant_id = v_row.tenant_id AND g.id = v_row.staged_gift_id
       AND g.receipt_send_log_id = v_row.id AND g.receipt_status = 'failed'
       AND g.last_error_code = 'email.failed';
    v_receipt_changed := FOUND;
  END IF;
  RETURN v_receipt_changed OR (v_row.status, v_row.error_code) IS DISTINCT FROM (v_initial_status, v_initial_code);
END;
$$;

REVOKE ALL ON FUNCTION private.mail_delivery_apply_status(uuid, uuid, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated, service_role;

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
      user_agent, ip_address, raw_event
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

CREATE OR REPLACE FUNCTION public.mail_inbound_store(
  p_message JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID := NULLIF(p_message->>'tenant_id', '')::UUID;
  v_email TEXT := NULLIF(p_message->>'resend_email_id', '');
  v_event TEXT := NULLIF(p_message->>'event_id', '');
  v_legacy TEXT := COALESCE(
    NULLIF(p_message->>'legacy_event_id', ''),
    NULLIF(p_message->>'event_id', '')
  );
  v_received TIMESTAMPTZ := COALESCE(
    NULLIF(p_message->>'received_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_id UUID;
  v_owner UUID;
  v_created BOOLEAN := false;
  v_held UUID;
BEGIN
  IF v_tenant IS NULL OR v_email IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_inbound_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-mail-provider-event:' || v_event, 0)
  );

  INSERT INTO public.email_inbound_messages (
    tenant_id, resend_email_id, event_type, from_email, subject,
    to_recipients, cc_recipients, bcc_recipients, received_at, payload
  )
  VALUES (
    v_tenant,
    v_email,
    'email.received',
    COALESCE(NULLIF(p_message->>'from_email', ''), 'unknown@example.invalid'),
    NULLIF(p_message->>'subject', ''),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'to_recipients', '[]'::JSONB))),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'cc_recipients', '[]'::JSONB))),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'bcc_recipients', '[]'::JSONB))),
    v_received,
    COALESCE(p_message->'payload', '{}'::JSONB)
  )
  ON CONFLICT (resend_email_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    v_created := true;
    v_owner := v_tenant;
  ELSE
    SELECT m.id, m.tenant_id INTO v_id, v_owner
      FROM public.email_inbound_messages AS m
     WHERE m.resend_email_id = v_email;
  END IF;

  IF v_owner IS DISTINCT FROM v_tenant THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.mail_event_holds AS h
       WHERE h.provider_event_id = v_event
      OR (h.provider_event_id = v_legacy AND h.event_type = 'email.received')
    ) THEN
      INSERT INTO private.mail_event_holds (
        provider_event_id, message_id, event_type, cause, occurred_at
      )
      VALUES (
        v_event, v_email, 'email.received', 'inbound_other_organization',
        v_received
      )
      ON CONFLICT (provider_event_id) DO NOTHING
      RETURNING id INTO v_held;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'stored', false, 'held', true, 'duplicate', v_held IS NULL,
      'cause', 'inbound_other_organization'
    );
  END IF;

  DELETE FROM private.mail_event_holds AS h
   WHERE h.provider_event_id = v_event
      OR (h.provider_event_id = v_legacy AND h.event_type = 'email.received')
      OR (h.message_id = v_email AND h.event_type = 'email.received'
          AND h.cause <> 'inbound_other_organization');

  RETURN pg_catalog.jsonb_build_object(
    'stored', true, 'held', false, 'created', v_created,
    'id', v_id, 'tenant_id', v_owner
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.mail_error_needs_scrub(p_reason TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_reason IS DISTINCT FROM private.mail_reason_tokens(p_reason);
$$;
REVOKE ALL ON FUNCTION private.mail_error_needs_scrub(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_error_needs_scrub(TEXT) TO service_role;

CREATE INDEX IF NOT EXISTS mail_scrub_events ON public.email_events (id)
  WHERE (recipient_email IS NOT NULL
    OR raw_event <> '{}'::JSONB
    OR click_url IS NOT NULL
    OR user_agent IS NOT NULL
    OR ip_address IS NOT NULL
    OR campaign_id IS NOT NULL
    OR bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined')
    OR bounce_reason IS DISTINCT FROM private.mail_reason_tokens(bounce_reason));

CREATE INDEX IF NOT EXISTS mail_scrub_test_sends ON public.email_send_logs (id)
  WHERE purpose IS NULL
    AND metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
    AND (metadata ? 'toEmail' OR metadata ? 'fromEmail');

CREATE INDEX IF NOT EXISTS mail_scrub_event_errors ON public.email_send_logs (id)
  WHERE error_code IN ('email.bounced', 'email.complained', 'email.suppressed')
    AND private.mail_error_needs_scrub(error_message);

CREATE INDEX IF NOT EXISTS mail_scrub_suppressions ON public.email_suppressions (id)
  WHERE ((public.mail_suppression_key(email) IS NOT NULL AND email IS DISTINCT FROM public.mail_suppression_key(email))
    OR reason IS DISTINCT FROM private.mail_reason_tokens(reason));

CREATE OR REPLACE FUNCTION private.mail_addresses_scrub(p_rows INTEGER, p_seconds INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_rows INTEGER := GREATEST(COALESCE(p_rows, 500), 1);
  v_until TIMESTAMPTZ := pg_catalog.clock_timestamp()
    + pg_catalog.make_interval(secs => GREATEST(COALESCE(p_seconds, 15), 1));
  v_last UUID;
  v_ids UUID[];
  v_done INTEGER;
  v_events BIGINT := 0;
  v_test_sends BIGINT := 0;
  v_event_errors BIGINT := 0;
  v_locked BIGINT := 0;
  v_failed BIGINT := 0;
  v_sqlstate TEXT;
  v_timed_out BOOLEAN := false;
  v_rewritten BIGINT := 0;
  v_merged BIGINT := 0;
  v_left BIGINT := 0;
  v_batch_rewritten BIGINT;
  v_batch_merged BIGINT;
  v_batch_left BIGINT;
  v_key TEXT;
  v_suppression RECORD;
BEGIN
  v_last := NULL;
  LOOP
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT e.id
          FROM public.email_events AS e
         WHERE (v_last IS NULL OR e.id > v_last)
           AND (e.recipient_email IS NOT NULL
             OR e.raw_event <> '{}'::JSONB
             OR e.click_url IS NOT NULL
             OR e.user_agent IS NOT NULL
             OR e.ip_address IS NOT NULL
             OR e.campaign_id IS NOT NULL
             OR e.bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined')
             OR e.bounce_reason IS DISTINCT FROM private.mail_reason_tokens(e.bounce_reason))
         ORDER BY e.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_events AS e
         SET recipient_email = NULL
       WHERE e.id IN (
         SELECT y.id FROM public.email_events AS y
          WHERE y.id = ANY (v_ids)
            AND (y.recipient_email IS NOT NULL
             OR y.raw_event <> '{}'::JSONB
             OR y.click_url IS NOT NULL
             OR y.user_agent IS NOT NULL
             OR y.ip_address IS NOT NULL
             OR y.campaign_id IS NOT NULL
             OR y.bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined')
             OR y.bounce_reason IS DISTINCT FROM private.mail_reason_tokens(y.bounce_reason))
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_events := v_events + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT l.id
          FROM public.email_send_logs AS l
         WHERE (v_last IS NULL OR l.id > v_last)
           AND l.purpose IS NULL
           AND l.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
           AND (l.metadata ? 'toEmail' OR l.metadata ? 'fromEmail')
         ORDER BY l.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_send_logs AS l
         SET metadata = l.metadata - 'toEmail' - 'fromEmail'
       WHERE l.id IN (
         SELECT y.id FROM public.email_send_logs AS y
          WHERE y.id = ANY (v_ids)
            AND y.purpose IS NULL
           AND y.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
           AND (y.metadata ? 'toEmail' OR y.metadata ? 'fromEmail')
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_test_sends := v_test_sends + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT l.id
          FROM public.email_send_logs AS l
         WHERE (v_last IS NULL OR l.id > v_last)
           AND l.error_code IN ('email.bounced', 'email.complained', 'email.suppressed')
           AND private.mail_error_needs_scrub(l.error_message)
         ORDER BY l.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_send_logs AS l
         SET error_message = private.mail_reason_tokens(l.error_message)
       WHERE l.id IN (
         SELECT y.id FROM public.email_send_logs AS y
          WHERE y.id = ANY (v_ids)
            AND y.error_code IN ('email.bounced', 'email.complained', 'email.suppressed')
           AND private.mail_error_needs_scrub(y.error_message)
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_event_errors := v_event_errors + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT s.id
          FROM public.email_suppressions AS s
          CROSS JOIN LATERAL (SELECT public.mail_suppression_key(s.email) AS key) AS k
         WHERE (v_last IS NULL OR s.id > v_last)
           AND ((k.key IS NOT NULL AND s.email IS DISTINCT FROM k.key)
             OR s.reason IS DISTINCT FROM private.mail_reason_tokens(s.reason))
         ORDER BY s.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      v_done := 0;
      v_batch_rewritten := 0;
      v_batch_merged := 0;
      v_batch_left := 0;
      FOR v_suppression IN
        SELECT s.id, s.tenant_id, s.email, s.suppression_type
          FROM public.email_suppressions AS s
         WHERE s.id = ANY (v_ids)
            AND ((public.mail_suppression_key(s.email) IS NOT NULL AND s.email IS DISTINCT FROM public.mail_suppression_key(s.email))
             OR s.reason IS DISTINCT FROM private.mail_reason_tokens(s.reason))
         ORDER BY s.id
           FOR UPDATE SKIP LOCKED
      LOOP
        v_done := v_done + 1;
        v_key := public.mail_suppression_key(v_suppression.email);
        IF v_key IS NULL THEN
          UPDATE public.email_suppressions AS s
             SET reason = private.mail_reason_tokens(s.reason)
           WHERE s.id = v_suppression.id;
          v_batch_left := v_batch_left + 1;
        ELSIF EXISTS (
          SELECT 1 FROM public.email_suppressions AS o
           WHERE o.tenant_id = v_suppression.tenant_id
             AND o.email = v_key
             AND o.suppression_type = v_suppression.suppression_type
             AND o.id <> v_suppression.id
        ) THEN
          DELETE FROM public.email_suppressions AS s
           WHERE s.id = v_suppression.id;
          v_batch_merged := v_batch_merged + 1;
        ELSE
          UPDATE public.email_suppressions AS s
             SET email = v_key,
                 reason = private.mail_reason_tokens(s.reason)
           WHERE s.id = v_suppression.id;
          v_batch_rewritten := v_batch_rewritten + 1;
        END IF;
      END LOOP;
      v_rewritten := v_rewritten + v_batch_rewritten;
      v_merged := v_merged + v_batch_merged;
      v_left := v_left + v_batch_left;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'done', NOT v_timed_out AND v_locked = 0 AND v_failed = 0,
    'events', v_events,
    'test_sends', v_test_sends,
    'event_errors', v_event_errors,
    'suppressions_rewritten', v_rewritten,
    'suppressions_merged', v_merged,
    'suppressions_left', v_left,
    'locked', v_locked,
    'failed', v_failed,
    'sqlstate', v_sqlstate,
    'timed_out', v_timed_out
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
       AND g.last_error_code IS DISTINCT FROM 'email.failed';
    v_repaired := FOUND;
  END IF;

  RETURN pg_catalog.jsonb_build_object('repaired', v_repaired, 'id', v_row.id);
END;
$$;

CREATE TABLE IF NOT EXISTS private.mail_failure_history_result (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  corrected bigint NOT NULL,
  left_events bigint NOT NULL
);
ALTER TABLE private.mail_failure_history_result ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.mail_failure_history_result FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
SELECT pg_catalog.set_config('statement_timeout',
  LEAST(NULLIF(setting::bigint, 0), 30000)::text, true)
  FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $$
DECLARE
  v_corrected BIGINT;
  v_left BIGINT;
BEGIN
  WITH failures AS (
    SELECT DISTINCT ON (e.tenant_id, e.resend_message_id)
           e.tenant_id, e.resend_message_id, e.occurred_at,
           pg_catalog.count(*) OVER (PARTITION BY e.tenant_id, e.resend_message_id) AS events
      FROM public.email_events AS e
     WHERE e.event_type = 'email.failed'
     ORDER BY e.tenant_id, e.resend_message_id, e.occurred_at DESC, e.id
  ), results AS MATERIALIZED (
    SELECT f.events, CASE
      WHEN l.id IS NULL OR l.status IN ('not_sent', 'suppressed') THEN NULL
      WHEN l.error_code = 'email.failed' THEN false
      WHEN l.status IN ('bounced', 'complained') AND NOT EXISTS (
        SELECT 1 FROM public.staged_gifts AS g
         WHERE g.tenant_id = l.tenant_id AND g.id = l.staged_gift_id
           AND (g.receipt_send_log_id = l.id OR g.receipt_send_log_id IS NULL)
           AND g.receipt_status IS DISTINCT FROM 'failed'
      ) THEN false
      ELSE private.mail_delivery_apply_status(l.tenant_id, l.id, l.resend_message_id,
             'email.failed', f.occurred_at, NULL)
    END AS changed
      FROM failures AS f LEFT JOIN public.email_send_logs AS l
        ON l.tenant_id = f.tenant_id AND l.resend_message_id = f.resend_message_id
  )
  SELECT count(*) FILTER (WHERE changed),
         COALESCE(sum(events) FILTER (WHERE changed IS NULL), 0)
    INTO v_corrected, v_left FROM results;
  INSERT INTO private.mail_failure_history_result(corrected, left_events)
    VALUES (v_corrected, v_left) ON CONFLICT (singleton) DO NOTHING;
  RAISE NOTICE 'mail failure history: corrected %, left %', v_corrected, v_left;
END;
$$;

COMMIT;
