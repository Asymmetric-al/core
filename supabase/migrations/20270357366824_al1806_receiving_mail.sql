-- AL-1806. Mail that comes in through an organization's own signed address (REQ26-D25-R05, R06, R07,
-- R20, R29, R30, R31). 20270357366822 keeps the connection and proves it. This file takes what arrives
-- there, says which key may read it, and names the exact mailbox a message was sent to. While
-- RESEND_RECEIVING_ENABLED is off, no signed address takes a call and no account is looked through.
-- The worker still asks which key reads a message, and the regular job still finishes what came in. No
-- organization has a signed address before the release has tested a mail server.
--
-- Adds:
-- 1. private.mail_receiving_arrivals: through which Resend account a message came in, and with which
--    secret. One row for each account. A row never changes, so a message never passes to another
--    account. A message that today's shared path took first has no row and stays with that path.
-- 2. private.mail_receiving_origins: what the original of a message says about the mailbox it was sent
--    to and the domain that sent it. Only the line of a mail server that the release has tested
--    counts. The first reading stays. An original that could not be read is asked for again, ten
--    times at most. The row is erased when Support hands the message over sealed.
-- 3. private.usable_receiving_secrets and private.arrived_mail_keys: the one place that decides which
--    secrets count now, and which key reads a message.
-- 4. mail_receiving_door, mail_receiving_store, mail_receiving_apply_event and mail_receiving_refused,
--    for the route behind the signed address. The two that store ask again whether the secret counts.
-- 5. mail_receiving_read_key and mail_receiving_record_origin, for the worker that reads a message.
-- 6. mail_receiving_due, mail_receiving_note_lookup and mail_receiving_key_refused, for the regular
--    job. It ends old secrets in time, hands messages on that waited for a key, asks again for
--    originals that could not be read, and looks through each account once a day for missed mail.
-- 7. private.mail_receiving_evidence, for the setup of a Support address (tenant_guard): the exact
--    mailbox, or the reason why there is none. private.mail_delivery_evidence, for the delivery of a
--    message, also counts what was read through an earlier account of the organization.
-- 8. An index on private.mail_event_holds: a path that stores a message clears what is on hold for it.
-- 12. admin_unread_mail_reasons, for Mission Control: why the body of an email could not be read.
--
-- Changes:
-- 9. public.mail_inbound_store: today's path leaves out a domain that has moved to an organization's
--    own address. No domain has moved yet, so it answers as before.
-- 10. private.mail_return_address_proved: once a domain has moved, an address there counts for answers
--    only while the organization's own address takes its mail.
-- 11. tenant_guard.mail_receiving_status also says when mail last came in. A trigger keeps the count of
--     messages waiting for a key stable during a reviewed change.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on public.email_inbound_messages, for two triggers and the
-- foreign keys of two empty tables, and on public.tenants, for those foreign keys, and SHARE on
-- private.mail_event_holds, for the index. That table holds the events of 90 days that nobody could
-- place. Arriving mail and its worker wait that long. Each wait of this file is at most five seconds
-- (55P03) and changes nothing: run the file again.
--
-- The running release calls none of the new functions. The three it knows keep their arguments and
-- the shape of their answers.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE (42P07) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.mail_receiving_arrivals') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366824.
--
-- Grants: docs/security/function-execute-grants/al-1806-receiving-mail.md.
-- Down: rollback_20270357366824_al1806_receiving_mail.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.mail_receiving_arrivals (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  inbound_email_id uuid NOT NULL,
  generation integer NOT NULL,
  secret_id uuid NOT NULL,
  provider_event_id text CHECK (pg_catalog.char_length(provider_event_id) BETWEEN 1 AND 256),
  older_domain text CHECK (older_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, inbound_email_id, generation),
  FOREIGN KEY (tenant_id, inbound_email_id)
    REFERENCES public.email_inbound_messages (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, generation) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, secret_id)
    REFERENCES private.tenant_resend_secret_revisions (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX mail_receiving_arrival_newest
  ON private.mail_receiving_arrivals (tenant_id, generation, recorded_at DESC);
COMMENT ON TABLE private.mail_receiving_arrivals IS
  'AL-1806: the messages that came in through an organization''s own signed address or its look-up, one row for each Resend account. older_domain: the message named a domain that today''s shared path served then. Rows are only added, never changed.';

CREATE TABLE private.mail_receiving_origins (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  inbound_email_id uuid NOT NULL,
  key_id uuid NOT NULL,
  mail_server text,
  address text CHECK (address ~ '^[^@[:space:]<>]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'
                      AND pg_catalog.char_length(address) <= 254),
  address_reason text CHECK (address_reason IN ('not_read', 'no_original', 'no_trusted_hop', 'several_addresses',
                                                'outside_domain')),
  sender_domain text CHECK (sender_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  sender_reason text CHECK (sender_reason IN ('not_read', 'no_original', 'not_proved', 'source_unqualified')),
  attempts smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 10),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, inbound_email_id),
  FOREIGN KEY (tenant_id, inbound_email_id)
    REFERENCES public.email_inbound_messages (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, key_id)
    REFERENCES private.tenant_resend_secret_revisions (tenant_id, id) ON DELETE RESTRICT,
  CHECK ((address IS NULL) = (address_reason IS NOT NULL)),
  CHECK ((sender_domain IS NULL) = (sender_reason IS NOT NULL)),
  CHECK ((address_reason IS NOT DISTINCT FROM 'not_read') = (sender_reason IS NOT DISTINCT FROM 'not_read')),
  CHECK (mail_server IS NOT NULL OR (address IS NULL AND sender_domain IS NULL))
);
CREATE INDEX mail_receiving_origin_open
  ON private.mail_receiving_origins (recorded_at) WHERE address_reason = 'not_read';
COMMENT ON TABLE private.mail_receiving_origins IS
  'AL-1806: the mailbox a message was sent to and the domain that sent it, as one tested mail server wrote them on the original. not_read: the original could not be fetched yet, and attempts counts the tries. Every other row stays as it is. Erased when the message is handed over sealed.';

CREATE INDEX mail_event_hold_arriving
  ON private.mail_event_holds (message_id) WHERE event_type = 'email.received';

DO $rights$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['private.mail_receiving_arrivals', 'private.mail_receiving_origins'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', name);
    EXECUTE pg_catalog.format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', name);
    EXECUTE pg_catalog.format('REVOKE ALL ON %s FROM PUBLIC, anon, authenticated, service_role', name);
    EXECUTE pg_catalog.format('GRANT SELECT ON %s TO tenant_guard', name);
    EXECUTE pg_catalog.format(
      'CREATE POLICY tenant_guard_isolation ON %s FOR ALL TO tenant_guard
         USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
         WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))', name);
  END LOOP;
END $rights$;
GRANT INSERT, UPDATE (key_id, mail_server, address, address_reason, sender_domain, sender_reason, attempts, recorded_at)
  ON private.mail_receiving_origins TO tenant_guard;

