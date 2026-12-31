-- AL-1743. One prepared Support reply (ADR-0032, ADR-0218, REQ26-D04, REQ26-D37-R17). Until now
-- a reply was only recorded in Support Hub. This adds the way out by email: a private draft with
-- a revision, one command that takes exactly that draft, and the source the mail gateway asks
-- before each call. No reply leaves while SUPPORT_REPLY_SENDING_ENABLED is off.
--
-- Adds:
-- 1. public.email_inbound_messages.reply_to_addresses: the Reply-To of an incoming message, as
--    the provider lists it. NULL means that nobody looked. Then no reply is sent, because the
--    sender may have asked for answers somewhere else.
-- 2. The worker passes Reply-To with the body to inbound_email_record_dispatch_reply_body. The same
--    dispatch must own both writes. For mail without a dispatch the service role still has
--    inbound_email_record_reply_to(uuid, uuid, text[]).
-- 3. private.support_reply_drafts: what one person is writing in one conversation. One draft at
--    a time, with a revision, the message it answers, how many messages the person had seen
--    and the address they saw it go to, so a draft that is opened later still shows when it would
--    go to somebody else. Only its writer gets it back.
-- 4. private.support_reply_sends: one row per reply taken for sending, under the id of the draft
--    it took, so one draft can leave once. The gateway's source id is a UUID; Support's own ids
--    are text. It holds no address and no text, only the digest of the email that was reviewed.
--    A repeat with another digest is refused.
-- 5. support_reply_desk, support_save_reply_draft, support_prepare_reply and support_admit_reply,
--    authenticated staff who are active agents. The last one takes the draft, opens the sealed
--    mail, writes the message in the conversation and drops the draft, in one transaction. It
--    does not change the status, the assignee or a reminder. It answers with ids only, because
--    its caller may lose the conversation to Member Care before that answer arrives.
-- 6. private.mail_source_support_reply(uuid, uuid, uuid): the source of class support_reply for
--    private.frozen_mail_state. It checks again that the organization is active, that the writer
--    is live staff and an active agent, the name they may be known by outside, the reply address
--    and the way back. private.hold_support_reply_author(uuid, uuid) first locks the rows behind
--    the writer, for a call and for the taking, so a change to them comes before it or after it.
--    The recipient id of such a mail is the incoming message that is answered.
-- 7. The state of a reply in its conversation follows its line in the communication history. While
--    a call may have left and nobody knows, private.follow_support_reply_call() makes it sending
--    and not queued. A reply that did not arrive, or may not have, opens a resolved conversation,
--    once.
-- 8. What a handover to Member Care (20270357366577, AL-2899) does with replies.
--    private.end_replies_before_handover(uuid, text) ends the waiting ones, so none leaves
--    afterwards. private.follow_sealed_reply() carries later delivery facts to the sealed copy,
--    using the same delivery steps and private.support_reply_delivery_state as the live reply.
-- 9. private.keep_support_reply_id(public.email_send_logs, text): keeps the Message-ID that the
--    provider gave a reply, on the reply or on its sealed copy. Answers name it, so they reach the
--    conversation they belong to, in Support or with Member Care.
-- 10. inbound_email_answered_inbox(uuid, uuid), service_role: the inbox in which the conversation is
--    now that an incoming message answers. The worker asks it before it goes by the address, so an
--    answer to our reply reaches a conversation that has moved to another inbox. NULL when the
--    message names no single conversation.
--
-- Changes:
-- 1. private.record_mail_communication(): one history line for a Support reply, on the
--    conversation, by the staff member who sent it. It is patched from the definition in the
--    database, so later changes stay. Owner, attributes and grants do not change.
--    public.mail_delivery_apply_event(jsonb): it hands over that Message-ID. Patched the same way.
-- 2. tenant_guard.transfer_support_conversation(uuid, text): it ends the waiting replies before it
--    locks the conversation, and keeps the unsent drafts in the sealed record.
--    tenant_guard.sealed_care_intake(uuid, uuid, integer): a delayed reply counts as sent.
--    private.withdraw_sealed_mail(uuid, uuid): it also empties reply_to_addresses.
--    private.open_care_senders(uuid): an address that a sealed reply went to belongs to its
--    conversation, like one that wrote to it. All four are patched in the same way, each as its
--    owner.
-- 3. Two checks allow more: communication_events_reason_check (support_reply) and
--    support_messages_delivery_state_chk (delayed, not_sent, unknown, suppressed). The first is
--    extended from the definition in the database too, so reasons that other mail added stay.
--    Both are NOT VALID here; 20270357366782 validates them.
--
-- Locks, until COMMIT and in this order: ACCESS EXCLUSIVE on public.email_inbound_messages and
-- public.support_messages, SHARE ROW EXCLUSIVE on public.tenants, public.support_conversations and
-- auth.users for the keys of the new tables, SHARE on private.sealed_care_intake_messages for its
-- index, SHARE ROW EXCLUSIVE on public.email_events, public.email_send_logs and
-- private.mail_frozen_messages for their triggers, ACCESS EXCLUSIVE on public.communication_events.
-- An incoming message and a stored reply take the messages before the history too, and the mail
-- gateway the mail record before the sealed mail and the history.
-- Only the sealed messages are scanned, and there are few. Each wait is at most five seconds.
--
-- LOCK-REVIEWED: issue=AL-1743 The DO block that names public.communication_events replaces its reason check with the same list and one reason more, NOT VALID, so it reads no row. The lock is held until COMMIT, as listed above.
--
-- The running release calls none of the new commands. Its messages and history lines pass the
-- wider checks. It never writes the new column, so a message it reads refuses a reply by email.
-- It cannot read the four new states: one reply in such a state hides its whole conversation
-- there. So turn the switch on only when that release is no longer one to go back to.
--
-- How often and when the gateway calls again is its own rule (20270357366658, AL-897). This file
-- reads only how many calls it counted, so that rule can go down and up again while this one stays.
--
-- Recovery. This file runs in one transaction. A second run fails at ADD COLUMN (42701) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.support_reply_sends') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366781.
--
-- Grants: docs/security/function-execute-grants/al-1743-support-reply.md.
-- Down: rollback_20270357366781_al1743_support_reply.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.email_inbound_messages ADD COLUMN reply_to_addresses text[];
COMMENT ON COLUMN public.email_inbound_messages.reply_to_addresses IS
  'AL-1743: the Reply-To of the message as the provider lists it. Empty when it names none, NULL when nobody looked.';

ALTER TABLE public.support_messages
  DROP CONSTRAINT support_messages_delivery_state_chk;
ALTER TABLE public.support_messages
  ADD CONSTRAINT support_messages_delivery_state_chk
    CHECK (delivery_state IN (
      'draft', 'queued', 'stored', 'sending', 'sent', 'delayed', 'delivered', 'bounced', 'failed',
      'not_sent', 'unknown', 'suppressed'
    )) NOT VALID;

