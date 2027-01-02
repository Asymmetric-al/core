-- Restore the earlier mail worker before undoing 858. The new worker calls support_mail_page, which this file removes.
-- Down for 20270357366858 (AL-1806). Mail that stopped after five failed tries is tried again every half hour while
-- its address has an inbox, as before. No message, conversation or review is lost. An email whose sender is no
-- address can't reach Support any more. Conversations that hold one stay.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.support_mail_due(p_limit integer, p_asked uuid[])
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

CREATE OR REPLACE FUNCTION public.expire_support_mail(p_limit integer)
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

DO $held$
DECLARE
  v_filter CONSTANT text := $filter$c.tenant_id = p_tenant_id AND c.state IN ('held', 'waiting')$filter$;
  v_live CONSTANT text := v_filter || ' AND c.expires_at > pg_catalog.clock_timestamp()';
  v_definition text := pg_catalog.pg_get_functiondef('private.support_held_mail(uuid)'::pg_catalog.regprocedure);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_live)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_held_mail';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_live, v_filter);
END;
$held$;

DROP FUNCTION public.support_mail_page(integer, uuid[], timestamptz);
DROP FUNCTION private.support_mail_places(timestamptz);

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
    ) AS edits(signature, replacement, needle)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.signature);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.needle)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_edit.needle, v_edit.replacement);
  END LOOP;
END;
$readers$;

CREATE OR REPLACE FUNCTION tenant_guard.support_take_inbound_mail(p_tenant_id uuid, p_inbound_email_id uuid)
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

DO $edits$
BEGIN
  EXECUTE pg_catalog.replace(
    pg_catalog.pg_get_functiondef(
      'tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::pg_catalog.regprocedure),
    $added$
  IF NOT private.mail_sender_is_readable(p_from_address) THEN
    IF pg_catalog.lower(pg_catalog.btrim(p_from_address)) <> 'unknown@example.invalid' THEN
      p_from_name := COALESCE(p_from_name, NULLIF(pg_catalog.btrim(p_from_address), ''));
    END IF;
    p_from_address := 'unknown@example.invalid';
  END IF;
$added$, '');
END;
$edits$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.support_place_inbound_mail(uuid, uuid);

DO $sender$
BEGIN
  EXECUTE pg_catalog.replace(
    pg_catalog.pg_get_functiondef('private.support_response_address(uuid, uuid)'::pg_catalog.regprocedure), $added$
  ELSIF NOT private.mail_sender_is_readable(v_from) THEN
    problem := 'sender_unreadable';$added$, '');
END;
$sender$;
DROP FUNCTION private.support_delivery_failed(uuid, uuid);
DROP FUNCTION private.mail_sender_is_readable(text);

DROP TRIGGER keep_expired_support_mail_empty ON public.email_inbound_messages;
DROP FUNCTION private.keep_expired_support_mail_empty();
DROP TRIGGER support_mail_delivery_deadline ON private.support_address_mail;
DROP FUNCTION private.check_support_mail_deadline();
COMMENT ON TABLE private.support_address_mail IS
  'AL-1806: what became of a message that came through the signed address of an organization, or that is test mail of a setup. confirmation is the message with which a mail service asks to confirm a forwarding. The row never holds a word of the message. setup_id and generation are the setup its address belonged to when it was first judged. receipt says whose clock received_at is. expires_at is 14 days after Asym first stored the message and never changes. receiving_address is never taken back: when the proof of it stops counting, only the reason changes.';
DROP INDEX private.support_address_mail_looks;
DROP INDEX private.support_address_mail_ends;
ALTER TABLE private.support_address_mail DROP COLUMN tries, DROP COLUMN looked_at, DROP COLUMN address_looked_at, DROP COLUMN offered_at;
ALTER TABLE public.support_inbound_routing_reviews DROP COLUMN delivery_tries, DROP COLUMN looked_at;

NOTIFY pgrst, 'reload schema';
COMMIT;