-- Waiting mail can change without a new key or a new revision. Writers share the tenant lock, so
-- they can still work in parallel. Disconnect, Stop and Remove take it exclusively before counting.
CREATE FUNCTION private.lock_mail_waiting_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.body_retrieval_status = 'pending'
     AND OLD.body_retrieval_error = 'inbound_receiving_waiting' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtext('asym-mail-receiving-waiting'), pg_catalog.hashtext(OLD.tenant_id::text));
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.body_retrieval_status = 'pending'
     AND NEW.body_retrieval_error = 'inbound_receiving_waiting' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtext('asym-mail-receiving-waiting'), pg_catalog.hashtext(NEW.tenant_id::text));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER lock_mail_waiting_change
  AFTER INSERT OR DELETE OR UPDATE OF tenant_id, body_retrieval_status, body_retrieval_error
  ON public.email_inbound_messages FOR EACH ROW EXECUTE FUNCTION private.lock_mail_waiting_change();

CREATE FUNCTION private.forget_mail_origin()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.mail_receiving_origins AS o
   WHERE o.tenant_id = NEW.tenant_id AND o.inbound_email_id = NEW.id;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.forget_mail_origin() IS
  'AL-1806: a message that is handed over sealed leaves nothing here about its sender or mailbox.';
CREATE TRIGGER forget_mail_origin
  AFTER UPDATE OF withdrawn_at ON public.email_inbound_messages
  FOR EACH ROW WHEN (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL)
  EXECUTE FUNCTION private.forget_mail_origin();

-- Mail still arrives while an administrator has paused receiving. Only reading stops then.
CREATE FUNCTION private.usable_receiving_secrets(p_tenant_id uuid, p_environment text)
RETURNS TABLE (id uuid, purpose text, connection_id uuid, generation integer, state text, sealed text, key_id text)
LANGUAGE sql STABLE ROWS 2 SET search_path = ''
AS $$
  SELECT x.id, x.purpose, x.connection_id, x.generation, x.state, x.sealed, x.key_id
    FROM private.tenant_resend_receiving AS r
    JOIN public.tenant_email_settings AS s ON s.tenant_id = r.tenant_id AND s.is_connected
    JOIN private.tenant_resend_secret_revisions AS x ON x.tenant_id = r.tenant_id
   WHERE r.tenant_id = p_tenant_id AND r.removed_at IS NULL AND r.environment = p_environment
     AND (x.state = 'current' OR (x.state = 'overlap' AND x.overlap_until > pg_catalog.now()))
     AND (x.purpose = 'signing_secret' OR (r.paused_at IS NULL AND (x.state = 'overlap'
          OR (SELECT n.may_read FROM private.mail_receiving_now(p_tenant_id) AS n))));
$$;
COMMENT ON FUNCTION private.usable_receiving_secrets(uuid, text) IS
  'AL-1806: the signing secrets that may still sign for this organization, and the receiving keys that may read its mail now, in this deployment.';

-- The key of the account in use can come back, and that of an earlier account is there for a few days.
-- Two accounts of an organization can have the same message. Then the best one counts.
CREATE FUNCTION private.arrived_mail_keys(p_tenant_id uuid, p_environment text, p_messages uuid[])
RETURNS TABLE (inbound_email_id uuid, state text, key_id uuid)
LANGUAGE sql STABLE ROWS 20 SET search_path = ''
AS $$
  WITH account AS (
    SELECT own.generation, usable.id AS key_id,
           CASE WHEN usable.id IS NOT NULL THEN 'ready'
                WHEN r.removed_at IS NULL AND (own.generation = r.generation OR EXISTS (
                  SELECT 1 FROM private.tenant_resend_secret_revisions AS x
                   WHERE x.tenant_id = p_tenant_id AND x.generation = own.generation AND x.purpose = 'receiving_key'
                     AND x.state = 'overlap' AND x.overlap_until > pg_catalog.now())) THEN 'waiting'
                ELSE 'gone' END AS state
      FROM private.tenant_resend_receiving AS r
      JOIN private.tenant_resend_accounts AS own ON own.tenant_id = r.tenant_id
      LEFT JOIN private.usable_receiving_secrets(p_tenant_id, p_environment) AS usable
        ON usable.purpose = 'receiving_key' AND usable.generation = own.generation
     WHERE r.tenant_id = p_tenant_id
  )
  SELECT DISTINCT ON (a.inbound_email_id) a.inbound_email_id, account.state, account.key_id
    FROM private.mail_receiving_arrivals AS a
    JOIN account ON account.generation = a.generation
   WHERE a.tenant_id = p_tenant_id AND a.inbound_email_id = ANY (p_messages)
   ORDER BY a.inbound_email_id, account.state = 'ready' DESC, account.state = 'waiting' DESC, a.generation DESC;
$$;
COMMENT ON FUNCTION private.arrived_mail_keys(uuid, text, uuid[]) IS
  'AL-1806: for each of these messages that came in through the organization''s own signed address, whether a receiving key may read it now (ready, with the key), can do so later (waiting), or never again (gone). A message of today''s path has no row.';

