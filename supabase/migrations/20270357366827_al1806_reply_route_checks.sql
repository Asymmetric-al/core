-- AL-1806. Reply destinations, part two (docs/prds/sitestacker-parity/phase-17, REQ26-D25-R12, R13): a
-- check that mail to a public Support address, and an answer to that address, really reach Asym. One
-- fixed test message goes to a mailbox that the same person proved before (20270357366825), with the
-- public address as its Reply-To. The person answers it and writes one new message. Then a reply
-- manager accepts. Nothing leaves while REPLY_CHECK_SENDING_ENABLED is off.
--
-- Adds:
-- 1. private.reply_route_checks: one row per check, with the exact setup, generation, inbox, addresses
--    and receiving connection that it belongs to, which two messages counted, and who accepted. At most
--    one check is open per public address. A message that counted, and a check that ended, never change.
-- 2. request_reply_route_check, accept_reply_route_check and read_reply_route_check, for a tenant
--    administrator with system_messages.reply.manage. The first two ask for a password confirmed in
--    the last minutes. issue_reply_route_check, service_role only, stores the finished test message.
-- 3. private.mail_reply_check_match(uuid, uuid): whether an incoming message belongs to a check, and
--    whether it counted. Its caller decides about the message in the same transaction. A row means that
--    the message is part of a check and never a conversation. There are only three ways to a row: it is a
--    mail of our own, it answers the test message in its thread, or its subject is the reference of the
--    check and nothing else. In the last two it also has to come from the mailbox of the check, within
--    seven days. Every other message is an ordinary one, also when it quotes the reference.
-- 4. private.mail_reply_destination_state(uuid, text, text, uuid, integer) and
--    private.mail_reply_proof_current(uuid, uuid): what is proved, for the setup of a Support address.
-- 5. private.reply_route_wait(uuid, uuid, text, uuid): how often a test message may be asked for. The
--    answer names no limit.
--
-- What counts is decided from the evidence of the receiving connection, never from the headers alone.
-- That evidence and the setup of the address belong to 20270357366822 and later and to 20270357366829.
-- Each function of theirs is looked up when it is needed. Without it nothing is ready and nothing counts.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on public.tenants and on two tables of 20270357366825, for the
-- keys. No row of a large table is read. Each wait is at most five seconds.
--
-- The running release calls none of this.
--
-- Recovery. This file runs in one transaction. A second run fails at the first new table (42P07) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.reply_route_checks') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366827.
--
-- Grants: docs/security/function-execute-grants/al-1806-reply-destinations.md.
-- Down: rollback_20270357366827_al1806_reply_route_checks.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.reply_route_checks (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  destination_id uuid NOT NULL,
  setup_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  inbox_id text NOT NULL,
  receiving_address text NOT NULL CHECK (private.reply_address_is_canonical(receiving_address)),
  connection_id uuid NOT NULL,
  connection_revision integer NOT NULL,
  environment text NOT NULL,
  mailbox_id uuid NOT NULL,
  mailbox_proof_id uuid NOT NULL,
  reference text NOT NULL CHECK (reference ~ '^TEST-[0-9A-F]{8}$'),
  started_by uuid NOT NULL,
  assignment_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at = started_at + INTERVAL '24 hours'),
  issued_at timestamptz,
  new_message_id uuid,
  new_message_at timestamptz,
  new_message_problem text,
  reply_id uuid,
  reply_at timestamptz,
  reply_problem text,
  other_sender_at timestamptz,
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IN ('accepted', 'replaced')),
  accept_request_id uuid,
  accepted_by uuid,
  accept_assignment_id uuid,
  monitored_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, destination_id)
    REFERENCES private.reply_destinations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, mailbox_id)
    REFERENCES private.reply_destinations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, mailbox_proof_id)
    REFERENCES private.reply_destination_revisions (tenant_id, id) ON DELETE RESTRICT,
  CHECK (pg_catalog.num_nonnulls(new_message_id, new_message_at) IN (0, 2)),
  CHECK (pg_catalog.num_nonnulls(reply_id, reply_at) IN (0, 2)),
  CHECK (new_message_problem IN (
    'automatic', 'late', 'no_evidence', 'older_generation', 'older_message', 'wrong_address')),
  CHECK (reply_problem IN (
    'automatic', 'late', 'no_evidence', 'older_generation', 'older_message', 'wrong_address')),
  CHECK (new_message_id IS NULL OR new_message_problem IS NULL),
  CHECK (reply_id IS NULL OR reply_problem IS NULL),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL)),
  CHECK (pg_catalog.num_nonnulls(accept_request_id, accepted_by, accept_assignment_id, monitored_by)
         = CASE WHEN ended_reason = 'accepted' THEN 4 ELSE 0 END),
  CHECK (ended_reason IS DISTINCT FROM 'accepted' OR pg_catalog.num_nulls(new_message_id, reply_id) = 0)
);
CREATE UNIQUE INDEX reply_route_checks_open ON private.reply_route_checks (tenant_id, destination_id)
  WHERE ended_at IS NULL;
CREATE INDEX reply_route_checks_started ON private.reply_route_checks (started_at);
CREATE INDEX reply_route_checks_recent ON private.reply_route_checks (tenant_id, started_at);
ALTER TABLE private.reply_route_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reply_route_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.reply_route_checks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.reply_route_checks TO tenant_guard;
GRANT UPDATE (issued_at, new_message_id, new_message_at, new_message_problem, reply_id, reply_at, reply_problem,
              other_sender_at, ended_at, ended_reason, accept_request_id, accepted_by, accept_assignment_id,
              monitored_by)
  ON private.reply_route_checks TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.reply_route_checks FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER reply_route_checks_no_mutate
  BEFORE DELETE ON private.reply_route_checks
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reply_route_checks ENABLE ALWAYS TRIGGER reply_route_checks_no_mutate;
CREATE TRIGGER reply_route_checks_no_truncate
  BEFORE TRUNCATE ON private.reply_route_checks
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reply_route_checks ENABLE ALWAYS TRIGGER reply_route_checks_no_truncate;
CREATE TRIGGER reply_route_checks_keep_facts
  BEFORE UPDATE ON private.reply_route_checks
  FOR EACH ROW WHEN (
    OLD.ended_at IS NOT NULL
    OR OLD.new_message_id IS NOT NULL
       AND (OLD.new_message_id, OLD.new_message_at) IS DISTINCT FROM (NEW.new_message_id, NEW.new_message_at)
    OR OLD.reply_id IS NOT NULL AND (OLD.reply_id, OLD.reply_at) IS DISTINCT FROM (NEW.reply_id, NEW.reply_at))
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reply_route_checks ENABLE ALWAYS TRIGGER reply_route_checks_keep_facts;
COMMENT ON TABLE private.reply_route_checks IS
  'AL-1806: one check that mail to a public Support address, and an answer to it, reach Asym. id: the request id that the caller chose, so it is unique within the organization only. setup_id, inbox_id, connection_id, new_message_id and reply_id have no key: their tables belong to others or hold no key with the organization. reference: what the subject of the new message has to be. It is no secret and gives no access. A problem names why the last message of that kind did not count.';

