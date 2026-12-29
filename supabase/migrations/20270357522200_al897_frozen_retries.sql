-- AL-897. Count every provider call on a sealed message and stop on a definite refusal.
-- Only a typed retryable answer can schedule one of two same-key follow-ups. Preserve
-- the seven-argument entry for running workers. A lost worker still gets ten minutes
-- before its call is marked unknown. Discovery selects work this worker can read before
-- it takes the page and gives each organization a turn. It cannot release a message.
--
-- Locks until COMMIT: ACCESS EXCLUSIVE on private.mail_frozen_messages to add one
-- nullable column without scanning or rewriting existing rows. Five seconds per wait.
-- Recovery. One transaction. A second run fails at ADD COLUMN (42701). If the check
-- returns true follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.mail_frozen_due(integer,text,text,text,text[])') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357522200.
-- Grants: docs/security/function-execute-grants/al-897-frozen-retries.md.
-- Down: rollback_20270357522200_al897_frozen_retries.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.mail_frozen_messages ADD COLUMN retry_delay_ms integer;
GRANT UPDATE (retry_delay_ms) ON private.mail_frozen_messages TO tenant_guard;
COMMENT ON COLUMN private.mail_frozen_messages.retry_delay_ms IS
  'Minimum elapsed time from claimed_at before a same-key follow-up. NULL keeps the unanswered worker timeout.';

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
     OR (v_repeat AND v_log.claimed_at + COALESCE(v_frozen.retry_delay_ms, 600000) * INTERVAL '1 millisecond' >= v_now) THEN
    RETURN pg_catalog.jsonb_build_object(
      'id', p_id, 'claimed', false, 'status', v_log.status, 'error_code', v_log.error_code,
      'message_id', v_log.resend_message_id);
  END IF;

  -- True when an earlier call may have reached the provider.
  v_begun := v_frozen.answered < v_frozen.calls OR v_frozen.unanswered > 0;

  -- A worker from the previous release may have recorded a definite rejection
  -- and left the sealed message open. Never repeat it or any later call in that history.
  IF v_repeat AND v_frozen.answered = v_frozen.calls AND v_frozen.unanswered = 0
     AND v_frozen.last_answer IN ('rate_limited', 'daily_quota_exceeded', 'monthly_quota_exceeded') THEN
    v_status := 'failed';
    v_code := v_frozen.last_answer;
  ELSIF v_frozen.expires_at <= v_now THEN
    v_status := 'failed';
    v_code := 'deadline_passed';
  ELSIF v_frozen.calls >= 3 OR v_frozen.answered < v_frozen.calls
     OR (v_repeat AND (v_frozen.calls <> v_frozen.unanswered
         OR COALESCE(v_frozen.last_answer, '') NOT IN ('network_or_timeout', 'provider_5xx', 'concurrent_idempotent_request'))) THEN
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

  UPDATE private.mail_frozen_messages AS f SET calls = f.calls + 1, retry_delay_ms = NULL WHERE f.id = v_frozen.id;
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