-- The release that trusted a mail server can also stop trusting it. Then what that server wrote no
-- longer counts, also for a message that was read before.
CREATE FUNCTION private.mail_receiving_evidence(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS TABLE (
  connection_id uuid, connection_revision integer, receiving_address text, received_at timestamptz, reason text,
  sender_domain text, sender_reason text
)
LANGUAGE sql STABLE ROWS 1 SET search_path = ''
AS $$
  SELECT a.connection_id, a.generation, CASE WHEN why.reason IS NULL THEN o.address END, m.received_at, why.reason,
         CASE WHEN why.sender_reason IS NULL THEN o.sender_domain END, why.sender_reason
    FROM (SELECT) AS one
    LEFT JOIN LATERAL (
      SELECT arrived.generation, arrived.older_domain, account.connection_id, arrived.generation = r.generation AS newest
        FROM private.mail_receiving_arrivals AS arrived
        JOIN private.tenant_resend_accounts AS account
          ON account.tenant_id = arrived.tenant_id AND account.generation = arrived.generation
        JOIN private.tenant_resend_receiving AS r ON r.tenant_id = arrived.tenant_id
       WHERE arrived.tenant_id = p_tenant_id AND arrived.inbound_email_id = p_inbound_email_id
       ORDER BY arrived.generation DESC LIMIT 1
    ) AS a ON true
    LEFT JOIN public.email_inbound_messages AS m
      ON a.generation IS NOT NULL AND m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
    LEFT JOIN private.mail_receiving_origins AS o
      ON a.generation IS NOT NULL AND o.tenant_id = p_tenant_id AND o.inbound_email_id = p_inbound_email_id
   -- Who sent a message, only the server that wrote its first line can say. So both facts are of one server.
   CROSS JOIN LATERAL (
     SELECT pg_catalog.count(*) > 0 AS addresses, pg_catalog.count(sender.mail_server) > 0 AS senders,
            o.address IS NOT NULL
              AND COALESCE(pg_catalog.bool_or(source.mail_server = o.mail_server), false) AS address,
            o.sender_domain IS NOT NULL
              AND COALESCE(pg_catalog.bool_or(sender.mail_server = o.mail_server), false) AS sender
       FROM private.mail_receiving_sources AS source
       LEFT JOIN private.mail_receiving_sources AS sender
         ON sender.fact = 'sender_domain' AND sender.mail_server = source.mail_server
      WHERE source.fact = 'receiving_address'
   ) AS trusted
   CROSS JOIN LATERAL (
     SELECT CASE
              WHEN a.generation IS NULL THEN 'not_received_here'
              WHEN a.older_domain IS NOT NULL
                   AND (o.address IS NULL OR pg_catalog.split_part(o.address, '@', 2) = a.older_domain)
                THEN 'not_received_here'
              WHEN NOT a.newest THEN 'connection_changed'
              WHEN trusted.address THEN NULL
              WHEN NOT trusted.addresses THEN 'source_unqualified'
              WHEN o.inbound_email_id IS NULL THEN 'not_read'
              ELSE COALESCE(o.address_reason, 'source_unqualified') END AS reason,
            CASE
              WHEN a.generation IS NULL THEN 'not_received_here'
              WHEN trusted.sender THEN NULL
              WHEN NOT trusted.senders THEN 'source_unqualified'
              WHEN o.inbound_email_id IS NULL THEN 'not_read'
              ELSE COALESCE(o.sender_reason, 'source_unqualified') END AS sender_reason
   ) AS why;
$$;
COMMENT ON FUNCTION private.mail_receiving_evidence(uuid, uuid) IS
  'AL-1806: the exact mailbox a message was sent to and the proved domain of its sender, or the reason why there is none. Always one row. It needs no organization in the session: it answers for the one in its argument.';

-- A test proves the way through one account, so the function above answers for the newest account only. A
-- message is no test: the mailbox it was sent to stays true when the organization changes its account.
CREATE FUNCTION private.mail_delivery_evidence(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS TABLE (receiving_address text, received_at timestamptz, reason text, sender_domain text)
LANGUAGE sql STABLE ROWS 1 SET search_path = ''
AS $$
  SELECT CASE WHEN e.reason IS NULL THEN e.receiving_address ELSE earlier.address END, e.received_at,
         CASE WHEN e.reason = 'connection_changed' AND earlier.counts THEN earlier.reason ELSE e.reason END,
         e.sender_domain
    FROM private.mail_receiving_evidence(p_tenant_id, p_inbound_email_id) AS e
    LEFT JOIN LATERAL (
      SELECT true AS counts, CASE WHEN why.reason IS NULL THEN o.address END AS address, why.reason
        FROM private.tenant_resend_secret_revisions AS x
        LEFT JOIN private.mail_receiving_origins AS o
          ON o.tenant_id = x.tenant_id AND o.inbound_email_id = p_inbound_email_id
        -- The next account ends the time of this one: seven days later.
        LEFT JOIN private.tenant_resend_accounts AS later
          ON later.tenant_id = x.tenant_id AND later.generation = x.generation + 1
       CROSS JOIN LATERAL (
         SELECT CASE
                  WHEN NOT EXISTS (SELECT 1 FROM private.mail_receiving_sources AS source
                                    WHERE source.fact = 'receiving_address'
                                      AND (o.address IS NULL OR source.mail_server = o.mail_server))
                    THEN 'source_unqualified'
                  WHEN o.inbound_email_id IS NULL THEN 'not_read'
                  ELSE o.address_reason END AS reason) AS why
       WHERE x.tenant_id = p_tenant_id AND x.purpose = 'receiving_key' AND x.state NOT IN ('pending', 'fenced')
         AND x.generation IN (SELECT a.generation FROM private.mail_receiving_arrivals AS a
                               WHERE a.tenant_id = p_tenant_id AND a.inbound_email_id = p_inbound_email_id)
         AND CASE WHEN o.inbound_email_id IS NULL OR o.address_reason = 'not_read'
                  THEN x.state = 'overlap' AND x.overlap_until > pg_catalog.now()
                  ELSE x.id = o.key_id
                       AND (later.started_at IS NULL OR o.recorded_at < later.started_at + interval '7 days') END
       LIMIT 1
    ) AS earlier ON e.reason = 'connection_changed';
$$;
COMMENT ON FUNCTION private.mail_delivery_evidence(uuid, uuid) IS
  'AL-1806: the exact mailbox a message goes to, or the reason why nobody can name it. It says what private.mail_receiving_evidence says, and for a message of an earlier account of the same organization also what was read there, until seven days after the change, with a key that nobody stopped. For delivery only: a test counts for its own account. Always one row.';

-- An organization's own move counts for good. Another organization's move counts while that one still
-- receives the domain.
CREATE FUNCTION private.mail_domain_moved(p_tenant_id uuid, p_domain text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.tenant_resend_moved_domains AS m WHERE m.tenant_id = p_tenant_id AND m.domain = p_domain
  ) OR EXISTS (
    SELECT 1 FROM private.mail_domain_claims(ARRAY[p_domain]) AS claim
     WHERE claim.signed AND claim.tenant_id <> p_tenant_id
  );
$$;
COMMENT ON FUNCTION private.mail_domain_moved(uuid, text) IS
  'AL-1806: whether today''s shared path has to leave this domain out for the organization, because its mail comes in through the own address of that or another organization.';

CREATE FUNCTION private.mail_domain_comes_in(p_tenant_id uuid, p_domain text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.mail_receiving_now(p_tenant_id) AS n
      JOIN private.tenant_resend_moved_domains AS m
        ON m.tenant_id = p_tenant_id AND m.generation = n.generation AND m.domain = p_domain
     CROSS JOIN LATERAL private.mail_receiving_domains(p_tenant_id, n.generation) AS d
     WHERE n.live AND n.key_proved AND n.signing_id IS NOT NULL AND n.address_outcome = 'ready'
       AND n.paused_reason IS DISTINCT FROM 'compromised' AND d.name = p_domain AND d.state = 'ready'
       -- A pause hides whether the organization meanwhile sends from another account.
       AND EXISTS (
         SELECT 1 FROM private.tenant_resend_evidence AS e
           JOIN public.tenant_email_settings AS s
             ON s.tenant_id = e.tenant_id AND s.connection_verified_at = e.sending_verified_at
          WHERE e.tenant_id = p_tenant_id AND e.generation = n.generation AND e.kind = 'account'
            AND e.outcome = 'same' AND e.receiving_key_id = n.key_id)
  );
$$;
COMMENT ON FUNCTION private.mail_domain_comes_in(uuid, text) IS
  'AL-1806: whether mail to this domain comes in through the organization''s own signed address, by the last clear findings, also while an administrator has paused reading.';

-- Every message in the account comes to this address. One that names only a domain of another
-- organization can be a copy sent here without a word. It can also be the mail of an organization that
-- uses the same account, and then nobody here may see it. The second is possible only when the account
-- has that domain, or when nobody has read the whole list of its domains since the other one proved it.
CREATE FUNCTION private.mail_names_other_organization(p_tenant_id uuid, p_generation integer, p_domains text[])
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH claimed AS (
    SELECT claim.domain, claim.since FROM private.mail_domain_claims(p_domains) AS claim
     WHERE claim.tenant_id <> p_tenant_id
  ), listed AS (
    SELECT d.name FROM private.mail_receiving_domains(p_tenant_id, p_generation) AS d WHERE d.name = ANY (p_domains)
  )
  SELECT EXISTS (
    SELECT 1 FROM claimed
     WHERE claimed.domain IN (SELECT listed.name FROM listed)
        OR COALESCE(claimed.since >= (
             SELECT pg_catalog.max(e.checked_at) FROM private.tenant_resend_evidence AS e
              WHERE e.tenant_id = p_tenant_id AND e.generation = p_generation AND e.kind = 'domains'
                AND e.outcome = 'read' AND (e.facts ->> 'complete')::boolean), true)
  ) AND NOT EXISTS (
    SELECT 1 FROM listed WHERE listed.name NOT IN (SELECT claimed.domain FROM claimed)
  );
$$;
COMMENT ON FUNCTION private.mail_names_other_organization(uuid, integer, text[]) IS
  'AL-1806: whether a message to these domains, found in this Resend account, can be the mail of another organization that uses the same account. It says no as soon as one of them is a domain of this account that nobody else has.';

CREATE FUNCTION private.end_receiving_overlap(p_tenant_id uuid, p_secret_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_purpose text;
  v_generation integer;
BEGIN
  UPDATE private.tenant_resend_secret_revisions AS x
     SET state = 'retired', sealed = NULL, key_id = NULL, overlap_until = NULL,
         ended_at = pg_catalog.clock_timestamp()
   WHERE x.tenant_id = p_tenant_id AND x.id = p_secret_id AND x.state = 'overlap'
  RETURNING x.purpose, x.generation INTO v_purpose, v_generation;
  IF v_purpose = 'receiving_key' THEN
    PERFORM private.end_receiving_lookup(p_tenant_id, v_generation);
  END IF;
END;
$$;
COMMENT ON FUNCTION private.end_receiving_overlap(uuid, uuid) IS
  'AL-1806: ends one secret of an earlier account or an earlier signing secret, and erases it. With the receiving key an open look-up of that account ends too.';

REVOKE ALL ON FUNCTION
  private.lock_mail_waiting_change(), private.forget_mail_origin(), private.usable_receiving_secrets(uuid, text),
  private.arrived_mail_keys(uuid, text, uuid[]),
  private.mail_receiving_evidence(uuid, uuid), private.mail_delivery_evidence(uuid, uuid),
  private.mail_domain_moved(uuid, text),
  private.mail_domain_comes_in(uuid, text), private.mail_names_other_organization(uuid, integer, text[]),
  private.end_receiving_overlap(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.usable_receiving_secrets(uuid, text), private.arrived_mail_keys(uuid, text, uuid[]),
  private.mail_receiving_evidence(uuid, uuid), private.mail_delivery_evidence(uuid, uuid)
  TO tenant_guard;

-- The route asks this before it can check a signature. It answers the same for an address that does
-- not exist and for one that takes nothing.
CREATE FUNCTION public.mail_receiving_door(p_route_id uuid, p_environment text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT pg_catalog.jsonb_build_object('outcome', 'open', 'tenant_id', r.tenant_id, 'secrets',
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('id', x.id, 'sealed', x.sealed, 'key_id', x.key_id)
               ORDER BY x.state, x.generation DESC, x.id))
      FROM private.tenant_resend_receiving AS r
      JOIN public.tenants AS t ON t.id = r.tenant_id AND t.status <> 'closed'
     CROSS JOIN LATERAL private.usable_receiving_secrets(r.tenant_id, p_environment) AS x
     WHERE r.route_id = p_route_id AND x.purpose = 'signing_secret'
     GROUP BY r.tenant_id), '{"outcome":"closed"}'::jsonb);
$$;
COMMENT ON FUNCTION public.mail_receiving_door(uuid, text) IS
  'AL-1806: the organization behind a signed address and the sealed signing secrets that count now. EXECUTE for service_role only.';

CREATE FUNCTION public.mail_receiving_refused(p_route_id uuid, p_environment text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  UPDATE private.tenant_resend_receiving AS r SET last_refused_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = (
     SELECT found.tenant_id FROM private.tenant_resend_receiving AS found
      WHERE found.route_id = p_route_id AND found.environment = p_environment AND found.removed_at IS NULL
        AND (found.last_refused_at IS NULL
             OR found.last_refused_at < pg_catalog.clock_timestamp() - interval '1 minute')
        FOR UPDATE SKIP LOCKED);
$$;
COMMENT ON FUNCTION public.mail_receiving_refused(uuid, text) IS
  'AL-1806: notes, once a minute at most, that a call to this signed address was refused. EXECUTE for service_role only.';

-- The organization comes from the secret that signed the call, or from the key of the look-up. Nothing
-- in the message can choose another one: what it says about recipients can only put it on hold.
CREATE FUNCTION public.mail_receiving_store(
  p_expected_tenant_id uuid, p_secret_id uuid, p_environment text, p_message jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_email text := NULLIF(p_message ->> 'resend_email_id', '');
  v_event text := NULLIF(p_message ->> 'event_id', '');
  v_received timestamptz :=
    COALESCE(NULLIF(p_message ->> 'received_at', '')::timestamptz, pg_catalog.clock_timestamp());
  v_to text[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message -> 'to_recipients', 'null'::jsonb)));
  v_cc text[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message -> 'cc_recipients', 'null'::jsonb)));
  v_bcc text[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message -> 'bcc_recipients', 'null'::jsonb)));
  v_for text[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message -> 'received_for', 'null'::jsonb)));
  v_domains text[] := ARRAY(
    SELECT DISTINCT private.mail_inbound_domain(r.address) FROM pg_catalog.unnest(v_to || v_cc || v_bcc || v_for) AS r(address)
     WHERE private.mail_inbound_domain(r.address) IS NOT NULL);
  v_secret record;
  v_id uuid;
  v_owner uuid;
  v_older text;
  v_moved boolean;
  v_held uuid;
  v_created boolean := false;
  v_again boolean := false;
