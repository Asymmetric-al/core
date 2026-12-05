-- Provider delivery evidence and staged receipt outcomes.
-- The earlier webhook supplies email_id but omits the nested failure reason.
-- It receives the same response and records a failure with a NULL reason.
-- Release: check delivery failures and their current receipt in the record's organization.
-- Down: as postgres restore public.mail_delivery_apply_event(jsonb) from 20261218010000.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL ROLE postgres;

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
  v_failure_reason TEXT := CASE
    WHEN pg_catalog.jsonb_typeof(p_event->'failure_reason') = 'string'
     AND (p_event->>'failure_reason') COLLATE pg_catalog."C" ~ '^[a-z][a-z0-9_]{0,63}$'
    THEN p_event->>'failure_reason'
  END;
  v_proves_delivery BOOLEAN := v_type IN ('email.delivered', 'email.opened', 'email.clicked');
  v_recipients TEXT[];
  v_row public.email_send_logs%ROWTYPE;
  v_sign_in BOOLEAN;
  v_target TEXT;
  v_suppression_type TEXT;
  v_suppression TEXT;
  v_suppressed_address TEXT;
  v_inserted UUID;
  v_duplicate BOOLEAN;
  v_held UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF v_type IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_event_invalid'
      USING ERRCODE = '22023';
  END IF;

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
       WHERE h.provider_event_id = v_legacy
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
   WHERE h.provider_event_id IN (v_event, v_legacy);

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
       AND e.resend_event_id IN (v_event, v_legacy)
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
     AND v_row.error_code IS DISTINCT FROM 'email.failed'
     AND NOT EXISTS (
       SELECT 1 FROM public.email_events AS e
        WHERE e.tenant_id = v_row.tenant_id AND e.resend_message_id = v_message
          AND e.event_type IN ('email.delivered', 'email.opened', 'email.clicked')
          AND e.occurred_at >= v_occurred
     ) THEN
    UPDATE public.email_send_logs AS l
       SET status = 'failed', error_code = 'email.failed', error_message = v_failure_reason
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    IF v_row.staged_gift_id IS NOT NULL THEN
      UPDATE public.staged_gifts AS g
         SET receipt_status = 'failed', receipt_send_log_id = v_row.id,
             last_error_code = 'email.failed', last_error_message = v_failure_reason,
             updated_at = v_now
       WHERE g.tenant_id = v_row.tenant_id AND g.id = v_row.staged_gift_id
         AND (g.receipt_send_log_id = v_row.id OR g.receipt_send_log_id IS NULL);
    END IF;
  ELSIF v_target = 'sent' AND v_row.status IN ('pending', 'submitting', 'unknown', 'failed')
     AND (v_row.error_code IS DISTINCT FROM 'email.failed' OR
          (v_proves_delivery AND NOT EXISTS (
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

  v_suppression_type := CASE v_type
    WHEN 'email.bounced' THEN 'bounce'
    WHEN 'email.complained' THEN 'spam'
    WHEN 'email.suppressed' THEN 'manual'
  END;

  IF v_suppression_type IS NOT NULL THEN
    IF v_row.recipient_count = 1 THEN
      SELECT CASE WHEN pg_catalog.count(DISTINCT k.key) = 1 THEN pg_catalog.min(k.key) END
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

COMMIT;
