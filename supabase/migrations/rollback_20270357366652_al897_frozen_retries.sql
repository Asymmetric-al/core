-- Down for 20270357366652_al897_frozen_retries.sql. Stop workers and revert callers
-- first. A pending call may have a provider hold or used up its budget. Let it finish
-- or expire before reverting. Keep all mail history. ACCESS EXCLUSIVE on the private
-- table until COMMIT, at most five seconds per lock wait.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.mail_frozen_messages IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM private.mail_frozen_messages WHERE sealed IS NOT NULL AND calls > 0) THEN
    RAISE EXCEPTION 'frozen_mail_calls_still_live' USING ERRCODE = '55000';
  END IF;
END $check$;
DROP FUNCTION public.mail_frozen_due(integer, text, text, text, text[]);
DROP FUNCTION public.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.mail_frozen_claim(
  p_tenant_id uuid,
  p_id uuid,
  p_environment text,
  p_key_ids text[],
  p_credential_sha256 text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_log record;
  v_frozen private.mail_frozen_messages%ROWTYPE;
  v_state record;
  v_sender record;
  v_sender_ready boolean;
  v_now timestamptz;
  v_repeat boolean;
  v_begun boolean;
  v_consent jsonb;
  v_status text;
  v_code text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  -- A command changes its source first and its mail records after it, so take the locks in
  -- that order. What is read here never changes.
  SELECT l.purpose, l.source_id, l.recipient_id INTO v_log
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id AND l.id = p_id
     AND l.purpose IN ('newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check', 'support_reply');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mail_record_not_found' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_state
    FROM private.frozen_mail_state(p_tenant_id, v_log.purpose, v_log.source_id, v_log.recipient_id);
  SELECT * INTO v_sender FROM private.mail_sender_refs(p_tenant_id);
  v_sender_ready := FOUND;

  SELECT l.purpose, l.source_id, l.recipient_id, l.status, l.claimed_at, l.error_code,
         l.resend_message_id, l.idempotency_key, l.consent INTO v_log
    FROM public.email_send_logs AS l WHERE l.tenant_id = p_tenant_id AND l.id = p_id FOR UPDATE;
  SELECT * INTO v_frozen
    FROM private.mail_frozen_messages AS f WHERE f.tenant_id = p_tenant_id AND f.send_log_id = p_id FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  v_repeat := v_log.status = 'submitting';

  IF v_frozen.sealed IS NULL OR v_log.status NOT IN ('pending', 'submitting')
     OR (v_repeat AND v_log.claimed_at >= v_now - INTERVAL '10 minutes') THEN
    RETURN pg_catalog.jsonb_build_object(
      'id', p_id, 'claimed', false, 'status', v_log.status, 'error_code', v_log.error_code,
      'message_id', v_log.resend_message_id);
  END IF;

  -- True when an earlier call may have reached the provider.
  v_begun := v_frozen.answered < v_frozen.calls OR v_frozen.unanswered > 0;

  IF v_frozen.expires_at <= v_now THEN
    v_status := 'failed';
    v_code := 'deadline_passed';
  ELSIF v_frozen.answered < v_frozen.calls OR v_frozen.unanswered >= 3 THEN
    v_status := 'unknown';
    v_code := 'outcome_unknown';
  ELSIF v_state.withhold IS NOT NULL THEN
    v_status := 'not_sent';
    v_code := v_state.withhold;
  ELSIF v_state.recipient_ref IS DISTINCT FROM v_frozen.recipient_ref THEN
    v_status := 'not_sent';
    v_code := 'recipient_changed';
  ELSIF v_state.profile_ref IS DISTINCT FROM v_frozen.profile_ref THEN
    v_status := 'not_sent';
    v_code := 'profile_changed';
  ELSIF (v_state.consent->>'allowed')::boolean IS NOT TRUE THEN
    v_status := 'suppressed';
    v_code := COALESCE(v_state.consent->>'reason', 'consent_refused');
  ELSIF NOT v_sender_ready OR (v_sender.connection_sha256, v_sender.credential_sha256)
     IS DISTINCT FROM (v_frozen.connection_sha256, v_frozen.credential_sha256) THEN
    v_status := 'not_sent';
    v_code := 'sender_changed';
  END IF;

  IF v_status IS NULL THEN
    -- This worker could not send it, so it leaves the message as it is for one that can.
    v_code := CASE
      WHEN p_environment IS DISTINCT FROM v_frozen.environment THEN 'other_environment'
      WHEN v_frozen.key_id = ANY (p_key_ids) IS NOT TRUE
        OR p_credential_sha256 IS DISTINCT FROM v_frozen.credential_sha256 THEN 'key_not_held'
    END;
    IF v_code IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'id', p_id, 'claimed', false, 'status', v_log.status, 'error_code', v_code, 'message_id', NULL);
    END IF;
  END IF;

  -- The answer this decision was made on, beside the one from the open.
  v_consent := CASE WHEN v_state.consent <> v_log.consent - 'at_open'
    THEN v_state.consent || pg_catalog.jsonb_build_object('at_open', COALESCE(v_log.consent->'at_open', v_log.consent))
    ELSE v_log.consent END;

  IF v_status IS NOT NULL THEN
    IF v_begun AND v_status <> 'unknown' THEN
      v_code := CASE v_status WHEN 'suppressed' THEN 'refused_after_call' WHEN 'failed' THEN 'outcome_unknown' ELSE v_code END;
      v_status := 'unknown';
    END IF;
    UPDATE public.email_send_logs AS l
       SET status = v_status, error_code = v_code, error_message = NULL, consent = v_consent
     WHERE l.id = p_id;
    RETURN pg_catalog.jsonb_build_object(
      'id', p_id, 'claimed', false, 'status', v_status, 'error_code', v_code, 'message_id', NULL,
      'refused', CASE WHEN v_status = 'suppressed' THEN v_state.consent END);
  END IF;

  UPDATE private.mail_frozen_messages AS f SET calls = f.calls + 1 WHERE f.id = v_frozen.id;
  UPDATE public.email_send_logs AS l
     SET status = 'submitting', claimed_at = v_now, retry_count = v_frozen.calls, consent = v_consent
   WHERE l.id = p_id;

  RETURN pg_catalog.jsonb_build_object(
    'id', p_id, 'claimed', true, 'status', 'submitting', 'call', v_frozen.calls + 1,
    'submission_key', v_log.idempotency_key, 'purpose', v_log.purpose,
    'source_id', v_log.source_id, 'recipient_id', v_log.recipient_id, 'recipient_email', v_state.email,
    'frozen', pg_catalog.jsonb_build_object(
      'id', v_frozen.id, 'environment', v_frozen.environment, 'envelope_version', v_frozen.envelope_version,
      'artifact_version', v_frozen.artifact_version, 'renderer_version', v_frozen.renderer_version,
      'request_sha256', v_frozen.request_sha256, 'recipient_ref', v_frozen.recipient_ref,
      'profile_ref', v_frozen.profile_ref, 'connection_sha256', v_frozen.connection_sha256,
      'credential_sha256', v_frozen.credential_sha256, 'key_id', v_frozen.key_id, 'sealed', v_frozen.sealed));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.mail_frozen_settle(
  p_tenant_id uuid,
  p_id uuid,
  p_call integer,
  p_answer text,
  p_code text,
  p_message_id text,
  p_message text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_log record;
  v_frozen record;
  v_unanswered integer;
  v_outcome text;
  v_code text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_code := p_code;
  IF p_call IS NULL OR p_answer IS NULL
     OR p_answer NOT IN ('accepted', 'no_answer', 'held_back', 'refused', 'unclear')
     OR (p_answer = 'accepted') IS DISTINCT FROM (p_message_id IS NOT NULL)
     OR (p_answer = 'accepted') IS DISTINCT FROM (p_code IS NULL) THEN
    RAISE EXCEPTION 'mail_outcome_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT l.status, l.claimed_at INTO v_log
    FROM public.email_send_logs AS l WHERE l.tenant_id = p_tenant_id AND l.id = p_id FOR UPDATE;
  SELECT f.id, f.calls, f.answered, f.unanswered INTO v_frozen
    FROM private.mail_frozen_messages AS f WHERE f.tenant_id = p_tenant_id AND f.send_log_id = p_id FOR UPDATE;
  IF NOT FOUND OR p_call NOT BETWEEN 1 AND v_frozen.calls THEN
    RAISE EXCEPTION 'mail_record_not_found' USING ERRCODE = '42501';
  END IF;

  -- An acceptance is a fact whenever it arrives. Any other answer counts once, for the call
  -- that is still open.
  IF p_answer = 'accepted' THEN
    v_outcome := 'sent';
  ELSIF v_log.status = 'submitting' AND p_call = v_frozen.calls AND v_frozen.answered < p_call THEN
    v_unanswered := v_frozen.unanswered + CASE WHEN p_answer = 'no_answer' THEN 1 ELSE 0 END;
    v_outcome := CASE
      WHEN p_answer = 'no_answer' AND v_unanswered < 3 THEN 'uncertain'
      WHEN p_answer = 'held_back' AND v_unanswered = 0 THEN 'uncertain'
      WHEN p_answer = 'refused' AND v_unanswered = 0 THEN 'failed'
      ELSE 'unknown'
    END;
    IF p_answer IN ('refused', 'held_back') AND v_unanswered > 0 THEN
      v_code := 'refused_after_unanswered';
    END IF;
  END IF;

  IF v_outcome IS NOT NULL THEN
    UPDATE private.mail_frozen_messages AS f
       SET answered = GREATEST(f.answered, p_call),
           unanswered = COALESCE(v_unanswered, f.unanswered),
           last_answer = COALESCE(p_code, p_answer)
     WHERE f.id = v_frozen.id;
    RETURN public.mail_delivery_settle(
      p_tenant_id, p_id, v_outcome, p_message_id, v_code, p_message, v_log.claimed_at);
  END IF;

  RETURN (SELECT pg_catalog.jsonb_build_object(
            'id', l.id, 'status', l.status, 'error_code', l.error_code, 'message_id', l.resend_message_id)
            FROM public.email_send_logs AS l WHERE l.tenant_id = p_tenant_id AND l.id = p_id);
END;
$$;

DROP FUNCTION tenant_guard.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.frozen_mail_state(p_tenant_id uuid, p_purpose text, p_source_id uuid, p_recipient_id uuid)
RETURNS TABLE(withhold text, recipient_ref text, profile_ref text, email text, consent jsonb)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_name text := 'mail_source_' || p_purpose;
  v_source record;
BEGIN
  IF p_purpose IS NULL
     OR p_purpose NOT IN ('newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check', 'support_reply')
     OR pg_catalog.to_regprocedure(pg_catalog.format('private.%I(uuid,uuid,uuid)', v_name)) IS NULL THEN
    withhold := 'source_unsupported';
    RETURN NEXT;
    RETURN;
  END IF;

  EXECUTE pg_catalog.format(
    'SELECT s.withhold, s.recipient_ref, s.profile_ref, s.email, s.group_id FROM private.%I($1, $2, $3) AS s', v_name)
    INTO v_source USING p_tenant_id, p_source_id, p_recipient_id;

  withhold := CASE
    WHEN v_source.withhold IS NOT NULL THEN v_source.withhold
    WHEN v_source.recipient_ref IS NULL OR v_source.profile_ref IS NULL OR v_source.email IS NULL THEN 'source_missing'
  END;
  IF withhold IS NULL THEN
    recipient_ref := v_source.recipient_ref;
    profile_ref := v_source.profile_ref;
    email := v_source.email;
    consent := private.mail_restriction(
      p_tenant_id, v_source.email, p_purpose IN ('newsletter', 'newsletter_confirmation'), v_source.group_id);
  END IF;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION private.expire_frozen_mail(p_now timestamptz)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  -- Take the records first. A claim may hold one, and the calls it counts are visible only
  -- to a statement that starts after it has committed.
  PERFORM l.id
     FROM private.mail_frozen_messages AS f
     JOIN public.email_send_logs AS l ON l.tenant_id = f.tenant_id AND l.id = f.send_log_id
    WHERE f.sealed IS NOT NULL AND f.expires_at <= p_now
    ORDER BY l.id
      FOR UPDATE OF l;

  UPDATE public.email_send_logs AS l
     SET status = CASE WHEN f.answered < f.calls OR f.unanswered > 0 THEN 'unknown' ELSE 'failed' END,
         error_code = CASE WHEN f.answered < f.calls OR f.unanswered > 0 THEN 'outcome_unknown' ELSE 'deadline_passed' END,
         error_message = NULL
    FROM private.mail_frozen_messages AS f
   WHERE f.sealed IS NOT NULL AND f.expires_at <= p_now
     AND l.tenant_id = f.tenant_id AND l.id = f.send_log_id AND l.status IN ('pending', 'submitting');
END;
$$;

DROP FUNCTION private.frozen_mail_expiry(private.mail_frozen_messages);

ALTER TABLE private.mail_frozen_messages DROP COLUMN retry_delay_ms;

NOTIFY pgrst, 'reload schema';
COMMIT;