BEGIN
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'mail_inbound_invalid' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(private.share_lock_tenant(p_expected_tenant_id), 'closed') = 'closed' THEN
    RETURN '{"outcome":"closed"}'::jsonb;
  END IF;
  -- The two locks of public.mail_inbound_store, in its order: both paths can hear of one message.
  IF v_event IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('asym-mail-provider-event:' || v_event, 0));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('asym-mail-inbound-message'), pg_catalog.hashtext(v_email));
  SELECT m.id, m.tenant_id INTO v_id, v_owner FROM public.email_inbound_messages AS m
   WHERE m.resend_email_id = v_email FOR NO KEY UPDATE;
  PERFORM private.lock_mail_receiving(p_expected_tenant_id);
  SELECT x.* INTO v_secret FROM private.usable_receiving_secrets(p_expected_tenant_id, p_environment) AS x
   WHERE x.id = p_secret_id;
  IF NOT FOUND THEN
    RETURN '{"outcome":"closed"}'::jsonb;
  END IF;
  IF (v_secret.purpose = 'signing_secret') IS DISTINCT FROM (v_event IS NOT NULL) THEN
    RAISE EXCEPTION 'mail_inbound_invalid' USING ERRCODE = '22023';
  END IF;

  IF v_id IS NULL THEN
    v_moved := EXISTS (SELECT 1 FROM private.tenant_resend_moved_domains AS m
                        WHERE m.tenant_id = p_expected_tenant_id AND m.domain = ANY (v_domains));
    SELECT pg_catalog.lower(s.inbound_domain_proven) INTO v_older FROM public.tenant_email_settings AS s
     WHERE NOT v_moved AND s.tenant_id = p_expected_tenant_id
       AND pg_catalog.lower(s.inbound_domain_proven) = ANY (v_domains)
       AND NOT private.mail_domain_moved(p_expected_tenant_id, pg_catalog.lower(s.inbound_domain_proven));
    -- Today's path reads such a message without the receiving key. While that key may not read, a
    -- message stored here would only wait. The look-up asks again later.
    IF v_older IS NOT NULL AND v_secret.purpose = 'signing_secret' AND NOT EXISTS (
         SELECT 1 FROM private.usable_receiving_secrets(p_expected_tenant_id, p_environment) AS x
          WHERE x.purpose = 'receiving_key' AND x.generation = v_secret.generation) THEN
      RETURN '{"outcome":"older_path"}'::jsonb;
    END IF;
    IF NOT v_moved AND v_older IS NULL
       AND private.mail_names_other_organization(p_expected_tenant_id, v_secret.generation, v_domains) THEN
      v_owner := NULL;
    ELSE
      v_owner := p_expected_tenant_id;
    END IF;
  END IF;
  IF v_owner IS DISTINCT FROM p_expected_tenant_id THEN
    INSERT INTO private.mail_event_holds (provider_event_id, message_id, event_type, cause, occurred_at)
    VALUES (pg_catalog.format('receiving/%s/%s', v_secret.connection_id, COALESCE(v_event, v_email)), v_email,
            'email.received', 'inbound_other_organization', v_received)
    ON CONFLICT (provider_event_id) DO NOTHING RETURNING id INTO v_held;
    RETURN pg_catalog.jsonb_build_object('outcome', 'held', 'duplicate', v_held IS NULL);
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.email_inbound_messages (tenant_id, resend_email_id, event_type, from_email, subject,
      to_recipients, cc_recipients, bcc_recipients, received_at, payload, received_via_connection)
    VALUES (p_expected_tenant_id, v_email, 'email.received',
      COALESCE(NULLIF(p_message ->> 'from_email', ''), 'unknown@example.invalid'),
      NULLIF(p_message ->> 'subject', ''), v_to, v_cc, v_bcc, v_received,
      COALESCE(p_message -> 'payload', '{}'::jsonb), true)
    RETURNING id INTO v_id;
    v_created := true;
  END IF;
  -- The path that took a message first keeps it.
  IF v_created OR EXISTS (SELECT 1 FROM private.mail_receiving_arrivals AS a
                           WHERE a.tenant_id = p_expected_tenant_id AND a.inbound_email_id = v_id) THEN
    INSERT INTO private.mail_receiving_arrivals
      (tenant_id, inbound_email_id, generation, secret_id, provider_event_id, older_domain)
    VALUES (p_expected_tenant_id, v_id, v_secret.generation, v_secret.id, v_event,
            CASE WHEN v_created THEN v_older ELSE (
              SELECT first.older_domain FROM private.mail_receiving_arrivals AS first
               WHERE first.tenant_id = p_expected_tenant_id AND first.inbound_email_id = v_id
               ORDER BY first.recorded_at, first.generation LIMIT 1) END)
    ON CONFLICT DO NOTHING;
    IF FOUND AND NOT v_created THEN
      -- Another account of the organization has it too, and with it another key.
      UPDATE public.email_inbound_messages AS m
         SET body_retrieval_status = 'pending', body_retrieval_error = NULL, initial_dispatch_request_id = NULL
       WHERE m.id = v_id AND m.withdrawn_at IS NULL
         AND ((m.body_retrieval_status = 'pending' AND m.body_retrieval_error = 'inbound_receiving_waiting')
              OR (m.body_retrieval_status = 'failed' AND m.body_retrieval_error = 'inbound_receiving_key_gone'));
      v_again := FOUND;
    END IF;
  END IF;
  DELETE FROM private.mail_event_holds AS h
   WHERE h.message_id = v_email AND h.event_type = 'email.received'
     AND (h.cause <> 'inbound_other_organization'
          OR pg_catalog.starts_with(h.provider_event_id, pg_catalog.format('receiving/%s/', v_secret.connection_id)));
  RETURN pg_catalog.jsonb_build_object('outcome', 'stored', 'id', v_id, 'created', v_created, 'again', v_again);
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_store(uuid, uuid, text, jsonb) IS
  'AL-1806: stores a message that came in through an organization''s own signed address or its look-up, once. again: the message is to be read again. older_path: today''s shared path takes this one, and nothing is stored here. EXECUTE for service_role only.';

