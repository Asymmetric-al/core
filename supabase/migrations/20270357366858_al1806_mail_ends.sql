-- AL-1806. Received mail always comes to an end, and much mail of one organization holds up nobody else.
--
-- 1. An email whose sender is no address reaches Support. The conversation shows what the sender line says as
--    the name, under the address unknown@example.invalid, so it matches no person. No reply can go out by email:
--    private.support_response_address refuses it, also when the email names a Reply-To address.
-- 2. tenant_guard.support_take_inbound_mail does what it did in the new function
--    private.support_place_inbound_mail. When that fails, nothing of it stays, and the failure is counted.
--    After five tries the message stops with the reason not_delivered, which an administrator sees. A lock,
--    transaction or infrastructure failure does not count. The locks stay held while a failed attempt rolls back.
-- 3. public.support_mail_page and public.expire_support_mail bound each batch. The queue looks at
--    200 messages whose address has to be proved again, 200 older messages in review and 200 addresses. Each
--    organization gets its turn: first one message of each, then the second of each. offered_at records only
--    messages that fit on the page. A short page can still have a next batch of addresses.
--    Both run with jit = off: compiling such a plan takes longer than the work itself.
-- 4. The clock for held mail starts at provider receipt, or first storage if unknown. After 336 elapsed hours
--    admission is closed, including for a transaction still open when the limit passes. A signed arrival may have
--    no custody row yet. Reconnect and the older address can also set received_via_connection, so the receiving
--    evidence must distinguish them before Support claims a message for a retry or cleanup.
--    Older mail in human review keeps its own rules. If it stops, its first receipt sets the limit too.
--
-- Each function that this file replaces keeps its owner and its grants.
--
-- Adds four columns to private.support_address_mail and two to public.support_inbound_routing_reviews. They have
-- no default or a constant one. Shorten any existing holds that started at storage instead of receipt.
-- The previous worker keeps its array response through support_mail_due. The new worker calls
-- support_mail_page to follow the cursor across short or empty pages.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on both tables, for the columns and for two small indexes on the
-- private one. The late-write trigger takes SHARE ROW EXCLUSIVE on email_inbound_messages. Each wait is at most five seconds (55P03) and changes nothing: run the file again.
--
-- Recovery. This file runs in one transaction. A second run fails at the first ADD COLUMN (42701) and changes
-- nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.support_place_inbound_mail(uuid, uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366858.
--
-- Grants: docs/security/function-execute-grants/al-1806-mail-ends.md.
-- Down: rollback_20270357366858_al1806_mail_ends.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.support_address_mail
  ADD COLUMN tries integer NOT NULL DEFAULT 0,
  ADD COLUMN address_looked_at timestamptz,
  ADD COLUMN offered_at timestamptz,
  ADD COLUMN looked_at timestamptz;
COMMENT ON COLUMN private.support_address_mail.tries IS
  'AL-1806: how often the delivery of this message failed. After five tries it stops, with the reason not_delivered.';
COMMENT ON COLUMN private.support_address_mail.address_looked_at IS
  'AL-1806: the turn of this address, recorded on its oldest held row, independent of proof checks.';
COMMENT ON COLUMN private.support_address_mail.offered_at IS
  'AL-1806: the turn of a message on the returned page, independent of address and proof checks.';
COMMENT ON COLUMN private.support_address_mail.looked_at IS
  'AL-1806: when the mail schedule last asked for the proof of this message. The longest ago comes first.';
COMMENT ON TABLE private.support_address_mail IS
  'AL-1806: what became of a message that came through the signed address of an organization, or that is test mail of a setup. confirmation is the message with which a mail service asks to confirm a forwarding. The row never holds a word of the message. setup_id and generation are the setup its address belonged to when it was first judged. receipt says whose clock received_at is. expires_at is 336 hours after first receipt, or first storage if unknown, and can only move earlier. receiving_address is never taken back: when the proof of it stops counting, only the reason changes.';

UPDATE private.support_address_mail
   SET expires_at = received_at + interval '336 hours'
 WHERE state <> 'delivered' AND emptied_at IS NULL AND expires_at > received_at + interval '336 hours';

-- The original worker can still finish a fetch after the schedule has emptied the
-- message. Its body and reply headers must not fill that message again.
CREATE FUNCTION private.keep_expired_support_mail_empty()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM private.support_address_mail AS c
              WHERE c.tenant_id = OLD.tenant_id AND c.inbound_email_id = OLD.id AND c.emptied_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.keep_expired_support_mail_empty() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER keep_expired_support_mail_empty
  BEFORE UPDATE OF parsed_text, parsed_html, message_id_header, in_reply_to_header, references_headers,
                   reply_to_addresses, reply_kind ON public.email_inbound_messages
  FOR EACH ROW WHEN (OLD.received_via_connection AND (NEW.parsed_text IS NOT NULL OR NEW.parsed_html IS NOT NULL
    OR NEW.message_id_header IS NOT NULL OR NEW.in_reply_to_header IS NOT NULL
    OR pg_catalog.cardinality(NEW.references_headers) > 0 OR NEW.reply_to_addresses IS NOT NULL OR NEW.reply_kind IS NOT NULL))
  EXECUTE FUNCTION private.keep_expired_support_mail_empty();

CREATE FUNCTION private.check_support_mail_deadline()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'support_mail_delivery_expired' USING ERRCODE = '40001';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.check_support_mail_deadline() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER support_mail_delivery_deadline
  AFTER INSERT OR UPDATE OF state ON private.support_address_mail
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.state = 'delivered')
  EXECUTE FUNCTION private.check_support_mail_deadline();

