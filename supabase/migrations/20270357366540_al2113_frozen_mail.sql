-- AL-2113. A finished message that is stored before it is sent (ADR-0032, ADR-0218). A
-- newsletter and a Support reply are written by people, so their text cannot be made again
-- from a template. This adds the one place that keeps the finished provider request, sealed,
-- and the rules for calling the provider with it. No application calls these commands yet,
-- and no class of message has a source: each open is refused until its own ticket adds one.
--
-- Adds:
-- 1. private.mail_frozen_messages: one row for each such record in public.email_send_logs.
--    `sealed` holds the encrypted request. It is cleared when the record ends. What stays
--    holds no address and no text: digests, versions, revisions and call counts. Row security
--    is forced; tenant_guard may add a row and count calls, and may change nothing else.
-- 2. private.frozen_mail_state(uuid, text, uuid, uuid): may this message go now? It asks the
--    source, then the recipient, then the restrictions. The source answers through a function
--    named private.mail_source_<purpose>(uuid, uuid, uuid), which each class of message
--    brings with its own ticket. Without it the answer is source_unsupported.
-- 3. private.mail_restriction(uuid, text, boolean, uuid): the rule of
--    packages/api/src/email/consent.ts for one address, read when the message is opened and
--    again under the claim. It reads every donor at the address.
-- 4. private.mail_sender_refs(uuid): digests of the sender and of its stored key, so that a
--    message sealed for one sender never leaves through another.
-- 5. private.mail_open_frozen(uuid, jsonb, jsonb): called inside the source's own command, so
--    the source change, the mail record, the sealed request and the history commit together.
-- 6. mail_frozen_claim(uuid, uuid, text, text[], text), service_role: checks again, counts one
--    call and answers the sealed request and the checked address to this caller only. After it
--    commits, a call may have begun. A worker of another environment, or without the key,
--    leaves a message that may still go as it is. It ends one that may no longer go.
-- 7. mail_frozen_settle(...), service_role: records what the provider answered to that call.
-- 8. private.expire_frozen_mail(timestamptz): ends a message whose time is over.
-- 9. private.purge_frozen_mail(), a trigger on public.email_send_logs.
--
-- The provider keeps a key for 24 hours, so a message lives at most 23. A call without an
-- answer, a named provider fault and a send still in progress may be repeated with the same
-- bytes and key, at most twice. A rate limit or a used-up quota is a clear "not sent": it is
-- tried again and not counted. Everything else that is not a clear yes or no ends as unknown
-- and is never repeated.
--
-- Replaces:
-- 1. email_send_logs_purpose_check and email_send_logs_gateway_record_check, from
--    20270357365000, for the five new purposes. Added NOT VALID; 20270357424011 validates
--    them. Every row they allowed, they allow.
-- 2. private.record_mail_communication(): a test, a confirmation and a reply check leave no
--    history line (ADR-0218). It still raises for newsletter and support_reply; their tickets
--    say which line they leave.
-- 3. public.mail_delivery_sweep(integer, text, text): it ends frozen messages first, through
--    private.expire_frozen_mail. Before, one that was never claimed would end as unknown.
-- The two functions are patched from the definition in the database, so later changes stay.
-- Owners, attributes and grants do not change.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.email_send_logs, and SHARE ROW EXCLUSIVE on
-- public.tenants for the new table's key. Nothing is scanned. Each wait is at most five
-- seconds.
--
-- The running release calls none of the new commands, and every mail record it writes passes
-- the new checks.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE (42P07) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.mail_frozen_messages') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366540.
--
-- Grants: docs/security/function-execute-grants/al-2113-frozen-mail.md.
-- Down: rollback_20270357366540_al2113_frozen_mail.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- First, so that the table below, whose key points at this one, asks for nothing stronger later.
ALTER TABLE public.email_send_logs
  DROP CONSTRAINT email_send_logs_purpose_check,
  DROP CONSTRAINT email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation',
      'auth_address_change_current', 'auth_address_change_new',
      'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof',
      'newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check',
      'support_reply'
    )) NOT VALID,
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_id IS NOT NULL
        AND source_kind IS NOT NULL
        AND recipient_id IS NOT NULL
        AND recipient_kind IS NOT NULL
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
        AND CASE
          WHEN purpose IN (
            'newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check',
            'support_reply'
          ) THEN
            (purpose, source_kind, recipient_kind) IN (
              ('newsletter', 'newsletter_recipient', 'membership'),
              ('newsletter_test', 'newsletter_test', 'login'),
              ('newsletter_confirmation', 'newsletter_signup', 'signup'),
              ('newsletter_reply_check', 'newsletter_reply_check', 'typed'),
              ('support_reply', 'support_reply', 'conversation')
            )
            AND staged_gift_id IS NULL AND artifact_id IS NULL AND resend_of IS NULL
          ELSE
            source_kind IN (
              'staged_gift', 'receipt_snapshot', 'operation_audit_event',
              'correction_request', 'test_request', 'operator_notification',
              'auth_request', 'address_change'
            )
            AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
            AND (recipient_kind = 'typed') = (purpose IN (
              'test_send', 'auth_invitation', 'auth_address_change_new'
            ))
            AND (recipient_kind = 'login') = (purpose IN (
              'auth_recovery', 'auth_registration',
              'auth_address_change_current', 'auth_address_changed',
              'auth_account_claim', 'auth_monthly_gift_proof'
            ))
            AND (purpose = 'test_send') = (source_kind = 'test_request')
            AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
            AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
            AND (purpose IN (
              'auth_recovery', 'auth_registration', 'auth_invitation',
              'auth_address_change_current', 'auth_address_change_new',
              'auth_account_claim', 'auth_monthly_gift_proof'
            )) = (source_kind = 'auth_request')
            AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
            AND (purpose NOT IN (
              'auth_recovery', 'auth_registration', 'auth_invitation',
              'auth_address_change_current', 'auth_address_change_new',
              'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof'
            ) OR staged_gift_id IS NULL)
            AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        END
      )
    ) NOT VALID;