-- Answers of the two other owners. No row while an owner is not installed.
CREATE FUNCTION private.reply_route_setup(p_tenant_id uuid, p_setup_id uuid)
RETURNS TABLE (generation integer, public_address text, receiving_address text, connection_id uuid,
               inbox_id text, state text)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.support_address_generation(uuid, uuid)') IS NOT NULL THEN
    RETURN QUERY
      SELECT s.generation, s.public_address, s.receiving_address, s.connection_id, s.inbox_id, s.state
        FROM private.support_address_generation(p_tenant_id, p_setup_id) AS s;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.reply_route_setup(uuid, uuid) IS
  'AL-1806: the setup of a Support address, as its owner tells it. It stays as it is until COMMIT.';
REVOKE ALL ON FUNCTION private.reply_route_setup(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_setup(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.reply_route_is_set_up(p_check private.reply_route_checks)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.support_address_target(uuid, text)') IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT FROM private.support_address_target(p_check.tenant_id, p_check.receiving_address) AS t
     WHERE (t.setup_id, t.generation, t.inbox_id) = (p_check.setup_id, p_check.generation, p_check.inbox_id)
       AND t.state <> 'retired');
END;
$$;
COMMENT ON FUNCTION private.reply_route_is_set_up(private.reply_route_checks) IS
  'AL-1806: whether the receiving address of a check still belongs to the same setup, generation and inbox.';
REVOKE ALL ON FUNCTION private.reply_route_is_set_up(private.reply_route_checks)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_is_set_up(private.reply_route_checks) TO tenant_guard;

CREATE FUNCTION private.reply_route_receiving(p_tenant_id uuid)
RETURNS TABLE (connection_id uuid, revision integer, environment text, state text, receiving_domain text,
               domain_state text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_receiving_connections(uuid)') IS NOT NULL THEN
    RETURN QUERY
      SELECT c.connection_id, c.revision, c.environment, c.state, c.receiving_domain, c.domain_state
        FROM private.mail_receiving_connections(p_tenant_id) AS c;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.reply_route_receiving(uuid) IS
  'AL-1806: the receiving connection of an organization, one row per domain, as its owner tells it.';
REVOKE ALL ON FUNCTION private.reply_route_receiving(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_receiving(uuid) TO tenant_guard;

CREATE FUNCTION private.hold_reply_route_receiving(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.lock_mail_receiving(uuid)') IS NOT NULL THEN
    PERFORM private.lock_mail_receiving(p_tenant_id);
  END IF;
END;
$$;
COMMENT ON FUNCTION private.hold_reply_route_receiving(uuid) IS
  'AL-1806: keeps the receiving connection as it is until COMMIT. Taken after the setup and before a row of a check.';
REVOKE ALL ON FUNCTION private.hold_reply_route_receiving(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_reply_route_receiving(uuid) TO tenant_guard;

-- A domain that nobody asked about for a day reads unknown. That says nothing bad about it, so it keeps
-- a proof, but it is not enough to start or accept a check.
CREATE FUNCTION private.reply_route_problem(p_check private.reply_route_checks, p_keeps boolean)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT CASE
    WHEN pg_catalog.count(*) = 0 THEN 'receiving_not_ready'
    WHEN pg_catalog.bool_or(
           (c.connection_id, c.revision) = (p_check.connection_id, p_check.connection_revision)) IS NOT TRUE
      THEN 'connection_changed'
    WHEN pg_catalog.bool_or(
           c.receiving_domain = pg_catalog.split_part(p_check.receiving_address, '@', 2) AND c.state = 'ready'
           AND (c.domain_state = 'ready' OR p_keeps AND c.domain_state = 'unknown')) IS NOT TRUE
      THEN 'receiving_not_ready' END
    FROM private.reply_route_receiving(p_check.tenant_id) AS c;
$$;
COMMENT ON FUNCTION private.reply_route_problem(private.reply_route_checks, boolean) IS
  'AL-1806: why the receiving connection of a check no longer carries what it proved, or NULL. p_keeps: asked for a proof that was accepted before, not for a new one.';
REVOKE ALL ON FUNCTION private.reply_route_problem(private.reply_route_checks, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_problem(private.reply_route_checks, boolean) TO tenant_guard;

CREATE FUNCTION private.reply_route_unmet(p_check private.reply_route_checks)
RETURNS text[] LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
    CASE WHEN NOT private.reply_route_is_set_up(p_check) THEN 'setup_changed' END,
    private.reply_route_problem(p_check, false),
    CASE WHEN p_check.expires_at <= pg_catalog.clock_timestamp() THEN 'expired' END,
    CASE WHEN p_check.new_message_id IS NULL THEN 'new_message_missing' END,
    CASE WHEN p_check.reply_id IS NULL THEN 'reply_missing' END], NULL);
$$;
COMMENT ON FUNCTION private.reply_route_unmet(private.reply_route_checks) IS
  'AL-1806: everything that still keeps a check from being accepted, or an empty list.';
REVOKE ALL ON FUNCTION private.reply_route_unmet(private.reply_route_checks)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_unmet(private.reply_route_checks) TO tenant_guard;

-- One mailbox and the whole service are counted over all organizations, so this reads as the owner. The
-- lock is held until the new check is stored, so two requests cannot both take the last place.
CREATE FUNCTION private.reply_route_wait(p_tenant_id uuid, p_user_id uuid, p_address text, p_mailbox_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_key text;
  v_now timestamptz;
  v_until timestamptz;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'reply_check_refused' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('reply-route-checks', 0));
  v_now := pg_catalog.clock_timestamp();
  SELECT pg_catalog.max(k.started_at) + INTERVAL '1 minute' INTO v_until
    FROM private.reply_route_checks AS k
    JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
   WHERE k.tenant_id = p_tenant_id AND k.started_at > v_now - INTERVAL '1 minute' AND d.address = p_address;
  IF v_until IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('until', v_until);
  END IF;
  SELECT private.reply_address_key(d.address) INTO v_key
    FROM private.reply_destinations AS d WHERE d.tenant_id = p_tenant_id AND d.id = p_mailbox_id;
  RETURN (
    SELECT CASE WHEN
             pg_catalog.count(*) FILTER (
               WHERE k.started_by = p_user_id AND k.started_at > v_now - INTERVAL '15 minutes') >= 5
             OR pg_catalog.count(*) FILTER (
               WHERE k.tenant_id = p_tenant_id AND k.started_at > v_now - INTERVAL '1 hour') >= 20
             OR pg_catalog.count(*) FILTER (
               WHERE m.key = v_key AND k.started_at > v_now - INTERVAL '15 minutes') >= 4
             OR pg_catalog.count(*) FILTER (WHERE m.key = v_key) >= 12
             OR pg_catalog.count(*) FILTER (WHERE k.started_at > v_now - INTERVAL '15 minutes') >= 100
           THEN pg_catalog.jsonb_build_object('until', NULL) END
      FROM private.reply_route_checks AS k
     CROSS JOIN LATERAL (
       SELECT private.reply_address_key(d.address) AS key FROM private.reply_destinations AS d
        WHERE d.tenant_id = k.tenant_id AND d.id = k.mailbox_id) AS m
     WHERE k.started_at > v_now - INTERVAL '24 hours');
END;
$$;
REVOKE ALL ON FUNCTION private.reply_route_wait(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_route_wait(uuid, uuid, text, uuid) TO tenant_guard;

CREATE FUNCTION private.reply_mailbox_proof(p_tenant_id uuid, p_mailbox_id uuid, p_user_id uuid)
RETURNS TABLE (proof_id uuid, address text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT r.id, d.address
    FROM private.reply_destinations AS d
    JOIN private.reply_destination_revisions AS r ON r.tenant_id = d.tenant_id AND r.destination_id = d.id
   WHERE d.tenant_id = p_tenant_id AND d.id = p_mailbox_id AND d.method = 'external_mailbox'
     AND r.proved_by = p_user_id AND private.reply_mailbox_proof_problem(r, d.address) IS NULL;
$$;
COMMENT ON FUNCTION private.reply_mailbox_proof(uuid, uuid, uuid) IS
  'AL-1806: the mailbox outside Asym, if this person proved it and that proof still counts.';
REVOKE ALL ON FUNCTION private.reply_mailbox_proof(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_mailbox_proof(uuid, uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.mail_source_reply_route_check(p_tenant_id uuid, p_source_id uuid, p_recipient_id uuid)
RETURNS TABLE (withhold text, recipient_ref text, profile_ref text, email text, group_id uuid)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_organization text := private.share_lock_tenant(p_tenant_id);
BEGIN
  RETURN QUERY
    SELECT CASE
             WHEN v_organization IS DISTINCT FROM 'active' THEN 'organization_inactive'
             WHEN k.ended_at IS NOT NULL OR k.expires_at <= pg_catalog.clock_timestamp() THEN 'check_ended'
             WHEN NOT private.reply_manager_is_live(k.tenant_id, k.started_by) THEN 'starter_inactive'
             WHEN NOT EXISTS (SELECT FROM private.reply_mailbox_proof(k.tenant_id, k.mailbox_id, k.started_by))
               THEN 'mailbox_not_proved'
             WHEN NOT private.reply_route_is_set_up(k) THEN 'setup_changed'
             ELSE private.reply_route_problem(k, false) END,
           'reply_route_check_' || k.id::text, 'reply_route_check'::text, m.address, NULL::uuid
      FROM private.reply_route_checks AS k
      JOIN private.reply_destinations AS m ON m.tenant_id = k.tenant_id AND m.id = k.mailbox_id
     WHERE k.tenant_id = p_tenant_id AND k.id = p_source_id AND p_recipient_id = p_source_id;
END;
$$;
REVOKE ALL ON FUNCTION private.mail_source_reply_route_check(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_source_reply_route_check(uuid, uuid, uuid) TO tenant_guard;

-- What a check mail is worth as long as nobody knows its Message-ID: a message that could be an answer to
-- it, or a copy of it, has to wait.
CREATE FUNCTION private.reply_check_mail_is_unnamed(p_tenant_id uuid, p_purpose text, p_source_id uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id AND l.purpose IS NOT NULL AND l.purpose = p_purpose
       AND l.source_kind = p_purpose AND l.source_id = COALESCE(p_source_id, l.source_id)
       AND l.requested_at > pg_catalog.clock_timestamp() - INTERVAL '24 hours'
       AND l.status IN ('submitting', 'sent', 'unknown')
       AND NOT EXISTS (
         SELECT FROM private.reply_check_message_ids AS n
          WHERE n.tenant_id = l.tenant_id AND n.purpose = l.purpose AND n.source_id = l.source_id));
$$;
COMMENT ON FUNCTION private.reply_check_mail_is_unnamed(uuid, text, uuid) IS
  'AL-1806: whether a check mail left in the last day and the mail service has not told its Message-ID yet. p_source_id NULL: any mail of the purpose.';
REVOKE ALL ON FUNCTION private.reply_check_mail_is_unnamed(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reply_check_mail_is_unnamed(uuid, text, uuid) TO tenant_guard;

CREATE FUNCTION private.mail_reply_check_match(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS TABLE (check_id uuid, setup_id uuid, generation integer, "check" text, outcome text)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_mail record;
  v_sender text;
  v_subject text;
  v_part text;
  v_is_only_check boolean := true;
  v_check private.reply_route_checks%ROWTYPE;
  v_mailbox text;
  v_public text;
  v_connection uuid;
  v_revision integer;
  v_address text;
  v_received timestamptz;
  v_reason text;
  v_outcome text;
BEGIN
  IF EXISTS (
    SELECT FROM private.reply_check_copies AS c
     WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, NULL::integer, 'own_message'::text, 'withheld'::text;
    RETURN;
  END IF;
  SELECT i.from_email, i.subject, i.to_recipients || i.cc_recipients AS named, i.reply_kind,
         private.mail_reply_ids(ARRAY[i.in_reply_to_header] || i.references_headers) AS answers
    INTO v_mail
    FROM public.email_inbound_messages AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = p_inbound_email_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_sender := private.mail_sender(v_mail.from_email);

  -- A copy of a mail of our own is closed as soon as its Message-ID is known. Until then it waits. Each
  -- of these mails says that a machine wrote it, so a copy never reads as written by a person.
  IF v_mail.reply_kind IS DISTINCT FROM 'human'
     AND v_sender = (SELECT pg_catalog.lower(s.default_from_email) FROM public.tenant_email_settings AS s
                      WHERE s.tenant_id = p_tenant_id)
     AND (private.reply_check_mail_is_unnamed(p_tenant_id, 'reply_mailbox_check', NULL)
          OR private.reply_check_mail_is_unnamed(p_tenant_id, 'reply_route_check', NULL)
          OR private.reply_check_mail_is_unnamed(p_tenant_id, 'newsletter_reply_check', NULL)) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, NULL::integer, 'own_message'::text, 'waiting'::text;
    RETURN;
  END IF;

  SELECT k.* INTO v_check
    FROM private.reply_route_checks AS k
    JOIN private.reply_check_message_ids AS n
      ON n.tenant_id = k.tenant_id AND n.purpose = 'reply_route_check' AND n.source_id = k.id
   WHERE k.tenant_id = p_tenant_id AND k.started_at > pg_catalog.clock_timestamp() - INTERVAL '7 days'
     AND n.message_id_header = ANY (v_mail.answers)
   ORDER BY k.started_at DESC LIMIT 1;
  IF FOUND THEN
    v_part := 'ordinary_reply';
  ELSE
    -- Some mail systems put a mark like [EXTERNAL] before the subject of outside mail.
    v_subject := pg_catalog.regexp_replace(
      pg_catalog.upper(v_mail.subject), '^([[:space:]]*[[({<*]+[^])}>*]{1,40}[])}>*]+)+', '');
    SELECT k.* INTO v_check
      FROM private.reply_route_checks AS k
     WHERE k.tenant_id = p_tenant_id AND k.started_at > pg_catalog.clock_timestamp() - INTERVAL '7 days'
       AND pg_catalog.strpos(v_subject, k.reference) > 0
     ORDER BY k.started_at DESC LIMIT 1;
    IF FOUND THEN
      v_part := 'new_message';
      v_is_only_check := pg_catalog.replace(v_subject, v_check.reference, '') !~ '[[:alnum:]]';
    ELSIF pg_catalog.cardinality(v_mail.answers) > 0 THEN
      RETURN QUERY
        SELECT k.id, k.setup_id, k.generation, 'ordinary_reply'::text, 'waiting'::text
          FROM private.reply_route_checks AS k
          JOIN private.reply_destinations AS m ON m.tenant_id = k.tenant_id AND m.id = k.mailbox_id
         WHERE k.tenant_id = p_tenant_id AND k.ended_at IS NULL
           AND k.expires_at > pg_catalog.clock_timestamp() AND pg_catalog.lower(m.address) = v_sender
           AND private.reply_check_mail_is_unnamed(k.tenant_id, 'reply_route_check', k.id)
         ORDER BY k.started_at DESC LIMIT 1;
      RETURN;
    ELSE
      RETURN;
    END IF;
  END IF;

  -- The check can have changed while this waited for its row.
  SELECT k.* INTO v_check FROM private.reply_route_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.id = v_check.id FOR UPDATE;
  SELECT m.address, d.address INTO v_mailbox, v_public
    FROM private.reply_destinations AS m, private.reply_destinations AS d
   WHERE m.tenant_id = p_tenant_id AND m.id = v_check.mailbox_id
     AND d.tenant_id = p_tenant_id AND d.id = v_check.destination_id;
  IF pg_catalog.to_regprocedure('private.mail_receiving_evidence(uuid, uuid)') IS NOT NULL THEN
    SELECT e.connection_id, e.connection_revision, e.receiving_address, e.received_at, e.reason
      INTO v_connection, v_revision, v_address, v_received, v_reason
      FROM private.mail_receiving_evidence(p_tenant_id, p_inbound_email_id) AS e;
  END IF;

  IF v_sender IS DISTINCT FROM pg_catalog.lower(v_mailbox) THEN
    UPDATE private.reply_route_checks AS k
       SET other_sender_at = COALESCE(v_received, pg_catalog.clock_timestamp())
     WHERE k.tenant_id = p_tenant_id AND k.id = v_check.id AND k.ended_at IS NULL;
    RETURN;
  END IF;

  v_outcome := CASE
    WHEN p_inbound_email_id IN (v_check.new_message_id, v_check.reply_id) THEN 'counted'
    WHEN v_mail.reply_kind IS DISTINCT FROM 'human' THEN 'automatic'
    WHEN v_reason = 'not_received_here' THEN 'wrong_address'
    WHEN v_reason = 'connection_changed' THEN 'older_generation'
    WHEN v_reason = 'not_read' AND v_check.ended_at IS NULL
         AND v_check.expires_at > pg_catalog.clock_timestamp() THEN 'waiting'
    WHEN v_reason IS NOT NULL OR v_address IS NULL THEN 'no_evidence'
    WHEN v_address <> v_check.receiving_address OR NOT EXISTS (
      SELECT FROM pg_catalog.unnest(v_mail.named) AS t (recipient)
       WHERE pg_catalog.lower(private.mail_bare_address(t.recipient)) = pg_catalog.lower(v_public)) THEN 'wrong_address'
    WHEN (v_connection, v_revision) IS DISTINCT FROM (v_check.connection_id, v_check.connection_revision)
         OR NOT private.reply_route_is_set_up(v_check) THEN 'older_generation'
    WHEN v_check.ended_at IS NOT NULL OR v_received >= v_check.expires_at THEN 'late'
    WHEN CASE v_part WHEN 'new_message' THEN v_check.new_message_id ELSE v_check.reply_id END IS NOT NULL
      THEN 'already_counted'
    ELSE 'counted' END;

  IF v_outcome = 'counted' AND v_check.ended_at IS NULL AND v_part = 'new_message' THEN
    UPDATE private.reply_route_checks AS k
       SET new_message_id = p_inbound_email_id, new_message_at = v_received, new_message_problem = NULL
     WHERE k.tenant_id = p_tenant_id AND k.id = v_check.id AND k.new_message_id IS NULL;
  ELSIF v_outcome = 'counted' AND v_check.ended_at IS NULL THEN
    UPDATE private.reply_route_checks AS k
       SET reply_id = p_inbound_email_id, reply_at = v_received, reply_problem = NULL
     WHERE k.tenant_id = p_tenant_id AND k.id = v_check.id AND k.reply_id IS NULL;
  ELSIF v_outcome NOT IN ('counted', 'waiting') THEN
    -- The person looks at the check that is open now, also when this message belongs to an older one.
    UPDATE private.reply_route_checks AS k
       SET new_message_problem = CASE WHEN v_part = 'new_message' AND k.new_message_id IS NULL
             THEN CASE WHEN k.id = v_check.id THEN v_outcome ELSE 'older_message' END ELSE k.new_message_problem END,
           reply_problem = CASE WHEN v_part = 'ordinary_reply' AND k.reply_id IS NULL
             THEN CASE WHEN k.id = v_check.id THEN v_outcome ELSE 'older_message' END ELSE k.reply_problem END
     WHERE k.tenant_id = p_tenant_id AND k.destination_id = v_check.destination_id AND k.ended_at IS NULL;
  END IF;

  IF v_is_only_check THEN
    RETURN QUERY SELECT v_check.id, v_check.setup_id, v_check.generation, v_part, v_outcome;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.mail_reply_check_match(uuid, uuid) IS
  'AL-1806: whether an incoming message belongs to a check of a reply destination, and what came of it. Asked in the transaction that decides about the message. It writes down what counted. A row: part of a check, never a conversation. No row: an ordinary message. waiting: ask again later.';
REVOKE ALL ON FUNCTION private.mail_reply_check_match(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_reply_check_match(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.mail_reply_destination_state(
  p_tenant_id uuid, p_method text, p_address text, p_setup_id uuid, p_generation integer)
RETURNS TABLE (proof_id uuid, revision integer, state text, reason text, new_message_at timestamptz,
               reply_at timestamptz, proved_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_destination uuid;
  v_proof private.reply_destination_revisions%ROWTYPE;
  v_problem text;
  v_mailbox private.reply_mailbox_checks%ROWTYPE;
  v_route private.reply_route_checks%ROWTYPE;
  v_accepted private.reply_route_checks%ROWTYPE;
  v_mail record;
BEGIN
  IF p_method IS NULL OR p_method NOT IN ('external_mailbox', 'managed_route') THEN
    RAISE EXCEPTION 'reply_check_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT d.id INTO v_destination FROM private.reply_destinations AS d
   WHERE d.tenant_id = p_tenant_id AND d.method = p_method AND d.address = p_address;

  IF p_method = 'external_mailbox' THEN
    SELECT r.* INTO v_proof FROM private.reply_destination_revisions AS r
     WHERE r.tenant_id = p_tenant_id AND r.destination_id = v_destination
     ORDER BY r.revision DESC LIMIT 1;
    IF FOUND THEN
      v_problem := private.reply_mailbox_proof_problem(v_proof, p_address);
      IF v_problem IS NULL THEN
        RETURN QUERY SELECT v_proof.id, v_proof.revision, 'proved'::text, NULL::text, NULL::timestamptz,
                            NULL::timestamptz, v_proof.proved_at, NULL::timestamptz;
        RETURN;
      END IF;
    END IF;
    SELECT k.* INTO v_mailbox FROM private.reply_mailbox_checks AS k
     WHERE k.tenant_id = p_tenant_id AND k.destination_id = v_destination AND k.ended_at IS NULL;
    IF FOUND THEN
      SELECT m.* INTO v_mail
        FROM private.reply_check_mail(p_tenant_id, 'reply-mailbox-check/' || v_mailbox.id::text) AS m;
      RETURN QUERY SELECT NULL::uuid, NULL::integer,
        CASE WHEN COALESCE(v_mailbox.expires_at, v_mailbox.started_at + INTERVAL '15 minutes')
                  <= pg_catalog.clock_timestamp() THEN 'expired' ELSE v_mail.state END,
        CASE WHEN COALESCE(v_mailbox.expires_at, v_mailbox.started_at + INTERVAL '15 minutes')
                  <= pg_catalog.clock_timestamp() THEN 'check_expired' ELSE v_mail.reason END,
        NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, v_mailbox.expires_at;
      RETURN;
    END IF;
    RETURN QUERY SELECT v_proof.id, v_proof.revision, CASE WHEN v_problem IS NULL THEN 'missing' ELSE 'expired' END,
                        v_problem, NULL::timestamptz, NULL::timestamptz, v_proof.proved_at, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT k.* INTO v_accepted FROM private.reply_route_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.destination_id = v_destination AND k.setup_id = p_setup_id
     AND k.ended_reason = 'accepted'
   ORDER BY k.ended_at DESC LIMIT 1;
  IF FOUND THEN
    SELECT r.* INTO v_proof FROM private.reply_destination_revisions AS r
     WHERE r.tenant_id = p_tenant_id AND r.destination_id = v_destination AND r.check_id = v_accepted.id;
    v_problem := CASE
      WHEN v_accepted.generation IS DISTINCT FROM p_generation OR NOT private.reply_route_is_set_up(v_accepted) THEN 'setup_changed'
      WHEN private.reply_route_problem(v_accepted, true) IS NOT NULL THEN private.reply_route_problem(v_accepted, true)
      WHEN NOT private.reply_manager_is_live(p_tenant_id, v_proof.proved_by) THEN 'person_inactive'
      WHEN v_proof.proved_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days' THEN 'not_used_in_time' END;
    IF v_problem IS NULL THEN
      RETURN QUERY SELECT v_proof.id, v_proof.revision, 'proved'::text, NULL::text, v_accepted.new_message_at,
                          v_accepted.reply_at, v_proof.proved_at, v_proof.proved_at + INTERVAL '7 days';
      RETURN;
    END IF;
  END IF;
  SELECT k.* INTO v_route FROM private.reply_route_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.destination_id = v_destination AND k.setup_id = p_setup_id
     AND k.ended_at IS NULL;
  IF FOUND THEN
    SELECT m.* INTO v_mail
      FROM private.reply_check_mail(p_tenant_id, 'reply-route-check/' || v_route.id::text) AS m;
    v_problem := CASE
      WHEN v_route.generation IS DISTINCT FROM p_generation OR NOT private.reply_route_is_set_up(v_route) THEN 'setup_changed'
      WHEN private.reply_route_problem(v_route, true) IS NOT NULL THEN private.reply_route_problem(v_route, true)
      WHEN v_route.expires_at <= pg_catalog.clock_timestamp()
           OR v_route.issued_at IS NULL AND v_route.started_at <= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
        THEN 'check_expired' END;
    RETURN QUERY SELECT NULL::uuid, NULL::integer,
      CASE WHEN v_problem IS NOT NULL THEN 'expired'
           WHEN v_route.reply_id IS NOT NULL THEN 'checking' ELSE v_mail.state END,
      COALESCE(v_problem, CASE WHEN v_route.reply_id IS NULL THEN v_mail.reason END, v_route.new_message_problem,
               v_route.reply_problem,
               CASE WHEN pg_catalog.num_nulls(v_route.new_message_id, v_route.reply_id) = 0 THEN 'not_accepted' END),
      v_route.new_message_at, v_route.reply_at, NULL::timestamptz, v_route.expires_at;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_proof.id, v_proof.revision, CASE WHEN v_problem IS NULL THEN 'missing' ELSE 'expired' END,
                      v_problem, v_accepted.new_message_at, v_accepted.reply_at, v_proof.proved_at,
                      v_proof.proved_at + INTERVAL '7 days';
END;
$$;
COMMENT ON FUNCTION private.mail_reply_destination_state(uuid, text, text, uuid, integer) IS
  'AL-1806: what is proved about one exact address now, always one row. state: missing, checking, proved, expired, refused or unknown. unknown: nobody knows whether the mail of the check left. p_method names the kind of proof, so that one never stands in for the other. A proof of a route is good for seven days until its address is switched on; mail_reply_proof_current answers after that.';
REVOKE ALL ON FUNCTION private.mail_reply_destination_state(uuid, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_reply_destination_state(uuid, text, text, uuid, integer) TO tenant_guard;

CREATE FUNCTION private.mail_reply_proof_current(p_tenant_id uuid, p_proof_id uuid)
RETURNS TABLE (address text, revision integer, is_current boolean, reason text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT d.address, r.revision, q.reason IS NULL, q.reason
    FROM private.reply_destination_revisions AS r
    JOIN private.reply_destinations AS d ON d.tenant_id = r.tenant_id AND d.id = r.destination_id
    LEFT JOIN private.reply_route_checks AS k
      ON d.method = 'managed_route' AND k.tenant_id = r.tenant_id AND k.id = r.check_id
   CROSS JOIN LATERAL (
     SELECT CASE d.method WHEN 'managed_route' THEN private.reply_route_problem(k, true)
                          ELSE private.reply_mailbox_proof_problem(r, d.address) END AS reason) AS q
   WHERE r.tenant_id = p_tenant_id AND r.id = p_proof_id;
$$;
COMMENT ON FUNCTION private.mail_reply_proof_current(uuid, uuid) IS
  'AL-1806: whether an accepted proof still holds, for an address that is in use. For a route only the receiving connection counts, not who accepted it.';
REVOKE ALL ON FUNCTION private.mail_reply_proof_current(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_reply_proof_current(uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.request_reply_route_check(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_generation integer,
  p_test_mailbox_id uuid
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.reply_route_checks%ROWTYPE;
  v_setup record;
  v_receiving record;
  v_mailbox record;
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
    pg_catalog.hashtextextended('reply-route-check:' || p_request_id::text, 0));
  SELECT k.* INTO v_prior FROM private.reply_route_checks AS k
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_request_id;
  IF FOUND THEN
    IF (v_prior.started_by, v_prior.setup_id, v_prior.generation, v_prior.mailbox_id)
       IS DISTINCT FROM (v_ctx.actor_id, p_setup_id, p_generation, p_test_mailbox_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'key_reused');
    END IF;
    RETURN (
      SELECT pg_catalog.jsonb_build_object('outcome', 'started', 'mailbox', m.address, 'public_address', d.address)
        FROM private.reply_destinations AS m, private.reply_destinations AS d
       WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_prior.mailbox_id
         AND d.tenant_id = v_ctx.tenant_id AND d.id = v_prior.destination_id);
  END IF;

  SELECT s.* INTO v_setup FROM private.reply_route_setup(v_ctx.tenant_id, p_setup_id) AS s;
  PERFORM private.hold_reply_route_receiving(v_ctx.tenant_id);
  SELECT c.* INTO v_receiving
    FROM private.reply_route_receiving(v_ctx.tenant_id) AS c
   WHERE c.connection_id = v_setup.connection_id
     AND c.receiving_domain = pg_catalog.split_part(v_setup.receiving_address, '@', 2);
  SELECT p.* INTO v_mailbox
    FROM private.reply_mailbox_proof(v_ctx.tenant_id, p_test_mailbox_id, v_ctx.actor_id) AS p;
  v_now := pg_catalog.clock_timestamp();
  v_problem := CASE
    WHEN (v_setup.generation = p_generation) IS NOT TRUE THEN 'setup_changed'
    WHEN (v_setup.state IN ('capturing', 'active')) IS NOT TRUE THEN 'setup_not_ready'
    WHEN (v_receiving.state = 'ready' AND v_receiving.domain_state = 'ready') IS NOT TRUE THEN 'receiving_not_ready'
    WHEN v_mailbox.proof_id IS NULL THEN 'mailbox_not_proved'
    WHEN private.reply_address_key(v_mailbox.address) IN (
      private.reply_address_key(v_setup.public_address), private.reply_address_key(v_setup.receiving_address))
      THEN 'same_mailbox'
    WHEN EXISTS (
      SELECT FROM private.reply_route_checks AS k
        JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
        JOIN public.email_send_logs AS l
          ON l.tenant_id = k.tenant_id AND l.idempotency_key = 'reply-route-check/' || k.id::text
       WHERE k.tenant_id = v_ctx.tenant_id AND k.ended_at IS NULL AND d.address = v_setup.public_address
         AND l.status IN ('pending', 'submitting') AND k.started_at > v_now - INTERVAL '1 hour')
      THEN 'still_sending' END;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'problem', v_problem);
  END IF;
  v_wait := private.reply_route_wait(
    v_ctx.tenant_id, v_ctx.actor_id, v_setup.public_address, p_test_mailbox_id);
  IF v_wait IS NOT NULL THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_route.held_back', 'reply_route_check', p_request_id::text,
      pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id));
    RETURN pg_catalog.jsonb_build_object('outcome', 'wait', 'until', v_wait->'until');
  END IF;

  INSERT INTO private.reply_destinations AS d (tenant_id, method, address, created_by)
  VALUES (v_ctx.tenant_id, 'managed_route', v_setup.public_address, v_ctx.actor_id)
  ON CONFLICT (tenant_id, method, address) DO UPDATE SET label = d.label
  RETURNING d.id INTO v_destination;
  v_now := pg_catalog.clock_timestamp();
  UPDATE private.reply_route_checks AS k
     SET ended_at = v_now, ended_reason = 'replaced'
   WHERE k.tenant_id = v_ctx.tenant_id AND k.destination_id = v_destination AND k.ended_at IS NULL;
  INSERT INTO private.reply_route_checks (
    id, tenant_id, destination_id, setup_id, generation, inbox_id, receiving_address, connection_id,
    connection_revision, environment, mailbox_id, mailbox_proof_id, reference, started_by, assignment_id,
    started_at, expires_at)
  VALUES (
    p_request_id, v_ctx.tenant_id, v_destination, p_setup_id, p_generation, v_setup.inbox_id,
    v_setup.receiving_address, v_setup.connection_id, v_receiving.revision, v_receiving.environment,
    p_test_mailbox_id, v_mailbox.proof_id,
    'TEST-' || pg_catalog.upper(pg_catalog.left(pg_catalog.gen_random_uuid()::text, 8)),
    v_ctx.actor_id, v_ctx.assignment_id, v_now, v_now + INTERVAL '24 hours');
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_route.check_started', 'reply_destination', v_destination::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id, 'check_id', p_request_id, 'setup_id', p_setup_id,
      'generation', p_generation));
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'started', 'mailbox', v_mailbox.address, 'public_address', v_setup.public_address);
END;
$$;
COMMENT ON FUNCTION tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid) IS
  'Human command (AL-1806): starts a check of the route to one public Support address, for the exact setup and generation, and ends the one that was open for it. An address in use can be checked again, and its accepted proof stays as it is. The test message goes to a mailbox that the caller proved, never to an address that the caller types. It sends nothing itself.';
REVOKE ALL ON FUNCTION tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.accept_reply_route_check(
  p_tenant_id uuid,
  p_request_id uuid,
  p_check_id uuid,
  p_monitored_by uuid
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_check private.reply_route_checks%ROWTYPE;
  v_unmet text[];
  v_now timestamptz;
  v_proof uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'system_messages.reply.manage');
  PERFORM private.hold_reply_manager(v_ctx);
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'reply_check_invalid' USING ERRCODE = '22023';
  END IF;
  -- The setup and the receiving connection come before the check in the order of locks.
  PERFORM FROM private.reply_route_checks AS k
   CROSS JOIN LATERAL private.reply_route_setup(k.tenant_id, k.setup_id)
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_check_id;
  PERFORM private.hold_reply_route_receiving(v_ctx.tenant_id);
  SELECT k.* INTO v_check FROM private.reply_route_checks AS k
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_check_id
     FOR UPDATE;
  IF v_check.accept_request_id = p_request_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome',
      CASE WHEN (v_check.accepted_by, v_check.monitored_by) IS DISTINCT FROM (v_ctx.actor_id, p_monitored_by)
        THEN 'key_reused' ELSE 'accepted' END);
  ELSIF v_check.id IS NULL OR v_check.ended_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  v_unmet := private.reply_route_unmet(v_check) || CASE WHEN NOT EXISTS (
    SELECT FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id AND m.user_id = p_monitored_by AND m.role = 'staff'
       AND m.is_active AND m.revoked_at IS NULL
       AND 'admin.dashboard.access' = ANY (authz.assignment_capabilities(m.id)))
    THEN ARRAY['monitor_missing'] ELSE ARRAY[]::text[] END;
  IF v_unmet <> ARRAY[]::text[] THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unmet', 'unmet', v_unmet);
  END IF;
  v_now := pg_catalog.clock_timestamp();
  UPDATE private.reply_route_checks AS k
     SET ended_at = v_now, ended_reason = 'accepted', accept_request_id = p_request_id,
         accepted_by = v_ctx.actor_id, accept_assignment_id = v_ctx.assignment_id, monitored_by = p_monitored_by
   WHERE k.tenant_id = v_ctx.tenant_id AND k.id = p_check_id;
  INSERT INTO private.reply_destination_revisions (
    tenant_id, destination_id, revision, check_id, proved_by, proved_at)
  SELECT v_ctx.tenant_id, v_check.destination_id, COALESCE(pg_catalog.max(r.revision), 0) + 1, p_check_id,
         v_ctx.actor_id, v_now
    FROM private.reply_destination_revisions AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.destination_id = v_check.destination_id
  RETURNING id INTO v_proof;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'reply_route.accepted', 'reply_destination', v_check.destination_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id, 'check_id', p_check_id, 'proof_id', v_proof,
      'setup_id', v_check.setup_id, 'generation', v_check.generation, 'monitored_by', p_monitored_by));
  RETURN pg_catalog.jsonb_build_object('outcome', 'accepted');
END;
$$;
COMMENT ON FUNCTION tenant_guard.accept_reply_route_check(uuid, uuid, uuid, uuid) IS
  'Human command (AL-1806): a reply manager accepts a check whose two messages both arrived, and names the staff person who reads what comes in. It answers with everything that is still missing. Nobody can accept without the evidence. It switches nothing on.';
REVOKE ALL ON FUNCTION tenant_guard.accept_reply_route_check(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.accept_reply_route_check(uuid, uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_reply_route_check(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'system_messages.reply.manage');
  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'id', k.id, 'generation', k.generation, 'reference', k.reference, 'public_address', d.address,
             'mailbox_label', m.label,
             'mailbox', pg_catalog.left(m.address, 1) || '•••'
               || pg_catalog.substr(m.address, pg_catalog.strpos(m.address, '@')),
             'expires_at', k.expires_at, 'again_at', k.started_at + INTERVAL '1 minute',
             'written', k.issued_at IS NOT NULL,
             'open', k.ended_at IS NULL AND k.expires_at > pg_catalog.clock_timestamp(),
             'ended_reason', k.ended_reason, 'mail_status', l.status, 'mail_problem', l.error_code,
             'new_message_at', k.new_message_at, 'new_message_problem', k.new_message_problem,
             'reply_at', k.reply_at, 'reply_problem', k.reply_problem, 'other_sender_at', k.other_sender_at,
             'unmet', CASE WHEN k.ended_at IS NULL THEN private.reply_route_unmet(k) ELSE ARRAY[]::text[] END,
             'accepted_at', CASE WHEN k.ended_reason = 'accepted' THEN k.ended_at END,
             'monitored_by', k.monitored_by)
      FROM private.reply_route_checks AS k
      JOIN private.reply_destinations AS d ON d.tenant_id = k.tenant_id AND d.id = k.destination_id
      JOIN private.reply_destinations AS m ON m.tenant_id = k.tenant_id AND m.id = k.mailbox_id
      LEFT JOIN public.email_send_logs AS l
        ON l.tenant_id = k.tenant_id AND l.idempotency_key = 'reply-route-check/' || k.id::text
     WHERE k.tenant_id = v_ctx.tenant_id AND k.setup_id = p_setup_id
     ORDER BY k.started_at DESC, k.id
     LIMIT 1);
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_reply_route_check(uuid, uuid) IS
  'Human read (AL-1806): the last check of the route of one setup: its reference, what arrived, why something did not count, and what is still missing. It sends and completes nothing.';
REVOKE ALL ON FUNCTION tenant_guard.read_reply_route_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reply_route_check(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.issue_reply_route_check(p_tenant_id uuid, p_check_id uuid, p_frozen jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_check record;
  v_now timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM private.share_lock_tenant(p_tenant_id);
  SELECT k.started_at, k.issued_at, k.ended_at INTO v_check
    FROM private.reply_route_checks AS k
   WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_check.ended_at IS NOT NULL OR v_check.started_at < v_now - INTERVAL '15 minutes' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  IF v_check.issued_at IS NULL THEN
    UPDATE private.reply_route_checks AS k SET issued_at = v_now
     WHERE k.tenant_id = p_tenant_id AND k.id = p_check_id;
    PERFORM private.mail_open_frozen(
      p_tenant_id,
      pg_catalog.jsonb_build_object(
        'purpose', 'reply_route_check', 'submission_key', 'reply-route-check/' || p_check_id::text,
        'source_id', p_check_id, 'recipient_id', p_check_id),
      p_frozen);
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'mail_id', (
    SELECT l.id FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id AND l.idempotency_key = 'reply-route-check/' || p_check_id::text
       AND l.status = 'pending'));
END;
$$;
COMMENT ON FUNCTION tenant_guard.issue_reply_route_check(uuid, uuid, jsonb) IS
  'Server command (AL-1806): stores the finished test message of one requested check, once. A repeat stores nothing. mail_id: the mail, while nobody has taken it up.';
REVOKE ALL ON FUNCTION tenant_guard.issue_reply_route_check(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_reply_route_check(uuid, uuid, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Which organization a check belongs to, for the server command (docs/security/tenant-guard.md,
-- "Worker entry points").
CREATE VIEW tenant_guard.reply_route_check_anchors AS
  SELECT k.tenant_id, k.id FROM private.reply_route_checks AS k;
ALTER VIEW tenant_guard.reply_route_check_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.reply_route_check_anchors FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.reply_route_check_anchors TO service_role;

CREATE FUNCTION public.request_reply_route_check(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_generation integer,
  p_test_mailbox_id uuid
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.request_reply_route_check(
    p_tenant_id, p_request_id, p_setup_id, p_generation, p_test_mailbox_id);
$$;
REVOKE ALL ON FUNCTION public.request_reply_route_check(uuid, uuid, uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_reply_route_check(uuid, uuid, uuid, integer, uuid) TO authenticated;

CREATE FUNCTION public.accept_reply_route_check(
  p_tenant_id uuid,
  p_request_id uuid,
  p_check_id uuid,
  p_monitored_by uuid
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$ SELECT tenant_guard.accept_reply_route_check(p_tenant_id, p_request_id, p_check_id, p_monitored_by); $$;
REVOKE ALL ON FUNCTION public.accept_reply_route_check(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_reply_route_check(uuid, uuid, uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_reply_route_check(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$ SELECT tenant_guard.read_reply_route_check(p_tenant_id, p_setup_id); $$;
REVOKE ALL ON FUNCTION public.read_reply_route_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_reply_route_check(uuid, uuid) TO authenticated;

CREATE FUNCTION public.issue_reply_route_check(p_expected_tenant_id uuid, p_check_id uuid, p_frozen jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM tenant_guard.reply_route_check_anchors AS a
   WHERE a.tenant_id = p_expected_tenant_id AND a.id = p_check_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ended');
  END IF;
  RETURN tenant_guard.issue_reply_route_check(v_tenant, p_check_id, p_frozen);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_reply_route_check(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_reply_route_check(uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