GRANT INSERT (tries), UPDATE (tries) ON private.support_address_mail TO tenant_guard;
CREATE INDEX support_address_mail_looks ON private.support_address_mail (tenant_id, looked_at NULLS FIRST, inbound_email_id)
  WHERE state = 'held' AND reason NOT IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown', 'not_delivered')
    AND (receiving_address IS NOT NULL OR reason = 'connection_changed');
CREATE INDEX support_address_mail_ends ON private.support_address_mail (tenant_id, expires_at, inbound_email_id)
  WHERE emptied_at IS NULL AND state <> 'delivered';

ALTER TABLE public.support_inbound_routing_reviews
  ADD COLUMN delivery_tries integer NOT NULL DEFAULT 0,
  ADD COLUMN looked_at timestamptz;
COMMENT ON COLUMN public.support_inbound_routing_reviews.delivery_tries IS
  'AL-1806: how often the delivery of this message failed after it was let in. After five tries the review ends.';
COMMENT ON COLUMN public.support_inbound_routing_reviews.looked_at IS
  'AL-1806: when the mail schedule last asked whether this message is settled. The longest ago comes first.';

CREATE FUNCTION private.mail_sender_is_readable(p_from text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.octet_length(p_from) <= 1000
               AND p_from !~ '[[:cntrl:]\u0080-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u206F]'
    THEN COALESCE(pg_catalog.lower(private.mail_only_address(p_from)) <> 'unknown@example.invalid'
      AND pg_catalog.regexp_replace(p_from, '"([^"\\]|\\.)*"', '', 'g') !~ '[,;]|@.*@', false)
    ELSE false END;
$$;
COMMENT ON FUNCTION private.mail_sender_is_readable(text) IS
  'AL-1806: whether a conversation can have this sender as its address. The sender line of an email can hold anything.';
REVOKE ALL ON FUNCTION private.mail_sender_is_readable(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.mail_sender_is_readable(text) TO tenant_guard;

CREATE FUNCTION private.support_delivery_failed(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_mail public.email_inbound_messages;
  v_kept private.support_address_mail;
  v_evidence record;
  v_review record;
  v_most CONSTANT integer := 5;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RETURN NULL;
  END IF;
  SELECT m.* INTO v_mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id AND m.body_retrieval_status = 'available'
     FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT FROM public.support_messages AS s
                           WHERE s.tenant_id = p_tenant_id AND s.inbound_email_id = p_inbound_email_id) THEN
    RETURN NULL;
  END IF;
  SELECT c.* INTO v_kept FROM private.support_address_mail AS c
   WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id
     FOR UPDATE;
  IF v_kept.state IN ('held', 'waiting') AND v_kept.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', 'expired', 'reason', v_kept.reason);
  ELSIF v_kept.reason = 'not_delivered' OR v_kept.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', v_kept.state, 'reason', v_kept.reason);
  ELSIF v_kept.state NOT IN ('held', 'waiting') THEN
    RETURN NULL;
  END IF;
  SELECT e.* INTO v_evidence FROM private.support_mail_evidence(p_tenant_id, p_inbound_email_id) AS e;

  IF v_evidence.reason IS NOT DISTINCT FROM 'not_received_here' AND v_kept.state IS NULL THEN
    UPDATE public.support_inbound_routing_reviews AS r SET delivery_tries = r.delivery_tries + 1
     WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id AND r.status = 'pending'
       AND EXISTS (
         SELECT FROM private.support_named_addresses(
                       v_mail.to_recipients || v_mail.cc_recipients || v_mail.bcc_recipients) AS n
          WHERE private.support_address_reserved(p_tenant_id, n.address))
    RETURNING r.id, r.reason, r.delivery_tries INTO v_review;
    IF NOT FOUND THEN
      RETURN NULL;
    ELSIF v_review.delivery_tries < v_most THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'review', 'reason',
        CASE v_review.reason WHEN 'ambiguous' THEN 'ambiguous' ELSE 'address_in_setup' END);
    END IF;
    UPDATE public.support_inbound_routing_reviews AS r
       SET status = 'dismissed', resolved_at = pg_catalog.clock_timestamp()
     WHERE r.id = v_review.id AND r.tenant_id = p_tenant_id;
    INSERT INTO private.support_address_mail (
      tenant_id, inbound_email_id, state, reason, received_at, receipt, expires_at, tries)
    VALUES (p_tenant_id, p_inbound_email_id, 'held', 'not_delivered',
            COALESCE(v_mail.received_at, v_mail.created_at),
            CASE WHEN v_mail.received_at IS NULL THEN 'platform' ELSE 'provider' END,
            LEAST(v_mail.received_at, v_mail.created_at) + interval '336 hours', v_review.delivery_tries);
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', 'held', 'reason', 'not_delivered');
  END IF;

  INSERT INTO private.support_address_mail AS c (
    tenant_id, inbound_email_id, state, reason, receiving_address, setup_id, generation, received_at, receipt,
    expires_at, tries)
  SELECT p_tenant_id, p_inbound_email_id, 'waiting', 'delivery_failed', v_evidence.receiving_address, t.setup_id,
         t.generation, COALESCE(v_evidence.received_at, v_mail.created_at),
         CASE WHEN v_evidence.received_at IS NULL THEN 'platform' ELSE 'provider' END,
         LEAST(v_evidence.received_at, v_mail.created_at) + interval '336 hours', 1
    FROM (SELECT) AS one
    LEFT JOIN private.support_address_target(p_tenant_id, v_evidence.receiving_address) AS t ON true
  ON CONFLICT (tenant_id, inbound_email_id) DO UPDATE
    SET tries = c.tries + 1,
        expires_at = LEAST(c.expires_at, excluded.expires_at),
        state = CASE WHEN c.tries + 1 < v_most THEN 'waiting' ELSE 'held' END,
        reason = CASE WHEN c.tries + 1 < v_most THEN 'delivery_failed' ELSE 'not_delivered' END,
        receiving_address = COALESCE(c.receiving_address, excluded.receiving_address),
        decided_at = pg_catalog.clock_timestamp()
  RETURNING c.* INTO v_kept;
  RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', v_kept.state, 'reason', v_kept.reason);
END;
$$;
COMMENT ON FUNCTION private.support_delivery_failed(uuid, uuid) IS
  'AL-1806: counts a failed delivery of mail that Support keeps, and stops after the fifth. NULL: the message is none of these, so the failure goes to the caller, as for every other email.';
REVOKE ALL ON FUNCTION private.support_delivery_failed(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_delivery_failed(uuid, uuid) TO tenant_guard;

DO $sender$
DECLARE
  v_place CONSTANT text := $place$
  ELSIF v_reply_to IS NULL THEN
$place$;
  v_definition text := pg_catalog.pg_get_functiondef('private.support_response_address(uuid, uuid)'::pg_catalog.regprocedure);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_place)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_response_address';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_place, $added$
  ELSIF NOT private.mail_sender_is_readable(v_from) THEN
    problem := 'sender_unreadable';$added$ || v_place);