CREATE TABLE private.mail_frozen_messages (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  send_log_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment ~ '^[a-z][a-z0-9_-]{0,31}$'),
  envelope_version text NOT NULL CHECK (envelope_version ~ '^[a-z][a-z0-9_]{0,47}@[1-9][0-9]{0,3}$'),
  artifact_version text NOT NULL CHECK (artifact_version ~ '^[a-z][a-z0-9_]{0,47}@[1-9][0-9]{0,3}$'),
  renderer_version text NOT NULL CHECK (renderer_version ~ '^[a-z][a-z0-9_]{0,47}@[1-9][0-9]{0,3}$'),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  recipient_ref text NOT NULL CHECK (recipient_ref ~ '^[A-Za-z0-9][A-Za-z0-9_:-]{0,199}$'),
  profile_ref text NOT NULL CHECK (profile_ref ~ '^[A-Za-z0-9][A-Za-z0-9_:-]{0,199}$'),
  connection_sha256 text NOT NULL CHECK (connection_sha256 ~ '^[0-9a-f]{64}$'),
  credential_sha256 text NOT NULL CHECK (credential_sha256 ~ '^[0-9a-f]{64}$'),
  key_id text NOT NULL CHECK (key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  sealed text CHECK (pg_catalog.octet_length(sealed) <= 600000),
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  answered integer NOT NULL DEFAULT 0,
  unanswered integer NOT NULL DEFAULT 0,
  last_answer text CHECK (last_answer ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  purged_at timestamptz,
  UNIQUE (tenant_id, send_log_id),
  FOREIGN KEY (tenant_id, send_log_id) REFERENCES public.email_send_logs(tenant_id, id) ON DELETE RESTRICT,
  CHECK (answered BETWEEN 0 AND calls),
  CHECK (unanswered BETWEEN 0 AND LEAST(answered, 3)),
  CHECK ((sealed IS NULL) = (purged_at IS NOT NULL)),
  CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '23 hours')
);
CREATE INDEX mail_frozen_messages_live ON private.mail_frozen_messages (expires_at) WHERE sealed IS NOT NULL;
ALTER TABLE private.mail_frozen_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.mail_frozen_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.mail_frozen_messages FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE (calls, answered, unanswered, last_answer) ON private.mail_frozen_messages TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.mail_frozen_messages FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.mail_frozen_messages IS
  'AL-2113: the finished, sealed provider request of one mail record, and what the provider answered. sealed is cleared when the record ends; nothing else holds an address or text.';

