-- AL-1806. Support keeps the mail it cannot place for certain: mail for an address that is still being set
-- up, mail without one exact receiving address, and the test mail of a setup (REQ26-D25-R08, R09, R11, R16,
-- R17, R30). Kept mail makes no conversation, contact or open review, and nobody reads its words. It goes
-- its way by itself once its address has an inbox. 14 days after Asym first stored it, its words are removed
-- (REQ26-D19-R13), also while the organization is paused.
-- Google asks to confirm a forwarding with a message of its own. Support keeps that one too, and only an
-- administrator who sets the address up sees its code.
--
-- Adds:
-- 1. private.support_address_mail: one row for each message that came through the organization's own signed
--    address, and for each test message. It has the exact address, the reason and the times, and no word of
--    the message. The message waits while its row says held or waiting. confirmation is Google's message
--    about a forwarding: it came to a forwarding address and names Google's fixed sender.
-- 2. support_take_inbound_mail, for the worker: one transaction decides whether a message goes to an inbox,
--    to a person or is kept. The exact receiving address decides, never the To line. The answer is none for
--    mail that arrived the older way and names no address of a setup: today's settings route it as before.
-- 3. address_in_setup, a third reason for a routing review: mail that arrived the older way and names an
--    address of a setup, without another exact destination. That stays so when the address goes live, because
--    recipients prove nothing. An administrator can let such mail in then (20270357366831). When no setup
--    holds the address any more, the reason becomes no_route. An inbox that had its address before the setup
--    keeps getting its mail. An answer still follows its conversation, but never into an inbox with a setup
--    whose address the mail does not name.
-- 4. Three triggers for every other writer: kept mail gets no Support message and no open review, and mail
--    that is sealed for Member Care leaves the list.
-- 5. read_support_held_mail: how much mail waits and why, for a tenant administrator.
--    read_support_mail_status: what became of chosen messages, for the run list of staff.
--    read_support_forwarding_confirmation: the code of Google's message for one setup, for a tenant
--    administrator. The code is read from the kept message each time and stored nowhere else. It is shown
--    only while the sender is proved to be Google and the message names exactly the public address of the
--    setup. No link of the message is shown, and reading it confirms nothing.
-- 6. support_mail_due and expire_support_mail, for the mail schedule: which messages to ask about again, kept
--    ones and older ones in review, and the end after 14 days. Many messages can be in review for long, so
--    the list first looks for an address that can decide now in the text of the recipients, and reads the
--    recipients one by one only when it finds one.
--
-- Changes: the check on support_inbound_routing_reviews.reason accepts one more value. The foreign key to the
-- message needs the index of 20270357366823.
--
-- The evidence about a message (20270357366824) and the answer to a check (20270357366827) belong to others.
-- Each function looks theirs up when it runs. While one is absent, no message counts as received through a
-- signed address, and none is test mail. The older settings are those of 20270357366820.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on support_inbound_routing_reviews for a check over its rows, a small
-- table, and SHARE ROW EXCLUSIVE on support_messages and email_inbound_messages for a trigger, which reads no
-- row. Each wait is at most five seconds (55P03) and changes nothing: run the file again. The worker takes
-- the organization, the settings lock (shared), the handover lock, the message, its own row and then what
-- the others lock for their answers.
--
-- The running release asks support_take_inbound_mail for nothing. It goes on as before, because every message
-- it receives came the older way. If a release without it ever gets a message of a signed address, the
-- triggers refuse the delivery and the run fails where staff can see it.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE (42P07) and changes
-- nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.support_take_inbound_mail(uuid, uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366830.
--
-- Grants: docs/security/function-execute-grants/al-1806-support-address.md.
-- Down: rollback_20270357366830_al1806_support_address_custody.sql. It refuses while mail is waiting.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.support_inbound_routing_reviews
  DROP CONSTRAINT support_inbound_routing_reviews_reason_check,
  ADD CONSTRAINT support_inbound_routing_reviews_reason_check
    CHECK (reason IN ('no_route', 'ambiguous', 'address_in_setup'));

CREATE TABLE private.support_address_mail (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  inbound_email_id uuid NOT NULL,
  state text NOT NULL
    CHECK (state IN ('held', 'waiting', 'check', 'confirmation', 'repeat', 'delivered', 'expired')),
  reason text CHECK (reason ~ '^[a-z][a-z_]{1,62}$'),
  receiving_address text,
  setup_id uuid,
  generation integer,
  received_at timestamptz NOT NULL,
  receipt text NOT NULL CHECK (receipt IN ('provider', 'platform')),
  expires_at timestamptz NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  decided_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  emptied_at timestamptz,
  PRIMARY KEY (tenant_id, inbound_email_id),
  FOREIGN KEY (tenant_id, inbound_email_id)
    REFERENCES public.email_inbound_messages (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, setup_id) REFERENCES private.support_address_setups (tenant_id, id) ON DELETE RESTRICT,
  CHECK ((reason IS NULL) = (state IN ('check', 'confirmation', 'delivered'))),
  CHECK (emptied_at IS NOT NULL OR state <> 'expired')
);
COMMENT ON TABLE private.support_address_mail IS
  'AL-1806: what became of a message that came through the signed address of an organization, or that is test mail of a setup. confirmation is the message with which a mail service asks to confirm a forwarding. The row never holds a word of the message. setup_id and generation are the setup its address belonged to when it was first judged. receipt says whose clock received_at is. expires_at is 14 days after Asym first stored the message and never changes. receiving_address is never taken back: when the proof of it stops counting, only the reason changes.';
CREATE INDEX support_address_mail_setup ON private.support_address_mail (tenant_id, setup_id);
CREATE INDEX support_address_mail_waiting
  ON private.support_address_mail (tenant_id, receiving_address, received_at) WHERE state IN ('held', 'waiting');
CREATE INDEX support_address_mail_expiry
  ON private.support_address_mail (expires_at) WHERE emptied_at IS NULL AND state <> 'delivered';
ALTER TABLE private.support_address_mail ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_address_mail FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_address_mail FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE,
      INSERT (tenant_id, inbound_email_id, state, reason, receiving_address, setup_id, generation, received_at,
              receipt, expires_at),
      UPDATE (state, reason, receiving_address, setup_id, generation, received_at, receipt, expires_at, decided_at)
  ON private.support_address_mail TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_address_mail FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.support_mail_evidence(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS TABLE (receiving_address text, received_at timestamptz, reason text, sender_domain text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_receiving_evidence(uuid, uuid)') IS NOT NULL THEN
    RETURN QUERY SELECT e.receiving_address, e.received_at, e.reason, e.sender_domain
      FROM private.mail_delivery_evidence(p_tenant_id, p_inbound_email_id) AS e;
  ELSE
    RETURN QUERY SELECT NULL::text, NULL::timestamptz, 'not_received_here'::text, NULL::text;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.support_mail_evidence(uuid, uuid) IS
  'AL-1806: the one exact address a message reached, or why nobody can name it, and the proved domain of its sender, as the owner of the receiving connection tells it for a delivery: mail of an earlier Resend account of the same organization keeps its address. not_received_here is mail that arrived the older way.';
REVOKE ALL ON FUNCTION private.support_mail_evidence(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_mail_evidence(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.support_mail_check(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_outcome text;
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_reply_check_match(uuid, uuid)') IS NOT NULL THEN
    SELECT m.outcome INTO v_outcome
      FROM private.mail_reply_check_match(p_tenant_id, p_inbound_email_id) AS m LIMIT 1;
  END IF;
  RETURN v_outcome;
END;
$$;
COMMENT ON FUNCTION private.support_mail_check(uuid, uuid) IS
  'AL-1806: what the owner of the reply checks says about this message, or NULL when it is no test mail. waiting: not known yet, ask again.';
REVOKE ALL ON FUNCTION private.support_mail_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_mail_check(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.support_older_addresses(p_tenant_id uuid)
RETURNS text[]
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT a.address
      FROM (SELECT pg_catalog.lower(i.inbound_address) FROM public.support_inboxes AS i
             WHERE i.tenant_id = p_tenant_id AND i.inbound_address IS NOT NULL
             UNION
            SELECT pg_catalog.lower(r.match_value) FROM public.support_inbound_routes AS r
             WHERE r.tenant_id = p_tenant_id AND r.is_active AND r.scope <> 'domain_default') AS a (address)
     WHERE NOT EXISTS (
       SELECT FROM private.support_address_setups AS u
        WHERE u.tenant_id = p_tenant_id AND u.state = 'active' AND u.address_installed
          AND pg_catalog.lower(u.public_address) = a.address));
$$;
COMMENT ON FUNCTION private.support_older_addresses(uuid) IS
  'AL-1806: the addresses that the older settings of the organization name, in lower case: those of its inboxes and its saved routes, but no longer one that a setup gave to its inbox. support_route_matches says where their mail goes.';
REVOKE ALL ON FUNCTION private.support_older_addresses(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_older_addresses(uuid) TO tenant_guard;

CREATE FUNCTION private.support_older_mail_inboxes(
  p_tenant_id uuid, p_names text[], p_in_review_since timestamptz, p_older text[])
RETURNS TABLE (inboxes text[], settled boolean)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF p_names && p_older THEN
    inboxes := ARRAY(
      SELECT DISTINCT m.inbox_id
        FROM private.support_route_matches(p_tenant_id, ARRAY(
               SELECT n.address FROM pg_catalog.unnest(p_names) AS n (address)
                WHERE n.address = ANY (p_older))) AS m
       WHERE m.source <> 'domain_default' ORDER BY m.inbox_id);
  END IF;
  settled := COALESCE(pg_catalog.cardinality(inboxes), 0) > 0;
  IF NOT settled THEN
    SELECT ARRAY[u.inbox_id] INTO inboxes
      FROM private.support_address_setups AS u
     CROSS JOIN LATERAL pg_catalog.unnest(u.older_mail_let_ins) AS l (span)
     WHERE u.tenant_id = p_tenant_id AND u.state = 'active' AND pg_catalog.lower(u.public_address) = ANY (p_names)
       AND pg_catalog.lower(l.span) >= p_in_review_since
     ORDER BY pg_catalog.upper(l.span), u.id LIMIT 1;
    settled := FOUND;
  END IF;
  IF NOT settled THEN
    SELECT COALESCE(pg_catalog.array_agg(u.inbox_id ORDER BY u.inbox_id), ARRAY[]::text[]) INTO inboxes
      FROM private.support_address_setups AS u
     WHERE u.tenant_id = p_tenant_id AND u.state <> 'canceled' AND u.receiving_address IS NOT NULL
       AND ARRAY[pg_catalog.lower(u.public_address), pg_catalog.lower(u.receiving_address)] && p_names;
  END IF;
  RETURN NEXT;
END;
$$;
COMMENT ON FUNCTION private.support_older_mail_inboxes(uuid, text[], timestamptz, text[]) IS
  'AL-1806: the inboxes for mail that arrived the older way and names an address of a setup, and whether that is settled. The older settings settle it for the addresses in p_older, which support_older_addresses gives. Else a person chooses: an administrator lets in what is in review for one live address that it names, and the earliest such decision counts. p_in_review_since is NULL for mail without an open review. Always one row.';
REVOKE ALL ON FUNCTION private.support_older_mail_inboxes(uuid, text[], timestamptz, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_older_mail_inboxes(uuid, text[], timestamptz, text[]) TO tenant_guard;

CREATE FUNCTION private.support_address_inbox(p_tenant_id uuid, p_address text)
RETURNS TABLE (inbox_id text, reason text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_target record;
  v_address text;
  v_older text[];
BEGIN
  SELECT t.public_address, t.state INTO v_target
    FROM private.support_address_target(p_tenant_id, p_address) AS t;
  v_address := COALESCE(v_target.public_address, p_address);
  SELECT u.inbox_id INTO inbox_id FROM private.support_address_setups AS u
   WHERE u.tenant_id = p_tenant_id AND u.state = 'active' AND u.public_address = v_address;
  IF NOT FOUND THEN
    v_older := ARRAY(SELECT g.inbox_id FROM private.support_address_goes_to(p_tenant_id, v_address) AS g);
    IF pg_catalog.cardinality(v_older) = 1 THEN
      inbox_id := v_older[1];
    ELSE
      reason := CASE WHEN pg_catalog.cardinality(v_older) > 1 THEN 'several_inboxes'
                     WHEN v_target.state = 'capturing' THEN 'in_setup'
                     WHEN v_target.state = 'retired' THEN 'setup_ended' ELSE 'address_unknown' END;
    END IF;
  END IF;
  RETURN NEXT;
END;
$$;
COMMENT ON FUNCTION private.support_address_inbox(uuid, text) IS
  'AL-1806: the inbox for mail that reached exactly this address, or why it has to wait. A live setup of the public address decides first, then the older settings for it. Those read the address of an inbox in any capitals, so a live address does too. Until it is live, and for a forwarding address, only the exact address counts. Always one row.';
REVOKE ALL ON FUNCTION private.support_address_inbox(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_inbox(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_kept_address(p_mail private.support_address_mail)
RETURNS text LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF p_mail.state <> 'held' THEN
    RETURN NULL;
  ELSIF p_mail.reason IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown') THEN
    RETURN p_mail.receiving_address;
  ELSIF p_mail.receiving_address IS NOT NULL OR p_mail.reason = 'connection_changed' THEN
    RETURN (SELECT e.receiving_address
              FROM private.support_mail_evidence(p_mail.tenant_id, p_mail.inbound_email_id) AS e);
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.support_kept_address(private.support_address_mail) IS
  'AL-1806: the address that decides about a held message now, or NULL. Where the last answer about its address was none, it is asked again: the same message can come in through the new account too.';
REVOKE ALL ON FUNCTION private.support_kept_address(private.support_address_mail)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.support_mail_repeats(p_mail public.email_inbound_messages, p_inbox_id text)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH same_id AS MATERIALIZED (
    SELECT s.direction, s.conversation_id, s.inbound_email_id, s.email_headers ->> 'from' AS sender
      FROM public.support_messages AS s
     WHERE s.tenant_id = p_mail.tenant_id AND s.email_headers ? 'messageId'
       AND s.email_headers ->> 'messageId' = p_mail.message_id_header)
  SELECT CASE
    WHEN EXISTS (
      SELECT FROM same_id AS s
       WHERE s.direction = 'outbound'
         AND pg_catalog.lower(private.mail_bare_address(s.sender))
             = pg_catalog.lower(private.mail_bare_address(p_mail.from_email))) THEN 'own_mail'
    WHEN EXISTS (
      SELECT FROM same_id AS s
        JOIN public.support_conversations AS c ON c.tenant_id = p_mail.tenant_id AND c.id = s.conversation_id
        JOIN public.email_inbound_messages AS i ON i.tenant_id = p_mail.tenant_id AND i.id = s.inbound_email_id
       WHERE c.inbox_id = p_inbox_id
         AND (i.from_email, i.subject, i.parsed_text, i.parsed_html)
             IS NOT DISTINCT FROM (p_mail.from_email, p_mail.subject, p_mail.parsed_text, p_mail.parsed_html)
         AND i.attachment_retrieval_status = 'none' AND i.attachments_retrieved_at IS NOT NULL)
      AND p_mail.attachment_retrieval_status = 'none' AND p_mail.attachments_retrieved_at IS NOT NULL
      AND pg_catalog.regexp_replace(
            pg_catalog.concat(p_mail.parsed_text, p_mail.parsed_html), '<[^>]*>|&nbsp;|\u00a0', '', 'g') ~ '[^[:space:]]'
    THEN 'copy'
  END;
$$;
COMMENT ON FUNCTION private.support_mail_repeats(public.email_inbound_messages, text) IS
  'AL-1806: own_mail for our own reply that came back, copy for a message this inbox already has word for word, or NULL. A different message that uses the same Message-ID is not a repeat. Neither is mail without words, mail with files or mail whose files are not known: the files can differ, and nothing here compares them.';
REVOKE ALL ON FUNCTION private.support_mail_repeats(public.email_inbound_messages, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_mail_repeats(public.email_inbound_messages, text) TO tenant_guard;

CREATE FUNCTION private.support_held_mail(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH places AS MATERIALIZED (
    SELECT c.receiving_address AS address,
           CASE WHEN c.receiving_address IS NULL OR c.state = 'waiting'
                  OR c.reason NOT IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown')
                THEN c.reason END AS reason,
           pg_catalog.count(*) AS messages, pg_catalog.min(c.received_at) AS oldest_at,
           pg_catalog.min(c.expires_at) AS expires_at
      FROM private.support_address_mail AS c
     WHERE c.tenant_id = p_tenant_id AND c.state IN ('held', 'waiting')
     GROUP BY 1, 2
  ), shown AS MATERIALIZED (
    SELECT p.* FROM places AS p ORDER BY p.oldest_at, p.address, p.reason LIMIT 50)
  SELECT pg_catalog.jsonb_build_object(
    'allowed', true,
    'count', (SELECT COALESCE(pg_catalog.sum(p.messages), 0) FROM places AS p),
    'morePlaces', (SELECT pg_catalog.count(*) FROM places AS p) - (SELECT pg_catalog.count(*) FROM shown AS s),
    'places', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'address', s.address, 'publicAddress', t.public_address,
               'reason', COALESCE(s.reason, i.reason, 'on_its_way'),
               'count', s.messages, 'oldestAt', s.oldest_at, 'expiresAt', s.expires_at)
               ORDER BY s.oldest_at, s.address, s.reason), '[]'::jsonb)
        FROM shown AS s
        LEFT JOIN private.support_address_targets AS t ON t.tenant_id = p_tenant_id AND t.address = s.address
        LEFT JOIN LATERAL private.support_address_inbox(p_tenant_id, s.address) AS i ON s.reason IS NULL));
$$;
COMMENT ON FUNCTION private.support_held_mail(uuid) IS
  'AL-1806: how many messages wait, by exact address and by the reason that holds now, oldest first. At most 50 places are listed; the count covers all. on_its_way: the address has an inbox now and the schedule lets the mail in.';
REVOKE ALL ON FUNCTION private.support_held_mail(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_held_mail(uuid) TO tenant_guard;

CREATE FUNCTION private.support_message_was_released()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_state text;
BEGIN
  SELECT c.state INTO v_state FROM private.support_address_mail AS c
   WHERE c.tenant_id = NEW.tenant_id AND c.inbound_email_id = NEW.inbound_email_id;
  IF v_state IS NULL AND NOT EXISTS (
       SELECT FROM private.support_mail_evidence(NEW.tenant_id, NEW.inbound_email_id) AS e
        WHERE e.reason IS DISTINCT FROM 'not_received_here') THEN
    RETURN NEW;
  ELSIF v_state = 'delivered' AND TG_TABLE_NAME = 'support_messages' THEN
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'support_inbound_routing_reviews' AND NOT EXISTS (
       SELECT FROM public.support_inbound_routing_reviews AS r
        WHERE r.tenant_id = NEW.tenant_id AND r.inbound_email_id = NEW.inbound_email_id AND r.status = 'pending') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'support_mail_not_released' USING ERRCODE = '55000';
END;
$$;
COMMENT ON FUNCTION private.support_message_was_released() IS
  'AL-1806: refuses a Support message, or a routing review that is still open at COMMIT, for mail that is kept or that nobody judged yet.';
REVOKE ALL ON FUNCTION private.support_message_was_released() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER support_message_was_released
  BEFORE INSERT ON public.support_messages
  FOR EACH ROW WHEN (NEW.inbound_email_id IS NOT NULL)
  EXECUTE FUNCTION private.support_message_was_released();
CREATE CONSTRAINT TRIGGER support_review_was_released
  AFTER INSERT OR UPDATE OF status ON public.support_inbound_routing_reviews
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION private.support_message_was_released();

CREATE FUNCTION private.forget_sealed_support_mail()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.support_address_mail AS c
   WHERE c.tenant_id = NEW.tenant_id AND c.inbound_email_id = NEW.id;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.forget_sealed_support_mail() IS
  'AL-1806: mail that is closed for Support, such as mail sealed for Member Care, leaves the list of kept mail.';
REVOKE ALL ON FUNCTION private.forget_sealed_support_mail() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER forget_sealed_support_mail
  AFTER UPDATE OF withdrawn_at ON public.email_inbound_messages
  FOR EACH ROW WHEN (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL)
  EXECUTE FUNCTION private.forget_sealed_support_mail();

CREATE FUNCTION private.free_support_address_reviews()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_reserved text[] := private.support_reserved_addresses(NEW.tenant_id);
BEGIN
  UPDATE public.support_inbound_routing_reviews AS r
     SET reason = 'no_route', candidate_inbox_ids = ARRAY[]::text[]
    FROM public.email_inbound_messages AS m
   CROSS JOIN LATERAL (SELECT m.to_recipients || m.cc_recipients || m.bcc_recipients) AS w (recipients)
   WHERE r.tenant_id = NEW.tenant_id AND r.status = 'pending' AND r.reason = 'address_in_setup'
     AND m.tenant_id = r.tenant_id AND m.id = r.inbound_email_id
     AND NOT EXISTS (
       SELECT FROM pg_catalog.unnest(v_reserved) AS a (address)
        WHERE pg_catalog.strpos(pg_catalog.lower(pg_catalog.array_to_string(w.recipients, ' ')), a.address) > 0
          AND a.address IN (SELECT n.address FROM private.support_named_addresses(w.recipients) AS n));
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.free_support_address_reviews() IS
  'AL-1806: when a setup gives its address up, a saved route may let the older mail for it go again.';
REVOKE ALL ON FUNCTION private.free_support_address_reviews() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER free_support_address_reviews
  AFTER UPDATE OF state, receiving_address ON private.support_address_setups
  FOR EACH ROW WHEN (OLD.receiving_address IS NOT NULL AND (
    NEW.state = 'canceled' OR NEW.receiving_address IS DISTINCT FROM OLD.receiving_address))
  EXECUTE FUNCTION private.free_support_address_reviews();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.support_take_inbound_mail(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mail public.email_inbound_messages;
  v_kept private.support_address_mail;
  v_evidence record;
  v_names text[];
  v_older boolean;
  v_plain boolean;
  v_check text;
  v_inbox text;
  v_state text;
  v_reason text;
  v_choices text[];
  v_settled boolean;
  v_message record;
  v_sent jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inactive');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('support_settings:' || p_tenant_id::text, 0));

  SELECT m.* INTO v_mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id;
  v_names := ARRAY(
    SELECT n.address FROM private.support_named_addresses(
      v_mail.to_recipients || v_mail.cc_recipients || v_mail.bcc_recipients) AS n);
  SELECT e.* INTO v_evidence FROM private.support_mail_evidence(p_tenant_id, p_inbound_email_id) AS e;
  v_older := v_evidence.reason IS NOT DISTINCT FROM 'not_received_here';
  v_plain := v_older AND NOT EXISTS (
    SELECT FROM pg_catalog.unnest(v_names) AS n (address)
     WHERE private.support_address_reserved(p_tenant_id, n.address));

  PERFORM tenant_guard.lock_support_handover(p_tenant_id, NOT v_plain);
  IF NOT v_plain THEN
    PERFORM tenant_guard.seal_later_reply(p_tenant_id, p_inbound_email_id);
  END IF;
  SELECT m.* INTO v_mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'routed', 'conversationId', 'withdrawn', 'messageId', 'withdrawn');
  END IF;
  IF NOT v_plain THEN
    IF v_mail.body_retrieval_status IS DISTINCT FROM 'available' THEN
      RAISE EXCEPTION 'support_mail_not_read' USING ERRCODE = '55000';
    END IF;
    SELECT s.conversation_id, s.id INTO v_message FROM public.support_messages AS s
     WHERE s.tenant_id = p_tenant_id AND s.inbound_email_id = p_inbound_email_id
     ORDER BY s.created_at, s.id LIMIT 1;
    IF FOUND THEN
      PERFORM tenant_guard.inbound_email_link_support_message(
        p_tenant_id, p_inbound_email_id, v_message.conversation_id, v_message.id);
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'routed', 'conversationId', v_message.conversation_id, 'messageId', v_message.id);
    END IF;
  END IF;
  SELECT c.* INTO v_kept FROM private.support_address_mail AS c
   WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id
     FOR UPDATE;
  IF v_kept.state IN ('check', 'confirmation', 'repeat', 'expired')
     OR v_older AND v_kept.expires_at <= pg_catalog.clock_timestamp() + interval '1 minute' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', v_kept.state, 'reason', v_kept.reason);
  END IF;

  v_state := 'held';
  v_check := private.support_mail_check(p_tenant_id, p_inbound_email_id);
  IF v_check IS NOT NULL THEN
    v_state := CASE v_check WHEN 'waiting' THEN 'waiting' ELSE 'check' END;
    v_reason := CASE v_check WHEN 'waiting' THEN 'check' END;
  ELSIF v_plain THEN
    v_state := 'none';
  ELSIF v_older THEN
    SELECT c.inbox_id INTO v_inbox
      FROM public.email_inbound_messages AS p
      JOIN public.support_conversations AS c ON c.tenant_id = p.tenant_id AND c.id = p.conversation_id
     WHERE p.tenant_id = p_tenant_id AND p.message_id_header = v_mail.in_reply_to_header
       AND NOT EXISTS (
         SELECT FROM private.support_address_setups AS u
          WHERE u.tenant_id = c.tenant_id AND u.inbox_id = c.inbox_id AND u.state <> 'canceled'
            AND u.receiving_address IS NOT NULL AND pg_catalog.lower(u.public_address) <> ALL (v_names))
     ORDER BY p.created_at, p.id LIMIT 1;
    IF NOT FOUND THEN
      SELECT o.inboxes, o.settled INTO v_choices, v_settled
        FROM private.support_older_mail_inboxes(p_tenant_id, v_names, (
               SELECT r.created_at FROM public.support_inbound_routing_reviews AS r
                WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id
                  AND r.status = 'pending'), private.support_older_addresses(p_tenant_id)) AS o;
      IF v_settled AND pg_catalog.cardinality(v_choices) = 1 THEN
        v_inbox := v_choices[1];
      ELSE
        v_state := 'review';
        v_reason := CASE WHEN v_settled THEN 'ambiguous' ELSE 'address_in_setup' END;
      END IF;
    END IF;
  ELSIF v_evidence.receiving_address IS NULL THEN
    v_state := CASE v_evidence.reason WHEN 'not_read' THEN 'waiting' ELSE 'held' END;
    v_reason := v_evidence.reason;
  ELSIF pg_catalog.lower(private.mail_bare_address(v_mail.from_email)) = 'forwarding-noreply@google.com'
        AND EXISTS (SELECT FROM private.support_address_targets AS t
                     WHERE t.tenant_id = p_tenant_id AND t.address = v_evidence.receiving_address AND t.forwarded) THEN
    v_state := 'confirmation';
  ELSE
    SELECT i.inbox_id, i.reason INTO v_inbox, v_reason
      FROM private.support_address_inbox(p_tenant_id, v_evidence.receiving_address) AS i;
  END IF;
  IF v_inbox IS NOT NULL THEN
    v_reason := private.support_mail_repeats(v_mail, v_inbox);
    IF v_reason IS NOT NULL THEN
      v_inbox := NULL;
      v_state := 'repeat';
    END IF;
  END IF;

  IF v_state IN ('none', 'review') OR v_older AND v_inbox IS NOT NULL THEN
    DELETE FROM private.support_address_mail AS c
     WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id;
  ELSE
    INSERT INTO private.support_address_mail AS c (
      tenant_id, inbound_email_id, state, reason, receiving_address, setup_id, generation, received_at, receipt,
      expires_at)
    SELECT p_tenant_id, p_inbound_email_id, CASE WHEN v_inbox IS NULL THEN v_state ELSE 'delivered' END, v_reason,
           v_evidence.receiving_address, t.setup_id, t.generation, w.received_at, w.receipt,
           v_mail.created_at + interval '336 hours'
      FROM (SELECT COALESCE(v_evidence.received_at, v_mail.created_at),
                   CASE WHEN v_evidence.received_at IS NULL THEN 'platform' ELSE 'provider' END) AS w (received_at, receipt)
      LEFT JOIN private.support_address_target(p_tenant_id, v_evidence.receiving_address) AS t ON true
    ON CONFLICT (tenant_id, inbound_email_id) DO UPDATE
      SET state = excluded.state, reason = excluded.reason,
          receiving_address = COALESCE(excluded.receiving_address, c.receiving_address),
          setup_id = COALESCE(c.setup_id, excluded.setup_id),
          generation = COALESCE(c.generation, excluded.generation),
          received_at = LEAST(c.received_at, excluded.received_at),
          receipt = CASE WHEN excluded.received_at < c.received_at THEN excluded.receipt ELSE c.receipt END,
          decided_at = pg_catalog.clock_timestamp();
  END IF;

  IF v_state = 'none' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'none');
  ELSIF v_state = 'review' THEN
    INSERT INTO public.support_inbound_routing_reviews (
      tenant_id, inbound_email_id, status, reason, candidate_inbox_ids, created_at)
    VALUES (p_tenant_id, p_inbound_email_id, 'pending', v_reason, v_choices, pg_catalog.clock_timestamp())
    ON CONFLICT (tenant_id, inbound_email_id) WHERE status = 'pending' DO UPDATE
      SET reason = excluded.reason, candidate_inbox_ids = excluded.candidate_inbox_ids;
    RETURN pg_catalog.jsonb_build_object('outcome', 'review', 'reason', v_reason);
  END IF;

  UPDATE public.support_inbound_routing_reviews AS r
     SET status = CASE WHEN v_inbox IS NULL THEN 'dismissed' ELSE 'resolved' END,
         resolved_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id AND r.status = 'pending';
  IF v_inbox IS NULL THEN
    UPDATE public.email_inbound_messages AS m SET routing_failure_dispatch_id = NULL
     WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id AND m.routing_failure_dispatch_id IS NOT NULL;
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', v_state, 'reason', v_reason);
  END IF;
  v_sent := tenant_guard.inbound_email_route_to_support_hub(
    p_tenant_id, p_inbound_email_id, v_inbox, v_mail.from_email, NULL, v_mail.to_recipients, v_mail.cc_recipients,
    v_mail.bcc_recipients, v_mail.subject, v_mail.message_id_header, v_mail.in_reply_to_header,
    v_mail.references_headers, COALESCE(v_mail.parsed_text, ''), v_mail.parsed_html,
    COALESCE(v_mail.received_at, v_evidence.received_at, v_mail.created_at));
  IF v_sent ->> 'outcome' IS DISTINCT FROM 'routed' THEN
    RAISE EXCEPTION 'support_mail_not_delivered' USING ERRCODE = '55000';
  END IF;
  PERFORM tenant_guard.inbound_email_link_support_message(
    p_tenant_id, p_inbound_email_id, v_sent ->> 'conversation_id', v_sent ->> 'message_id');
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'routed', 'conversationId', v_sent ->> 'conversation_id', 'messageId', v_sent ->> 'message_id');
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid) IS
  'Worker entry (AL-1806): decides where one arrived message goes, and does it. routed: it is in a conversation. review: a person has to choose. kept: it waits, or nobody in Support needs it, such as test mail. none: today''s settings decide. inactive: nothing happened.';
REVOKE ALL ON FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.read_support_held_mail(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF v_ctx.is_tenant_admin IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false);
  END IF;
  RETURN private.support_held_mail(v_ctx.tenant_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_held_mail(uuid) IS
  'Human command (AL-1806): how much mail Support keeps and why, for a tenant administrator. It shows no sender and no words.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_held_mail(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_held_mail(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_support_mail_status(p_tenant_id uuid, p_inbound_email_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF p_inbound_email_ids IS NULL OR pg_catalog.cardinality(p_inbound_email_ids) > 1000 THEN
    RAISE EXCEPTION 'support_mail_status_invalid' USING ERRCODE = '22023';
  END IF;
  RETURN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', c.inbound_email_id, 'state', c.state, 'reason', c.reason) ORDER BY c.inbound_email_id), '[]'::jsonb)
      FROM private.support_address_mail AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.inbound_email_id = ANY (p_inbound_email_ids)
       AND c.state <> 'delivered');
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_mail_status(uuid, uuid[]) IS
  'Human command (AL-1806): which of these arrived messages Support keeps, as a state and a reason code, for the run list of staff. A message that is not kept is left out.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_mail_status(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_mail_status(uuid, uuid[]) TO authenticated;

CREATE FUNCTION tenant_guard.read_support_forwarding_confirmation(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now private.support_address_setups;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF v_ctx.is_tenant_admin IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false);
  END IF;
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN pg_catalog.jsonb_build_object('allowed', true, 'confirmation', (
    SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'state', a.state, 'receivedAt', a.received_at,
             'code', CASE a.state WHEN 'code' THEN a.codes[1] END,
             'mailbox', CASE a.state WHEN 'other_mailbox' THEN
               pg_catalog.left(a.mailboxes[1], 1) || '•••@' || pg_catalog.split_part(a.mailboxes[1], '@', 2) END))
      FROM (
        SELECT c.received_at, c.inbound_email_id, w.codes, w.mailboxes,
               CASE
                 WHEN (e.receiving_address = v_now.receiving_address AND e.sender_domain = 'google.com') IS NOT TRUE
                   THEN 'unproved'
                 WHEN pg_catalog.cardinality(w.codes) <> 1 OR pg_catalog.cardinality(w.mailboxes) <> 1
                   THEN 'unreadable'
                 WHEN w.mailboxes[1] <> pg_catalog.lower(v_now.public_address) THEN 'other_mailbox'
                 ELSE 'code' END AS state
          FROM (
            SELECT k.inbound_email_id, k.received_at FROM private.support_address_mail AS k
             WHERE k.tenant_id = v_ctx.tenant_id AND k.setup_id = v_now.id AND k.state = 'confirmation'
               AND k.receiving_address = v_now.receiving_address AND k.emptied_at IS NULL
               AND v_now.state <> 'canceled' AND v_now.mail_service = 'google'
             ORDER BY k.received_at DESC, k.inbound_email_id LIMIT 20) AS c
          JOIN public.email_inbound_messages AS m ON m.tenant_id = v_ctx.tenant_id AND m.id = c.inbound_email_id
         CROSS JOIN LATERAL private.support_mail_evidence(v_ctx.tenant_id, c.inbound_email_id) AS e
         CROSS JOIN LATERAL (
           SELECT ARRAY(SELECT DISTINCT f.part[1]
                          FROM pg_catalog.regexp_matches(m.subject, '\(#([0-9]{4,12})\)', 'g') AS f (part)) AS codes,
                  ARRAY(SELECT DISTINCT pg_catalog.lower(f.part[1])
                          FROM pg_catalog.regexp_matches(
                                 m.subject, '([A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)',
                                 'g') AS f (part)) AS mailboxes) AS w) AS a
     ORDER BY a.state = 'code' DESC, a.received_at DESC, a.inbound_email_id LIMIT 1));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_forwarding_confirmation(uuid, uuid) IS
  'Human command (AL-1806): the code with which Google asks to confirm the forwarding to this setup, for a tenant administrator. Of the newest 20 messages it takes the newest with a code that counts, else the newest. unproved: nobody can say that Google sent it. other_mailbox: the forwarding of another mailbox. unreadable: not exactly one code and one mailbox. It changes nothing.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_forwarding_confirmation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_forwarding_confirmation(uuid, uuid) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.support_take_inbound_mail(p_expected_tenant_id uuid, p_inbound_email_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.support_take_inbound_mail(v_tenant, p_inbound_email_id);
END;
$$;
REVOKE ALL ON FUNCTION public.support_take_inbound_mail(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_take_inbound_mail(uuid, uuid) TO service_role;

CREATE FUNCTION public.read_support_held_mail(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_held_mail(p_tenant_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_held_mail(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_held_mail(uuid) TO authenticated;

CREATE FUNCTION public.read_support_mail_status(p_tenant_id uuid, p_inbound_email_ids uuid[])
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_mail_status(p_tenant_id, p_inbound_email_ids);
$$;
REVOKE ALL ON FUNCTION public.read_support_mail_status(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_mail_status(uuid, uuid[]) TO authenticated;

CREATE FUNCTION public.read_support_forwarding_confirmation(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_forwarding_confirmation(p_tenant_id, p_setup_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_forwarding_confirmation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_forwarding_confirmation(uuid, uuid) TO authenticated;

CREATE FUNCTION public.support_mail_due(p_limit integer, p_asked uuid[])
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
  WITH waiting AS MATERIALIZED (
    SELECT c.tenant_id, c.inbound_email_id, private.support_kept_address(c) AS receiving_address, c.state,
           CASE c.state WHEN 'held' THEN c.received_at ELSE c.decided_at END AS turn
      FROM private.support_address_mail AS c
      JOIN public.tenants AS o ON o.id = c.tenant_id AND o.status = 'active'
     WHERE (c.state = 'waiting' AND c.expires_at > pg_catalog.clock_timestamp() + interval '1 minute'
            OR c.state = 'held' AND (c.receiving_address IS NOT NULL OR c.reason = 'connection_changed'))
       AND c.inbound_email_id <> ALL (COALESCE(p_asked, ARRAY[]::uuid[]))
  ), placed AS MATERIALIZED (
    SELECT a.tenant_id, a.receiving_address
      FROM (SELECT DISTINCT w.tenant_id, w.receiving_address FROM waiting AS w
             WHERE w.state = 'held' AND w.receiving_address IS NOT NULL) AS a
     CROSS JOIN LATERAL private.support_address_inbox(a.tenant_id, a.receiving_address) AS i
     WHERE i.inbox_id IS NOT NULL
  ), known AS MATERIALIZED (
    SELECT o.id AS tenant_id, private.support_reserved_addresses(o.id) AS reserved,
           private.support_older_addresses(o.id) AS older
      FROM public.tenants AS o
     WHERE o.status = 'active' AND o.id IN (
             SELECT u.tenant_id FROM private.support_address_setups AS u
              WHERE u.state <> 'canceled' AND u.receiving_address IS NOT NULL)
  ), reviewed AS MATERIALIZED (
    SELECT m.tenant_id, m.inbound_email_id, m.turn
      FROM (
        SELECT r.tenant_id, r.inbound_email_id, r.created_at AS since, e.created_at AS turn,
               w.recipients, k.reserved, k.older
          FROM known AS k
          JOIN public.support_inbound_routing_reviews AS r ON r.tenant_id = k.tenant_id AND r.status = 'pending'
          JOIN public.email_inbound_messages AS e ON e.tenant_id = r.tenant_id AND e.id = r.inbound_email_id
         CROSS JOIN LATERAL (SELECT e.to_recipients || e.cc_recipients || e.bcc_recipients) AS w (recipients)
         CROSS JOIN LATERAL (SELECT pg_catalog.lower(pg_catalog.array_to_string(w.recipients, ' '))) AS t (text)
         WHERE e.withdrawn_at IS NULL AND e.body_retrieval_status = 'available'
           AND r.inbound_email_id <> ALL (COALESCE(p_asked, ARRAY[]::uuid[]))
           AND EXISTS (SELECT FROM pg_catalog.unnest(k.reserved) AS a (address)
                        WHERE pg_catalog.strpos(t.text, a.address) > 0)
           AND (EXISTS (SELECT FROM pg_catalog.unnest(k.older) AS a (address)
                         WHERE pg_catalog.strpos(t.text, a.address) > 0)
                OR EXISTS (SELECT FROM private.support_address_setups AS u
                            WHERE u.tenant_id = r.tenant_id AND u.state = 'active'
                              AND pg_catalog.lower(
                                    u.older_mail_let_ins[pg_catalog.cardinality(u.older_mail_let_ins)]) >= r.created_at
                              AND pg_catalog.strpos(t.text, pg_catalog.lower(u.public_address)) > 0))
         ORDER BY e.created_at, r.inbound_email_id) AS m
     CROSS JOIN LATERAL (
       SELECT ARRAY(SELECT a.address FROM private.support_named_addresses(m.recipients) AS a)) AS n (names)
     WHERE CASE WHEN n.names && m.reserved
                THEN (SELECT i.settled AND pg_catalog.cardinality(i.inboxes) = 1
                        FROM private.support_older_mail_inboxes(m.tenant_id, n.names, m.since, m.older) AS i) END
     ORDER BY m.turn, m.inbound_email_id
     LIMIT LEAST(GREATEST(p_limit, 1), 500)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('tenantId', d.tenant_id, 'inboundEmailId', d.inbound_email_id)
           ORDER BY d.place, d.turn, d.inbound_email_id), '[]'::jsonb)
    FROM (
      SELECT CASE w.state WHEN 'held' THEN 1 ELSE 3 END AS place, w.turn, w.tenant_id, w.inbound_email_id
        FROM waiting AS w
       WHERE w.state = 'waiting' OR (w.tenant_id, w.receiving_address) IN (
               SELECT p.tenant_id, p.receiving_address FROM placed AS p)
      UNION ALL
      SELECT 2, r.turn, r.tenant_id, r.inbound_email_id FROM reviewed AS r
       ORDER BY 1, 2, 4
       LIMIT LEAST(GREATEST(p_limit, 1), 500)) AS d;
$$;
COMMENT ON FUNCTION public.support_mail_due(integer, uuid[]) IS
  'Server command (AL-1806): messages to ask support_take_inbound_mail about again: first kept ones whose address has an inbox now, then older mail in review that names an address of a setup and is settled now, then those that wait for an answer of another owner, each oldest first. p_asked are the messages this run asked about already, so one that fails does not hold up the rest.';
REVOKE ALL ON FUNCTION public.support_mail_due(integer, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_mail_due(integer, uuid[]) TO service_role;

CREATE FUNCTION public.expire_support_mail(p_limit integer)
RETURNS integer LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_due record;
  v_ended integer := 0;
BEGIN
  FOR v_due IN
    SELECT c.tenant_id, c.inbound_email_id FROM private.support_address_mail AS c
     WHERE c.emptied_at IS NULL AND c.state <> 'delivered' AND c.expires_at <= pg_catalog.clock_timestamp()
       AND NOT EXISTS (
         SELECT FROM public.tenants AS o
          CROSS JOIN LATERAL private.support_kept_address(c) AS a (address)
          CROSS JOIN LATERAL private.support_address_inbox(c.tenant_id, a.address) AS i
          WHERE o.id = c.tenant_id AND o.status = 'active' AND a.address IS NOT NULL AND i.inbox_id IS NOT NULL)
     ORDER BY c.expires_at, c.inbound_email_id LIMIT LEAST(GREATEST(p_limit, 1), 1000)
  LOOP
    PERFORM 1 FROM public.email_inbound_messages AS m
     WHERE m.tenant_id = v_due.tenant_id AND m.id = v_due.inbound_email_id AND m.withdrawn_at IS NULL
       FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    UPDATE private.support_address_mail AS c
       SET state = CASE WHEN c.state IN ('held', 'waiting') THEN 'expired' ELSE c.state END,
           reason = CASE WHEN c.state IN ('held', 'waiting') AND NOT EXISTS (
                           SELECT FROM public.tenants AS o WHERE o.id = c.tenant_id AND o.status = 'active')
                         THEN 'organization_paused' ELSE c.reason END,
           emptied_at = pg_catalog.clock_timestamp()
     WHERE c.tenant_id = v_due.tenant_id AND c.inbound_email_id = v_due.inbound_email_id
       AND c.emptied_at IS NULL AND c.state <> 'delivered';
    CONTINUE WHEN NOT FOUND;
    UPDATE public.email_inbound_messages AS m
       SET from_email = 'unknown@example.invalid', subject = NULL, to_recipients = ARRAY[]::text[],
           cc_recipients = ARRAY[]::text[], bcc_recipients = ARRAY[]::text[], reply_to_addresses = NULL,
           payload = '{}'::jsonb, reply_kind = NULL, parsed_text = NULL, parsed_html = NULL,
           message_id_header = NULL, in_reply_to_header = NULL, references_headers = ARRAY[]::text[],
           routing_failure_dispatch_id = NULL
     WHERE m.tenant_id = v_due.tenant_id AND m.id = v_due.inbound_email_id;
    v_ended := v_ended + 1;
  END LOOP;
  RETURN v_ended;
END;
$$;
COMMENT ON FUNCTION public.expire_support_mail(integer) IS
  'Server command (AL-1806): removes the words of mail that Support kept for 14 days, at most 1,000 messages a run. The row stays and says so. Mail whose address has an inbox by now is delivered instead. The limit is a promise about privacy, so it also holds while the organization is paused; the reason then is organization_paused.';
REVOKE ALL ON FUNCTION public.expire_support_mail(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.expire_support_mail(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