END;
$sender$;

-- Keep the locks and the routing decision outside the subtransaction that attempts the delivery.
CREATE FUNCTION private.support_place_inbound_mail(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_mail public.email_inbound_messages;
  v_kept private.support_address_mail;
  v_evidence record;
  v_names text[];
  v_older boolean;
  v_deadline timestamptz;
  v_plain boolean;
  v_check text;
  v_inbox text;
  v_state text;
  v_reason text;
  v_choices text[];
  v_settled boolean;
  v_message record;
  v_sent jsonb;
  v_answer jsonb;
  v_code text;
  v_constraint text;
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
  SELECT m.* INTO v_mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
     FOR UPDATE;
  SELECT c.* INTO v_kept FROM private.support_address_mail AS c
   WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id
     FOR UPDATE;
  IF v_kept.state IN ('held', 'waiting') AND v_kept.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', 'expired', 'reason', v_kept.reason);
  ELSIF v_kept.reason = 'not_delivered' OR v_kept.state IN ('check', 'confirmation', 'repeat', 'expired') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'state', v_kept.state, 'reason', v_kept.reason);
  END IF;

  IF v_mail.id IS NULL OR (NOT v_plain AND tenant_guard.seal_later_reply(p_tenant_id, p_inbound_email_id)) THEN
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
  v_deadline := LEAST(v_kept.expires_at, LEAST(v_evidence.received_at, v_mail.created_at) + interval '336 hours');
  v_state := 'held';
  -- Keep the original deadline even for a late first fetch.
  v_check := CASE
    WHEN (NOT v_older OR v_kept.state IS NOT NULL) AND v_deadline <= pg_catalog.clock_timestamp() THEN 'expired'
    ELSE private.support_mail_check(p_tenant_id, p_inbound_email_id) END;
  IF v_check = 'expired' THEN
    v_reason := 'expired';
  ELSIF v_check IS NOT NULL THEN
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

  BEGIN
    IF v_state IN ('none', 'review') OR v_older AND v_inbox IS NOT NULL AND v_kept.state IS NULL THEN
      DELETE FROM private.support_address_mail AS c
       WHERE c.tenant_id = p_tenant_id AND c.inbound_email_id = p_inbound_email_id;
    ELSE
      INSERT INTO private.support_address_mail AS c (
        tenant_id, inbound_email_id, state, reason, receiving_address, setup_id, generation, received_at, receipt,
        expires_at)
      SELECT p_tenant_id, p_inbound_email_id, CASE WHEN v_inbox IS NULL THEN v_state ELSE 'delivered' END, v_reason,
             v_evidence.receiving_address, t.setup_id, t.generation, w.received_at, w.receipt,
             v_deadline
        FROM (SELECT COALESCE(v_evidence.received_at, v_mail.created_at),
                     CASE WHEN v_evidence.received_at IS NULL THEN 'platform' ELSE 'provider' END) AS w (received_at, receipt)
        LEFT JOIN private.support_address_target(p_tenant_id, v_evidence.receiving_address) AS t ON true
      ON CONFLICT (tenant_id, inbound_email_id) DO UPDATE
        SET state = excluded.state, reason = excluded.reason,
            receiving_address = COALESCE(excluded.receiving_address, c.receiving_address),
            setup_id = COALESCE(c.setup_id, excluded.setup_id),
            generation = COALESCE(c.generation, excluded.generation),
            expires_at = LEAST(c.expires_at, excluded.expires_at),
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
      RETURN pg_catalog.jsonb_build_object('outcome', 'kept',
        'state', CASE WHEN v_reason = 'expired' THEN 'expired' ELSE v_state END, 'reason', v_reason);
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
  EXCEPTION WHEN OTHERS THEN
    -- Connection, transaction, resource, operator and system failures, and lock contention, belong
    -- to the caller. OTHERS already leaves query cancellation (including statement timeout) alone.
    IF v_inbox IS NULL OR SQLSTATE = '55P03' OR pg_catalog.left(SQLSTATE, 2) IN ('08', '40', '53', '57', '58') THEN
      RAISE;
    END IF;
    GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    v_answer := private.support_delivery_failed(p_tenant_id, p_inbound_email_id);
    IF v_answer IS NULL THEN
      RAISE;
    END IF;
    RETURN v_answer || pg_catalog.jsonb_build_object(
      'problem', pg_catalog.concat_ws(' ', v_code, NULLIF(v_constraint, '')));
  END;