CREATE FUNCTION private.mail_restriction(p_tenant_id uuid, p_email text, p_marketing boolean, p_group_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_address text := private.mail_bare_address(p_email);
  v_key text := public.mail_suppression_key(p_email);
  v_group_is_ours boolean;
  v_flags record;
  v_rows jsonb;
  v_hard text;
  v_list text;
  v_reason text;
BEGIN
  IF p_tenant_id IS NULL OR p_marketing IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'mail_address_unreadable' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*) > 0 AS found,
         COALESCE(pg_catalog.bool_or(d.do_not_contact), false) AS no_contact,
         COALESCE(pg_catalog.bool_or(d.do_not_email), false) AS no_email
    INTO v_flags
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id
     AND (d.email_normalized = public.normalize_email(v_address)
       OR d.party_id IN (
         SELECT al.party_id FROM public.account_links AS al
          WHERE al.tenant_id = p_tenant_id
            AND al.user_id = ANY (public.login_ids_at_address(v_address))));

  v_group_is_ours := EXISTS (
    SELECT FROM public.email_suppression_groups AS g
     WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('id', s.id, 'type', s.suppression_type)
           || CASE WHEN p_marketing THEN pg_catalog.jsonb_build_object('group_id', s.group_id) ELSE '{}'::jsonb END
           ORDER BY s.created_at, s.id), '[]'::jsonb),
         (pg_catalog.array_agg(s.suppression_type ORDER BY s.created_at, s.id)
           FILTER (WHERE s.suppression_type IN ('bounce', 'spam', 'manual')))[1],
         (pg_catalog.array_agg(s.suppression_type ORDER BY s.created_at, s.id)
           FILTER (WHERE s.suppression_type <> 'unsubscribe' OR s.group_id IS NULL
             OR s.group_id = p_group_id OR NOT v_group_is_ours))[1]
    INTO v_rows, v_hard, v_list
    FROM public.email_suppressions AS s
   WHERE s.tenant_id = p_tenant_id AND s.email = v_key;

  v_reason := CASE
    WHEN v_flags.no_contact THEN 'do_not_contact'
    WHEN v_hard IS NOT NULL THEN 'suppressed'
    WHEN p_marketing AND v_flags.no_email THEN 'do_not_email'
    WHEN p_marketing AND v_list IS NOT NULL THEN 'suppressed'
  END;

  RETURN pg_catalog.jsonb_build_object(
    'allowed', v_reason IS NULL,
    'reason', v_reason,
    'suppression_type', CASE WHEN v_reason = 'suppressed' THEN COALESCE(v_hard, v_list) END,
    'flags', pg_catalog.jsonb_build_object(
      'donor_found', v_flags.found, 'do_not_contact', v_flags.no_contact, 'do_not_email', v_flags.no_email),
    'suppressions', v_rows,
    'message_type', CASE WHEN p_marketing THEN 'marketing' ELSE 'transactional' END,
    'rule_version', '2026-12-23.receipts')
    || CASE WHEN p_marketing THEN pg_catalog.jsonb_build_object('suppression_group_id', p_group_id) ELSE '{}'::jsonb END;
END;
$$;
REVOKE ALL ON FUNCTION private.mail_restriction(uuid, text, boolean, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_restriction(uuid, text, boolean, uuid) TO tenant_guard;

CREATE FUNCTION private.mail_sender_refs(p_tenant_id uuid)
RETURNS TABLE(connection_sha256 text, credential_sha256 text)
LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.concat_ws(E'\x1f',
           s.id::text, s.default_from_email, s.default_from_name, COALESCE(s.reply_to_email, '')), 'UTF8')), 'hex'),
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(s.resend_api_key_encrypted, 'UTF8')), 'hex')
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id AND s.is_connected
     AND s.default_from_email <> '' AND s.default_from_name <> '' AND s.resend_api_key_encrypted <> ''
     FOR SHARE;