CREATE TABLE private.support_reply_drafts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  conversation_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  answers_message_id text,
  messages_seen integer NOT NULL CHECK (messages_seen >= 0),
  to_address text CHECK (pg_catalog.length(to_address) <= 320),
  body jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(body) = 'object'),
  with_signature boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, conversation_id, user_id),
  FOREIGN KEY (tenant_id, conversation_id)
    REFERENCES public.support_conversations (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX support_reply_drafts_user ON private.support_reply_drafts (user_id);
ALTER TABLE private.support_reply_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_reply_drafts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_reply_drafts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON private.support_reply_drafts TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_reply_drafts FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.support_reply_drafts IS
  'AL-1743: the reply one person is writing in one conversation. Private to its writer, and dropped when it is taken for sending.';

CREATE TABLE private.support_reply_sends (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  conversation_id text NOT NULL,
  answers_message_id text NOT NULL,
  user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  draft_revision integer NOT NULL CHECK (draft_revision > 0),
  reviewed_sha256 text NOT NULL CHECK (reviewed_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reopened_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id)
    REFERENCES public.support_conversations (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, answers_message_id)
    REFERENCES public.support_messages (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX support_reply_sends_conversation ON private.support_reply_sends (tenant_id, conversation_id);
CREATE INDEX support_reply_sends_answers ON private.support_reply_sends (tenant_id, answers_message_id);
CREATE INDEX support_reply_sends_user ON private.support_reply_sends (user_id);
ALTER TABLE private.support_reply_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_reply_sends FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_reply_sends FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.support_reply_sends TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_reply_sends FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
COMMENT ON TABLE private.support_reply_sends IS
  'AL-1743: one reply taken for sending, under the id of the draft it took. The mail record in public.email_send_logs names it as its source.';

-- The organization that public.mail_inbound_store would give an answer to: the only connected one
-- that proved this domain for receiving.
CREATE FUNCTION private.mail_return_address_proved(p_tenant_id uuid, p_address text)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT pg_catalog.array_agg(s.tenant_id) = ARRAY[p_tenant_id]
      FROM public.tenant_email_settings AS s
     WHERE s.is_connected
       AND private.mail_inbound_domain(s.default_from_email) = private.mail_inbound_domain(p_address)
       AND pg_catalog.lower(s.inbound_domain_proven) = private.mail_inbound_domain(p_address)), false);
END;
$$;
REVOKE ALL ON FUNCTION private.mail_return_address_proved(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_return_address_proved(uuid, text) TO tenant_guard;

-- The address in one From or Reply-To, or NULL when it names none or several, or one that cannot
-- be compared with the blocked addresses. A name in quotes may hold an address of its own.
CREATE FUNCTION private.mail_only_address(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN (
    SELECT pg_catalog.count(DISTINCT pg_catalog.lower(f.found[1]))
      FROM pg_catalog.regexp_matches(
        pg_catalog.regexp_replace(p_value, '"([^"\\]|\\.)*"', '', 'g'),
        '[^[:space:]<>(),;:"]+@[^[:space:]<>(),;:"]+', 'g') AS f(found)) = 1
     AND public.mail_suppression_key(p_value) IS NOT NULL
    THEN private.mail_bare_address(p_value) END;
$$;
REVOKE ALL ON FUNCTION private.mail_only_address(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_only_address(text) TO tenant_guard;

CREATE FUNCTION private.support_response_address(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS TABLE(email text, problem text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_from text;
  v_reply_to text[];
BEGIN
  SELECT m.from_email, m.reply_to_addresses INTO v_from, v_reply_to
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id;
  IF NOT FOUND THEN
    problem := 'no_email_to_answer';
  ELSIF v_reply_to IS NULL THEN
    problem := 'reply_address_unknown';
  ELSE
    email := CASE pg_catalog.cardinality(v_reply_to)
      WHEN 0 THEN private.mail_only_address(v_from)
      WHEN 1 THEN private.mail_only_address(v_reply_to[1]) END;
    IF email IS NULL OR pg_catalog.lower(email) = 'unknown@example.invalid' THEN
      problem := 'reply_address_unclear';
    ELSIF EXISTS (
      SELECT FROM (
        SELECT pg_catalog.unnest(ARRAY[i.inbound_address, i.from_address, i.reply_to_address])
          FROM public.support_inboxes AS i WHERE i.tenant_id = p_tenant_id
        UNION ALL
        SELECT pg_catalog.unnest(ARRAY[s.default_from_email, s.reply_to_email])
          FROM public.tenant_email_settings AS s WHERE s.tenant_id = p_tenant_id
        UNION ALL
        SELECT r.match_value
          FROM public.support_inbound_routes AS r
         WHERE r.tenant_id = p_tenant_id AND r.is_active AND r.scope IN ('recipient', 'alias')
      ) AS ours(address)
       WHERE pg_catalog.lower(private.mail_bare_address(ours.address)) = pg_catalog.lower(email)) THEN
      problem := 'reply_address_ours';
    END IF;
  END IF;
  IF problem IS NOT NULL THEN
    email := NULL;
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION private.support_response_address(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_response_address(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.support_return_address(p_tenant_id uuid, p_conversation_id text)
RETURNS TABLE(address text, ref text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT b.address,
         'inbox_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           pg_catalog.concat_ws(E'\x1f', i.id, b.address), 'UTF8')), 'hex')
    FROM public.support_conversations AS c
    JOIN public.support_inboxes AS i ON i.tenant_id = c.tenant_id AND i.id = c.inbox_id
    CROSS JOIN LATERAL (SELECT private.mail_bare_address(i.inbound_address) AS address) AS b
   WHERE c.tenant_id = p_tenant_id AND c.id = p_conversation_id
     AND private.mail_return_address_proved(p_tenant_id, b.address);
$$;
REVOKE ALL ON FUNCTION private.support_return_address(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_return_address(uuid, text) TO tenant_guard;

-- The active agent who writes, as the person outside may know them. A field worker who is staff too
-- and goes by another name in public, or must not be shown there, signs with that name or with
-- none, and without an address or a picture. The mark stands for that name.
CREATE FUNCTION private.support_reply_author(p_tenant_id uuid, p_user_id uuid)
RETURNS TABLE(id text, name text, title text, email text, avatar_url text, mark text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT a.id,
         CASE WHEN w.id IS NULL THEN a.name ELSE w.name END,
         a.title,
         CASE WHEN w.id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL THEN a.avatar_url END,
         'worker_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           w.id::text || COALESCE(w.name, ''), 'UTF8')), 'hex')
    FROM public.support_agents AS a
    LEFT JOIN LATERAL (
      SELECT k.id, private.worker_public_name_in_tenant(k.tenant_id, k.id) AS name
        FROM public.account_links AS l
        JOIN public.missionaries AS k ON k.tenant_id = l.tenant_id AND k.party_id = l.party_id
        JOIN public.parties AS p ON p.tenant_id = k.tenant_id AND p.id = k.party_id
       WHERE l.tenant_id = a.tenant_id AND l.user_id = a.user_id
         AND (p.security_level IN ('standard', 'sensitive') AND NOT p.do_not_publish
              AND NULLIF(pg_catalog.btrim(p.public_alias), '') IS NULL) IS NOT TRUE) AS w ON true
   WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id AND a.is_active
   ORDER BY a.id
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.support_reply_author(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reply_author(uuid, uuid) TO tenant_guard;

-- Holds what lets this person write, and the name they may be known by outside, until the caller's
-- transaction ends: the organization, the links of their login, their membership, the agent and the
-- Party behind them, in the order an account claim takes them. A change to one of these waits for
-- the call that was allowed before it, or stops it. Answers why they may not write, or NULL.
CREATE FUNCTION private.hold_support_reply_author(p_tenant_id uuid, p_user_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'tenant_guard: another tenant is set' USING ERRCODE = '42501';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RETURN 'tenant_inactive';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::text || ':' || p_user_id::text));
  PERFORM FROM authz.memberships AS g
    WHERE g.tenant_id = p_tenant_id AND g.user_id = p_user_id AND g.role = 'staff'
      AND g.is_active AND g.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'author_inactive';
  END IF;
  PERFORM FROM public.support_agents AS a
    WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id AND a.is_active
      FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'author_inactive';
  END IF;
  PERFORM FROM public.account_links AS l
    JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
    WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id
      FOR SHARE;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.hold_support_reply_author(uuid, uuid) IS
  'Locks what lets this person send a Support reply until the transaction ends, and says why they may not (AL-1743). EXECUTE for tenant_guard only.';
REVOKE ALL ON FUNCTION private.hold_support_reply_author(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_support_reply_author(uuid, uuid) TO tenant_guard;

-- The gateway asks this before it locks the mail record. What is read here is read after the locks.
CREATE FUNCTION private.mail_source_support_reply(p_tenant_id uuid, p_source_id uuid, p_recipient_id uuid)
RETURNS TABLE(withhold text, recipient_ref text, profile_ref text, email text, group_id uuid)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_reply record;
  v_problem text;
BEGIN
  SELECT r.conversation_id, r.user_id, m.inbound_email_id INTO v_reply
    FROM private.support_reply_sends AS r
    JOIN public.support_messages AS m ON m.tenant_id = r.tenant_id AND m.id = r.answers_message_id
   WHERE r.tenant_id = p_tenant_id AND r.id = p_source_id AND m.inbound_email_id = p_recipient_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_problem := private.hold_support_reply_author(p_tenant_id, v_reply.user_id);

  RETURN QUERY
  SELECT CASE
           WHEN v_problem IS NOT NULL THEN v_problem
           WHEN t.problem IS NOT NULL THEN t.problem
           WHEN b.ref IS NULL THEN 'return_route_missing'
         END,
         'inbound_' || v_reply.inbound_email_id::text, pg_catalog.concat_ws(':', b.ref, a.mark), t.email, NULL::uuid
    FROM private.support_response_address(p_tenant_id, v_reply.inbound_email_id) AS t
    LEFT JOIN LATERAL private.support_return_address(p_tenant_id, v_reply.conversation_id) AS b ON true
    LEFT JOIN LATERAL private.support_reply_author(p_tenant_id, v_reply.user_id) AS a ON true;
END;
$$;
REVOKE ALL ON FUNCTION private.mail_source_support_reply(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_source_support_reply(uuid, uuid, uuid) TO tenant_guard;

-- What a reply in this conversation would answer now, where it would go and what stands in its way.
-- It answers the newest message that a person wrote, automatic mail only when nobody did, and never
-- a delivery report. The count is of all messages but notes and drafts, a colleague's reply too.
CREATE FUNCTION private.support_reply_target(p_tenant_id uuid, p_conversation_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_message record;
  v_seen integer;
  v_mail record;
  v_address record;
  v_return record;
  v_sender record;
  v_consent jsonb;
  v_problem text;
BEGIN
  SELECT m.id, m.inbound_email_id, m.posted_at INTO v_message
    FROM public.support_messages AS m
    LEFT JOIN public.email_inbound_messages AS e ON e.tenant_id = m.tenant_id AND e.id = m.inbound_email_id
   WHERE m.tenant_id = p_tenant_id AND m.conversation_id = p_conversation_id
     AND m.direction = 'inbound' AND NOT m.is_private
     AND e.reply_kind IS DISTINCT FROM 'delivery_report'
   ORDER BY e.reply_kind IS NOT DISTINCT FROM 'automatic', m.created_at DESC, m.id DESC
   LIMIT 1;
  SELECT pg_catalog.count(*) INTO v_seen
    FROM public.support_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.conversation_id = p_conversation_id
     AND NOT m.is_private AND m.delivery_state <> 'draft';
  SELECT m.from_email, m.subject, m.message_id_header, m.references_headers,
         m.to_recipients || m.cc_recipients AS others INTO v_mail
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_message.inbound_email_id;
  SELECT * INTO v_address FROM private.support_response_address(p_tenant_id, v_message.inbound_email_id);
  SELECT * INTO v_return FROM private.support_return_address(p_tenant_id, p_conversation_id);
  SELECT s.default_from_email, s.default_from_name INTO v_sender
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id AND s.is_connected
     AND s.default_from_email <> '' AND s.default_from_name <> '' AND s.resend_api_key_encrypted <> '';

  v_problem := CASE
    WHEN v_address.problem IS NOT NULL THEN v_address.problem
    WHEN v_sender.default_from_email IS NULL THEN 'sender_not_ready'
    WHEN v_return.ref IS NULL THEN 'return_route_missing'
  END;
  IF v_problem IS NULL THEN
    v_consent := private.mail_restriction(p_tenant_id, v_address.email, false, NULL);
    IF (v_consent->>'allowed')::boolean IS NOT TRUE THEN
      v_problem := COALESCE(v_consent->>'reason', 'suppressed');
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'message_id', v_message.id,
    'messages_seen', v_seen,
    'posted_at', v_message.posted_at,
    'recipient_id', v_message.inbound_email_id,
    'to', v_address.email,
    'from', private.mail_bare_address(v_mail.from_email),
    'others', (
      SELECT pg_catalog.count(DISTINCT pg_catalog.lower(COALESCE(private.mail_bare_address(o.value), o.value)))
        FROM pg_catalog.unnest(v_mail.others) AS o(value)
       WHERE pg_catalog.lower(COALESCE(private.mail_bare_address(o.value), o.value))
             IS DISTINCT FROM pg_catalog.lower(v_address.email)
         AND NOT EXISTS (SELECT FROM public.support_inboxes AS i
               WHERE i.tenant_id = p_tenant_id
                 AND pg_catalog.lower(i.inbound_address) = pg_catalog.lower(private.mail_bare_address(o.value)))),
    'subject', v_mail.subject,
    'in_reply_to', v_mail.message_id_header,
    'references', pg_catalog.to_jsonb(v_mail.references_headers),
    'sender_email', v_sender.default_from_email,
    'sender_name', v_sender.default_from_name,
    'reply_to', v_return.address,
    'recipient_ref', 'inbound_' || v_message.inbound_email_id::text,
    'profile_ref', v_return.ref,
    'problem', v_problem);
END;
$$;
REVOKE ALL ON FUNCTION private.support_reply_target(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reply_target(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_reply_refused(p_code text)
RETURNS void LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'support_reply_refused' USING ERRCODE = '55000', DETAIL = p_code;
END;
$$;
REVOKE ALL ON FUNCTION private.support_reply_refused(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reply_refused(text) TO tenant_guard;

-- Only ids. The caller may wait for the mail service with this answer, and lose access meanwhile.
CREATE FUNCTION private.support_reply_answer(p_tenant_id uuid, p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'conversation_id', m.conversation_id, 'message_id', m.id, 'mail_id', m.outbound_send_log_id)
    FROM private.support_reply_sends AS r
    JOIN public.support_messages AS m ON m.tenant_id = r.tenant_id AND m.id = 'msg-reply-' || r.id::text
   WHERE r.tenant_id = p_tenant_id AND r.id = p_id;
$$;
REVOKE ALL ON FUNCTION private.support_reply_answer(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reply_answer(uuid, uuid) TO tenant_guard;

-- The one check before a reply is prepared, and again when it is taken. It holds the conversation
-- and the draft until the caller's transaction ends. A repeat gets its first answer only for the
-- same draft and the same reviewed email, so no answer stands for an email nobody took.
CREATE FUNCTION private.support_reply_ready(
  p_tenant_id uuid,
  p_user_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_reviewed_sha256 text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_agent record;
  v_conversation record;
  v_sent record;
  v_draft record;
  v_target jsonb;
BEGIN
  IF p_draft_id IS NULL OR p_revision IS NULL THEN
    RAISE EXCEPTION 'support_reply_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT c.id, c.subject, c.external_contact_name, c.external_contact_email INTO v_conversation
    FROM public.support_conversations AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_conversation_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- Read after the wait above, like everything below it.
  SELECT * INTO v_agent FROM private.support_reply_author(p_tenant_id, p_user_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  SELECT r.conversation_id, r.user_id, r.draft_revision, r.reviewed_sha256 INTO v_sent
    FROM private.support_reply_sends AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_draft_id;
  IF FOUND THEN
    IF (v_sent.conversation_id, v_sent.user_id, v_sent.draft_revision, v_sent.reviewed_sha256)
       IS DISTINCT FROM (p_conversation_id, p_user_id, p_revision, p_reviewed_sha256) THEN
      PERFORM private.support_reply_refused('draft_sent');
    END IF;
    RETURN pg_catalog.jsonb_build_object('answer', private.support_reply_answer(p_tenant_id, p_draft_id));
  END IF;

  SELECT d.revision, d.answers_message_id, d.messages_seen, d.body, d.with_signature INTO v_draft
    FROM private.support_reply_drafts AS d
   WHERE d.tenant_id = p_tenant_id AND d.id = p_draft_id
     AND d.conversation_id = p_conversation_id AND d.user_id = p_user_id
     FOR UPDATE;
  IF NOT FOUND OR v_draft.revision <> p_revision THEN
    PERFORM private.support_reply_refused('draft_changed');
  END IF;

  v_target := private.support_reply_target(p_tenant_id, p_conversation_id);
  IF (v_target->>'message_id', (v_target->>'messages_seen')::integer)
     IS DISTINCT FROM (v_draft.answers_message_id, v_draft.messages_seen) THEN
    PERFORM private.support_reply_refused('newer_message');
  END IF;
  IF v_target->>'problem' IS NOT NULL THEN
    PERFORM private.support_reply_refused(v_target->>'problem');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'target', v_target || pg_catalog.jsonb_build_object(
      'profile_ref', pg_catalog.concat_ws(':', v_target->>'profile_ref', v_agent.mark)),
    'body', v_draft.body,
    'with_signature', v_draft.with_signature,
    'agent', pg_catalog.jsonb_build_object(
      'id', v_agent.id, 'name', v_agent.name, 'title', v_agent.title, 'email', v_agent.email,
      'avatar_url', v_agent.avatar_url),
    'conversation', pg_catalog.jsonb_build_object(
      'subject', v_conversation.subject, 'name', v_conversation.external_contact_name,
      'email', v_conversation.external_contact_email));
END;
$$;
REVOKE ALL ON FUNCTION private.support_reply_ready(uuid, uuid, text, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reply_ready(uuid, uuid, text, uuid, integer, text) TO tenant_guard;

CREATE FUNCTION private.record_support_reply_mail(p_log public.email_send_logs)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.communication_events (
    tenant_id, recipient_kind, recipient_conversation_id, direction, channel, kind, reason, status,
    occurred_at, email_send_log_id, retention_class, actor_kind, actor_user_id, correlation_id,
    idempotency_key, consent_snapshot
  )
  SELECT p_log.tenant_id, 'support_conversation', r.conversation_id, 'outbound', 'email', 'support_message',
         p_log.purpose, CASE p_log.status WHEN 'pending' THEN 'queued' ELSE p_log.status END,
         p_log.requested_at, p_log.id, 'operational', 'staff', r.user_id, p_log.correlation_id::uuid,
         'email/' || p_log.id::text, private.mail_consent_snapshot(p_log)
    FROM private.support_reply_sends AS r
   WHERE r.tenant_id = p_log.tenant_id AND r.id = p_log.source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_reply_not_found' USING ERRCODE = '23503';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.record_support_reply_mail(public.email_send_logs)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim',$old$;
  after_text constant text := $new$    WHEN 'support_reply' THEN
      PERFORM private.record_support_reply_mail(NEW);
      RETURN NULL;
    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim',$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

-- Every step of the mail gateway takes the mail record first and the conversation last. A handover
-- calls this before it locks the conversation, so the two cannot wait for each other. A reply whose
-- call may have begun ends as unknown; the provider can still say that it was sent.
CREATE FUNCTION private.end_replies_before_handover(p_tenant_id uuid, p_conversation_id text)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'tenant_guard: another tenant is set' USING ERRCODE = '42501';
  END IF;
  PERFORM l.id
     FROM private.support_reply_sends AS r
     JOIN public.email_send_logs AS l
       ON l.tenant_id = r.tenant_id AND l.idempotency_key = 'support-reply/' || r.id::text
    WHERE r.tenant_id = p_tenant_id AND r.conversation_id = p_conversation_id
    ORDER BY l.id
      FOR UPDATE OF l;
  UPDATE public.email_send_logs AS l
     SET status = CASE WHEN f.answered < f.calls OR f.unanswered > 0 THEN 'unknown' ELSE 'not_sent' END,
         error_code = CASE WHEN f.answered < f.calls OR f.unanswered > 0 THEN 'outcome_unknown' ELSE 'conversation_transferred' END,
         error_message = NULL
    FROM private.support_reply_sends AS r
    JOIN private.mail_frozen_messages AS f ON f.tenant_id = r.tenant_id
   WHERE r.tenant_id = p_tenant_id AND r.conversation_id = p_conversation_id
     AND l.tenant_id = r.tenant_id AND l.idempotency_key = 'support-reply/' || r.id::text
     AND f.send_log_id = l.id AND l.status IN ('pending', 'submitting');
END;
$$;
COMMENT ON FUNCTION private.end_replies_before_handover(uuid, text) IS
  'Ends the replies of this conversation that still wait, before it is handed to Member Care, and with them their sealed text (AL-1743). EXECUTE for tenant_guard only.';
REVOKE ALL ON FUNCTION private.end_replies_before_handover(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.end_replies_before_handover(uuid, text) TO tenant_guard;

CREATE INDEX sealed_care_intake_messages_reply_mail
  ON private.sealed_care_intake_messages (tenant_id, (original #>> '{message,outbound_send_log_id}'))
  WHERE kind = 'reply';

-- An answer comes from the address we wrote to, which need not be one that wrote before. It belongs
-- with the sealed conversation even when it names only our Message-ID and the provider has not told
-- us that yet. After Member Care closed the conversation, that id alone would bring an answer back,
-- so until it is known an answer that names an unknown message is kept with Member Care too.
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.open_care_senders(uuid)'::regprocedure);
  before_text constant text := $old$ AND i.closed_at IS NULL AND c.closed_at IS NULL;
$old$;
  after_text constant text := $new$ AND i.closed_at IS NULL AND c.closed_at IS NULL
  UNION ALL
  SELECT private.mail_sender(written_to.email),
         CASE WHEN i.closed_at IS NULL AND c.closed_at IS NULL THEN i.subject END
    FROM private.sealed_care_intake_messages AS m
    JOIN private.sealed_care_intakes AS i ON i.tenant_id = m.tenant_id AND i.id = m.intake_id
    LEFT JOIN private.sealed_care_cases AS c ON c.tenant_id = i.tenant_id AND c.id = i.case_id
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(
      CASE pg_catalog.jsonb_typeof(m.original #> '{message,email_headers,to}')
        WHEN 'array' THEN m.original #> '{message,email_headers,to}' ELSE '[]'::jsonb END) AS written_to(email)
   WHERE m.tenant_id = p_tenant_id AND m.kind = 'reply'
     AND m.original #>> '{message,outbound_send_log_id}' IS NOT NULL
     AND m.original #>> '{message,delivery_state}' NOT IN ('not_sent', 'failed', 'suppressed')
     AND (m.message_id_header IS NULL OR (i.closed_at IS NULL AND c.closed_at IS NULL));
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.open_care_senders(uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

-- The history keeps the first final fact and the first that contradicts it. Mail that came back
-- did not arrive. Mail that was delivered did, whatever failure was reported beside it.
CREATE FUNCTION private.support_reply_delivery_state(p_status text, p_conflict text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT CASE
    WHEN 'bounced' IN (p_status, p_conflict) THEN 'bounced'
    WHEN 'delivered' IN (p_status, p_conflict) THEN 'delivered'
    ELSE p_status
  END;
$$;
REVOKE ALL ON FUNCTION private.support_reply_delivery_state(text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.follow_sealed_reply()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mail uuid;
  v_fact text;
  v_reply record;
  v_step text;
BEGIN
  IF TG_TABLE_NAME = 'email_events' THEN
    SELECT l.id INTO v_mail
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.resend_message_id = NEW.resend_message_id
       AND l.purpose = 'support_reply';
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_fact := CASE NEW.event_type
      WHEN 'email.delivery_delayed' THEN 'delayed'
      ELSE pg_catalog.split_part(NEW.event_type, '.', 2)
    END;
  ELSE
    v_mail := NEW.id;
    v_fact := NEW.status;
  END IF;

  FOR v_reply IN
    SELECT m.id, m.intake_id, m.original, m.original #>> '{message,delivery_state}' AS state
      FROM private.sealed_care_intake_messages AS m
     WHERE m.tenant_id = NEW.tenant_id AND m.kind = 'reply'
       AND m.original #>> '{message,outbound_send_log_id}' = v_mail::text
       AND NOT (m.original ? 'delivery_conflict')
       FOR UPDATE
  LOOP
    v_step := private.communication_delivery_step(v_reply.state, v_fact);
    IF v_step = 'keep' THEN
      CONTINUE;
    END IF;
    IF v_step = 'conflict' THEN
      -- A conflict from before handover is already in the sealed history. Keep the first pair
      -- when it forms afterwards too, so a third fact cannot change the answer.
      IF EXISTS (
        SELECT FROM private.sealed_care_intakes AS i
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(i.support_record->'history') AS e
         WHERE i.tenant_id = NEW.tenant_id AND i.id = v_reply.intake_id
           AND e->>'email_send_log_id' = v_mail::text AND e->>'delivery_conflict' IS NOT NULL
      ) THEN
        CONTINUE;
      END IF;
      v_reply.original := v_reply.original || pg_catalog.jsonb_build_object(
        'delivery_conflict', pg_catalog.jsonb_build_array(v_reply.state, v_fact));
      v_step := private.support_reply_delivery_state(v_reply.state, v_fact);
    END IF;

    UPDATE private.sealed_care_intake_messages AS m
       SET original = pg_catalog.jsonb_set(
             v_reply.original, '{message,delivery_state}', pg_catalog.to_jsonb(v_step))
     WHERE m.tenant_id = NEW.tenant_id AND m.id = v_reply.id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.follow_sealed_reply() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- As in advance_mail_communication, the log tells us how a call ended. Once it has a provider
-- id, the reports themselves carry the evidence, even when the log's status stays the same.
CREATE TRIGGER follow_sealed_reply_event
  AFTER INSERT ON public.email_events
  FOR EACH ROW WHEN (NEW.event_type IN (
    'email.sent', 'email.delivery_delayed', 'email.delivered', 'email.failed',
    'email.bounced', 'email.suppressed', 'email.complained'))
  EXECUTE FUNCTION private.follow_sealed_reply();

CREATE TRIGGER follow_sealed_reply
  AFTER UPDATE OF status ON public.email_send_logs
  FOR EACH ROW WHEN (NEW.purpose = 'support_reply' AND OLD.resend_message_id IS NULL
    AND NEW.status IS DISTINCT FROM OLD.status
    AND NEW.status IN ('sent', 'failed', 'unknown', 'not_sent', 'suppressed'))
  EXECUTE FUNCTION private.follow_sealed_reply();

-- The provider's own id is not the one an answer names. Its signed reports carry both.
CREATE FUNCTION private.keep_support_reply_id(p_log public.email_send_logs, p_message_id text)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF p_log.purpose IS DISTINCT FROM 'support_reply'
     OR (p_message_id ~ '^<[^<>[:space:]]+>$' AND pg_catalog.octet_length(p_message_id) <= 998) IS NOT TRUE THEN
    RETURN;
  END IF;
  UPDATE public.support_messages AS m
     SET email_headers = m.email_headers || pg_catalog.jsonb_build_object('messageId', p_message_id)
   WHERE m.tenant_id = p_log.tenant_id AND m.id = 'msg-reply-' || p_log.source_id::text
     AND m.email_headers->>'messageId' IS NULL;
  UPDATE private.sealed_care_intake_messages AS m
     SET message_id_header = p_message_id
   WHERE m.tenant_id = p_log.tenant_id AND m.kind = 'reply'
     AND m.original #>> '{message,outbound_send_log_id}' = p_log.id::text
     AND m.message_id_header IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.keep_support_reply_id(public.email_send_logs, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_apply_event(jsonb)'::regprocedure);
  before_text constant text := $old$  v_suppression_type := CASE v_type
$old$;
  after_text constant text := $new$  PERFORM private.keep_support_reply_id(v_row, p_event->>'rfc_message_id');

  v_suppression_type := CASE v_type
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_apply_event(jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.withdraw_sealed_mail(uuid, uuid)'::regprocedure);
  before_text constant text := $old$         bcc_recipients = '{}'::TEXT[],
$old$;
  after_text constant text := $new$         bcc_recipients = '{}'::TEXT[],
         reply_to_addresses = NULL,
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.withdraw_sealed_mail(uuid, uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION private.follow_support_reply()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reply uuid;
  v_state text := private.support_reply_delivery_state(NEW.status, NEW.delivery_conflict);
BEGIN
  SELECT l.source_id INTO v_reply
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.email_send_log_id;
  UPDATE public.support_messages AS m
     SET delivery_state = v_state
   WHERE m.tenant_id = NEW.tenant_id AND m.id = 'msg-reply-' || v_reply::text;
  IF v_state NOT IN ('failed', 'unknown', 'not_sent', 'suppressed', 'bounced') THEN
    RETURN NULL;
  END IF;

  UPDATE public.support_conversations AS c
     SET status = 'open', resolved_at = NULL, updated_at = pg_catalog.now()
    FROM private.support_reply_sends AS r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = v_reply AND r.reopened_at IS NULL
     AND c.tenant_id = r.tenant_id AND c.id = r.conversation_id AND c.status = 'resolved';
  IF FOUND THEN
    UPDATE private.support_reply_sends AS r
       SET reopened_at = pg_catalog.clock_timestamp()
     WHERE r.tenant_id = NEW.tenant_id AND r.id = v_reply;
    INSERT INTO public.support_audit_log (tenant_id, conversation_id, verb, body, metadata)
    VALUES (
      NEW.tenant_id, NEW.recipient_conversation_id, 'reply_reopened',
      'Opened again: a reply did not arrive, or may not have.',
      pg_catalog.jsonb_build_object('messageId', 'msg-reply-' || v_reply::text, 'deliveryState', v_state));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.follow_support_reply() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The history says queued until an answer settles the mail. Here a reply that was handed to the mail
-- service, and may have left, is told apart from one that only waits.
CREATE FUNCTION private.follow_support_reply_call()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.support_messages AS m
     SET delivery_state = CASE WHEN NEW.answered < NEW.calls OR NEW.unanswered > 0 THEN 'sending' ELSE 'queued' END
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.send_log_id AND l.purpose = 'support_reply'
     AND m.tenant_id = l.tenant_id AND m.id = 'msg-reply-' || l.source_id::text
     AND m.delivery_state IN ('queued', 'sending');
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.follow_support_reply_call() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER follow_support_reply_call
  AFTER UPDATE OF calls, answered, unanswered ON private.mail_frozen_messages
  FOR EACH ROW WHEN ((NEW.answered < NEW.calls OR NEW.unanswered > 0)
    IS DISTINCT FROM (OLD.answered < OLD.calls OR OLD.unanswered > 0))
  EXECUTE FUNCTION private.follow_support_reply_call();

-- Other mail adds its own reason to this list, so it is extended as it stands in the database.
DO $edit$
DECLARE
  source text := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid)
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.communication_events'::regclass
       AND c.conname = 'communication_events_reason_check'
  );
BEGIN
  IF pg_catalog.strpos(source, '''support_reply''::text') > 0 THEN
    RETURN;
  END IF;
  IF (source ~ '^CHECK \(\(reason = ANY \(ARRAY\[[^]]+\]\)\)\)( NOT VALID)?$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected definition of communication_events_reason_check';
  END IF;
  EXECUTE 'ALTER TABLE public.communication_events DROP CONSTRAINT communication_events_reason_check, '
    || 'ADD CONSTRAINT communication_events_reason_check '
    || pg_catalog.regexp_replace(
         source, '\]\)\)\)( NOT VALID)?$', ', ''support_reply''::text]))) NOT VALID');
END $edit$;

CREATE TRIGGER follow_support_reply
  AFTER UPDATE OF status, delivery_conflict ON public.communication_events
  FOR EACH ROW WHEN (NEW.reason = 'support_reply'
    AND (NEW.status, NEW.delivery_conflict) IS DISTINCT FROM (OLD.status, OLD.delivery_conflict))
  EXECUTE FUNCTION private.follow_support_reply();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('tenant_guard.transfer_support_conversation(uuid, text)',
       $old$  SELECT c.* INTO v_conversation
$old$,
       $new$  PERFORM private.end_replies_before_handover(v_ctx.tenant_id, p_conversation_id);

  SELECT c.* INTO v_conversation
$new$),
      ('tenant_guard.transfer_support_conversation(uuid, text)',
       $old$      'labels', (
$old$,
       $new$      'reply_drafts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) ORDER BY d.created_at, d.id), '[]'::JSONB)
          FROM private.support_reply_drafts AS d
         WHERE d.tenant_id = v_ctx.tenant_id AND d.conversation_id = v_conversation.id
      ),
      'labels', (
$new$),
      ('tenant_guard.sealed_care_intake(uuid, uuid, integer)',
       $old$IN ('sent', 'delivered')$old$,
       $new$IN ('sent', 'delayed', 'delivered')$new$)
    ) AS e(signature, before_text, after_text)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.before_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.before_text, edit.after_text);
  END LOOP;
END $edit$;

CREATE FUNCTION tenant_guard.inbound_email_record_reply_to(
  p_tenant_id uuid,
  p_inbound_email_id uuid,
  p_reply_to text[]
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_updated boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF p_reply_to IS NULL OR pg_catalog.array_position(p_reply_to, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'inbound_reply_to_invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.email_inbound_messages AS m
     SET reply_to_addresses = p_reply_to
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id;
  v_updated := FOUND;
  RETURN pg_catalog.jsonb_build_object('updated', v_updated);
END;
$$;
COMMENT ON FUNCTION tenant_guard.inbound_email_record_reply_to(uuid, uuid, text[]) IS
  'Worker entry (AL-1743): stores the Reply-To of an incoming message as the provider lists it.';
REVOKE ALL ON FUNCTION tenant_guard.inbound_email_record_reply_to(uuid, uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.inbound_email_record_reply_to(uuid, uuid, text[]) TO service_role;

-- Keep inbound_email_record_dispatch_body for workers that have not learned to read Reply-To yet.
-- Lock in the same order as 20270357366679. The body command may immediately seal and
-- withdraw this message, so store the address before calling it, in the same transaction.
CREATE FUNCTION tenant_guard.inbound_email_record_dispatch_reply_body(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_status text,
  p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text,
  p_in_reply_to_header text, p_references_headers text[], p_error text, p_reply_to text[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  available boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  available := p_status ~ '^((human|automatic|delivery_report):)?available$';
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, available OR p_status = 'failed');
  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
    RETURN '{"outcome":"superseded"}'::jsonb;
  END IF;
  IF pg_catalog.array_position(p_reply_to, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'inbound_reply_to_invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.email_inbound_messages AS m
     SET reply_to_addresses = p_reply_to
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
     AND m.body_retrieval_status <> 'available'
     AND (available OR (p_status ~ '^((human|automatic|delivery_report):)?attempt_failed$'
                        AND m.body_retrieval_status IN ('pending', 'processing')));
  RETURN tenant_guard.inbound_email_record_body(
    p_tenant_id, p_inbound_email_id, p_status, p_attempts, p_parsed_text, p_parsed_html,
    p_message_id_header, p_in_reply_to_header, p_references_headers, p_error
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[]) TO service_role;

-- The same rule as in tenant_guard.inbound_email_route_to_support_hub, which takes such a message
-- into its conversation only in the inbox that the worker names.
CREATE FUNCTION tenant_guard.inbound_email_answered_inbox(
  p_tenant_id uuid,
  p_inbound_email_id uuid
)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ids text[];
  v_threads text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT private.mail_reply_ids(ARRAY[i.in_reply_to_header] || i.references_headers) INTO v_ids
    FROM public.email_inbound_messages AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = p_inbound_email_id;
  v_threads := ARRAY(
    SELECT DISTINCT m.conversation_id
      FROM public.support_messages AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.email_headers ? 'messageId'
       AND m.email_headers ->> 'messageId' = ANY (v_ids)
     LIMIT 2
  );
  RETURN (
    SELECT c.inbox_id FROM public.support_conversations AS c
     WHERE c.tenant_id = p_tenant_id AND c.id = v_threads[1]
       AND pg_catalog.cardinality(v_threads) = 1
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.inbound_email_answered_inbox(uuid, uuid) IS
  'Worker entry (AL-1743): the inbox of the one Support conversation that an incoming message answers.';
REVOKE ALL ON FUNCTION tenant_guard.inbound_email_answered_inbox(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.inbound_email_answered_inbox(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.support_reply_desk(p_tenant_id uuid, p_conversation_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_draft jsonb;
  v_agent jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF NOT EXISTS (SELECT FROM public.support_conversations AS c
        WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id) THEN
    RAISE EXCEPTION 'support_conversation_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
           'id', d.id, 'revision', d.revision, 'answers_message_id', d.answers_message_id,
           'messages_seen', d.messages_seen, 'to_address', d.to_address, 'body', d.body, 'with_signature', d.with_signature,
           'updated_at', d.updated_at) INTO v_draft
    FROM private.support_reply_drafts AS d
   WHERE d.tenant_id = v_ctx.tenant_id AND d.conversation_id = p_conversation_id AND d.user_id = v_ctx.actor_id;
  SELECT pg_catalog.jsonb_build_object('name', a.name, 'title', a.title, 'email', a.email) INTO v_agent
    FROM private.support_reply_author(v_ctx.tenant_id, v_ctx.actor_id) AS a;
  RETURN pg_catalog.jsonb_build_object(
    'target', private.support_reply_target(v_ctx.tenant_id, p_conversation_id) - 'recipient_ref' - 'profile_ref',
    'agent', v_agent,
    'draft', v_draft);
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_reply_desk(uuid, text) IS
  'Human command (AL-1743): what a reply here would answer, where it would go, how the caller would sign it, and their own draft.';
REVOKE ALL ON FUNCTION tenant_guard.support_reply_desk(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_reply_desk(uuid, text) TO authenticated;

CREATE FUNCTION tenant_guard.support_save_reply_draft(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_answers_message_id text,
  p_messages_seen integer,
  p_to_address text,
  p_body jsonb,
  p_with_signature boolean
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_draft private.support_reply_drafts%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, false);
  IF p_draft_id IS NULL OR p_revision IS NULL OR p_revision < 0 OR p_messages_seen IS NULL
     OR pg_catalog.length(p_to_address) > 320 OR p_with_signature IS NULL
     OR pg_catalog.jsonb_typeof(p_body) IS DISTINCT FROM 'object'
     OR pg_catalog.octet_length(p_body::text) > 1000000 THEN
    RAISE EXCEPTION 'support_reply_invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT FROM public.support_agents AS a
        WHERE a.tenant_id = v_ctx.tenant_id AND a.user_id = v_ctx.actor_id AND a.is_active) THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT FROM public.support_conversations AS c
        WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id) THEN
    RAISE EXCEPTION 'support_conversation_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_draft
    FROM private.support_reply_drafts AS d
   WHERE d.tenant_id = v_ctx.tenant_id AND d.conversation_id = p_conversation_id AND d.user_id = v_ctx.actor_id
     FOR UPDATE;
  IF NOT FOUND THEN
    -- Read after the wait above: a reply that took this draft has committed by now.
    IF EXISTS (SELECT FROM private.support_reply_sends AS r
          WHERE r.tenant_id = v_ctx.tenant_id AND r.id = p_draft_id) THEN
      PERFORM private.support_reply_refused('draft_sent');
    ELSIF p_revision <> 0 THEN
      PERFORM private.support_reply_refused('draft_changed');
    END IF;
    INSERT INTO private.support_reply_drafts (
      tenant_id, id, conversation_id, user_id, answers_message_id, messages_seen, to_address, body,
      with_signature)
    VALUES (
      v_ctx.tenant_id, p_draft_id, p_conversation_id, v_ctx.actor_id, p_answers_message_id, p_messages_seen,
      p_to_address, p_body, p_with_signature)
    ON CONFLICT DO NOTHING
    RETURNING * INTO v_draft;
    IF NOT FOUND THEN
      PERFORM private.support_reply_refused('draft_changed');
    END IF;
  ELSIF v_draft.id = p_draft_id AND v_draft.revision = p_revision THEN
    UPDATE private.support_reply_drafts AS d
       SET revision = d.revision + 1, answers_message_id = p_answers_message_id, messages_seen = p_messages_seen,
           to_address = p_to_address, body = p_body, with_signature = p_with_signature, updated_at = pg_catalog.clock_timestamp()
     WHERE d.tenant_id = v_ctx.tenant_id AND d.id = p_draft_id
    RETURNING * INTO v_draft;
  ELSIF v_draft.id <> p_draft_id OR v_draft.revision <> p_revision + 1
     OR (v_draft.answers_message_id, v_draft.messages_seen, v_draft.to_address, v_draft.body, v_draft.with_signature)
        IS DISTINCT FROM (p_answers_message_id, p_messages_seen, p_to_address, p_body, p_with_signature) THEN
    PERFORM private.support_reply_refused('draft_changed');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_draft.id, 'revision', v_draft.revision, 'updated_at', v_draft.updated_at);
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean) IS
  'Human command (AL-1743): keeps the caller''s own reply draft. A save over a newer revision, or of a draft that was sent, is refused.';
REVOKE ALL ON FUNCTION tenant_guard.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean)
  TO authenticated;

CREATE FUNCTION tenant_guard.support_prepare_reply(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_reviewed_sha256 text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  RETURN private.support_reply_ready(
    v_ctx.tenant_id, v_ctx.actor_id, p_conversation_id, p_draft_id, p_revision, p_reviewed_sha256);
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_prepare_reply(uuid, text, uuid, integer, text) IS
  'Human command (AL-1743): answers what the server needs to prepare this exact draft, or the reply that already took it as the same reviewed email. Changes nothing.';
REVOKE ALL ON FUNCTION tenant_guard.support_prepare_reply(uuid, text, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_prepare_reply(uuid, text, uuid, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.support_admit_reply(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_reviewed_sha256 text,
  p_message jsonb,
  p_frozen jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ready jsonb;
  v_target jsonb;
  v_agent jsonb;
  v_mail jsonb;
  v_now timestamptz;
  v_message_id text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  -- Taken first, in the gateway's order. The two checks below say what is wrong.
  PERFORM private.hold_support_reply_author(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  -- A handover takes this lock alone, so no reply is added while it looks for them.
  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, false);
  IF p_reviewed_sha256 IS NULL OR pg_catalog.jsonb_typeof(p_message) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(p_message->'document') IS DISTINCT FROM 'object'
     OR COALESCE(p_message->>'subject', '') = '' OR COALESCE(p_message->>'html', '') = ''
     OR COALESCE(p_message->>'text', '') = '' THEN
    RAISE EXCEPTION 'support_reply_invalid' USING ERRCODE = '22023';
  END IF;

  v_ready := private.support_reply_ready(
    v_ctx.tenant_id, v_ctx.actor_id, p_conversation_id, p_draft_id, p_revision, p_reviewed_sha256);
  IF v_ready ? 'answer' THEN
    RETURN v_ready->'answer';
  END IF;
  v_target := v_ready->'target';
  v_agent := v_ready->'agent';
  v_message_id := 'msg-reply-' || p_draft_id::text;
  v_now := pg_catalog.now();

  INSERT INTO private.support_reply_sends (
    tenant_id, id, conversation_id, answers_message_id, user_id, draft_revision, reviewed_sha256)
  VALUES (
    v_ctx.tenant_id, p_draft_id, p_conversation_id, v_target->>'message_id', v_ctx.actor_id, p_revision,
    p_reviewed_sha256);

  v_mail := private.mail_open_frozen(v_ctx.tenant_id, pg_catalog.jsonb_build_object(
    'purpose', 'support_reply',
    'submission_key', 'support-reply/' || p_draft_id::text,
    'source_id', p_draft_id,
    'recipient_id', v_target->>'recipient_id'), p_frozen);
  IF v_mail->>'status' <> 'pending' THEN
    PERFORM private.support_reply_refused(COALESCE(v_mail->>'error_code', 'not_ready'));
  END IF;

  INSERT INTO public.support_messages (
    tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
    author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at)
  VALUES (
    v_ctx.tenant_id, v_message_id, p_conversation_id, 'email', 'outbound', false, 'queued',
    pg_catalog.jsonb_build_object(
      'id', v_agent->'id', 'role', 'agent',
      'name', COALESCE(NULLIF(pg_catalog.btrim(v_agent->>'name'), ''), 'Name withheld'), 'email', v_agent->'email',
      'avatarUrl', v_agent->'avatar_url'),
    pg_catalog.jsonb_build_object(
      'json', p_message->'document', 'html', p_message->'html', 'text', p_message->'text'),
    pg_catalog.jsonb_build_object(
      'messageId', NULL, 'inReplyTo', v_target->'in_reply_to',
      'references', COALESCE(NULLIF(v_target->'references', 'null'::jsonb), '[]'::jsonb),
      'subject', p_message->'subject', 'from', v_target->'sender_email',
      'to', pg_catalog.jsonb_build_array(v_target->'to'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb),
    (v_mail->>'id')::uuid, NULL, v_now);

  DELETE FROM private.support_reply_drafts AS d WHERE d.tenant_id = v_ctx.tenant_id AND d.id = p_draft_id;

  UPDATE public.support_conversations AS c
     SET message_count = c.message_count + 1, last_message_at = v_now, updated_at = v_now
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id;

  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id, p_conversation_id, private.caller_profile_id(), v_agent->>'id', 'reply_queued',
    'Queued a reply by email.',
    pg_catalog.jsonb_build_object(
      'messageId', v_message_id, 'answersMessageId', v_target->'message_id', 'draftRevision', p_revision));

  RETURN private.support_reply_answer(v_ctx.tenant_id, p_draft_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb) IS
  'Human command (AL-1743): takes the reviewed draft for sending, once, and answers with ids only. The reply, its sealed mail and its history commit together; status, assignee and reminders stay.';
REVOKE ALL ON FUNCTION tenant_guard.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.inbound_email_record_reply_to(
  p_expected_tenant_id uuid,
  p_inbound_email_id uuid,
  p_reply_to text[]
)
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
  RETURN tenant_guard.inbound_email_record_reply_to(v_tenant, p_inbound_email_id, p_reply_to);
END;
$$;
REVOKE ALL ON FUNCTION public.inbound_email_record_reply_to(uuid, uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbound_email_record_reply_to(uuid, uuid, text[]) TO service_role;

CREATE FUNCTION public.inbound_email_record_dispatch_reply_body(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_status text,
  p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text,
  p_in_reply_to_header text, p_references_headers text[], p_error text, p_reply_to text[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_record_dispatch_reply_body(
    v_tenant, p_inbound_email_id, p_dispatch_request_id, p_status, p_attempts, p_parsed_text,
    p_parsed_html, p_message_id_header, p_in_reply_to_header, p_references_headers, p_error, p_reply_to
  );
END;
$$;
REVOKE ALL ON FUNCTION public.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[]) TO service_role;

CREATE FUNCTION public.inbound_email_answered_inbox(
  p_expected_tenant_id uuid,
  p_inbound_email_id uuid
)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_answered_inbox(v_tenant, p_inbound_email_id);
END;
$$;
REVOKE ALL ON FUNCTION public.inbound_email_answered_inbox(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbound_email_answered_inbox(uuid, uuid) TO service_role;

CREATE FUNCTION public.support_reply_desk(p_tenant_id uuid, p_conversation_id text)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.support_reply_desk(p_tenant_id, p_conversation_id);
$$;
REVOKE ALL ON FUNCTION public.support_reply_desk(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_reply_desk(uuid, text) TO authenticated;

CREATE FUNCTION public.support_save_reply_draft(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_answers_message_id text,
  p_messages_seen integer,
  p_to_address text,
  p_body jsonb,
  p_with_signature boolean
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.support_save_reply_draft(
    p_tenant_id, p_conversation_id, p_draft_id, p_revision, p_answers_message_id, p_messages_seen, p_to_address,
    p_body, p_with_signature);
$$;
REVOKE ALL ON FUNCTION public.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean)
  TO authenticated;

CREATE FUNCTION public.support_prepare_reply(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_reviewed_sha256 text
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.support_prepare_reply(
    p_tenant_id, p_conversation_id, p_draft_id, p_revision, p_reviewed_sha256);
$$;
REVOKE ALL ON FUNCTION public.support_prepare_reply(uuid, text, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_prepare_reply(uuid, text, uuid, integer, text) TO authenticated;

CREATE FUNCTION public.support_admit_reply(
  p_tenant_id uuid,
  p_conversation_id text,
  p_draft_id uuid,
  p_revision integer,
  p_reviewed_sha256 text,
  p_message jsonb,
  p_frozen jsonb
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.support_admit_reply(
    p_tenant_id, p_conversation_id, p_draft_id, p_revision, p_reviewed_sha256, p_message, p_frozen);
$$;
REVOKE ALL ON FUNCTION public.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