END;
$$;
COMMENT ON FUNCTION private.support_place_inbound_mail(uuid, uuid) IS
  'AL-1806: decides where one arrived message goes, and does it, or fails and changes nothing. Only tenant_guard.support_take_inbound_mail calls it.';
REVOKE ALL ON FUNCTION private.support_place_inbound_mail(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_place_inbound_mail(uuid, uuid) TO tenant_guard;

DO $held$
DECLARE
  v_filter CONSTANT text := $filter$c.tenant_id = p_tenant_id AND c.state IN ('held', 'waiting')$filter$;
  v_live CONSTANT text := v_filter || ' AND c.expires_at > pg_catalog.clock_timestamp()';
  v_definition text := pg_catalog.pg_get_functiondef('private.support_held_mail(uuid)'::pg_catalog.regprocedure);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_filter)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_held_mail';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_filter, v_live);
END;
$held$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $readers$
DECLARE
  v_edit record;
  v_definition text;
BEGIN
  FOR v_edit IN
    SELECT * FROM (VALUES
      ('tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::pg_catalog.regprocedure,
       $old$'name', COALESCE(p_from_name, p_from_address)$old$,
       $new$'name', COALESCE(p_from_name, NULLIF(p_from_address, 'unknown@example.invalid'), 'No name given')$new$),
      ('tenant_guard.inbound_email_record_routing_failure(uuid,uuid,uuid)'::pg_catalog.regprocedure,
       $old$  UPDATE public.email_inbound_messages SET routing_failure_dispatch_id = request.id$old$,
       $new$  IF mail.received_via_connection AND EXISTS (
    SELECT FROM private.support_mail_evidence(mail.tenant_id, mail.id) AS e
     WHERE e.reason IS DISTINCT FROM 'not_received_here') THEN
    INSERT INTO private.support_address_mail (
      tenant_id, inbound_email_id, state, reason, received_at, receipt, expires_at)
    VALUES (mail.tenant_id, mail.id, 'waiting', 'delivery_failed',
            COALESCE(mail.received_at, mail.created_at),
            CASE WHEN mail.received_at IS NULL THEN 'platform' ELSE 'provider' END,
            LEAST(mail.received_at, mail.created_at) + interval '336 hours')
    ON CONFLICT (tenant_id, inbound_email_id) DO NOTHING;
  END IF;

  UPDATE public.email_inbound_messages SET routing_failure_dispatch_id = request.id$new$),
      ('tenant_guard.read_support_address_review(uuid,uuid)'::pg_catalog.regprocedure,
       $old$c.tenant_id = v_ctx.tenant_id AND c.state = 'held'$old$,
       $new$c.tenant_id = v_ctx.tenant_id AND c.state = 'held' AND c.expires_at > pg_catalog.clock_timestamp()$new$),
      ('tenant_guard.read_support_forwarding_confirmation(uuid,uuid)'::pg_catalog.regprocedure,
       $old$k.receiving_address = v_now.receiving_address AND k.emptied_at IS NULL$old$,
       $new$k.receiving_address = v_now.receiving_address AND k.emptied_at IS NULL AND k.expires_at > pg_catalog.clock_timestamp()$new$),
      ('tenant_guard.read_support_mail_status(uuid,uuid[])'::pg_catalog.regprocedure,
       $old$'state', c.state, 'reason', c.reason$old$,
       $new$'state', CASE WHEN c.state IN ('held', 'waiting') AND c.expires_at <= pg_catalog.clock_timestamp()
                           THEN 'expired' ELSE c.state END, 'reason', c.reason$new$)
    ) AS edits(signature, needle, replacement)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.signature);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.needle)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_edit.needle, v_edit.replacement);
  END LOOP;
END;
$readers$;

DO $edits$
DECLARE
  v_place CONSTANT text := $place$
  PERFORM tenant_guard.enter(p_tenant_id);
$place$;
  v_definition text := pg_catalog.pg_get_functiondef(
    'tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::pg_catalog.regprocedure);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_place)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.inbound_email_route_to_support_hub';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_place, v_place || $added$
  IF NOT private.mail_sender_is_readable(p_from_address) THEN
    IF pg_catalog.lower(pg_catalog.btrim(p_from_address)) <> 'unknown@example.invalid' THEN
      p_from_name := COALESCE(p_from_name, NULLIF(pg_catalog.btrim(p_from_address), ''));
    END IF;
    p_from_address := 'unknown@example.invalid';
  END IF;
$added$);
END;
$edits$;

