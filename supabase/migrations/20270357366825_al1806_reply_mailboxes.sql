-- AL-1806. Reply destinations, part one (docs/prds/sitestacker-parity/phase-17, REQ26-D25): a person
-- proves that they can read a mailbox outside Asym. A code goes to the mailbox and the same person
-- types it. Nothing leaves while REPLY_CHECK_SENDING_ENABLED is off.
--
-- Adds:
-- 1. The right system_messages.reply.manage, for tenant administrators.
-- 2. private.reply_destinations: one row per organization, kind of proof and exact address. A proof
--    of one kind never counts for the other. private.reply_destination_revisions: one row per proof,
--    never changed. The newest one of a mailbox counts, until the mail with its code comes back, mail
--    to the mailbox arrives in Asym, or the person who gave it is no longer a tenant administrator.
-- 3. private.reply_mailbox_checks: one row per code. It holds a keyed digest of the code, never the
--    code. At most one code is open per mailbox.
-- 4. request_reply_mailbox_check and confirm_reply_mailbox_check, for a tenant administrator who
--    confirmed their password in the last minutes, and read_reply_mailboxes. A signed-in caller can
--    reach these without the application. So none of them takes or compares a code: that is what 5 does.
-- 5. issue_reply_mailbox_check and try_reply_mailbox_code, service_role only: the application stores
--    the digest together with the finished mail, and compares a typed code. Five tries.
-- 6. private.reply_mailbox_wait(uuid, uuid, text): how often a person, an organization and everybody
--    may ask, and how often one address may be written to. The answer names no limit.
--    private.reply_mailbox_signals(uuid, uuid, text): when an operator should hear of it. Only the
--    server gets that answer, never the person.
-- 7. private.reply_check_message_ids: the Message-ID that the mail service reported for a mail that
--    checks an address, of three purposes: these two and newsletter_reply_check. An
--    incoming message of the same organization with that Message-ID is that very mail: a mailbox passed
--    it on, or somebody sent it here. It is closed in the transaction that stores it, however old the
--    mail is. private.reply_check_copies keeps that it came, and nothing of what it said. A Message-ID
--    says nothing outside its organization (phase-26, REQ26-D25-C011).
-- 8. Any other message is an ordinary one, whatever it quotes. Only a code in it is replaced before the
--    row is written, in the subject and the text. So a person's answer or forward stays and tells
--    staff no code. Not recognized: a newsletter code, which is six digits like any other number, a
--    code in an attachment, a code in a message with more than a thousand of them, and the very mail when
--    somebody forwards it as a new message.
--
-- Changes, each extended from the definition in the database so that what other mail added stays:
-- 1. authz.assignment_capabilities(uuid): the new right.
-- 2. private.frozen_mail_state, private.mail_open_frozen, tenant_guard.mail_frozen_claim, the trigger
--    purge_frozen_mail and the checks email_send_logs_purpose_check and
--    email_send_logs_gateway_record_check: the mail purposes reply_mailbox_check and reply_route_check.
--    The second one gets its source in 20270357366827; until then the gateway refuses it. Both checks
--    are NOT VALID here; 20270357366826 validates them.
-- 3. private.record_mail_communication(): neither purpose gets a line in the communication history.
-- 4. public.mail_delivery_apply_event(jsonb): it keeps that Message-ID, and closes the copies in the same
--    organization that came before it and that no conversation has yet.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on public.tenants, for its keys, then ACCESS EXCLUSIVE on
-- public.email_send_logs, for its checks and a trigger, then SHARE ROW EXCLUSIVE on
-- public.email_inbound_messages, for two triggers. No row of a large table is read. Each wait is at
-- most five seconds.
--
-- LOCK-REVIEWED: issue=AL-1806 Two DO blocks name public.email_send_logs. The first one replaces the text of functions and touches no table. The second one replaces two checks with the same rules and two purposes more, NOT VALID, and one trigger with the same one and two purposes more, so it reads no row; its lock is held until COMMIT, as listed above.
--
-- The running release calls none of the new commands and writes neither purpose. It stores incoming
-- messages as before, except a returned newsletter check mail, which is closed from now on.
--
-- Recovery. This file runs in one transaction. A second run fails at the first new function (42723)
-- and changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.reply_mailbox_checks') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366825.
--
-- Grants: docs/security/function-execute-grants/al-1806-reply-destinations.md.
-- Down: rollback_20270357366825_al1806_reply_mailboxes.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The shape of what normalizeMailbox (@asym/email/mailbox, policy mailbox/1) returns.
CREATE FUNCTION private.reply_address_is_canonical(p_address text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT COALESCE(
    pg_catalog.char_length(p_address) <= 254
    AND pg_catalog.char_length(pg_catalog.split_part(p_address, '@', 1)) <= 64
    AND p_address COLLATE pg_catalog."C" ~ '^[A-Za-z0-9_!#$%&''*+/=?^`{|}~-]+(\.[A-Za-z0-9_!#$%&''*+/=?^`{|}~-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
    AND p_address COLLATE pg_catalog."C" !~ '\.[0-9]+$', false);
$$;
REVOKE ALL ON FUNCTION private.reply_address_is_canonical(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_address_is_canonical(text) TO tenant_guard;

CREATE TABLE private.reply_destinations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  method text NOT NULL CHECK (method IN ('external_mailbox', 'managed_route')),
  address text NOT NULL CHECK (private.reply_address_is_canonical(address)),
  label text CHECK (pg_catalog.char_length(label) BETWEEN 1 AND 80 AND label !~ '[[:cntrl:]]'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, method, address)
);
ALTER TABLE private.reply_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_destinations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_destinations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.reply_destinations TO tenant_guard;
GRANT UPDATE (label) ON private.reply_destinations TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_destinations FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.reply_destinations IS
  'AL-1806: an exact address that people may answer to, once per kind of proof. external_mailbox: a mailbox outside Asym. managed_route: an address whose mail arrives in Asym.';

CREATE TABLE private.reply_destination_revisions (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  destination_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  check_id uuid NOT NULL,
  proved_by uuid NOT NULL,
  proved_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, destination_id, check_id),
  UNIQUE (tenant_id, destination_id, revision),
  FOREIGN KEY (tenant_id, destination_id)
    REFERENCES private.reply_destinations (tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE private.reply_destination_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_destination_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_destination_revisions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.reply_destination_revisions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_destination_revisions FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER reply_destination_revisions_no_mutate
  BEFORE UPDATE OR DELETE ON private.reply_destination_revisions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reply_destination_revisions ENABLE ALWAYS TRIGGER reply_destination_revisions_no_mutate;
CREATE TRIGGER reply_destination_revisions_no_truncate
  BEFORE TRUNCATE ON private.reply_destination_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reply_destination_revisions ENABLE ALWAYS TRIGGER reply_destination_revisions_no_truncate;
COMMENT ON TABLE private.reply_destination_revisions IS
  'AL-1806: one proof of one reply destination, never changed. check_id: the check that gave it, in the table of its kind.';

CREATE TABLE private.reply_mailbox_checks (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  destination_id uuid NOT NULL,
  address_key text NOT NULL,
  started_by uuid NOT NULL,
  assignment_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  key_id text,
  code_digest bytea CHECK (pg_catalog.octet_length(code_digest) = 32),
  issued_at timestamptz,
  expires_at timestamptz CHECK (expires_at = issued_at + INTERVAL '15 minutes'),
  tries integer NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 5),
  matched_at timestamptz,
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IN ('confirmed', 'replaced', 'tries_used')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, destination_id)
    REFERENCES private.reply_destinations (tenant_id, id) ON DELETE RESTRICT,
  CHECK (pg_catalog.num_nonnulls(key_id, code_digest, issued_at, expires_at) IN (0, 4)),
  CHECK (matched_at IS NULL OR issued_at IS NOT NULL),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL)),
  CHECK (ended_reason IS DISTINCT FROM 'confirmed' OR matched_at IS NOT NULL)
);
CREATE UNIQUE INDEX reply_mailbox_checks_open ON private.reply_mailbox_checks (tenant_id, destination_id)
  WHERE ended_at IS NULL;