CREATE FUNCTION public.mail_receiving_apply_event(
  p_expected_tenant_id uuid, p_secret_id uuid, p_environment text, p_event jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_type text := NULLIF(p_event ->> 'type', '');
  v_event text := NULLIF(p_event ->> 'event_id', '');
  v_message text := NULLIF(p_event ->> 'message_id', '');
  v_cause text := CASE WHEN NULLIF(p_event ->> 'message_id', '') IS NULL THEN 'no_message' ELSE 'no_record' END;
  v_connection uuid;
  v_hold text;
  v_held uuid;
BEGIN
  IF v_event IS NULL OR v_type IS NULL OR (v_type = 'email.received' AND v_message IS NOT NULL) THEN
    RAISE EXCEPTION 'mail_event_invalid' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(private.share_lock_tenant(p_expected_tenant_id), 'closed') = 'closed' THEN
    RETURN '{"outcome":"closed"}'::jsonb;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-mail-provider-event:' || v_event, 0));
  PERFORM private.lock_mail_receiving(p_expected_tenant_id);
  SELECT x.connection_id INTO v_connection
    FROM private.usable_receiving_secrets(p_expected_tenant_id, p_environment) AS x
   WHERE x.id = p_secret_id AND x.purpose = 'signing_secret';
  IF NOT FOUND THEN
    RETURN '{"outcome":"closed"}'::jsonb;
  END IF;

  v_hold := pg_catalog.format('receiving/%s/%s', v_connection, v_event);
  PERFORM 1 FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_expected_tenant_id AND l.resend_message_id = v_message FOR UPDATE;
  IF FOUND THEN
    DELETE FROM private.mail_event_holds AS h WHERE h.provider_event_id = v_hold;
    RETURN public.mail_delivery_apply_event(p_event);
  END IF;
  -- The account can also send mail that Asym knows nothing about. Only for a message that carries the
  -- mark of Asym can the record still come. The answer is the same for one of another organization, so
  -- that nobody learns of it here.
  IF v_type <> 'email.received' AND (p_event ->> 'marked')::boolean IS NOT TRUE THEN
    RETURN '{"attached":false,"held":false}'::jsonb;
  END IF;
  INSERT INTO private.mail_event_holds (provider_event_id, message_id, event_type, cause, occurred_at)
  VALUES (v_hold, v_message, v_type, v_cause,
          COALESCE(NULLIF(p_event ->> 'occurred_at', '')::timestamptz, pg_catalog.clock_timestamp()))
  ON CONFLICT (provider_event_id) DO NOTHING RETURNING id INTO v_held;
  RETURN pg_catalog.jsonb_build_object('attached', false, 'held', true, 'duplicate', v_held IS NULL, 'cause', v_cause);
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_apply_event(uuid, uuid, text, jsonb) IS
  'AL-1806: public.mail_delivery_apply_event for an event that came to an organization''s own signed address. It reaches only messages that organization sent. marked: the message carries the mark of Asym. An arriving message comes here only when its event names none. EXECUTE for service_role only.';

CREATE FUNCTION public.mail_receiving_due(p_environment text, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_asked_at constant timestamptz := pg_catalog.clock_timestamp();
  v_found record;
  v_ended integer := 0;
  v_again jsonb;
  v_originals jsonb;
BEGIN
  FOR v_found IN
    SELECT x.tenant_id, x.id
      FROM private.tenant_resend_secret_revisions AS x
      JOIN private.tenant_resend_receiving AS r ON r.tenant_id = x.tenant_id
     WHERE x.state = 'overlap' AND x.overlap_until <= pg_catalog.now()
     ORDER BY x.tenant_id, x.id LIMIT p_limit
       FOR UPDATE OF r SKIP LOCKED
  LOOP
    PERFORM private.end_receiving_overlap(v_found.tenant_id, v_found.id);
    v_ended := v_ended + 1;
  END LOOP;

  -- Nobody can be sure that Resend told about every message.
  FOR v_found IN
    SELECT owed.tenant_id, owed.generation, owed.complete_until
      FROM private.tenant_resend_lookups AS owed
      JOIN private.tenant_resend_receiving AS r ON r.tenant_id = owed.tenant_id
      JOIN public.tenants AS t ON t.id = owed.tenant_id AND t.status = 'active'
     WHERE owed.since IS NULL AND owed.complete_until <= pg_catalog.now() - interval '24 hours'
       AND EXISTS (SELECT 1 FROM private.usable_receiving_secrets(owed.tenant_id, p_environment) AS x
                    WHERE x.purpose = 'receiving_key' AND x.generation = owed.generation)
     ORDER BY owed.complete_until, owed.tenant_id, owed.generation LIMIT p_limit
       FOR UPDATE OF r SKIP LOCKED
  LOOP
    PERFORM private.owe_receiving_lookup(v_found.tenant_id, v_found.generation, v_found.complete_until);
  END LOOP;

  -- A message that no key can read any more goes on too: its worker says so where people see it. Every
  -- organization gets its turn, so one with much waiting mail does not hold up the others.
  WITH asked AS (
    SELECT r.tenant_id, pg_catalog.array_agg(m.id) AS messages
      FROM private.tenant_resend_receiving AS r
      JOIN public.tenants AS t ON t.id = r.tenant_id AND t.status = 'active'
      JOIN public.email_inbound_messages AS m ON m.tenant_id = r.tenant_id
     WHERE r.environment = p_environment AND m.body_retrieval_status = 'pending'
       AND m.body_retrieval_error = 'inbound_receiving_waiting' AND m.withdrawn_at IS NULL
     GROUP BY r.tenant_id
  ), turns AS (
    SELECT m.id, m.received_at,
           pg_catalog.row_number() OVER (PARTITION BY m.tenant_id ORDER BY m.received_at, m.id) AS turn
      FROM asked
     CROSS JOIN LATERAL private.arrived_mail_keys(asked.tenant_id, p_environment, asked.messages) AS arrived
      JOIN public.email_inbound_messages AS m ON m.id = arrived.inbound_email_id
     WHERE arrived.state <> 'waiting'
  ), chosen AS (
    SELECT m.id, turns.turn
      FROM turns JOIN public.email_inbound_messages AS m ON m.id = turns.id
     WHERE m.body_retrieval_status = 'pending' AND m.body_retrieval_error = 'inbound_receiving_waiting'
       AND m.withdrawn_at IS NULL
     ORDER BY turns.turn, turns.received_at, m.id LIMIT p_limit
       FOR NO KEY UPDATE OF m SKIP LOCKED
  ), again AS (
    UPDATE public.email_inbound_messages AS m SET body_retrieval_error = NULL, initial_dispatch_request_id = NULL
      FROM chosen WHERE m.id = chosen.id
    RETURNING m.tenant_id, m.id, m.resend_email_id, m.received_at, chosen.turn
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tenant_id', again.tenant_id, 'id', again.id, 'resend_email_id', again.resend_email_id)
           ORDER BY again.turn, again.received_at, again.id)
    INTO v_again FROM again;

  -- After 15 minutes, then twice as long each time. The last of the ten tries comes after five days.
  WITH open AS (
    SELECT o.tenant_id, o.inbound_email_id, o.recorded_at
      FROM private.mail_receiving_origins AS o
      JOIN private.tenant_resend_receiving AS r ON r.tenant_id = o.tenant_id AND r.environment = p_environment
      JOIN public.tenants AS t ON t.id = o.tenant_id AND t.status = 'active'
     WHERE o.address_reason = 'not_read'
       AND o.recorded_at <= v_asked_at - interval '15 minutes' * pg_catalog.power(2, o.attempts - 1)
  ), found AS (
    SELECT asked.tenant_id, arrived.inbound_email_id, arrived.state
      FROM (SELECT open.tenant_id, pg_catalog.array_agg(open.inbound_email_id) AS messages
              FROM open GROUP BY open.tenant_id) AS asked
     CROSS JOIN LATERAL private.arrived_mail_keys(asked.tenant_id, p_environment, asked.messages) AS arrived
  ), over AS (
    SELECT o.tenant_id, o.inbound_email_id
      FROM found
      JOIN private.mail_receiving_origins AS o
        ON o.tenant_id = found.tenant_id AND o.inbound_email_id = found.inbound_email_id
     WHERE found.state = 'gone' AND o.address_reason = 'not_read'
       FOR UPDATE OF o SKIP LOCKED
  ), closed AS (
    UPDATE private.mail_receiving_origins AS o SET address_reason = 'no_original', sender_reason = 'no_original'
      FROM over WHERE o.tenant_id = over.tenant_id AND o.inbound_email_id = over.inbound_email_id
  ), ready AS (
    SELECT m.tenant_id, m.id, m.resend_email_id, open.recorded_at,
           pg_catalog.row_number() OVER (PARTITION BY m.tenant_id ORDER BY open.recorded_at, m.id) AS turn
      FROM found
      JOIN open ON open.tenant_id = found.tenant_id AND open.inbound_email_id = found.inbound_email_id
      JOIN public.email_inbound_messages AS m ON m.id = found.inbound_email_id
     WHERE found.state = 'ready'
     ORDER BY turn, open.recorded_at, m.id LIMIT p_limit
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tenant_id', ready.tenant_id, 'id', ready.id, 'resend_email_id', ready.resend_email_id)
           ORDER BY ready.turn, ready.recorded_at, ready.id)
    INTO v_originals FROM ready;

  RETURN pg_catalog.jsonb_build_object('asked_at', v_asked_at, 'ended', v_ended,
    'read_again', COALESCE(v_again, '[]'::jsonb), 'originals', COALESCE(v_originals, '[]'::jsonb),
    'lookups', COALESCE((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'tenant_id', open.tenant_id, 'generation', open.generation, 'since', open.since,
             'after_message', open.after_message, 'changed_at', open.changed_at,
             'key', pg_catalog.jsonb_build_object('id', open.id, 'sealed', open.sealed, 'key_id', open.key_id))
             ORDER BY open.changed_at, open.tenant_id, open.generation)
      FROM (
        SELECT owed.tenant_id, owed.generation, owed.since, owed.after_message, owed.changed_at, x.id, x.sealed, x.key_id
          FROM private.tenant_resend_lookups AS owed
          JOIN public.tenants AS t ON t.id = owed.tenant_id AND t.status = 'active'
         CROSS JOIN LATERAL private.usable_receiving_secrets(owed.tenant_id, p_environment) AS x
         WHERE owed.since IS NOT NULL AND x.purpose = 'receiving_key' AND x.generation = owed.generation
         ORDER BY owed.changed_at, owed.tenant_id, owed.generation LIMIT p_limit
      ) AS open), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_due(text, integer) IS
  'AL-1806: the regular job. It ends secrets whose time is over. It answers which messages are to be read again (read_again), which originals (originals) and which look-ups are open (lookups), the last with the sealed key of each account. asked_at: when it handed the keys out. EXECUTE for service_role only.';

-- changed_at says which look-up this is about. One that was asked for again meanwhile starts anew, so
-- the end of an older run never closes it. What came in after a look-up began, it may not have seen.
CREATE FUNCTION public.mail_receiving_note_lookup(
  p_expected_tenant_id uuid, p_generation integer, p_changed_at timestamptz, p_next_message text, p_finished boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_changed_at timestamptz;
BEGIN
  UPDATE private.tenant_resend_lookups AS owed
     SET since = CASE WHEN NOT p_finished THEN owed.since END,
         after_message = CASE WHEN NOT p_finished THEN p_next_message END,
         begun_at = CASE WHEN p_finished THEN NULL
                         WHEN p_next_message IS NULL THEN pg_catalog.clock_timestamp() ELSE owed.begun_at END,
         complete_until = CASE WHEN p_finished THEN GREATEST(owed.complete_until, owed.begun_at)
                               ELSE owed.complete_until END,
         changed_at = pg_catalog.clock_timestamp()
   WHERE owed.tenant_id = p_expected_tenant_id AND owed.generation = p_generation
     AND owed.since IS NOT NULL AND owed.changed_at = p_changed_at
  RETURNING owed.changed_at INTO v_changed_at;
  RETURN CASE WHEN FOUND THEN pg_catalog.jsonb_build_object('outcome', 'noted', 'changed_at', v_changed_at)
              ELSE '{"outcome":"stale"}'::jsonb END;
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_note_lookup(uuid, integer, timestamptz, text, boolean) IS
  'AL-1806: how far a look-up has come. No next message and not finished: it starts over with the newest message. EXECUTE for service_role only.';

CREATE FUNCTION public.mail_receiving_key_refused(
  p_expected_tenant_id uuid, p_key_id uuid, p_environment text, p_outcome text, p_asked_at timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_verified_at timestamptz;
  v_now record;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('key_refused', 'key_sends_only') THEN
    RAISE EXCEPTION 'This answer says nothing about a receiving key.' USING ERRCODE = '22023';
  END IF;
  IF NOT private.asked_in_time(p_asked_at) THEN
    RETURN false;
  END IF;
  SELECT s.connection_verified_at INTO v_verified_at FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_expected_tenant_id FOR SHARE;
  PERFORM 1 FROM private.tenant_resend_receiving AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.environment = p_environment AND r.removed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR EXISTS (
       SELECT 1 FROM private.tenant_resend_evidence AS e
        WHERE e.tenant_id = p_expected_tenant_id AND e.receiving_key_id = p_key_id AND e.kind = 'account'
          AND e.outcome = 'same' AND e.checked_at > p_asked_at) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x
              WHERE x.tenant_id = p_expected_tenant_id AND x.id = p_key_id AND x.purpose = 'receiving_key'
                AND x.state = 'overlap') THEN
    PERFORM private.end_receiving_overlap(p_expected_tenant_id, p_key_id);
    RETURN true;
  END IF;

  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_expected_tenant_id) AS n;
  IF v_now.key_id IS DISTINCT FROM p_key_id OR NOT v_now.key_proved THEN
    RETURN false;
  END IF;
  INSERT INTO private.tenant_resend_evidence
    (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, sending_verified_at, checked_at)
  VALUES (p_expected_tenant_id, v_now.connection_id, v_now.environment, v_now.generation, 'account', p_outcome,
          p_key_id, v_verified_at, p_asked_at);
  PERFORM private.note_receiving_change(p_expected_tenant_id, NULL, 'key_refused',
    pg_catalog.jsonb_build_object('key', p_key_id, 'outcome', p_outcome));
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_key_refused(uuid, uuid, text, text, timestamptz) IS
  'AL-1806: Resend refused the receiving key while the server read mail with it. The key stops counting until an administrator checks it again. A key of an earlier account ends. p_asked_at is when the database handed the key out: a check that found the key good after that stands. EXECUTE for service_role only.';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.mail_receiving_read_key(p_tenant_id uuid, p_inbound_email_id uuid, p_environment text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_asked_at timestamptz;
  v_arrived record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_asked_at := pg_catalog.clock_timestamp();
  -- One statement, so that no change comes between the state and the key.
  SELECT arrived.state, x.id, x.sealed, x.key_id INTO v_arrived
    FROM private.arrived_mail_keys(p_tenant_id, p_environment, ARRAY[p_inbound_email_id]) AS arrived
    LEFT JOIN private.tenant_resend_secret_revisions AS x ON x.tenant_id = p_tenant_id AND x.id = arrived.key_id;
  IF NOT FOUND THEN
    IF NOT private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
      PERFORM 1 FROM public.email_inbound_messages AS m
       WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN '{"outcome":"older_path"}'::jsonb;
  END IF;
  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN '{"outcome":"withdrawn"}'::jsonb;
  END IF;
  IF v_arrived.state <> 'ready' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_arrived.state);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ready', 'asked_at', v_asked_at,
    'key', pg_catalog.jsonb_build_object('id', v_arrived.id, 'sealed', v_arrived.sealed, 'key_id', v_arrived.key_id),
    'sources', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fact', source.fact, 'mail_server', source.mail_server, 'written_as', source.written_as,
               'download_host', source.download_host) ORDER BY source.fact, source.mail_server)
        FROM private.mail_receiving_sources AS source), '[]'::jsonb));
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_record_origin(
  p_tenant_id uuid, p_inbound_email_id uuid, p_key_id uuid, p_origin jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_server text;
  v_address text;
  v_domain text;
  v_reason text;
  v_sender text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, false);
  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN '{"outcome":"withdrawn"}'::jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private.mail_receiving_arrivals AS a
      JOIN private.tenant_resend_secret_revisions AS x ON x.tenant_id = a.tenant_id AND x.generation = a.generation
     WHERE a.tenant_id = p_tenant_id AND a.inbound_email_id = p_inbound_email_id AND x.id = p_key_id
       AND x.purpose = 'receiving_key' AND x.state NOT IN ('pending', 'fenced')
  ) THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  v_server := p_origin ->> 'mail_server';
  v_address := p_origin ->> 'address';
  v_domain := pg_catalog.split_part(v_address, '@', 2);
  v_reason := p_origin ->> 'address_reason';
  v_sender := p_origin ->> 'sender_domain';
  -- Whose domain it is, the database finds out itself. Without a tested server there is nothing to say.
  IF v_reason = 'outside_domain'
     OR NOT EXISTS (
           SELECT 1 FROM private.mail_receiving_sources AS source
            WHERE source.fact = 'receiving_address' AND (v_server IS NULL OR source.mail_server = v_server))
     OR (v_sender IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM private.mail_receiving_sources AS source
            WHERE source.fact = 'sender_domain' AND source.mail_server = v_server)) THEN
    RAISE EXCEPTION 'mail_origin_invalid' USING ERRCODE = '22023';
  END IF;
  IF v_address IS NOT NULL AND v_reason IS NULL
     AND NOT EXISTS (SELECT 1 FROM private.tenant_resend_moved_domains AS m
                      WHERE m.tenant_id = p_tenant_id AND m.domain = v_domain)
     AND private.mail_receiving_elsewhere(p_tenant_id, '{}', ARRAY[v_domain]) THEN
    v_address := NULL;
    v_reason := 'outside_domain';
  END IF;
  -- Two reports within ten minutes are one try. The tenth try that fails is the last.
  INSERT INTO private.mail_receiving_origins AS o
    (tenant_id, inbound_email_id, key_id, mail_server, address, address_reason, sender_domain, sender_reason)
  VALUES (p_tenant_id, p_inbound_email_id, p_key_id, v_server, v_address, v_reason,
          v_sender, p_origin ->> 'sender_reason')
  ON CONFLICT (tenant_id, inbound_email_id) DO UPDATE
    SET key_id = EXCLUDED.key_id, mail_server = EXCLUDED.mail_server, address = EXCLUDED.address,
        address_reason = CASE WHEN o.attempts = 9 AND EXCLUDED.address_reason = 'not_read' THEN 'no_original'
                              ELSE EXCLUDED.address_reason END,
        sender_domain = EXCLUDED.sender_domain,
        sender_reason = CASE WHEN o.attempts = 9 AND EXCLUDED.address_reason = 'not_read' THEN 'no_original'
                             ELSE EXCLUDED.sender_reason END,
        attempts = o.attempts + 1, recorded_at = EXCLUDED.recorded_at
    WHERE o.address_reason = 'not_read'
      AND (EXCLUDED.address_reason IS DISTINCT FROM 'not_read'
           OR o.recorded_at <= EXCLUDED.recorded_at - interval '10 minutes');
  RETURN '{"outcome":"recorded"}'::jsonb;
