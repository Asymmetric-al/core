-- Down for 20270357366845 (AL-1806). Mail that stopped after five failed tries is tried again every half hour while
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

DROP FUNCTION private.support_mail_places();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $edits$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(
    pg_catalog.pg_get_functiondef('private.support_place_inbound_mail(uuid, uuid)'::pg_catalog.regprocedure),
    'FUNCTION private.support_place_inbound_mail(', 'FUNCTION tenant_guard.support_take_inbound_mail('),
    E'\n LANGUAGE plpgsql\n', E'\n LANGUAGE plpgsql\n SECURITY DEFINER\n');
  EXECUTE pg_catalog.replace(
    pg_catalog.pg_get_functiondef(
      'tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::pg_catalog.regprocedure),
    $added$
  IF NOT private.mail_sender_is_readable(p_from_address) THEN
    p_from_name := COALESCE(p_from_name, NULLIF(pg_catalog.btrim(p_from_address), ''));
    p_from_address := 'unknown@example.invalid';
  END IF;
$added$, '');
END;
$edits$;
COMMENT ON FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid) IS
  'Worker entry (AL-1806): decides where one arrived message goes, and does it. routed: it is in a conversation. review: a person has to choose. kept: it waits, or nobody in Support needs it, such as test mail. none: today''s settings decide. inactive: nothing happened.';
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

DROP INDEX private.support_address_mail_looks;
DROP INDEX private.support_address_mail_ends;
ALTER TABLE private.support_address_mail DROP COLUMN tries, DROP COLUMN looked_at;
ALTER TABLE public.support_inbound_routing_reviews DROP COLUMN delivery_tries, DROP COLUMN looked_at;

NOTIFY pgrst, 'reload schema';
COMMIT;