CREATE OR REPLACE FUNCTION tenant_guard.support_take_inbound_mail(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RETURN private.support_place_inbound_mail(p_tenant_id, p_inbound_email_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid) IS
  'Worker entry (AL-1806): decides where one arrived message goes, and does it. routed: it is in a conversation. review: a person has to choose. kept: it waits, or nobody in Support needs it, such as test mail. none: today''s settings decide. inactive: nothing happened. problem: this try failed and was counted; the code of the database says why.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.support_mail_places(p_since timestamptz)
RETURNS TABLE (tenant_id uuid, address text, has_inbox boolean, more boolean)
LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH waiting AS MATERIALIZED (
    -- The oldest held row carries the turn for its address. A new arrival cannot reset it.
    SELECT DISTINCT ON (c.tenant_id, c.receiving_address)
           c.tenant_id, c.receiving_address AS address, c.inbound_email_id,
           COALESCE(c.address_looked_at, c.taken_at) AS since
      FROM private.support_address_mail AS c
      JOIN public.tenants AS o ON o.id = c.tenant_id AND o.status = 'active'
     WHERE c.state = 'held' AND c.reason IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown')
       AND c.expires_at > pg_catalog.clock_timestamp()
     ORDER BY c.tenant_id, c.receiving_address, c.taken_at, c.inbound_email_id
  ), known AS MATERIALIZED (
    SELECT t.tenant_id, pg_catalog.lower(t.address) AS name FROM private.support_address_targets AS t
     UNION
    SELECT i.tenant_id, pg_catalog.lower(i.inbound_address) FROM public.support_inboxes AS i
     WHERE i.inbound_address IS NOT NULL
     UNION
    SELECT r.tenant_id, CASE r.scope WHEN 'domain_default' THEN '@' ELSE '' END || pg_catalog.lower(r.match_value)
      FROM public.support_inbound_routes AS r WHERE r.is_active
  ), possible AS MATERIALIZED (
    SELECT w.*, pg_catalog.count(*) OVER () > 200 AS more,
           pg_catalog.row_number() OVER (PARTITION BY w.tenant_id ORDER BY w.since, w.address) AS place
      FROM waiting AS w
     WHERE w.since < p_since
       AND ((w.tenant_id, pg_catalog.lower(w.address)) IN (SELECT k.tenant_id, k.name FROM known AS k)
        OR (w.tenant_id, '@' || pg_catalog.split_part(pg_catalog.lower(w.address), '@', 2))
           IN (SELECT k.tenant_id, k.name FROM known AS k))
  ), turns AS MATERIALIZED (
    SELECT c.tenant_id, c.inbound_email_id, p.more FROM possible AS p
      JOIN private.support_address_mail AS c
        ON c.tenant_id = p.tenant_id AND c.inbound_email_id = p.inbound_email_id
     ORDER BY p.place, p.since, p.tenant_id LIMIT 200 FOR UPDATE OF c SKIP LOCKED
  ), marked AS (
    UPDATE private.support_address_mail AS c SET address_looked_at = pg_catalog.clock_timestamp() FROM turns AS t
     WHERE c.tenant_id = t.tenant_id AND c.inbound_email_id = t.inbound_email_id
    RETURNING c.tenant_id, c.receiving_address, t.more)
  SELECT m.tenant_id, m.receiving_address, i.inbox_id IS NOT NULL, m.more
    FROM marked AS m
   CROSS JOIN LATERAL private.support_address_inbox(m.tenant_id, m.receiving_address) AS i;
$$;
COMMENT ON FUNCTION private.support_mail_places(timestamptz) IS
  'AL-1806: ask about at most 200 addresses named by a setup, inbox or route. In rounds by organization, ask first about the address that has waited longest and record its turn.';
REVOKE ALL ON FUNCTION private.support_mail_places(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.support_mail_page(p_limit integer, p_asked uuid[], p_since timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_limit CONSTANT integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 500);
  v_asked CONSTANT uuid[] := COALESCE(p_asked, ARRAY[]::uuid[]);
  v_looks CONSTANT integer := 200;
  v_since CONSTANT timestamptz := LEAST(p_since, pg_catalog.clock_timestamp());
  v_offered timestamptz;
  v_count integer;
  v_page jsonb;
  v_proofs uuid[];
  v_reviews uuid[];
BEGIN
  WITH next AS MATERIALIZED (
    SELECT w.tenant_id, w.inbound_email_id, w.looked_at,
           pg_catalog.row_number() OVER (PARTITION BY w.tenant_id ORDER BY w.looked_at NULLS FIRST, w.inbound_email_id) AS place
      FROM public.tenants AS o
     CROSS JOIN LATERAL (
       SELECT c.tenant_id, c.inbound_email_id, c.looked_at FROM private.support_address_mail AS c
        WHERE c.tenant_id = o.id AND c.state = 'held' AND c.reason NOT IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown', 'not_delivered')
             AND (c.receiving_address IS NOT NULL OR c.reason = 'connection_changed')
          AND c.expires_at > pg_catalog.clock_timestamp() AND c.inbound_email_id <> ALL (v_asked)
        ORDER BY c.looked_at NULLS FIRST, c.inbound_email_id LIMIT v_looks) AS w
     WHERE o.status = 'active'
  ), mine AS MATERIALIZED (
    SELECT c.tenant_id, c.inbound_email_id FROM private.support_address_mail AS c
      JOIN (SELECT n.tenant_id, n.inbound_email_id FROM next AS n
             ORDER BY n.place, n.looked_at NULLS FIRST, n.inbound_email_id LIMIT v_looks) AS n
        ON n.tenant_id = c.tenant_id AND n.inbound_email_id = c.inbound_email_id
       FOR UPDATE OF c SKIP LOCKED
  ), marked AS (
    UPDATE private.support_address_mail AS c SET looked_at = pg_catalog.clock_timestamp() FROM mine AS n
     WHERE c.tenant_id = n.tenant_id AND c.inbound_email_id = n.inbound_email_id
    RETURNING c.inbound_email_id)
  SELECT pg_catalog.array_agg(m.inbound_email_id) INTO v_proofs FROM marked AS m;

  WITH known AS MATERIALIZED (
    SELECT o.id AS tenant_id, private.support_reserved_addresses(o.id) AS reserved,
           private.support_older_addresses(o.id) AS older
      FROM public.tenants AS o
     WHERE o.status = 'active' AND o.id IN (
             SELECT u.tenant_id FROM private.support_address_setups AS u
              WHERE u.state <> 'canceled' AND u.receiving_address IS NOT NULL)
  ), next AS MATERIALIZED (
    SELECT w.id, w.since, w.turn,
           pg_catalog.row_number() OVER (PARTITION BY w.tenant_id ORDER BY w.since NULLS FIRST, w.turn, w.id) AS place
      FROM known AS k
     CROSS JOIN LATERAL (
       -- What an administrator let in after the last look has its turn at once.
       SELECT r.tenant_id, r.id, CASE WHEN l.let_in_at > r.looked_at THEN NULL ELSE r.looked_at END AS since,
              e.created_at AS turn
         FROM public.support_inbound_routing_reviews AS r
         JOIN public.email_inbound_messages AS e ON e.tenant_id = r.tenant_id AND e.id = r.inbound_email_id
        CROSS JOIN LATERAL (SELECT pg_catalog.lower(pg_catalog.array_to_string(
                              e.to_recipients || e.cc_recipients || e.bcc_recipients, ' '))) AS t (text)
        CROSS JOIN LATERAL (
          SELECT pg_catalog.max(pg_catalog.upper(s.span)) AS let_in_at
            FROM private.support_address_setups AS u
           CROSS JOIN LATERAL (SELECT u.older_mail_let_ins[pg_catalog.cardinality(u.older_mail_let_ins)]) AS s (span)
           WHERE u.tenant_id = r.tenant_id AND u.state = 'active' AND pg_catalog.lower(s.span) >= r.created_at
             AND pg_catalog.strpos(t.text, pg_catalog.lower(u.public_address)) > 0) AS l
        WHERE r.tenant_id = k.tenant_id AND r.status = 'pending'
          AND e.withdrawn_at IS NULL AND e.body_retrieval_status = 'available'
          AND r.inbound_email_id <> ALL (v_asked)
          AND EXISTS (SELECT FROM pg_catalog.unnest(k.reserved) AS a (address)
                       WHERE pg_catalog.strpos(t.text, a.address) > 0)
          AND (l.let_in_at IS NOT NULL
               OR EXISTS (SELECT FROM pg_catalog.unnest(k.older) AS a (address)
                           WHERE pg_catalog.strpos(t.text, a.address) > 0))
        ORDER BY 3 NULLS FIRST, 4, 2 LIMIT v_looks) AS w
  ), mine AS MATERIALIZED (
    SELECT r.id FROM public.support_inbound_routing_reviews AS r
     WHERE r.id IN (SELECT n.id FROM next AS n ORDER BY n.place, n.since NULLS FIRST, n.turn, n.id LIMIT v_looks)
       FOR UPDATE OF r SKIP LOCKED
  ), marked AS (
    UPDATE public.support_inbound_routing_reviews AS r SET looked_at = pg_catalog.clock_timestamp()
     WHERE r.id IN (SELECT n.id FROM mine AS n)
    RETURNING r.id)
  SELECT pg_catalog.array_agg(m.id) INTO v_reviews FROM marked AS m;

  WITH places AS MATERIALIZED (
      SELECT * FROM private.support_mail_places(v_since)
    ), ready AS MATERIALIZED (
      SELECT 1 AS place, m.offered_at, m.turn, m.tenant_id, m.inbound_email_id
        FROM places AS p
       CROSS JOIN LATERAL (
         SELECT c.tenant_id, c.inbound_email_id, c.offered_at, c.received_at AS turn
           FROM private.support_address_mail AS c
           JOIN public.email_inbound_messages AS e ON e.tenant_id = c.tenant_id AND e.id = c.inbound_email_id
          WHERE c.tenant_id = p.tenant_id AND c.receiving_address = p.address AND c.state = 'held'
            AND c.reason IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown')
            AND c.expires_at > pg_catalog.clock_timestamp()
            AND e.body_retrieval_status = 'available' AND c.inbound_email_id <> ALL (v_asked)
          ORDER BY c.offered_at NULLS FIRST, c.received_at, c.inbound_email_id LIMIT v_limit) AS m
       WHERE p.has_inbox
      UNION ALL
      SELECT 1, c.offered_at, c.received_at, c.tenant_id, c.inbound_email_id
        FROM private.support_address_mail AS c
        JOIN public.email_inbound_messages AS e ON e.tenant_id = c.tenant_id AND e.id = c.inbound_email_id
       CROSS JOIN LATERAL private.support_kept_address(c) AS a (address)
       CROSS JOIN LATERAL private.support_address_inbox(c.tenant_id, a.address) AS i
       WHERE c.inbound_email_id = ANY (v_proofs) AND c.expires_at > pg_catalog.clock_timestamp()
         AND e.body_retrieval_status = 'available'
         AND a.address IS NOT NULL AND i.inbox_id IS NOT NULL
      UNION ALL
      SELECT 2, NULL, e.created_at, r.tenant_id, r.inbound_email_id
        FROM public.support_inbound_routing_reviews AS r
        JOIN public.email_inbound_messages AS e ON e.tenant_id = r.tenant_id AND e.id = r.inbound_email_id
       CROSS JOIN LATERAL (
         SELECT private.support_reserved_addresses(r.tenant_id), private.support_older_addresses(r.tenant_id)
         OFFSET 0) AS k (reserved, older)
       CROSS JOIN LATERAL (
         -- A bare address is always a literal part of its line. Parse only lines that could match.
         SELECT ARRAY(SELECT a.address FROM private.support_named_addresses(ARRAY(
           SELECT line FROM pg_catalog.unnest(e.to_recipients || e.cc_recipients || e.bcc_recipients) AS line
            WHERE EXISTS (SELECT FROM pg_catalog.unnest(k.reserved || k.older) AS address
                           WHERE pg_catalog.strpos(pg_catalog.lower(line), address) > 0))) AS a)
         OFFSET 0) AS n (names)
       WHERE r.id = ANY (v_reviews)
         AND CASE WHEN n.names && k.reserved
                  THEN (SELECT i.settled AND pg_catalog.cardinality(i.inboxes) = 1
                          FROM private.support_older_mail_inboxes(r.tenant_id, n.names, r.created_at, k.older) AS i) END
      UNION ALL
      SELECT 3, w.offered_at, w.turn, w.tenant_id, w.inbound_email_id
        FROM public.tenants AS o
       CROSS JOIN LATERAL (
         SELECT c.tenant_id, c.inbound_email_id, c.offered_at, c.decided_at AS turn
           FROM private.support_address_mail AS c
           JOIN public.email_inbound_messages AS e ON e.tenant_id = c.tenant_id AND e.id = c.inbound_email_id
          WHERE c.tenant_id = o.id AND c.state = 'waiting' AND e.body_retrieval_status = 'available'
            AND c.expires_at > pg_catalog.clock_timestamp()
            AND c.inbound_email_id <> ALL (v_asked)
          ORDER BY c.offered_at NULLS FIRST, c.decided_at, c.inbound_email_id LIMIT v_limit) AS w
       WHERE o.status = 'active'
    ), rounds AS (
      SELECT r.*, pg_catalog.row_number() OVER (
               PARTITION BY r.tenant_id ORDER BY r.place, r.offered_at NULLS FIRST, r.turn, r.inbound_email_id) AS round
        FROM ready AS r
    ), page AS MATERIALIZED (
      SELECT d.*, pg_catalog.row_number() OVER turn AS position
        FROM rounds AS d
      WINDOW turn AS (ORDER BY d.round, d.place, d.offered_at NULLS FIRST, d.turn, d.inbound_email_id)
       ORDER BY position LIMIT v_limit
    )
    SELECT pg_catalog.jsonb_build_object(
             'next', CASE WHEN EXISTS (SELECT FROM places WHERE more) THEN v_since END,
             'messages', COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('tenantId', d.tenant_id, 'inboundEmailId', d.inbound_email_id)
               ORDER BY d.position), '[]'::jsonb))
      INTO v_page FROM page AS d;
  -- Mark only the messages that fit. Rotate the last one to the front even if the
  -- worker ran out of time on its first attempt. The address turns are already written.
  v_offered := pg_catalog.clock_timestamp();
  v_count := pg_catalog.jsonb_array_length(v_page -> 'messages');
  WITH mine AS MATERIALIZED (
    SELECT c.tenant_id, c.inbound_email_id, m.position
      FROM pg_catalog.jsonb_array_elements(v_page -> 'messages') WITH ORDINALITY AS m (item, position)
      JOIN private.support_address_mail AS c
        ON c.tenant_id = (m.item ->> 'tenantId')::uuid AND c.inbound_email_id = (m.item ->> 'inboundEmailId')::uuid
       FOR UPDATE OF c SKIP LOCKED)
  UPDATE private.support_address_mail AS c
     SET offered_at = v_offered - (v_count - m.position % v_count) * interval '1 microsecond'
    FROM mine AS m
   WHERE c.tenant_id = m.tenant_id AND c.inbound_email_id = m.inbound_email_id;
  RETURN v_page;