CREATE FUNCTION tenant_guard.mail_frozen_settle_after(
  p_tenant_id uuid,
  p_id uuid,
  p_call integer,
  p_answer text,
  p_code text,
  p_message_id text,
  p_message text,
  p_retry_after_seconds integer
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_log record;
  v_frozen record;
  v_unanswered integer;
  v_delay_ms integer;
  v_now timestamptz;
  v_wait_ms integer;
  v_outcome text;
  v_code text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_code := p_code;
  IF p_call IS NULL OR p_answer IS NULL
     OR p_retry_after_seconds NOT BETWEEN 0 AND 82800
     OR p_answer NOT IN ('accepted', 'no_answer', 'held_back', 'refused', 'unclear')
     OR (p_answer = 'accepted') IS DISTINCT FROM (p_message_id IS NOT NULL)
     OR (p_answer = 'accepted') IS DISTINCT FROM (p_code IS NULL) THEN
    RAISE EXCEPTION 'mail_outcome_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT l.status, l.claimed_at INTO v_log
    FROM public.email_send_logs AS l WHERE l.tenant_id = p_tenant_id AND l.id = p_id FOR UPDATE;
  SELECT f.id, f.calls, f.answered, f.unanswered, f.expires_at INTO v_frozen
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
    IF p_answer = 'no_answer' AND p_call < 3 AND v_unanswered = p_call
       AND p_code IN ('network_or_timeout', 'provider_5xx', 'concurrent_idempotent_request') THEN
      -- Full jitter up to five minutes after call one, ten after call two. Count
      -- from this answer, including provider latency in the delay from the claim.
      v_now := pg_catalog.clock_timestamp();
      v_wait_ms := GREATEST(1, pg_catalog.ceil(pg_catalog.random() * 300000 * p_call)::integer,
                            p_retry_after_seconds * 1000);
      IF v_now + v_wait_ms * INTERVAL '1 millisecond' < v_frozen.expires_at THEN
        v_delay_ms := pg_catalog.ceil(EXTRACT(EPOCH FROM (v_now - v_log.claimed_at)) * 1000)::integer + v_wait_ms;
      END IF;
    END IF;
    v_outcome := CASE
      WHEN v_delay_ms IS NOT NULL THEN 'uncertain'
      WHEN p_answer IN ('refused', 'held_back') AND v_unanswered = 0 THEN 'failed'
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
           last_answer = COALESCE(p_code, p_answer),
           retry_delay_ms = v_delay_ms
     WHERE f.id = v_frozen.id;
    RETURN public.mail_delivery_settle(
      p_tenant_id, p_id, v_outcome, p_message_id, v_code, p_message, v_log.claimed_at);
  END IF;

  RETURN (SELECT pg_catalog.jsonb_build_object(
            'id', l.id, 'status', l.status, 'error_code', l.error_code, 'message_id', l.resend_message_id)
            FROM public.email_send_logs AS l WHERE l.tenant_id = p_tenant_id AND l.id = p_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer) TO service_role;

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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RETURN tenant_guard.mail_frozen_settle_after(p_tenant_id, p_id, p_call, p_answer, p_code, p_message_id, p_message, NULL);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.mail_frozen_settle_after(
  p_expected_tenant_id uuid,
  p_id uuid,
  p_call integer,
  p_answer text,
  p_code text,
  p_message_id text,
  p_message text,
  p_retry_after_seconds integer
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_expected_tenant_id AND l.id = p_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.mail_frozen_settle_after(v_tenant, p_id, p_call, p_answer, p_code, p_message_id, p_message, p_retry_after_seconds);
END;
$$;
REVOKE ALL ON FUNCTION public.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_frozen_settle_after(uuid, uuid, integer, text, text, text, text, integer) TO service_role;

CREATE FUNCTION public.mail_frozen_due(
  p_limit integer,
  p_purpose text,
  p_source_kind text,
  p_environment text,
  p_key_ids text[]
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_rows jsonb;
BEGIN
  PERFORM private.expire_frozen_mail(v_now);

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('id', w.id, 'tenant_id', w.tenant_id)
           ORDER BY w.turn, w.requested_at, w.id), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.requested_at,
             pg_catalog.row_number() OVER (PARTITION BY l.tenant_id ORDER BY l.requested_at, l.id) AS turn
        FROM private.mail_frozen_messages AS f
        JOIN public.email_send_logs AS l ON l.tenant_id = f.tenant_id AND l.id = f.send_log_id
       WHERE f.sealed IS NOT NULL AND f.expires_at > v_now
         AND f.environment = p_environment AND f.key_id = ANY(p_key_ids)
         AND l.purpose = p_purpose AND l.source_kind = p_source_kind
         AND ((l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
              OR (l.status = 'submitting'
                  AND l.claimed_at + COALESCE(f.retry_delay_ms, 600000) * INTERVAL '1 millisecond' < v_now))
       ORDER BY turn, l.requested_at, l.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 25), 200))
    ) AS w;
  RETURN pg_catalog.jsonb_build_object('rows', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.mail_frozen_due(integer, text, text, text, text[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_frozen_due(integer, text, text, text, text[]) TO service_role;
COMMENT ON FUNCTION public.mail_frozen_due(integer, text, text, text, text[]) IS
  'AL-897. Worker discovery across organizations. Only record ids and tenant ids for this environment and key set. The claim still decides whether to send.';

NOTIFY pgrst, 'reload schema';
COMMIT;