CREATE INDEX reply_mailbox_checks_started ON private.reply_mailbox_checks (started_at);
ALTER TABLE private.reply_mailbox_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_mailbox_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_mailbox_checks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.reply_mailbox_checks TO tenant_guard;
GRANT UPDATE (key_id, code_digest, issued_at, expires_at, tries, matched_at, ended_at, ended_reason)
  ON private.reply_mailbox_checks TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_mailbox_checks FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.reply_mailbox_checks IS
  'AL-1806: one code for one mailbox outside Asym. id: the request id that the caller chose, so it is unique within the organization only. code_digest: keyed with key_id and bound to the organization, the check and the person. address_key: the address as the sending limits compare it. ended_at is empty while the code may still be used; past expires_at it no longer works.';

CREATE TABLE private.reply_check_message_ids (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  purpose text NOT NULL
    CHECK (purpose IN ('reply_mailbox_check', 'reply_route_check', 'newsletter_reply_check')),
  source_id uuid NOT NULL,
  message_id_header text NOT NULL,
  PRIMARY KEY (tenant_id, purpose, source_id)
);
CREATE INDEX reply_check_message_ids_header ON private.reply_check_message_ids (tenant_id, message_id_header);
ALTER TABLE private.reply_check_message_ids ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_check_message_ids FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_check_message_ids FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON private.reply_check_message_ids TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_check_message_ids FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.reply_check_message_ids IS
  'AL-1806: the Message-ID of each mail that checks an address, as the mail service reported it first. purpose and source_id: as on its mail record.';

CREATE TABLE private.reply_check_copies (
  inbound_email_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  purpose text NOT NULL
    CHECK (purpose IN ('reply_mailbox_check', 'reply_route_check', 'newsletter_reply_check')),
  closed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX reply_check_copies_tenant ON private.reply_check_copies (tenant_id);
ALTER TABLE private.reply_check_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_check_copies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_check_copies FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON private.reply_check_copies TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_check_copies FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.reply_check_copies IS
  'AL-1806: an incoming message that was closed because it is a mail of our own that checks an address. purpose: which kind of mail. inbound_email_id has no key, because public.email_inbound_messages has none that holds the organization; the trigger that writes the row takes both from the message.';

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure);
  before_text constant text := $old$('tenant_administration', 'field_accounts.manage_assignments'),$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of authz.assignment_capabilities(uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, before_text || $new$
      ('tenant_administration', 'system_messages.reply.manage'),$new$);
END $edit$;

CREATE FUNCTION private.reply_manager_is_live(p_tenant_id uuid, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id
       AND m.is_active AND m.revoked_at IS NULL AND m.is_tenant_admin
       AND 'system_messages.reply.manage' = ANY (authz.assignment_capabilities(m.id)));