$$;
REVOKE ALL ON FUNCTION private.mail_sender_refs(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_sender_refs(uuid) TO tenant_guard;

CREATE FUNCTION private.frozen_mail_state(p_tenant_id uuid, p_purpose text, p_source_id uuid, p_recipient_id uuid)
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
REVOKE ALL ON FUNCTION private.frozen_mail_state(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.frozen_mail_state(uuid, text, uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.mail_open_frozen(p_tenant_id uuid, p_request jsonb, p_frozen jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_purpose text := p_request->>'purpose';
  v_key text := p_request->>'submission_key';
  v_source uuid := (p_request->>'source_id')::uuid;
  v_recipient uuid := (p_request->>'recipient_id')::uuid;
  v_digest text := p_frozen->>'request_sha256';
  v_prior record;
  v_state record;
  v_sender record;
  v_sender_ready boolean;
  v_opened jsonb;
  v_now timestamptz;
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  IF v_purpose IS NULL OR v_key IS NULL OR v_source IS NULL OR v_recipient IS NULL OR v_digest IS NULL
     OR p_frozen->>'sealed' IS NULL
     OR EXISTS (SELECT FROM pg_catalog.jsonb_object_keys(p_request) AS k(key)
          WHERE k.key NOT IN ('purpose', 'submission_key', 'source_id', 'recipient_id', 'metadata')) THEN
    RAISE EXCEPTION 'mail_request_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT l.id, l.status, l.error_code, l.purpose, l.source_id, l.recipient_id, l.request_digest,
         f.id IS NULL OR (f.envelope_version, f.artifact_version, f.renderer_version)
           IS NOT DISTINCT FROM (p_frozen->>'envelope_version', p_frozen->>'artifact_version', p_frozen->>'renderer_version')
           AS same_versions
    INTO v_prior
    FROM public.email_send_logs AS l
    LEFT JOIN private.mail_frozen_messages AS f ON f.tenant_id = l.tenant_id AND f.send_log_id = l.id
   WHERE l.tenant_id = p_tenant_id AND l.idempotency_key = v_key;
  IF FOUND THEN
    IF NOT v_prior.same_versions
       OR (v_prior.purpose, v_prior.source_id, v_prior.recipient_id, v_prior.request_digest)
         IS DISTINCT FROM (v_purpose, v_source, v_recipient, v_digest) THEN
      RAISE EXCEPTION 'mail_request_conflict' USING ERRCODE = '23505';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_prior.id, 'created', false, 'status', v_prior.status, 'error_code', v_prior.error_code);
  END IF;

  SELECT * INTO v_state FROM private.frozen_mail_state(p_tenant_id, v_purpose, v_source, v_recipient);
  IF v_state.withhold IS NOT NULL THEN
    RAISE EXCEPTION 'mail_source_withheld' USING ERRCODE = '55000', DETAIL = v_state.withhold;
  END IF;
  IF (v_state.recipient_ref, v_state.profile_ref)
     IS DISTINCT FROM (p_frozen->>'recipient_ref', p_frozen->>'profile_ref') THEN
    RAISE EXCEPTION 'mail_request_stale' USING ERRCODE = '40001', DETAIL = 'source';
  END IF;

  SELECT * INTO v_sender FROM private.mail_sender_refs(p_tenant_id);
  v_sender_ready := FOUND;
  IF v_sender_ready AND (v_sender.connection_sha256, v_sender.credential_sha256)
     IS DISTINCT FROM (p_frozen->>'connection_sha256', p_frozen->>'credential_sha256') THEN
    RAISE EXCEPTION 'mail_request_stale' USING ERRCODE = '40001', DETAIL = 'sender';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_opened := public.mail_delivery_open(p_tenant_id, pg_catalog.jsonb_build_object(
    'purpose', v_purpose,
    'submission_key', v_key,
    'source_kind', CASE v_purpose
      WHEN 'newsletter' THEN 'newsletter_recipient'
      WHEN 'newsletter_confirmation' THEN 'newsletter_signup'
      ELSE v_purpose END,
    'source_id', v_source,
    'recipient_kind', CASE v_purpose
      WHEN 'newsletter' THEN 'membership'
      WHEN 'newsletter_test' THEN 'login'
      WHEN 'newsletter_confirmation' THEN 'signup'
      WHEN 'newsletter_reply_check' THEN 'typed'
      WHEN 'support_reply' THEN 'conversation' END,
    'recipient_id', v_recipient,
    'consent', v_state.consent,
    'sender_ready', v_sender_ready,
    'requested_at', v_now,
    'request_digest', v_digest,
    'message_type', v_state.consent->>'message_type',
    'metadata', COALESCE(p_request->'metadata', '{}'::jsonb)));
  -- Another transaction took this key after the read above and has committed since.
  IF NOT (v_opened->>'created')::boolean THEN
    RETURN private.mail_open_frozen(p_tenant_id, p_request, p_frozen);
  END IF;

  IF v_opened->>'status' = 'pending' THEN
    INSERT INTO private.mail_frozen_messages (
      id, tenant_id, send_log_id, environment, envelope_version, artifact_version, renderer_version,
      request_sha256, recipient_ref, profile_ref, connection_sha256, credential_sha256, key_id, sealed,
      created_at, expires_at
    ) VALUES (
      (p_frozen->>'id')::uuid, p_tenant_id, (v_opened->>'id')::uuid, p_frozen->>'environment',
      p_frozen->>'envelope_version', p_frozen->>'artifact_version', p_frozen->>'renderer_version',
      v_digest, v_state.recipient_ref, v_state.profile_ref, p_frozen->>'connection_sha256',
      p_frozen->>'credential_sha256', p_frozen->>'key_id', p_frozen->>'sealed',
      v_now, LEAST(v_now + INTERVAL '23 hours', (p_frozen->>'expires_at')::timestamptz)
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_opened->'id', 'created', true, 'status', v_opened->'status', 'error_code', v_opened->'error_code');
END;
$$;
REVOKE ALL ON FUNCTION private.mail_open_frozen(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_open_frozen(uuid, jsonb, jsonb) TO tenant_guard;

CREATE FUNCTION private.purge_frozen_mail()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE private.mail_frozen_messages AS f
     SET sealed = NULL, purged_at = pg_catalog.clock_timestamp()
   WHERE f.tenant_id = NEW.tenant_id AND f.send_log_id = NEW.id AND f.sealed IS NOT NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.purge_frozen_mail() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.expire_frozen_mail(p_now timestamptz)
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
REVOKE ALL ON FUNCTION private.expire_frozen_mail(timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER purge_frozen_mail
  AFTER UPDATE OF status ON public.email_send_logs
  FOR EACH ROW WHEN (
    NEW.purpose IN ('newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check', 'support_reply')
    AND NEW.status NOT IN ('pending', 'submitting'))
  EXECUTE FUNCTION private.purge_frozen_mail();

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim' THEN
      RETURN NULL;$old$;
  after_text constant text := $new$    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim',
         'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check' THEN
      RETURN NULL;$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
  before_text constant text := $old$  v_rows JSONB;
BEGIN
$old$;
  after_text constant text := $new$  v_rows JSONB;
BEGIN
  PERFORM private.expire_frozen_mail(v_now);

$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.mail_frozen_claim(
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
COMMENT ON FUNCTION tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text) IS
  'Worker entry (AL-2113): checks source, recipient, restrictions and sender again, counts one provider call and answers the sealed request to this caller only. After it commits a call may have begun.';
REVOKE ALL ON FUNCTION tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text) TO service_role;

CREATE FUNCTION tenant_guard.mail_frozen_settle(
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
COMMENT ON FUNCTION tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text) IS
  'Worker entry (AL-2113): records what the provider answered to one counted call, and ends the mail record when the answer is final.';
REVOKE ALL ON FUNCTION tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.mail_frozen_claim(
  p_expected_tenant_id uuid,
  p_id uuid,
  p_environment text,
  p_key_ids text[],
  p_credential_sha256 text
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
  RETURN tenant_guard.mail_frozen_claim(v_tenant, p_id, p_environment, p_key_ids, p_credential_sha256);
END;
$$;
REVOKE ALL ON FUNCTION public.mail_frozen_claim(uuid, uuid, text, text[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_frozen_claim(uuid, uuid, text, text[], text) TO service_role;

CREATE FUNCTION public.mail_frozen_settle(
  p_expected_tenant_id uuid,
  p_id uuid,
  p_call integer,
  p_answer text,
  p_code text,
  p_message_id text,
  p_message text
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
  RETURN tenant_guard.mail_frozen_settle(v_tenant, p_id, p_call, p_answer, p_code, p_message_id, p_message);
END;
$$;
REVOKE ALL ON FUNCTION public.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_frozen_settle(uuid, uuid, integer, text, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