END;
$$;
COMMENT ON FUNCTION public.support_mail_page(integer, uuid[], timestamptz) IS
  'Server command (AL-1806): one page of messages in rounds by organization. Check at most 200 addresses, 200 proofs and 200 reviews. Pass next as p_since until it is null, even on an empty page. p_asked excludes messages already tried in this run.';
REVOKE ALL ON FUNCTION public.support_mail_page(integer, uuid[], timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_mail_page(integer, uuid[], timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.support_mail_due(p_limit integer, p_asked uuid[])
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
  SELECT public.support_mail_page(p_limit, p_asked) -> 'messages';
$$;
COMMENT ON FUNCTION public.support_mail_due(integer, uuid[]) IS
  'Server command (AL-1806): the messages of a single page, for workers that do not yet follow the address cursor.';

CREATE OR REPLACE FUNCTION public.expire_support_mail(p_limit integer)
RETURNS integer LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_limit CONSTANT integer := LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000);
  v_now CONSTANT timestamptz := pg_catalog.clock_timestamp();
  v_due record;
  v_mail record;
  v_ended integer := 0;
BEGIN
  FOR v_due IN
    SELECT d.tenant_id, d.inbound_email_id, d.unclaimed
      FROM (
        SELECT w.*, pg_catalog.row_number() OVER (
                 PARTITION BY w.tenant_id ORDER BY w.expires_at, w.inbound_email_id) AS round
          FROM public.tenants AS o
         CROSS JOIN LATERAL (
           (SELECT c.tenant_id, c.inbound_email_id, c.expires_at, false AS unclaimed
              FROM private.support_address_mail AS c
             WHERE c.tenant_id = o.id AND c.emptied_at IS NULL AND c.state <> 'delivered' AND c.expires_at <= v_now
             ORDER BY c.expires_at, c.inbound_email_id LIMIT v_limit)
           UNION ALL
           (WITH unclaimed AS NOT MATERIALIZED (
              SELECT m.tenant_id, m.id, LEAST(m.received_at, m.created_at) AS first_receipt
                FROM public.email_inbound_messages AS m
               WHERE m.tenant_id = o.id AND m.received_via_connection
                 AND m.withdrawn_at IS NULL AND m.support_message_id IS NULL
                 AND LEAST(m.received_at, m.created_at) <= v_now - interval '336 hours')
            SELECT due.tenant_id, due.id, due.first_receipt + interval '336 hours', true
              FROM (
                -- Reconnect leaves no signed arrival. An older domain can count only if the original
                -- names a different domain. Keep that exception, then ask the receiving evidence below.
                SELECT m.* FROM unclaimed AS m
                 WHERE EXISTS (
                     SELECT FROM private.mail_receiving_arrivals AS a
                       LEFT JOIN private.mail_receiving_origins AS x
                         ON x.tenant_id = a.tenant_id AND x.inbound_email_id = a.inbound_email_id
                      WHERE a.tenant_id = m.tenant_id AND a.inbound_email_id = m.id
                        AND (a.older_domain IS NULL OR pg_catalog.split_part(x.address, '@', 2) <> a.older_domain))
                   AND NOT EXISTS (SELECT FROM private.support_address_mail AS c
                                    WHERE c.tenant_id = m.tenant_id AND c.inbound_email_id = m.id)
                   AND NOT EXISTS (SELECT FROM public.support_messages AS s
                                    WHERE s.tenant_id = m.tenant_id AND s.inbound_email_id = m.id)
                   AND NOT EXISTS (SELECT FROM public.support_inbound_routing_reviews AS r
                                    WHERE r.tenant_id = m.tenant_id AND r.inbound_email_id = m.id AND r.status = 'pending')
                 -- Check the indexed candidates in order. Keep the per-message proof outside these joins.
                 ORDER BY m.first_receipt, m.id OFFSET 0) AS due
             -- Probe the oldest receipt once per organization before joining its mail to signed arrivals.
             WHERE (SELECT m.first_receipt FROM unclaimed AS m ORDER BY m.first_receipt, m.id LIMIT 1) IS NOT NULL
               AND EXISTS (SELECT FROM private.support_mail_evidence(due.tenant_id, due.id) AS e
                            WHERE e.reason IS DISTINCT FROM 'not_received_here')
             ORDER BY due.first_receipt, due.id LIMIT v_limit)) AS w) AS d
     ORDER BY d.round, d.expires_at, d.inbound_email_id LIMIT v_limit
  LOOP
    -- One message that cannot be emptied must not keep the words of all others.
    BEGIN
      SELECT m.received_at, m.created_at, m.received_via_connection, m.support_message_id INTO v_mail
        FROM public.email_inbound_messages AS m
       WHERE m.tenant_id = v_due.tenant_id AND m.id = v_due.inbound_email_id AND m.withdrawn_at IS NULL
         FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      IF v_due.unclaimed THEN
        -- A first delivery may have finished since the scan. Recheck under its message lock.
        CONTINUE WHEN NOT v_mail.received_via_connection OR v_mail.support_message_id IS NOT NULL
          OR LEAST(v_mail.received_at, v_mail.created_at) + interval '336 hours' > v_now
          OR NOT EXISTS (SELECT FROM private.support_mail_evidence(v_due.tenant_id, v_due.inbound_email_id) AS e
                          WHERE e.reason IS DISTINCT FROM 'not_received_here')
          OR EXISTS (SELECT FROM public.support_messages AS s
                      WHERE s.tenant_id = v_due.tenant_id AND s.inbound_email_id = v_due.inbound_email_id)
          OR EXISTS (SELECT FROM public.support_inbound_routing_reviews AS r
                      WHERE r.tenant_id = v_due.tenant_id AND r.inbound_email_id = v_due.inbound_email_id AND r.status = 'pending');
        INSERT INTO private.support_address_mail (
          tenant_id, inbound_email_id, state, reason, received_at, receipt, expires_at)
        VALUES (v_due.tenant_id, v_due.inbound_email_id, 'held', 'expired',
                COALESCE(v_mail.received_at, v_mail.created_at),
                CASE WHEN v_mail.received_at IS NULL THEN 'platform' ELSE 'provider' END,
                LEAST(v_mail.received_at, v_mail.created_at) + interval '336 hours')
        ON CONFLICT (tenant_id, inbound_email_id) DO NOTHING;
        CONTINUE WHEN NOT FOUND;
      END IF;
      PERFORM 1 FROM private.support_address_mail AS c
       WHERE c.tenant_id = v_due.tenant_id AND c.inbound_email_id = v_due.inbound_email_id
         AND c.emptied_at IS NULL AND c.state <> 'delivered' AND c.expires_at <= v_now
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
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'support_mail_not_emptied % (%)', v_due.inbound_email_id, SQLSTATE;
    END;
  END LOOP;
  RETURN v_ended;
END;
$$;
COMMENT ON FUNCTION public.expire_support_mail(integer) IS
  'Server command (AL-1806): remove the words of undelivered mail at its original 336-hour limit, even with an inbox, a paused organization or no custody row yet for signed mail. At most 1,000 messages a call, in turns by organization. Skip busy rows and leave them for the next call.';

NOTIFY pgrst, 'reload schema';
COMMIT;