$$;
REVOKE ALL ON FUNCTION private.reply_manager_is_live(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_manager_is_live(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.hold_reply_manager(p_ctx tenant_guard.command_context)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_fresh_staff_proof(p_ctx.tenant_id, p_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'system_messages.reply.manage');
  IF NOT EXISTS (
    SELECT FROM authz.memberships AS m
     WHERE m.tenant_id = p_ctx.tenant_id AND m.id = p_ctx.assignment_id AND m.is_tenant_admin) THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.hold_reply_manager(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_reply_manager(tenant_guard.command_context) TO tenant_guard;

-- Mail to an address that Asym receives would put the code in Asym. private.support_owns_address
-- (20270357366829) says which addresses those are. It sees the inboxes through private.support_route_matches
-- (20270357366820), so without both of them the address of an inbox counts as well. The domain that the
-- organization writes from does not count: being allowed to send says nothing about where mail goes.
CREATE FUNCTION private.reply_mailbox_problem(p_tenant_id uuid, p_address text)
RETURNS text LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_received boolean := false;
BEGIN
  IF NOT private.reply_address_is_canonical(p_address) THEN
    RETURN 'invalid';
  END IF;
  IF pg_catalog.to_regprocedure('private.support_owns_address(uuid,text)') IS NOT NULL THEN
    EXECUTE 'SELECT private.support_owns_address($1, $2)' INTO v_received USING p_tenant_id, p_address;
  END IF;
  IF NOT v_received
     AND (pg_catalog.to_regprocedure('private.support_owns_address(uuid,text)') IS NULL
          OR pg_catalog.to_regprocedure('private.support_route_matches(uuid,text[])') IS NULL) THEN
    v_received := EXISTS (
      SELECT FROM public.support_inboxes AS i
       WHERE i.tenant_id = p_tenant_id AND pg_catalog.lower(i.inbound_address) = pg_catalog.lower(p_address));
  END IF;
  RETURN CASE WHEN v_received IS NOT FALSE THEN 'received_here' END;
END;
$$;
REVOKE ALL ON FUNCTION private.reply_mailbox_problem(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_mailbox_problem(uuid, text) TO tenant_guard;

CREATE FUNCTION private.reply_check_mail(p_tenant_id uuid, p_submission_key text)
RETURNS TABLE (state text, reason text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT CASE
           WHEN l.status = 'unknown' OR l.status = 'submitting' AND l.error_code IS NOT NULL THEN 'unknown'
           WHEN l.status IN ('failed', 'not_sent', 'suppressed', 'bounced') THEN 'refused'
           ELSE 'checking' END,
         CASE
           WHEN l.status = 'unknown' OR l.status = 'submitting' AND l.error_code IS NOT NULL THEN 'mail_unknown'
           WHEN l.status IN ('failed', 'not_sent', 'suppressed') THEN 'mail_not_sent'
           WHEN l.status = 'bounced' THEN 'mail_returned' END
    FROM (SELECT) AS always
    LEFT JOIN public.email_send_logs AS l ON l.tenant_id = p_tenant_id AND l.idempotency_key = p_submission_key;
$$;
COMMENT ON FUNCTION private.reply_check_mail(uuid, text) IS
  'AL-1806: what became of the mail of a check, as a state of the check.';
REVOKE ALL ON FUNCTION private.reply_check_mail(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_check_mail(uuid, text) TO tenant_guard;

CREATE FUNCTION private.reply_mailbox_proof_problem(p_proof private.reply_destination_revisions, p_address text)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT FROM private.reply_destination_revisions AS n
       WHERE n.tenant_id = p_proof.tenant_id AND n.destination_id = p_proof.destination_id
         AND n.revision > p_proof.revision) THEN 'proved_again'
    WHEN NOT private.reply_manager_is_live(p_proof.tenant_id, p_proof.proved_by) THEN 'person_inactive'
    WHEN private.reply_mailbox_problem(p_proof.tenant_id, p_address) IS NOT NULL THEN 'received_here'
    WHEN (SELECT m.reason FROM private.reply_check_mail(
            p_proof.tenant_id, 'reply-mailbox-check/' || p_proof.check_id::text) AS m) = 'mail_returned'
      THEN 'mail_returned' END;
$$;
COMMENT ON FUNCTION private.reply_mailbox_proof_problem(private.reply_destination_revisions, text) IS
  'AL-1806: why the proof of a mailbox outside Asym no longer counts, or NULL.';
REVOKE ALL ON FUNCTION private.reply_mailbox_proof_problem(private.reply_destination_revisions, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_mailbox_proof_problem(private.reply_destination_revisions, text)
  TO tenant_guard;

-- Limits compare loosely, so that a tag or a capital letter does not make a new address.
CREATE FUNCTION private.reply_address_key(p_address text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT pg_catalog.lower(pg_catalog.regexp_replace(p_address, '\+[^@]*@', '@'));
$$;
REVOKE ALL ON FUNCTION private.reply_address_key(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_address_key(text) TO tenant_guard;

-- One address and the whole service are counted over all organizations, so this reads as the owner. The
-- lock is held until the new check is stored, so two requests cannot both take the last place.
CREATE FUNCTION private.reply_mailbox_wait(p_tenant_id uuid, p_user_id uuid, p_address text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_key constant text := private.reply_address_key(p_address);
  v_now timestamptz;
  v_until timestamptz;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'reply_check_refused' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reply-mailbox-checks', 0));
  v_now := pg_catalog.clock_timestamp();
  SELECT pg_catalog.max(k.started_at) + INTERVAL '1 minute' INTO v_until
    FROM private.reply_mailbox_checks AS k
   WHERE k.started_at > v_now - INTERVAL '1 minute' AND k.tenant_id = p_tenant_id AND k.address_key = v_key;
  IF v_until IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('until', v_until);
  END IF;
  RETURN (
    SELECT CASE WHEN
             pg_catalog.count(*) FILTER (
               WHERE k.started_by = p_user_id AND k.started_at > v_now - INTERVAL '15 minutes') >= 5
             OR pg_catalog.count(*) FILTER (
               WHERE k.tenant_id = p_tenant_id AND k.started_at > v_now - INTERVAL '1 hour') >= 20
             OR pg_catalog.count(*) FILTER (
               WHERE k.address_key = v_key AND k.started_at > v_now - INTERVAL '15 minutes') >= 3
             OR pg_catalog.count(*) FILTER (WHERE k.address_key = v_key) >= 6
             OR pg_catalog.count(*) FILTER (WHERE k.started_at > v_now - INTERVAL '15 minutes') >= 100
           THEN pg_catalog.jsonb_build_object('until', NULL) END
      FROM private.reply_mailbox_checks AS k
     WHERE k.started_at > v_now - INTERVAL '24 hours');
END;
$$;
REVOKE ALL ON FUNCTION private.reply_mailbox_wait(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_mailbox_wait(uuid, uuid, text) TO tenant_guard;

-- What an operator should hear of, for the server only. It names no address, no organization and no number.
CREATE FUNCTION private.reply_mailbox_signals(p_tenant_id uuid, p_user_id uuid, p_address_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'reply_check_refused' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT pg_catalog.to_jsonb(pg_catalog.array_remove(ARRAY[
             CASE WHEN pg_catalog.count(DISTINCT k.address_key) FILTER (WHERE k.started_by = p_user_id) >= 5
               THEN 'many_addresses' END,
             CASE WHEN pg_catalog.count(DISTINCT k.tenant_id) FILTER (WHERE k.address_key = p_address_key) >= 3
               THEN 'many_organizations' END,
             CASE WHEN pg_catalog.count(*) FILTER (WHERE k.ended_reason = 'tries_used') >= 2
               THEN 'repeated_failure' END], NULL))
      FROM private.reply_mailbox_checks AS k
     WHERE k.started_at > pg_catalog.clock_timestamp() - INTERVAL '24 hours'
       AND (k.started_by = p_user_id OR k.address_key = p_address_key));
END;
$$;
REVOKE ALL ON FUNCTION private.reply_mailbox_signals(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_mailbox_signals(uuid, uuid, text) TO tenant_guard;

CREATE FUNCTION private.mail_source_reply_mailbox_check(p_tenant_id uuid, p_source_id uuid, p_recipient_id uuid)
RETURNS TABLE (withhold text, recipient_ref text, profile_ref text, email text, group_id uuid)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_organization text := private.share_lock_tenant(p_tenant_id);
BEGIN
  RETURN QUERY
    SELECT CASE
             WHEN v_organization IS DISTINCT FROM 'active' THEN 'organization_inactive'
             WHEN k.ended_at IS NOT NULL OR (k.expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN 'code_ended'
             WHEN NOT private.reply_manager_is_live(k.tenant_id, k.started_by) THEN 'starter_inactive'
             WHEN private.reply_mailbox_problem(k.tenant_id, d.address) IS NOT NULL THEN 'address_received_here' END,
           'reply_mailbox_check_' || k.id::text, 'reply_mailbox_check'::text, d.address, NULL::uuid
      FROM private.reply_mailbox_checks AS k
      JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
     WHERE k.tenant_id = p_tenant_id AND k.id = p_source_id AND p_recipient_id = p_source_id;
END;
$$;
REVOKE ALL ON FUNCTION private.mail_source_reply_mailbox_check(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_source_reply_mailbox_check(uuid, uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.keep_reply_check_message_id(p_log public.email_send_logs, p_message_id text)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF (p_log.purpose IN ('reply_mailbox_check', 'reply_route_check', 'newsletter_reply_check')
      AND p_message_id ~ '^<[^<>[:space:]]+>$' AND pg_catalog.octet_length(p_message_id) <= 998) IS NOT TRUE THEN
    RETURN;
  END IF;
  INSERT INTO private.reply_check_message_ids (tenant_id, purpose, source_id, message_id_header)
  VALUES (p_log.tenant_id, p_log.purpose, p_log.source_id, p_message_id)
  ON CONFLICT DO NOTHING;
  -- This runs the trigger close_reply_check_copy for a copy that came first.
  IF FOUND THEN
    UPDATE public.email_inbound_messages AS i
       SET message_id_header = i.message_id_header
     WHERE i.tenant_id = p_log.tenant_id AND i.message_id_header = p_message_id
       AND i.support_message_id IS NULL AND i.withdrawn_at IS NULL;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.keep_reply_check_message_id(public.email_send_logs, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('private.frozen_mail_state(uuid, text, uuid, uuid)',
       $old$OR p_purpose NOT IN ($old$,
       $new$OR p_purpose NOT IN ('reply_mailbox_check', 'reply_route_check', $new$),
      ('private.mail_open_frozen(uuid, jsonb, jsonb)',
       $old$    'recipient_kind', CASE v_purpose
$old$,
       $new$    'recipient_kind', CASE v_purpose
      WHEN 'reply_mailbox_check' THEN 'typed'
      WHEN 'reply_route_check' THEN 'typed'
$new$),
      ('private.record_mail_communication()',
       $old$  CASE NEW.purpose
$old$,
       $new$  CASE NEW.purpose
    WHEN 'reply_mailbox_check', 'reply_route_check' THEN
      RETURN NULL;
$new$),
      ('public.mail_delivery_apply_event(jsonb)',
       $old$  SELECT l.* INTO STRICT v_row FROM public.email_send_logs AS l WHERE l.id = v_row.id;

$old$,
       $new$  SELECT l.* INTO STRICT v_row FROM public.email_send_logs AS l WHERE l.id = v_row.id;

  PERFORM private.keep_reply_check_message_id(v_row, p_event->>'rfc_message_id');

$new$)
    ) AS e(signature, before_text, after_text)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.before_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.before_text, edit.after_text);
  END LOOP;
END $edit$;

DO $edit$
DECLARE
  source text;
BEGIN
  source := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.email_send_logs'::regclass AND c.conname = 'email_send_logs_purpose_check');
  IF (source ~ '^CHECK \(\(\(purpose IS NULL\) OR \(purpose = ANY \(ARRAY\[[^]]+\]\)\)\)\)( NOT VALID)?$') IS NOT TRUE
     OR pg_catalog.strpos(source, 'reply_mailbox_check') > 0 THEN
    RAISE EXCEPTION 'Unexpected definition of email_send_logs_purpose_check';
  END IF;
  EXECUTE 'ALTER TABLE public.email_send_logs DROP CONSTRAINT email_send_logs_purpose_check, '
    || 'ADD CONSTRAINT email_send_logs_purpose_check '
    || pg_catalog.regexp_replace(
         source, '\]\)\)\)\)( NOT VALID)?$',
         ', ''reply_mailbox_check''::text, ''reply_route_check''::text])))) NOT VALID');

  source := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.email_send_logs'::regclass AND c.conname = 'email_send_logs_gateway_record_check');
  IF pg_catalog.regexp_count(source, '\mCASE\M') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Unexpected definition of email_send_logs_gateway_record_check';
  END IF;
  EXECUTE 'ALTER TABLE public.email_send_logs DROP CONSTRAINT email_send_logs_gateway_record_check, '
    || 'ADD CONSTRAINT email_send_logs_gateway_record_check '
    || pg_catalog.regexp_replace(
         pg_catalog.regexp_replace(source, ' NOT VALID$', ''), '\mCASE\M',
         'CASE WHEN purpose IN (''reply_mailbox_check'', ''reply_route_check'') THEN'
         || ' source_kind = purpose AND recipient_kind = ''typed'''
         || ' AND staged_gift_id IS NULL AND artifact_id IS NULL AND resend_of IS NULL')
    || ' NOT VALID';

  source := (
    SELECT pg_catalog.pg_get_triggerdef(t.oid) FROM pg_catalog.pg_trigger AS t
     WHERE t.tgrelid = 'public.email_send_logs'::regclass AND t.tgname = 'purge_frozen_mail');
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, 'new.purpose = ANY (ARRAY['), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of purge_frozen_mail';
  END IF;
  EXECUTE pg_catalog.replace(
    pg_catalog.regexp_replace(source, '^CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER'),
    'new.purpose = ANY (ARRAY[',
    'new.purpose = ANY (ARRAY[''reply_mailbox_check''::text, ''reply_route_check''::text, ');
END $edit$;

-- The code as packages/api/src/email/reply-mailbox-code.ts writes it. On its way through a mail
-- program it can break after a hyphen, stand in quotes, and get other hyphens or marks of HTML.
CREATE FUNCTION private.hide_reply_mailbox_code()
RETURNS trigger LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_between constant text := '([[:space:]>]|&(nbsp|#160|gt);|<[^<>]*>)*';
  v_code constant text := 'ASYM(' || v_between
    || '([-\u00AD\u2010-\u2015\u2212]'
    || '|&(#(45|173|820[89]|821[0-3]|8722)|#[xX](2[dD]|[aA][dD]|201[0-5]|2212)|shy|dash|hyphen|ndash|mdash|minus);)'
    || v_between || '[0-9A-HJKMNP-TV-Z]{4}){4}';
  v_hidden constant text := '[code removed]';
BEGIN
  -- Anybody can send a message full of codes, and each one takes a tenth of a millisecond to replace. A
  -- person who quotes the mail has a few.
  IF pg_catalog.regexp_count(
       pg_catalog.concat_ws(' ', NEW.subject, NEW.parsed_text, NEW.parsed_html, NEW.payload->>'subject'), 'ASYM')
     NOT BETWEEN 1 AND 1000 THEN
    RETURN NEW;
  END IF;
  NEW.subject := pg_catalog.regexp_replace(NEW.subject, v_code, v_hidden, 'g');
  NEW.parsed_text := pg_catalog.regexp_replace(NEW.parsed_text, v_code, v_hidden, 'g');
  NEW.parsed_html := pg_catalog.regexp_replace(NEW.parsed_html, v_code, v_hidden, 'g');
  IF NEW.payload->>'subject' ~ v_code THEN
    NEW.payload := pg_catalog.jsonb_set(NEW.payload, '{subject}', pg_catalog.to_jsonb(
      pg_catalog.regexp_replace(NEW.payload->>'subject', v_code, v_hidden, 'g')));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.hide_reply_mailbox_code() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER hide_reply_mailbox_code
  BEFORE INSERT OR UPDATE OF subject, payload, parsed_text, parsed_html ON public.email_inbound_messages
  FOR EACH ROW EXECUTE FUNCTION private.hide_reply_mailbox_code();

-- Closed the way private.withdraw_sealed_mail closes a message that left Support: staff can no longer
-- read the row and the worker finds nothing left to do. A message closed before its text was fetched
-- counts as fetched, so nobody asks the provider for it. Only the Message-ID counts, never what the
-- message says: a mail program gives an answer or a forward a new one.
CREATE FUNCTION private.close_reply_check_copy()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_purpose text;
  v_now timestamptz;
BEGIN
  IF NEW.tenant_id IS NULL OR NEW.support_message_id IS NOT NULL THEN
    RETURN NULL;
  END IF;
  v_purpose := (
    SELECT m.purpose FROM private.reply_check_message_ids AS m
     WHERE m.tenant_id = NEW.tenant_id
       AND m.message_id_header IN (NEW.message_id_header, NEW.payload->>'message_id')
     LIMIT 1);
  IF v_purpose IS NULL THEN
    RETURN NULL;
  END IF;
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO private.reply_check_copies (tenant_id, inbound_email_id, purpose, closed_at)
  VALUES (NEW.tenant_id, NEW.id, v_purpose, v_now);
  DELETE FROM public.support_inbound_routing_reviews AS r
   WHERE r.tenant_id = NEW.tenant_id AND r.inbound_email_id = NEW.id;
  UPDATE public.email_inbound_messages AS i
     SET from_email = 'unknown@example.invalid',
         subject = NULL,
         to_recipients = '{}'::text[],
         cc_recipients = '{}'::text[],
         bcc_recipients = '{}'::text[],
         reply_to_addresses = NULL,
         payload = '{}'::jsonb,
         reply_kind = NULL,
         parsed_text = NULL,
         parsed_html = NULL,
         message_id_header = NULL,
         in_reply_to_header = NULL,
         references_headers = '{}'::text[],
         conversation_id = NULL,
         support_message_id = 'withdrawn',
         routing_failure_dispatch_id = NULL,
         body_retrieval_status = CASE
           WHEN i.body_retrieval_status IN ('pending', 'processing') THEN 'available'
           ELSE i.body_retrieval_status END,
         body_retrieved_at = COALESCE(i.body_retrieved_at, v_now),
         attachments_retrieved_at = COALESCE(i.attachments_retrieved_at, v_now),
         withdrawn_at = v_now
   WHERE i.id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.close_reply_check_copy() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER close_reply_check_copy
  AFTER INSERT OR UPDATE OF payload, message_id_header ON public.email_inbound_messages
  FOR EACH ROW WHEN (NEW.withdrawn_at IS NULL)
  EXECUTE FUNCTION private.close_reply_check_copy();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef(
    'tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)'::regprocedure);
  before_text constant text := 'AND l.purpose IN (';
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, before_text || $new$'reply_mailbox_check', 'reply_route_check', $new$);
END $edit$;

CREATE FUNCTION tenant_guard.request_reply_mailbox_check(
  p_tenant_id uuid,
  p_request_id uuid,
  p_address text,
  p_label text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior record;
  v_problem text;
  v_wait jsonb;
  v_destination uuid;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'system_messages.reply.manage');
  PERFORM private.hold_reply_manager(v_ctx);
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'reply_check_invalid' USING ERRCODE = '22023';
  END IF;
  -- The same request can come twice at once. The second one waits here and then finds the first.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('reply-mailbox-check:' || p_request_id::text, 0));
  SELECT k.started_by, d.address INTO v_prior
    FROM private.reply_mailbox_checks AS k
    JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_request_id;
  IF FOUND THEN
    IF (v_prior.started_by, v_prior.address) IS DISTINCT FROM (v_ctx.actor_id, p_address) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'key_reused');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'started');
  END IF;

  v_problem := private.reply_mailbox_problem(v_ctx.tenant_id, p_address);
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'problem', v_problem);
  END IF;
  v_wait := private.reply_mailbox_wait(v_ctx.tenant_id, v_ctx.actor_id, p_address);
  IF v_wait IS NOT NULL THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_mailbox.held_back', 'reply_mailbox_check', p_request_id::text,
      pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id));
    RETURN pg_catalog.jsonb_build_object('outcome', 'wait', 'until', v_wait->'until');
  END IF;

  INSERT INTO private.reply_destinations AS d (tenant_id, method, address, label, created_by)
  VALUES (v_ctx.tenant_id, 'external_mailbox', p_address, p_label, v_ctx.actor_id)
  ON CONFLICT (tenant_id, method, address) DO UPDATE SET label = COALESCE(EXCLUDED.label, d.label)
  RETURNING d.id INTO v_destination;
  v_now := pg_catalog.clock_timestamp();
  UPDATE private.reply_mailbox_checks AS k
     SET ended_at = v_now, ended_reason = 'replaced'
   WHERE k.tenant_id = v_ctx.tenant_id AND k.destination_id = v_destination AND k.ended_at IS NULL;
  INSERT INTO private.reply_mailbox_checks (
    id, tenant_id, destination_id, address_key, started_by, assignment_id, started_at)
  VALUES (
    p_request_id, v_ctx.tenant_id, v_destination, private.reply_address_key(p_address), v_ctx.actor_id,
    v_ctx.assignment_id, v_now);
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_mailbox.check_started', 'reply_destination', v_destination::text,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id, 'check_id', p_request_id));
  RETURN pg_catalog.jsonb_build_object('outcome', 'started');
END;
$$;
COMMENT ON FUNCTION tenant_guard.request_reply_mailbox_check(uuid, uuid, text, text) IS
  'Human command (AL-1806): asks for a code to one exact mailbox outside Asym and ends the code that was open for it. It takes no code and sends nothing. Refuses an address that Asym receives.';
REVOKE ALL ON FUNCTION tenant_guard.request_reply_mailbox_check(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_reply_mailbox_check(uuid, uuid, text, text) TO authenticated;

CREATE FUNCTION tenant_guard.confirm_reply_mailbox_check(p_tenant_id uuid, p_check_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_check record;
  v_now timestamptz;
  v_proof uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'system_messages.reply.manage');
  PERFORM private.hold_reply_manager(v_ctx);
  SELECT k.id, k.destination_id, k.started_by, k.matched_at, k.ended_at, k.ended_reason, d.address INTO v_check
    FROM private.reply_mailbox_checks AS k
    JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_check_id
     FOR UPDATE OF k;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  ELSIF v_check.started_by <> v_ctx.actor_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_person');
  ELSIF v_check.ended_reason = 'confirmed' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'confirmed');
  ELSIF v_check.ended_at IS NOT NULL OR (v_check.matched_at > v_now - INTERVAL '2 minutes') IS NOT TRUE
     OR private.reply_mailbox_problem(v_ctx.tenant_id, v_check.address) IS NOT NULL
     OR EXISTS (
       SELECT FROM public.email_send_logs AS l
        WHERE l.tenant_id = v_ctx.tenant_id AND l.idempotency_key = 'reply-mailbox-check/' || p_check_id::text
          AND l.status = 'bounced') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  UPDATE private.reply_mailbox_checks AS k
     SET ended_at = v_now, ended_reason = 'confirmed'
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_check_id;
  INSERT INTO private.reply_destination_revisions (
    tenant_id, destination_id, revision, check_id, proved_by, proved_at)
  SELECT v_ctx.tenant_id, v_check.destination_id, COALESCE(pg_catalog.max(r.revision), 0) + 1, p_check_id,
         v_ctx.actor_id, v_now
    FROM private.reply_destination_revisions AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.destination_id = v_check.destination_id
  RETURNING id INTO v_proof;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_mailbox.confirmed', 'reply_destination', v_check.destination_id::text,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id, 'check_id', p_check_id, 'proof_id', v_proof));
  RETURN pg_catalog.jsonb_build_object('outcome', 'confirmed');
END;
$$;
COMMENT ON FUNCTION tenant_guard.confirm_reply_mailbox_check(uuid, uuid) IS
  'Human command (AL-1806): the person who asked for the code completes the proof of the mailbox, within two minutes after the server compared the right code, unless the mail with it came back. It takes no code.';
REVOKE ALL ON FUNCTION tenant_guard.confirm_reply_mailbox_check(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_reply_mailbox_check(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_reply_mailboxes(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'system_messages.reply.manage');
  RETURN pg_catalog.jsonb_build_object(
    'mailboxes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', d.id, 'label', d.label, 'proved_at', r.proved_at,
               'address', pg_catalog.left(d.address, 1) || '•••'
                 || pg_catalog.substr(d.address, pg_catalog.strpos(d.address, '@')))
               ORDER BY r.proved_at DESC, d.id), '[]'::jsonb)
        FROM private.reply_destinations AS d
        JOIN private.reply_destination_revisions AS r ON r.tenant_id = d.tenant_id AND r.destination_id = d.id
       WHERE d.tenant_id = v_ctx.tenant_id AND d.method = 'external_mailbox' AND r.proved_by = v_ctx.actor_id
         AND private.reply_mailbox_proof_problem(r, d.address) IS NULL),
    'check', (
      SELECT CASE WHEN k.ended_reason IS DISTINCT FROM 'confirmed' THEN pg_catalog.jsonb_build_object(
               'id', k.id, 'label', d.label, 'address', d.address, 'expires_at', k.expires_at,
               'again_at', k.started_at + INTERVAL '1 minute',
               'open', k.ended_at IS NULL AND COALESCE(k.expires_at > pg_catalog.clock_timestamp(), false),
               'ended_reason', k.ended_reason, 'mail_status', l.status, 'mail_problem', l.error_code) END
        FROM private.reply_mailbox_checks AS k
        JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
        LEFT JOIN public.email_send_logs AS l
          ON l.tenant_id = k.tenant_id AND l.idempotency_key = 'reply-mailbox-check/' || k.id::text
       WHERE k.tenant_id = v_ctx.tenant_id AND k.started_by = v_ctx.actor_id
         AND k.started_at > pg_catalog.clock_timestamp() - INTERVAL '1 day'
       ORDER BY k.started_at DESC, k.id
       LIMIT 1));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_reply_mailboxes(uuid) IS
  'Human read (AL-1806): the mailboxes that the caller proved, while the proof counts, and the code that the caller asked for last, with what became of its mail. It returns neither a code nor how many tries are left.';
REVOKE ALL ON FUNCTION tenant_guard.read_reply_mailboxes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reply_mailboxes(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.issue_reply_mailbox_check(
  p_tenant_id uuid,
  p_check_id uuid,
  p_key_id text,
  p_code_digest bytea,
  p_frozen jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_check record;
  v_now timestamptz;
  v_signals jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM private.share_lock_tenant(p_tenant_id);
  SELECT k.started_at, k.issued_at, k.ended_at, k.started_by, k.address_key INTO v_check
    FROM private.reply_mailbox_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_check.ended_at IS NOT NULL OR v_check.started_at < v_now - INTERVAL '15 minutes' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  IF v_check.issued_at IS NULL THEN
    UPDATE private.reply_mailbox_checks AS k
       SET key_id = p_key_id, code_digest = p_code_digest, issued_at = v_now,
           expires_at = v_now + INTERVAL '15 minutes'
     WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id;
    PERFORM private.mail_open_frozen(
      p_tenant_id,
      pg_catalog.jsonb_build_object(
        'purpose', 'reply_mailbox_check', 'submission_key', 'reply-mailbox-check/' || p_check_id::text,
        'source_id', p_check_id, 'recipient_id', p_check_id),
      p_frozen);
    v_signals := private.reply_mailbox_signals(p_tenant_id, v_check.started_by, v_check.address_key);
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'signals', COALESCE(v_signals, '[]'::jsonb), 'mail_id', (
    SELECT l.id FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id AND l.idempotency_key = 'reply-mailbox-check/' || p_check_id::text
       AND l.status = 'pending'));
END;
$$;
COMMENT ON FUNCTION tenant_guard.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb) IS
  'Server command (AL-1806): stores the keyed digest of the code of one requested check together with the finished mail, once. A repeat stores nothing. mail_id: the mail, while nobody has taken it up. signals: what an operator should hear of. The code works for fifteen minutes from here.';
REVOKE ALL ON FUNCTION tenant_guard.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.try_reply_mailbox_code(
  p_tenant_id uuid,
  p_check_id uuid,
  p_user_id uuid,
  p_digests jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_check private.reply_mailbox_checks%ROWTYPE;
  v_now timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT k.* INTO v_check
    FROM private.reply_mailbox_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  ELSIF v_check.started_by IS DISTINCT FROM p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_person');
  ELSIF v_check.ended_reason = 'confirmed' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'matched');
  ELSIF v_check.ended_at IS NOT NULL OR (v_check.expires_at > v_now) IS NOT TRUE
     OR (p_digests ? v_check.key_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  ELSIF private.digests_equal(v_check.code_digest, pg_catalog.decode(p_digests->>v_check.key_id, 'hex')) THEN
    UPDATE private.reply_mailbox_checks AS k
       SET matched_at = v_now WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id;
    RETURN pg_catalog.jsonb_build_object('outcome', 'matched');
  ELSIF v_check.tries < 4 THEN
    UPDATE private.reply_mailbox_checks AS k
       SET tries = k.tries + 1 WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id;
    RETURN pg_catalog.jsonb_build_object('outcome', 'wrong');
  END IF;
  UPDATE private.reply_mailbox_checks AS k
     SET tries = 5, ended_at = v_now, ended_reason = 'tries_used'
   WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, p_user_id, 'reply_mailbox.tries_used', 'reply_destination', v_check.destination_id::text,
    pg_catalog.jsonb_build_object('assignment_id', v_check.assignment_id, 'check_id', p_check_id));
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ended', 'signals', private.reply_mailbox_signals(p_tenant_id, p_user_id, v_check.address_key));
END;
$$;
COMMENT ON FUNCTION tenant_guard.try_reply_mailbox_code(uuid, uuid, uuid, jsonb) IS
  'Server command (AL-1806): compares one typed code, as its digests by key id, for the person who asked for it. The fifth wrong one ends the check. It proves nothing by itself: confirm_reply_mailbox_check does.';
REVOKE ALL ON FUNCTION tenant_guard.try_reply_mailbox_code(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.try_reply_mailbox_code(uuid, uuid, uuid, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Which organization a check belongs to. The server commands read it here. What their caller expects
-- only filters: a check of another organization answers like one that is not there
-- (docs/security/tenant-guard.md, "Worker entry points").
CREATE VIEW tenant_guard.reply_mailbox_check_anchors AS
  SELECT k.tenant_id, k.id FROM private.reply_mailbox_checks AS k;
ALTER VIEW tenant_guard.reply_mailbox_check_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.reply_mailbox_check_anchors FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.reply_mailbox_check_anchors TO service_role;

CREATE FUNCTION public.request_reply_mailbox_check(p_tenant_id uuid, p_request_id uuid, p_address text, p_label text)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$ SELECT tenant_guard.request_reply_mailbox_check(p_tenant_id, p_request_id, p_address, p_label); $$;
REVOKE ALL ON FUNCTION public.request_reply_mailbox_check(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_reply_mailbox_check(uuid, uuid, text, text) TO authenticated;

CREATE FUNCTION public.confirm_reply_mailbox_check(p_tenant_id uuid, p_check_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$ SELECT tenant_guard.confirm_reply_mailbox_check(p_tenant_id, p_check_id); $$;
REVOKE ALL ON FUNCTION public.confirm_reply_mailbox_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_reply_mailbox_check(uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_reply_mailboxes(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$ SELECT tenant_guard.read_reply_mailboxes(p_tenant_id); $$;
REVOKE ALL ON FUNCTION public.read_reply_mailboxes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_reply_mailboxes(uuid) TO authenticated;

CREATE FUNCTION public.issue_reply_mailbox_check(
  p_expected_tenant_id uuid,
  p_check_id uuid,
  p_key_id text,
  p_code_digest bytea,
  p_frozen jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM tenant_guard.reply_mailbox_check_anchors AS a
   WHERE a.tenant_id = p_expected_tenant_id AND a.id = p_check_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  RETURN tenant_guard.issue_reply_mailbox_check(v_tenant, p_check_id, p_key_id, p_code_digest, p_frozen);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb) TO service_role;

CREATE FUNCTION public.try_reply_mailbox_code(
  p_expected_tenant_id uuid,
  p_check_id uuid,
  p_user_id uuid,
  p_digests jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM tenant_guard.reply_mailbox_check_anchors AS a
   WHERE a.tenant_id = p_expected_tenant_id AND a.id = p_check_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  RETURN tenant_guard.try_reply_mailbox_code(v_tenant, p_check_id, p_user_id, p_digests);
END;
$$;
REVOKE ALL ON FUNCTION public.try_reply_mailbox_code(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.try_reply_mailbox_code(uuid, uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