END;
$$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)'::regprocedure);
  before_text constant text := $old$             'last_refused_at', ($old$;
  after_text constant text := $new$             'last_message_at', (SELECT pg_catalog.max(a.recorded_at) FROM private.mail_receiving_arrivals AS a
                                  WHERE a.tenant_id = p_tenant_id AND a.generation = n.generation),
             'last_refused_at', ($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

-- Mission Control lists the emails that could not be read. This says why, for the reasons that staff can act on.
-- Any other stored text stays in the database.
CREATE FUNCTION tenant_guard.admin_unread_mail_reasons(p_tenant_id uuid, p_inbound_email_ids uuid[])
RETURNS TABLE (inbound_email_id uuid, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  RETURN QUERY
    SELECT m.id, m.body_retrieval_error
      FROM public.email_inbound_messages AS m
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = ANY (p_inbound_email_ids)
       AND m.body_retrieval_status = 'failed'
       AND m.body_retrieval_error IN ('inbound_receiving_message_too_large', 'inbound_receiving_message_missing',
                                      'inbound_receiving_key_gone');
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.admin_unread_mail_reasons(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.admin_unread_mail_reasons(uuid, uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION
  tenant_guard.mail_receiving_read_key(uuid, uuid, text),
  tenant_guard.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.mail_receiving_read_key(uuid, uuid, text),
  tenant_guard.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.mail_receiving_read_key(p_expected_tenant_id uuid, p_inbound_email_id uuid, p_environment text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.mail_receiving_read_key(v_tenant, p_inbound_email_id, p_environment);
END;
$$;
CREATE FUNCTION public.mail_receiving_record_origin(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_key_id uuid, p_origin jsonb
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.mail_receiving_record_origin(v_tenant, p_inbound_email_id, p_key_id, p_origin);
END;
$$;

REVOKE ALL ON FUNCTION
  public.mail_receiving_door(uuid, text), public.mail_receiving_refused(uuid, text),
  public.mail_receiving_store(uuid, uuid, text, jsonb), public.mail_receiving_apply_event(uuid, uuid, text, jsonb),
  public.mail_receiving_due(text, integer),
  public.mail_receiving_note_lookup(uuid, integer, timestamptz, text, boolean),
  public.mail_receiving_key_refused(uuid, uuid, text, text, timestamptz),
  public.mail_receiving_read_key(uuid, uuid, text),
  public.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION
  public.mail_receiving_door(uuid, text), public.mail_receiving_refused(uuid, text),
  public.mail_receiving_store(uuid, uuid, text, jsonb), public.mail_receiving_apply_event(uuid, uuid, text, jsonb),
  public.mail_receiving_due(text, integer),
  public.mail_receiving_note_lookup(uuid, integer, timestamptz, text, boolean),
  public.mail_receiving_key_refused(uuid, uuid, text, text, timestamptz),
  public.mail_receiving_read_key(uuid, uuid, text),
  public.mail_receiving_record_origin(uuid, uuid, uuid, jsonb)
  TO service_role;

CREATE FUNCTION public.admin_unread_mail_reasons(p_tenant_id uuid, p_inbound_email_ids uuid[])
RETURNS TABLE (inbound_email_id uuid, reason text)
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.admin_unread_mail_reasons(p_tenant_id, p_inbound_email_ids);
$$;
REVOKE ALL ON FUNCTION public.admin_unread_mail_reasons(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.admin_unread_mail_reasons(uuid, uuid[]) TO authenticated;

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('public.mail_inbound_store(jsonb)',
       $old$       WHERE s.is_connected;$old$,
       $new$       WHERE s.is_connected AND NOT private.mail_domain_moved(s.tenant_id, d.domain);$new$),
      ('private.mail_return_address_proved(uuid, text)',
       $old$     WHERE s.is_connected
$old$,
       $new$     WHERE s.is_connected
       AND (NOT private.mail_domain_moved(s.tenant_id, private.mail_inbound_domain(p_address))
            OR private.mail_domain_comes_in(s.tenant_id, private.mail_inbound_domain(p_address)))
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

NOTIFY pgrst, 'reload schema';
COMMIT;
