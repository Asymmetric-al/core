-- AL-1806. The receiving side of an organization's one Resend connection (REQ26-D25-R05, R06, R11,
-- R20, R22, R30). Until now one webhook secret and one key served every organization, and the domain of
-- a recipient chose whose message it was. This adds, for each organization, a second key, one signed
-- address of its own, and the proof that both belong to the account it sends from. Resend gives the
-- second key Full access. Asym keeps it on the server and uses it only to read. While
-- RESEND_RECEIVING_ENABLED is off, nobody can save a key, check or start to receive. The state can be
-- read, receiving can be stopped, and a key saved here is still refused for sending.
--
-- Adds:
-- 1. private.mail_receiving_sources: what the release has established about a mail server of Resend
--    that writes where a message was sent. It starts EMPTY, and only a later migration adds a row.
--    Without one no connection is ever ready, no signed address is shown and nothing moves.
-- 2. UNIQUE (tenant_id, id) on public.tenant_email_settings, for the keys below.
-- 3. private.tenant_resend_accounts: one row for each Resend account an organization has received
--    through, numbered by generation. A row never changes. Secrets, findings and arrived mail name
--    their account through it, so none can pass to another organization, account or environment.
-- 4. private.tenant_resend_receiving: how the organization receives now, one row. route_id is the
--    secret part of the signed address. revision goes up with every change and is what a change must
--    name.
-- 5. private.tenant_resend_secret_revisions: the receiving key and the signing secret, sealed by the
--    server. A new key waits until it is proved. An old signing secret counts for one more day. After
--    a change of the Resend account the old key and secret count for seven more days, for the mail of
--    the old account only. The regular job of 20270357366824 ends them then. The sealed text is
--    erased when a secret ends.
-- 6. private.tenant_resend_evidence: what each check found at Resend. Rows are only added.
-- 7. private.tenant_resend_moved_domains: the domains whose mail comes through the organization's own
--    address. A row is never removed, so the shared path cannot take such a domain back. Every other
--    domain stays on the path it uses today. A check moves only a domain that today's path does not
--    serve. For one that it serves, an administrator decides.
-- 8. private.tenant_resend_lookups: from when on the mail of an account is still to be looked up,
--    because nobody told Asym about it, and until when all of it has been looked up. One row for each
--    account, so a change of the account does not lose what the old one owes.
-- 9. private.mail_receiving_now, private.mail_receiving_domains and private.mail_domain_claims: the one
--    place that decides whether receiving is ready, what is known about each domain, and which
--    organizations have one.
-- 10. private.mail_receiving_connections, private.mail_receiving_domain_records and
--    private.lock_mail_receiving, for the setup of a Support address (tenant_guard).
-- 11. mail_receiving_status, mail_receiving_save_key, mail_receiving_check_context,
--    mail_receiving_record_check, mail_receiving_domain_context, mail_receiving_record_domain,
--    mail_receiving_change and mail_receiving_key_known, for the server. Each checks again that the
--    person is a tenant administrator there. Nobody can state a proof: a finding comes from a check
--    the server made, and it counts only when nothing changed meanwhile. mail_receiving_key_known
--    returns the ID of the newest saved receiving key with that fingerprint, or NULL.
-- 12. mail_receiving_sealed and mail_receiving_reseal, for a new encryption key.
-- 13. A trigger on public.tenant_email_settings: disconnecting Resend ends receiving too.
--
-- 14. A reviewed disconnect for the same session command. The one-argument form still disconnects
--     a sender without receiving. Neither form can silently erase a changed receiving setup. When
--     receiving cannot be read, the person is told that all of it ends, and the request says so.
-- 15. One key never serves both sides. tenant_guard.upsert_tenant_email_settings, replaced here with
--     the same signature and rights, refuses a sending key that is or was saved for receiving.
--     mail_receiving_save_key refuses when the sending key is not the one that the server compared.
--     Both look under the lock of the sender, so two people who save at once cannot pass each other.
--
-- Changes: no stored message, setting or right changes.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.tenant_email_settings, one small row for each
-- organization, for the key and the trigger, and SHARE ROW EXCLUSIVE on public.tenants, for the
-- foreign keys of empty tables. Each wait is at most five seconds (55P03) and changes nothing: run
-- the file again.
--
-- The running release has no receiving setups. Its saves and disconnects work as before.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE (42P07) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.tenant_resend_evidence') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366822.
--
-- Grants: docs/security/function-execute-grants/al-1806-receiving-connection.md.
-- Down: rollback_20270357366822_al1806_receiving_connection.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Resend does not say which address a message was sent to. Only the line its own mail server writes on
-- top of the message can. A row here says that the release has tested one server on the live service:
-- who writes that line, that nobody else can, and what the line says with no, several or unclear
-- recipients. The same holds for the check of the sender.
CREATE TABLE private.mail_receiving_sources (
  fact text NOT NULL CHECK (fact IN ('receiving_address', 'sender_domain')),
  mail_server text NOT NULL CHECK (mail_server ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  written_as text NOT NULL CHECK (written_as ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  download_host text NOT NULL CHECK (download_host ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  provenance text NOT NULL CHECK (pg_catalog.char_length(provenance) BETWEEN 20 AND 2000),
  exclusivity text NOT NULL CHECK (pg_catalog.char_length(exclusivity) BETWEEN 20 AND 2000),
  absence text NOT NULL CHECK (pg_catalog.char_length(absence) BETWEEN 20 AND 2000),
  ambiguity text NOT NULL CHECK (pg_catalog.char_length(ambiguity) BETWEEN 20 AND 2000),
  recorded_in text NOT NULL CHECK (pg_catalog.char_length(recorded_in) BETWEEN 1 AND 200),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (fact, mail_server)
);
ALTER TABLE private.mail_receiving_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.mail_receiving_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.mail_receiving_sources FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON private.mail_receiving_sources TO tenant_guard;
CREATE POLICY tenant_guard_reads_sources ON private.mail_receiving_sources
  FOR SELECT TO tenant_guard USING (true);
COMMENT ON TABLE private.mail_receiving_sources IS
  'AL-1806: the mail servers of Resend whose line about a message the release has tested on the live service. mail_server is the name a domain points its mail to, written_as the name the server writes. Only a migration adds a row. No row: no exact address, no sender domain, no connection ready.';

ALTER TABLE public.tenant_email_settings
  ADD CONSTRAINT tenant_email_settings_tenant_id_id_key UNIQUE (tenant_id, id);

CREATE TABLE private.tenant_resend_accounts (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  generation integer NOT NULL CHECK (generation > 0),
  connection_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment ~ '^[a-z][a-z0-9_-]{0,31}$'),
  started_by uuid,
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, generation),
  UNIQUE (tenant_id, connection_id, environment, generation),
  FOREIGN KEY (tenant_id, connection_id)
    REFERENCES public.tenant_email_settings (tenant_id, id) ON DELETE RESTRICT
);
COMMENT ON TABLE private.tenant_resend_accounts IS
  'AL-1806: the Resend accounts an organization has received through, one row each, never changed. A proof counts only for its own generation.';

CREATE TABLE private.tenant_resend_receiving (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL,
  environment text NOT NULL,
  generation integer NOT NULL,
  route_id uuid NOT NULL UNIQUE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  paused_reason text CHECK (paused_reason IN ('administrator', 'compromised')),
  paused_at timestamptz,
  removed_at timestamptz,
  last_refused_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  FOREIGN KEY (tenant_id, connection_id, environment, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, connection_id, environment, generation) ON DELETE RESTRICT,
  CHECK ((paused_reason IS NULL) = (paused_at IS NULL)),
  CHECK (removed_at IS NULL OR paused_at IS NULL)
);
COMMENT ON TABLE private.tenant_resend_receiving IS
  'AL-1806: how one organization receives mail through its Resend connection. route_id is the unguessable part of its signed address.';

CREATE TABLE private.tenant_resend_secret_revisions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  connection_id uuid NOT NULL,
  environment text NOT NULL,
  generation integer NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('receiving_key', 'signing_secret')),
  state text NOT NULL CHECK (state IN ('pending', 'current', 'overlap', 'retired', 'fenced')),
  sealed text CHECK (pg_catalog.octet_length(sealed) BETWEEN 1 AND 4096),
  key_id text CHECK (key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  hint text CHECK (pg_catalog.char_length(hint) BETWEEN 1 AND 8),
  overlap_until timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  ended_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, connection_id, environment, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, connection_id, environment, generation) ON DELETE RESTRICT,
  CHECK ((state IN ('pending', 'current', 'overlap')) = (sealed IS NOT NULL)),
  CHECK ((sealed IS NULL) = (key_id IS NULL)),
  CHECK ((sealed IS NULL) = (ended_at IS NOT NULL)),
  CHECK ((state = 'overlap') = (overlap_until IS NOT NULL)),
  CHECK (state <> 'pending' OR purpose = 'receiving_key')
);
CREATE UNIQUE INDEX tenant_resend_secret_current
  ON private.tenant_resend_secret_revisions (tenant_id, purpose) WHERE state = 'current';
CREATE UNIQUE INDEX tenant_resend_secret_pending
  ON private.tenant_resend_secret_revisions (tenant_id, purpose) WHERE state = 'pending';
CREATE INDEX tenant_resend_secret_held
  ON private.tenant_resend_secret_revisions (id) WHERE sealed IS NOT NULL;
COMMENT ON TABLE private.tenant_resend_secret_revisions IS
  'AL-1806: the receiving key and the signing secret of an organization, sealed by the server. Resend gives the receiving key Full access; Asym only reads with it. A secret in overlap counts until overlap_until, for the mail of its own generation. The sealed text is erased when a secret ends. That says nothing about Resend, where the key has to be deleted too.';

CREATE TABLE private.tenant_resend_evidence (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  connection_id uuid NOT NULL,
  environment text NOT NULL,
  generation integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('account', 'signed_address', 'domains', 'domain')),
  outcome text NOT NULL,
  receiving_key_id uuid NOT NULL,
  provider_object_id text CHECK (pg_catalog.char_length(provider_object_id) BETWEEN 1 AND 256),
  sending_verified_at timestamptz,
  sending_fingerprint text CHECK (sending_fingerprint ~ '^[0-9a-f]{64}$'),
  facts jsonb NOT NULL DEFAULT '{}'
    CHECK (pg_catalog.jsonb_typeof(facts) = 'object' AND pg_catalog.octet_length(facts::text) <= 65536),
  checked_by uuid,
  checked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, connection_id, environment, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, connection_id, environment, generation) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, receiving_key_id)
    REFERENCES private.tenant_resend_secret_revisions (tenant_id, id) ON DELETE RESTRICT,
  CHECK (outcome = ANY (CASE kind
    WHEN 'account' THEN ARRAY['same', 'same_key', 'other_account', 'account_in_use', 'key_sends_only',
                              'key_refused', 'no_recent_message', 'too_early', 'unavailable']
    WHEN 'signed_address' THEN ARRAY['ready', 'missing', 'several', 'disabled', 'events_missing',
                                     'secret_stopped', 'unavailable']
    WHEN 'domains' THEN ARRAY['read', 'unavailable']
    ELSE ARRAY['read', 'missing', 'not_receiving', 'in_use', 'unavailable'] END)),
  CHECK ((kind = 'account') = (sending_verified_at IS NOT NULL)),
  CHECK (kind <> 'account' OR outcome <> 'same'
         OR (provider_object_id IS NOT NULL AND sending_fingerprint IS NOT NULL)),
  CHECK ((kind = 'domain') = (facts ->> 'name' IS NOT NULL)),
  CHECK (kind <> 'domain' OR (outcome = 'read') = (facts #>> '{item,name}' IS NOT NULL))
);
CREATE INDEX tenant_resend_evidence_latest
  ON private.tenant_resend_evidence (tenant_id, generation, kind, checked_at DESC, id DESC);
CREATE INDEX tenant_resend_evidence_key
  ON private.tenant_resend_evidence (tenant_id, receiving_key_id);
CREATE INDEX tenant_resend_evidence_address
  ON private.tenant_resend_evidence (provider_object_id) WHERE kind = 'signed_address';
COMMENT ON TABLE private.tenant_resend_evidence IS
  'AL-1806: what each check of the receiving connection found at Resend. checked_at is when the check began. Rows are only added, never changed. It holds no key, secret, personal address or message text.';

CREATE TABLE private.tenant_resend_moved_domains (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  generation integer NOT NULL,
  domain text NOT NULL CHECK (domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  moved_by uuid,
  moved_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, generation, domain),
  FOREIGN KEY (tenant_id, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, generation) ON DELETE RESTRICT
);
CREATE INDEX tenant_resend_moved_domain ON private.tenant_resend_moved_domains (domain);
COMMENT ON TABLE private.tenant_resend_moved_domains IS
  'AL-1806: the domains whose mail comes through the organization''s own signed address since moved_at. A row is never changed or removed, so the shared path cannot take the mail of such a domain back.';

CREATE TABLE private.tenant_resend_lookups (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  generation integer NOT NULL,
  since timestamptz,
  after_message text CHECK (pg_catalog.char_length(after_message) BETWEEN 1 AND 128),
  begun_at timestamptz,
  complete_until timestamptz,
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, generation),
  FOREIGN KEY (tenant_id, generation)
    REFERENCES private.tenant_resend_accounts (tenant_id, generation) ON DELETE RESTRICT,
  CHECK (since IS NOT NULL OR after_message IS NULL),
  CHECK ((since IS NULL) = (begun_at IS NULL))
);
CREATE INDEX tenant_resend_lookup_due ON private.tenant_resend_lookups (since) WHERE since IS NOT NULL;
COMMENT ON TABLE private.tenant_resend_lookups IS
  'AL-1806: the mail of one Resend account that is still to be looked up: everything that arrived after since. The look-up began at begun_at with the newest message, and after_message is the last one it has seen. No since: nothing is owed. complete_until: when the last look-up that came to its end had begun.';

DO $rights$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY[
    'private.tenant_resend_accounts', 'private.tenant_resend_receiving',
    'private.tenant_resend_secret_revisions', 'private.tenant_resend_evidence',
    'private.tenant_resend_moved_domains', 'private.tenant_resend_lookups'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', name);
    EXECUTE pg_catalog.format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', name);
    EXECUTE pg_catalog.format('REVOKE ALL ON %s FROM PUBLIC, anon, authenticated, service_role', name);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT ON %s TO tenant_guard', name);
    EXECUTE pg_catalog.format(
      'CREATE POLICY tenant_guard_isolation ON %s FOR ALL TO tenant_guard
         USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
         WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))', name);
  END LOOP;
END $rights$;
GRANT UPDATE (connection_id, environment, generation, route_id, revision, paused_reason, paused_at,
              removed_at, last_refused_at, changed_by, changed_at)
  ON private.tenant_resend_receiving TO tenant_guard;
GRANT UPDATE (since, after_message, begun_at, changed_at) ON private.tenant_resend_lookups TO tenant_guard;
GRANT UPDATE (generation, state, sealed, key_id, overlap_until, ended_at)
  ON private.tenant_resend_secret_revisions TO tenant_guard;

-- One row for an organization that has a Resend connection. Every reader of this state asks here. Each
-- function below that returns rows says how many. With the usual guess of 1000 for each, PostgreSQL
-- expected millions and compiled every call to machine code first, which took seconds.
CREATE FUNCTION private.mail_receiving_now(p_tenant_id uuid)
RETURNS TABLE (
  connection_id uuid, environment text, route_id uuid, generation integer, revision integer,
  live boolean, state text, reason text, paused_reason text, qualified boolean, key_proved boolean, may_read boolean,
  key_id uuid, key_hint text, waiting_key_id uuid, waiting_key_hint text, signing_id uuid,
  account_outcome text, account_checked_at timestamptz,
  address_outcome text, address_checked_at timestamptz, webhook_id text, missing_events jsonb,
  domains_outcome text, domains_checked_at timestamptz, domains_complete boolean
)
LANGUAGE sql STABLE ROWS 1 SET search_path = ''
AS $$
  SELECT s.id, r.environment, r.route_id, COALESCE(r.generation, 0), COALESCE(r.revision, 0),
         up.live, CASE WHEN why.reason IS NULL THEN 'ready' WHEN why.reason = 'paused' THEN 'paused' ELSE 'unproved' END,
         why.reason, r.paused_reason, up.qualified,
         proof.outcome IS NOT DISTINCT FROM 'same',
         r.paused_at IS NULL AND proof.outcome IS NOT DISTINCT FROM 'same',
         k.id, k.hint, w.id, w.hint, x.id,
         answer.outcome, answer.checked_at,
         a.outcome, a.checked_at, a.provider_object_id, a.facts -> 'missing_events',
         asked.outcome, d.checked_at, (d.facts ->> 'complete')::boolean
    FROM public.tenant_email_settings AS s
    LEFT JOIN private.tenant_resend_receiving AS r ON r.tenant_id = s.tenant_id
   CROSS JOIN LATERAL (
     SELECT s.is_connected AND r.tenant_id IS NOT NULL AND r.removed_at IS NULL AS live,
            EXISTS (SELECT 1 FROM private.mail_receiving_sources AS source
                     WHERE source.fact = 'receiving_address') AS qualified
   ) AS up
    LEFT JOIN private.tenant_resend_secret_revisions AS k
      ON up.live AND k.tenant_id = s.tenant_id AND k.purpose = 'receiving_key' AND k.state = 'current'
    LEFT JOIN private.tenant_resend_secret_revisions AS w
      ON up.live AND w.tenant_id = s.tenant_id AND w.purpose = 'receiving_key' AND w.state = 'pending'
    LEFT JOIN private.tenant_resend_secret_revisions AS x
      ON up.live AND x.tenant_id = s.tenant_id AND x.purpose = 'signing_secret' AND x.state = 'current'
    -- What the last check of the newest key said, for the person who saved it.
    LEFT JOIN LATERAL (
      SELECT e.outcome, e.checked_at FROM private.tenant_resend_evidence AS e
       WHERE up.live AND e.tenant_id = s.tenant_id AND e.generation = r.generation AND e.kind = 'account'
         AND e.receiving_key_id = COALESCE(w.id, k.id)
       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1
    ) AS answer ON true
    -- Whether the key in use is proved. A check that got no clear answer changes nothing.
    LEFT JOIN LATERAL (
      SELECT e.outcome, e.sending_verified_at FROM private.tenant_resend_evidence AS e
       WHERE up.live AND e.tenant_id = s.tenant_id AND e.generation = r.generation AND e.kind = 'account'
         AND e.receiving_key_id = k.id AND e.outcome NOT IN ('unavailable', 'too_early', 'no_recent_message')
       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1
    ) AS proof ON true
    LEFT JOIN LATERAL (
      SELECT e.outcome, e.checked_at, e.provider_object_id, e.facts FROM private.tenant_resend_evidence AS e
       WHERE up.live AND e.tenant_id = s.tenant_id AND e.generation = r.generation AND e.kind = 'signed_address'
         AND e.outcome <> 'unavailable'
       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1
    ) AS a ON true
    LEFT JOIN LATERAL (
      SELECT e.outcome FROM private.tenant_resend_evidence AS e
       WHERE up.live AND e.tenant_id = s.tenant_id AND e.generation = r.generation AND e.kind = 'domains'
       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1
    ) AS asked ON true
    LEFT JOIN LATERAL (
      SELECT e.checked_at, e.facts FROM private.tenant_resend_evidence AS e
       WHERE up.live AND e.tenant_id = s.tenant_id AND e.generation = r.generation AND e.kind = 'domains'
         AND e.outcome = 'read'
       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1
    ) AS d ON true
   CROSS JOIN LATERAL (
     SELECT CASE
       WHEN NOT s.is_connected THEN 'disconnected'
       WHEN NOT up.live THEN 'no_key'
       WHEN r.paused_at IS NOT NULL THEN 'paused'
       WHEN k.id IS NULL AND w.id IS NULL THEN 'no_key'
       WHEN proof.outcome IS DISTINCT FROM 'same' THEN 'key_unproved'
       WHEN proof.sending_verified_at IS DISTINCT FROM s.connection_verified_at THEN 'account_changed'
       WHEN NOT up.qualified THEN 'source_unqualified'
       WHEN a.outcome = 'events_missing' THEN 'events_missing'
       WHEN x.id IS NULL OR a.outcome IS DISTINCT FROM 'ready' THEN 'no_signed_address'
     END AS reason
   ) AS why
   WHERE s.tenant_id = p_tenant_id;
$$;
COMMENT ON FUNCTION private.mail_receiving_now(uuid) IS
  'AL-1806: whether an organization can receive through its own signed address now, and if not, the first reason. qualified: the release has tested how Resend marks arriving mail. may_read: the receiving key may read arrived mail.';

-- What is known about each receiving domain: the last whole list of the account, and what later checks
-- found. A list that was not read to its end says nothing about a domain it does not name. A domain
-- counts as ready only on a mail server the release has tested.
CREATE FUNCTION private.mail_receiving_domains(p_tenant_id uuid, p_generation integer)
RETURNS TABLE (name text, state text, records jsonb, checked_at timestamptz)
LANGUAGE sql STABLE ROWS 10 SET search_path = ''
AS $$
  WITH whole AS (
    SELECT pg_catalog.max(e.checked_at) AS checked_at FROM private.tenant_resend_evidence AS e
     WHERE e.tenant_id = p_tenant_id AND e.generation = p_generation AND e.kind = 'domains' AND e.outcome = 'read'
       AND (e.facts ->> 'complete')::boolean
  ), found AS (
    SELECT item.value ->> 'name' AS name, item.value AS item, e.checked_at
      FROM private.tenant_resend_evidence AS e
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(e.facts -> 'items') AS item
     WHERE e.tenant_id = p_tenant_id AND e.generation = p_generation AND e.kind = 'domains' AND e.outcome = 'read'
       AND e.checked_at >= COALESCE((SELECT whole.checked_at FROM whole), '-infinity')
    UNION ALL
    SELECT e.facts ->> 'name', NULLIF(e.facts -> 'item', 'null'::jsonb), e.checked_at
      FROM private.tenant_resend_evidence AS e
     WHERE e.tenant_id = p_tenant_id AND e.generation = p_generation AND e.kind = 'domain'
       AND e.outcome <> 'unavailable'
       AND e.checked_at > COALESCE((SELECT whole.checked_at FROM whole), '-infinity')
  ), latest AS (
    SELECT DISTINCT ON (found.name) found.name, found.item, found.checked_at FROM found
     ORDER BY found.name, found.checked_at DESC
  )
  SELECT latest.name,
         CASE WHEN latest.item ->> 'state' = 'ready' AND NOT EXISTS (
                SELECT 1 FROM private.mail_receiving_sources AS source
                 WHERE source.fact = 'receiving_address' AND source.mail_server = latest.item ->> 'server')
              THEN 'unqualified' ELSE latest.item ->> 'state' END,
         COALESCE(latest.item -> 'records', '[]'::jsonb), latest.checked_at
    FROM latest WHERE latest.item IS NOT NULL
   ORDER BY latest.name;
$$;
COMMENT ON FUNCTION private.mail_receiving_domains(uuid, integer) IS
  'AL-1806: what is known about each receiving domain of one Resend account. unqualified: Resend is ready, but the release has not tested the mail server the domain uses.';

CREATE FUNCTION private.mail_receiving_connections(p_tenant_id uuid)
RETURNS TABLE (
  connection_id uuid, revision integer, state text, reason text, receiving_domain text, domain_state text,
  environment text, domain_checked_at timestamptz, domain_expires_at timestamptz
)
LANGUAGE sql STABLE ROWS 10 SET search_path = ''
AS $$
  SELECT n.connection_id, n.generation, n.state, n.reason, d.name,
         -- Only a good answer gets old. A bad one stands until a check says otherwise.
         CASE WHEN d.name IS NULL OR (d.state = 'ready' AND d.checked_at <= pg_catalog.now() - interval '24 hours')
              THEN 'unknown'
              -- Ready also means that the shared path no longer takes this domain.
              WHEN d.state = 'ready' AND NOT EXISTS (
                SELECT 1 FROM private.tenant_resend_moved_domains AS m
                 WHERE m.tenant_id = p_tenant_id AND m.generation = n.generation AND m.domain = d.name)
              THEN 'not_moved'
              ELSE d.state END,
         n.environment, d.checked_at, d.checked_at + interval '24 hours'
    FROM private.mail_receiving_now(p_tenant_id) AS n
    LEFT JOIN LATERAL private.mail_receiving_domains(p_tenant_id, n.generation) AS d ON n.live
   ORDER BY d.name;
$$;
COMMENT ON FUNCTION private.mail_receiving_connections(uuid) IS
  'AL-1806: the receiving connection, one row for each receiving domain Resend listed, or one row without a domain. revision is the generation of the Resend account. ready counts for 24 hours, then it reads unknown. not_moved: Resend is ready, but the mail of this domain does not come through the organization''s own address yet.';

CREATE FUNCTION private.mail_receiving_domain_records(
  p_tenant_id uuid, p_connection_id uuid, p_receiving_domain text
)
RETURNS TABLE (record_type text, name text, value text, priority integer, status text, checked_at timestamptz)
LANGUAGE sql STABLE ROWS 3 SET search_path = ''
AS $$
  SELECT record.value ->> 'record_type', record.value ->> 'name', record.value ->> 'value',
         (record.value ->> 'priority')::integer, record.value ->> 'status', d.checked_at
    FROM private.mail_receiving_now(p_tenant_id) AS n
   CROSS JOIN LATERAL private.mail_receiving_domains(p_tenant_id, n.generation) AS d
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(d.records) WITH ORDINALITY AS record(value, place)
   WHERE n.live AND n.connection_id = p_connection_id AND d.name = p_receiving_domain
   ORDER BY record.place;
$$;
COMMENT ON FUNCTION private.mail_receiving_domain_records(uuid, uuid, text) IS
  'AL-1806: the DNS records Resend last named for one receiving domain. Values to copy, never proof.';

-- After a change of the account the old one is still in use, until its last secret has ended.
CREATE FUNCTION private.receiving_account_in_use(p_tenant_id uuid, p_generation integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.tenant_resend_receiving AS r
      JOIN public.tenants AS t ON t.id = r.tenant_id AND t.status <> 'closed'
     WHERE r.tenant_id = p_tenant_id AND r.removed_at IS NULL AND (r.generation = p_generation OR EXISTS (
       SELECT 1 FROM private.tenant_resend_secret_revisions AS x
        WHERE x.tenant_id = p_tenant_id AND x.generation = p_generation
          AND x.state = 'overlap' AND x.overlap_until > pg_catalog.now()))
  );
$$;
COMMENT ON FUNCTION private.receiving_account_in_use(uuid, integer) IS
  'AL-1806: whether an organization still receives through this Resend account of its own.';

-- An organization has a domain when its own signed address or today's shared path takes the mail of it.
-- Anyone can type a domain at Resend, so one that Resend calls failed gives no claim.
CREATE FUNCTION private.mail_domain_claims(p_domains text[])
RETURNS TABLE (tenant_id uuid, domain text, since timestamptz, signed boolean)
LANGUAGE sql STABLE ROWS 3 SET search_path = ''
AS $$
  SELECT m.tenant_id, m.domain, m.moved_at, true
    FROM private.tenant_resend_moved_domains AS m
   CROSS JOIN LATERAL private.mail_receiving_domains(m.tenant_id, m.generation) AS d
   WHERE m.domain = ANY (p_domains) AND d.name = m.domain AND d.state <> 'failed'
     AND private.receiving_account_in_use(m.tenant_id, m.generation)
  UNION ALL
  SELECT s.tenant_id, pg_catalog.lower(s.inbound_domain_proven), s.inbound_domain_proven_at, false
    FROM public.tenant_email_settings AS s
    JOIN public.tenants AS t ON t.id = s.tenant_id AND t.status <> 'closed'
   WHERE s.is_connected AND pg_catalog.lower(s.inbound_domain_proven) = ANY (p_domains);
$$;
COMMENT ON FUNCTION private.mail_domain_claims(text[]) IS
  'AL-1806: every organization that has one of these domains, and since when. signed: through its own signed address, otherwise on today''s shared path. It reads all organizations, so only functions of the database owner may call it.';

-- One Resend account takes the mail of one organization, because its signed address gets all of it.
-- The first organization whose own address is found in the account keeps it, until it ends receiving
-- or closes, or its last secret of that account has ended. It keeps a domain while its own account
-- still has it.
CREATE FUNCTION private.mail_receiving_elsewhere(p_tenant_id uuid, p_webhook_ids text[], p_domains text[])
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM private.tenant_resend_evidence AS e
     WHERE e.kind = 'signed_address' AND e.outcome IN ('ready', 'events_missing', 'secret_stopped')
       AND e.provider_object_id = ANY (p_webhook_ids) AND e.tenant_id <> p_tenant_id
       AND private.receiving_account_in_use(e.tenant_id, e.generation)
  ) OR EXISTS (
    SELECT 1 FROM private.mail_domain_claims(p_domains) AS claim WHERE claim.tenant_id <> p_tenant_id
  );
END;
$$;
COMMENT ON FUNCTION private.mail_receiving_elsewhere(uuid, text[], text[]) IS
  'AL-1806: whether a Resend account already carries the signed address or a proved domain of another organization. It names nobody.';

-- Two organizations can end up in one Resend account all the same. Then the signed address hears of
-- both, and 20270357366824 puts a message that names only the other one on hold.
CREATE FUNCTION private.mail_receiving_held(p_tenant_id uuid)
RETURNS TABLE (messages bigint, since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 1 SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT pg_catalog.count(DISTINCT h.message_id), pg_catalog.min(h.occurred_at)
      FROM private.tenant_resend_receiving AS r
      JOIN private.mail_event_holds AS h
        ON h.event_type = 'email.received' AND h.cause = 'inbound_other_organization'
       AND pg_catalog.starts_with(h.provider_event_id, pg_catalog.format('receiving/%s/', r.connection_id))
     WHERE r.tenant_id = p_tenant_id
       AND NOT EXISTS (SELECT 1 FROM public.email_inbound_messages AS m WHERE m.resend_email_id = h.message_id);
END;
$$;
COMMENT ON FUNCTION private.mail_receiving_held(uuid) IS
  'AL-1806: how many messages that came in at the organization''s own signed address are on hold because they name only another organization, and since when. A message that is stored somewhere by now does not count.';

CREATE FUNCTION private.mail_on_shared_path(p_tenant_id uuid, p_domain text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_email_settings AS s
     WHERE s.tenant_id = p_tenant_id AND s.is_connected AND pg_catalog.lower(s.inbound_domain_proven) = p_domain
  ) AND NOT EXISTS (
    SELECT 1 FROM private.tenant_resend_moved_domains AS m WHERE m.tenant_id = p_tenant_id AND m.domain = p_domain
  );
$$;
COMMENT ON FUNCTION private.mail_on_shared_path(uuid, text) IS
  'AL-1806: whether today''s shared path takes the mail of this domain for the organization. It serves the proved sender domain only.';

-- A move is for good. So it needs a finding of the last day, a domain no other organization has, and a
-- decision when today's path serves the domain. p_decided names that one domain. Without it, every
-- ready domain moves that has nothing to leave.
CREATE FUNCTION private.note_moved_domains(p_tenant_id uuid, p_actor_user_id uuid, p_decided text DEFAULT NULL)
RETURNS text[] LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_moved text[];
BEGIN
  -- Two organizations can ask for the same domain at the same moment. The second one waits here.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mail_receiving_account', 0));
  WITH moved AS (
    INSERT INTO private.tenant_resend_moved_domains (tenant_id, generation, domain, moved_by)
    SELECT p_tenant_id, n.generation, d.name, p_actor_user_id
      FROM private.mail_receiving_now(p_tenant_id) AS n
     CROSS JOIN LATERAL private.mail_receiving_domains(p_tenant_id, n.generation) AS d
     WHERE n.state = 'ready' AND d.state = 'ready' AND d.checked_at > pg_catalog.now() - interval '24 hours'
       AND CASE WHEN p_decided IS NULL THEN NOT private.mail_on_shared_path(p_tenant_id, d.name)
                ELSE d.name = p_decided END
       AND NOT private.mail_receiving_elsewhere(p_tenant_id, '{}', ARRAY[d.name])
    ON CONFLICT DO NOTHING
    RETURNING domain
  )
  SELECT COALESCE(pg_catalog.array_agg(moved.domain ORDER BY moved.domain), '{}') INTO v_moved FROM moved;
  RETURN v_moved;
END;
$$;
COMMENT ON FUNCTION private.note_moved_domains(uuid, uuid, text) IS
  'AL-1806: from now on the mail of these domains comes through the organization''s own address only. It answers which domains moved. A domain that today''s path serves moves only when it is named.';

-- The step "Receiving" in the lock order of a Support address: after the setup, before its proofs.
CREATE FUNCTION private.lock_mail_receiving(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.tenant_email_settings AS s WHERE s.tenant_id = p_tenant_id FOR SHARE;
  PERFORM 1 FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id FOR SHARE;
END;
$$;
COMMENT ON FUNCTION private.lock_mail_receiving(uuid) IS
  'AL-1806: keeps the receiving connection as it is until the caller commits. A command that writes takes it before it reads the connection.';

-- Only a message that left with the saved sending key shows which account that key belongs to. Without
-- p_message_id it offers the three newest. A check that takes a while asks again for the one it found,
-- because more mail may have left in the meantime.
CREATE FUNCTION private.mail_receiving_sent(p_tenant_id uuid, p_message_id text DEFAULT NULL)
RETURNS TABLE (message_id text, sent_at timestamptz)
LANGUAGE sql VOLATILE ROWS 3 SET search_path = ''
AS $$
  SELECT candidate.message_id, candidate.sent_at
    FROM private.mail_sender_refs(p_tenant_id) AS sender
   CROSS JOIN LATERAL (
     (SELECT l.id, l.resend_message_id AS message_id, COALESCE(l.sent_at, l.requested_at) AS sent_at,
             l.metadata ->> 'connection_key' AS connection_key
        FROM public.email_send_logs AS l
       WHERE p_message_id IS NULL AND l.tenant_id = p_tenant_id AND l.status = 'sent'
         AND l.resend_message_id IS NOT NULL AND l.requested_at > pg_catalog.now() - interval '7 days'
       ORDER BY l.requested_at DESC, l.id DESC
       LIMIT 500)
     UNION ALL
     SELECT l.id, l.resend_message_id, COALESCE(l.sent_at, l.requested_at), l.metadata ->> 'connection_key'
       FROM public.email_send_logs AS l
      WHERE l.tenant_id = p_tenant_id AND l.resend_message_id = p_message_id AND l.status = 'sent'
        AND l.requested_at > pg_catalog.now() - interval '7 days'
   ) AS candidate
   WHERE candidate.connection_key = sender.credential_sha256
      OR EXISTS (
        SELECT 1 FROM private.mail_frozen_messages AS f
         WHERE f.tenant_id = p_tenant_id AND f.send_log_id = candidate.id
           AND f.credential_sha256 = sender.credential_sha256
      )
   ORDER BY candidate.sent_at DESC, candidate.message_id
   LIMIT 3;
$$;
COMMENT ON FUNCTION private.mail_receiving_sent(uuid, text) IS
  'AL-1806: up to three messages that left with the saved sending key, newest first, among the last 500 sent messages of seven days. With p_message_id: that one message, when it left with the saved key in the last seven days.';

CREATE FUNCTION private.end_receiving_secrets(
  p_tenant_id uuid, p_ended_as text, p_purpose text DEFAULT NULL, p_state text DEFAULT NULL,
  p_generation integer DEFAULT NULL
)
RETURNS void LANGUAGE sql SET search_path = ''
AS $$
  UPDATE private.tenant_resend_secret_revisions AS x
     SET state = p_ended_as, sealed = NULL, key_id = NULL, overlap_until = NULL,
         ended_at = pg_catalog.clock_timestamp()
   WHERE x.tenant_id = p_tenant_id AND x.sealed IS NOT NULL
     AND (p_purpose IS NULL OR x.purpose = p_purpose) AND (p_state IS NULL OR x.state = p_state)
     AND (p_generation IS NULL OR x.generation = p_generation);
$$;
COMMENT ON FUNCTION private.end_receiving_secrets(uuid, text, text, text, integer) IS
  'AL-1806: ends receiving secrets that are still held, as retired or fenced, and erases their sealed text.';

-- Resend keeps arrived mail for 30 days, so an older gap cannot be closed any more. A look-up starts an
-- hour before the last complete one began, at the latest. Otherwise its end would call the time
-- between the two complete as well.
CREATE FUNCTION private.owe_receiving_lookup(p_tenant_id uuid, p_generation integer, p_since timestamptz)
RETURNS void LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO private.tenant_resend_lookups AS owed (tenant_id, generation, since, begun_at)
  SELECT p_tenant_id, p_generation, GREATEST(p_since, pg_catalog.now() - interval '30 days'),
         pg_catalog.clock_timestamp()
   WHERE p_since IS NOT NULL
  ON CONFLICT (tenant_id, generation) DO UPDATE
    SET since = GREATEST(LEAST(owed.since, EXCLUDED.since, owed.complete_until - interval '1 hour'),
                         pg_catalog.now() - interval '30 days'),
        after_message = NULL, begun_at = EXCLUDED.begun_at, changed_at = pg_catalog.clock_timestamp();
$$;
COMMENT ON FUNCTION private.owe_receiving_lookup(uuid, integer, timestamptz) IS
  'AL-1806: the mail that arrived in this Resend account after p_since has to be looked up, from the newest message on. An open look-up keeps its earlier start. Nothing happens without p_since.';

CREATE FUNCTION private.end_receiving_lookup(
  p_tenant_id uuid, p_generation integer, p_actor_user_id uuid DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_since timestamptz;
BEGIN
  SELECT owed.since INTO v_since FROM private.tenant_resend_lookups AS owed
   WHERE owed.tenant_id = p_tenant_id AND owed.generation = p_generation FOR UPDATE;
  IF v_since IS NULL THEN
    RETURN;
  END IF;
  UPDATE private.tenant_resend_lookups AS owed
     SET since = NULL, after_message = NULL, begun_at = NULL, changed_at = pg_catalog.clock_timestamp()
   WHERE owed.tenant_id = p_tenant_id AND owed.generation = p_generation;
  PERFORM private.note_receiving_change(p_tenant_id, p_actor_user_id, 'lookup_ended',
    pg_catalog.jsonb_build_object('of_generation', p_generation, 'not_looked_up_since', v_since));
END;
$$;
COMMENT ON FUNCTION private.end_receiving_lookup(uuid, integer, uuid) IS
  'AL-1806: no key can look into this earlier Resend account any more. An open look-up ends, and the audit log says since when mail was not looked up.';

-- An earlier account counts too once a domain has moved in it: since then no other path takes the mail
-- of that domain, also between the end of receiving and a new set-up.
CREATE FUNCTION private.last_good_receiving_check(p_tenant_id uuid, p_generation integer)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT pg_catalog.max(e.checked_at) FROM private.tenant_resend_evidence AS e
   WHERE e.tenant_id = p_tenant_id AND e.kind = 'signed_address' AND e.outcome = 'ready'
     AND (e.generation = p_generation OR (e.generation < p_generation AND EXISTS (
            SELECT 1 FROM private.tenant_resend_moved_domains AS m
             WHERE m.tenant_id = p_tenant_id AND m.generation = e.generation)));
$$;
COMMENT ON FUNCTION private.last_good_receiving_check(uuid, integer) IS
  'AL-1806: when a check last began that found the signed address with all its events, in this Resend account or in an earlier one of the organization whose domains had moved.';

-- A finding counts from when its check began, so an answer that comes late never replaces a newer one.
CREATE FUNCTION private.asked_in_time(p_asked_at timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT COALESCE(p_asked_at BETWEEN pg_catalog.clock_timestamp() - interval '10 minutes'
                                 AND pg_catalog.clock_timestamp(), false);
$$;
COMMENT ON FUNCTION private.asked_in_time(timestamptz) IS
  'AL-1806: whether a check of the receiving connection began in the last ten minutes.';

CREATE FUNCTION private.drop_receiving_lookups(p_tenant_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_since timestamptz;
BEGIN
  SELECT pg_catalog.min(owed.since) INTO v_since FROM private.tenant_resend_lookups AS owed
   WHERE owed.tenant_id = p_tenant_id;
  UPDATE private.tenant_resend_lookups AS owed
     SET since = NULL, after_message = NULL, begun_at = NULL, changed_at = pg_catalog.clock_timestamp()
   WHERE owed.tenant_id = p_tenant_id AND owed.since IS NOT NULL;
  RETURN v_since;
END;
$$;
COMMENT ON FUNCTION private.drop_receiving_lookups(uuid) IS
  'AL-1806: receiving ends and its keys are erased, so nothing can be looked up any more. It answers from when on mail was still to be looked up, for the record of the change.';

CREATE FUNCTION private.note_receiving_change(
  p_tenant_id uuid, p_actor_user_id uuid, p_action text, p_details jsonb
)
RETURNS void LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT p_tenant_id, p_actor_user_id, 'email_receiving.' || p_action, 'email_receiving', r.connection_id::text,
         pg_catalog.jsonb_strip_nulls(p_details)
           || pg_catalog.jsonb_build_object('generation', r.generation, 'revision', r.revision)
    FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id;
$$;
COMMENT ON FUNCTION private.note_receiving_change(uuid, uuid, text, jsonb) IS
  'AL-1806: records a change of receiving in the audit log. The details hold no key, secret or address.';

CREATE FUNCTION private.end_receiving_with_connection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_person uuid := (SELECT auth.uid());
BEGIN
  UPDATE private.tenant_resend_receiving AS r
     SET removed_at = pg_catalog.clock_timestamp(), revision = r.revision + 1, paused_at = NULL, paused_reason = NULL,
         changed_by = v_person, changed_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = NEW.tenant_id AND r.removed_at IS NULL;
  IF FOUND THEN
    PERFORM private.end_receiving_secrets(NEW.tenant_id, 'retired');
    PERFORM private.note_receiving_change(NEW.tenant_id, v_person, 'ended_with_connection',
      pg_catalog.jsonb_build_object('not_looked_up_since', private.drop_receiving_lookups(NEW.tenant_id)));
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.end_receiving_with_connection() IS
  'AL-1806: disconnecting Resend also ends receiving and erases its secrets.';
CREATE TRIGGER end_receiving_with_connection
  AFTER UPDATE OF is_connected ON public.tenant_email_settings
  FOR EACH ROW WHEN (OLD.is_connected AND NOT NEW.is_connected)
  EXECUTE FUNCTION private.end_receiving_with_connection();

-- Status and the three destructive commands use the same projection, including the count ceiling.
CREATE FUNCTION private.mail_receiving_impact(p_tenant_id uuid)
RETURNS TABLE (revision integer, moved_domains text[], lookup_since timestamptz, waiting_messages bigint)
LANGUAGE sql STABLE ROWS 1 SET search_path = ''
AS $$
  SELECT COALESCE((SELECT r.revision FROM private.tenant_resend_receiving AS r
                    WHERE r.tenant_id = p_tenant_id), 0),
         ARRAY(SELECT DISTINCT m.domain FROM private.tenant_resend_moved_domains AS m
                WHERE m.tenant_id = p_tenant_id ORDER BY 1),
         (SELECT pg_catalog.min(owed.since) FROM private.tenant_resend_lookups AS owed
           WHERE owed.tenant_id = p_tenant_id),
         (SELECT pg_catalog.count(*) FROM (
            SELECT FROM public.email_inbound_messages AS m
             WHERE m.tenant_id = p_tenant_id AND m.body_retrieval_status = 'pending'
               AND m.body_retrieval_error = 'inbound_receiving_waiting' LIMIT 1000) AS waiting);
$$;

-- The caller already holds the sender and the receiving row in that order. Domain moves and new
-- lookups take the receiving row. An existing lookup may finish without it. A worker can also change
-- the waiting count while holding a message, so meet that writer on its tenant lock (509003) without
-- taking any message locks in the reverse order. Read again in a new statement after every wait.
CREATE FUNCTION private.mail_receiving_reviewed(p_tenant_id uuid, p_impact jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM private.tenant_resend_lookups AS owed
   WHERE owed.tenant_id = p_tenant_id AND owed.since IS NOT NULL ORDER BY owed.generation FOR UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('asym-mail-receiving-waiting'), pg_catalog.hashtext(p_tenant_id::text));
  RETURN (SELECT p_impact IS NOT DISTINCT FROM pg_catalog.jsonb_build_object(
                   'revision', i.revision, 'movedDomains', i.moved_domains,
                   'lookupSince', i.lookup_since, 'waitingMessages', i.waiting_messages)
            FROM private.mail_receiving_impact(p_tenant_id) AS i);
END;
$$;

REVOKE ALL ON FUNCTION
  private.mail_receiving_now(uuid), private.mail_receiving_domains(uuid, integer),
  private.mail_receiving_connections(uuid), private.mail_receiving_domain_records(uuid, uuid, text),
  private.mail_on_shared_path(uuid, text), private.note_moved_domains(uuid, uuid, text),
  private.lock_mail_receiving(uuid), private.mail_receiving_elsewhere(uuid, text[], text[]),
  private.mail_receiving_held(uuid), private.mail_receiving_impact(uuid), private.mail_receiving_reviewed(uuid, jsonb),
  private.mail_receiving_sent(uuid, text), private.end_receiving_secrets(uuid, text, text, text, integer),
  private.owe_receiving_lookup(uuid, integer, timestamptz), private.end_receiving_lookup(uuid, integer, uuid),
  private.drop_receiving_lookups(uuid),
  private.last_good_receiving_check(uuid, integer), private.asked_in_time(timestamptz),
  private.note_receiving_change(uuid, uuid, text, jsonb), private.end_receiving_with_connection(),
  private.receiving_account_in_use(uuid, integer), private.mail_domain_claims(text[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.mail_receiving_now(uuid), private.mail_receiving_domains(uuid, integer),
  private.mail_receiving_connections(uuid), private.mail_receiving_domain_records(uuid, uuid, text),
  private.mail_on_shared_path(uuid, text), private.note_moved_domains(uuid, uuid, text),
  private.lock_mail_receiving(uuid), private.mail_receiving_elsewhere(uuid, text[], text[]),
  private.mail_receiving_held(uuid), private.mail_receiving_impact(uuid), private.mail_receiving_reviewed(uuid, jsonb),
  private.mail_receiving_sent(uuid, text), private.end_receiving_secrets(uuid, text, text, text, integer),
  private.owe_receiving_lookup(uuid, integer, timestamptz), private.end_receiving_lookup(uuid, integer, uuid),
  private.drop_receiving_lookups(uuid),
  private.last_good_receiving_check(uuid, integer), private.asked_in_time(timestamptz),
  private.note_receiving_change(uuid, uuid, text, jsonb)
  TO tenant_guard;

-- Refuses anyone who is not an administrator of the entered organization now. Every command enters its
-- organization first and then asks this.
CREATE FUNCTION tenant_guard.require_receiving_administrator(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid
)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_status text := private.share_lock_tenant(p_tenant_id);
BEGIN
  PERFORM 1 FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id AND m.id = p_membership_id AND m.user_id = p_actor_user_id
      AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff' AND m.is_tenant_admin
      FOR SHARE;
  IF NOT FOUND OR v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.require_receiving_administrator(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.require_receiving_administrator(uuid, uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- The session command of 20270144010000, with its permission checks and redacted answer unchanged.
CREATE FUNCTION tenant_guard.disconnect_tenant_email_settings(
  p_tenant_id UUID,
  p_impact JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock the sender even when there is no receiving row yet. The first key takes this row FOR SHARE.
  PERFORM 1 FROM public.tenant_email_settings AS s WHERE s.tenant_id = v_ctx.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = v_ctx.tenant_id FOR UPDATE;
  -- Receiving may be what cannot be read. Somebody who was told that all of it ends must still be able to
  -- disconnect, and says so in words that no reviewed state can have.
  IF NOT private.mail_receiving_reviewed(v_ctx.tenant_id, p_impact)
     AND p_impact IS DISTINCT FROM '{"unreviewed":true}'::jsonb THEN
    RAISE EXCEPTION 'receiving_impact_changed' USING ERRCODE = '40001';
  END IF;

  UPDATE public.tenant_email_settings AS s
     SET is_connected = false,
         last_error = NULL,
         resend_api_key_encrypted = NULL,
         resend_api_key_hint = NULL,
         connection_verified_at = NULL,
         domain_authenticated = false,
         dkim_verified = false,
         spf_verified = false,
         deliverability_score = NULL,
         validation_snapshot = NULL,
         inbound_domain_proven = NULL,
         inbound_domain_proven_at = NULL,
         updated_at = pg_catalog.now()
   WHERE s.tenant_id = v_ctx.tenant_id
  RETURNING pg_catalog.jsonb_build_object(
    'id', s.id,
    'tenant_id', s.tenant_id,
    'is_connected', s.is_connected,
    'connection_verified_at', s.connection_verified_at,
    'last_error', s.last_error,
    'inbound_domain_proven', s.inbound_domain_proven,
    'inbound_domain_proven_at', s.inbound_domain_proven_at,
    'default_from_email', s.default_from_email,
    'default_from_name', s.default_from_name,
    'reply_to_email', s.reply_to_email,
    'resend_api_key_hint', s.resend_api_key_hint,
    'domain_authenticated', s.domain_authenticated,
    'dkim_verified', s.dkim_verified,
    'spf_verified', s.spf_verified,
    'deliverability_score', s.deliverability_score,
    'webhook_url', s.webhook_url,
    'validation_snapshot', s.validation_snapshot,
    'updated_at', s.updated_at
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- The previous release can disconnect a sender that has no receiving setup. Both entry points
-- resolve the signed-in caller before doing anything and the same command makes the decision.
CREATE OR REPLACE FUNCTION tenant_guard.disconnect_tenant_email_settings(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  RETURN tenant_guard.disconnect_tenant_email_settings(
    p_tenant_id, '{"revision":0,"movedDomains":[],"lookupSince":null,"waitingMessages":0}'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.disconnect_tenant_email_settings(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.disconnect_tenant_email_settings(uuid, jsonb) TO authenticated;

-- The same save as in 20270144010000, which now refuses a key that is or was saved for receiving.
CREATE OR REPLACE FUNCTION tenant_guard.upsert_tenant_email_settings(
  p_tenant_id UUID,
  p_settings JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_now TIMESTAMPTZ;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  IF p_settings IS NULL
     OR pg_catalog.jsonb_typeof(p_settings) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(p_settings) AS k(key)
        WHERE k.key NOT IN (
          'default_from_email', 'default_from_name', 'reply_to_email',
          'resend_api_key_encrypted', 'resend_api_key_hint', 'resend_api_key_fingerprint', 'webhook_url'
        )
     )
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'default_from_email', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'default_from_name', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'resend_api_key_encrypted', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'resend_api_key_hint', '')) = '' THEN
    RAISE EXCEPTION 'The Resend connection settings are not valid.' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.now();

  INSERT INTO public.tenant_email_settings AS s (
    tenant_id, is_connected, connection_verified_at, last_error,
    default_from_email, default_from_name, reply_to_email,
    resend_api_key_encrypted, resend_api_key_hint, domain_authenticated,
    dkim_verified, spf_verified, deliverability_score, webhook_url,
    validation_snapshot, inbound_domain_proven, inbound_domain_proven_at,
    created_by, updated_at
  )
  VALUES (
    v_ctx.tenant_id,
    true,
    v_now,
    NULL,
    p_settings ->> 'default_from_email',
    p_settings ->> 'default_from_name',
    NULLIF(p_settings ->> 'reply_to_email', ''),
    p_settings ->> 'resend_api_key_encrypted',
    p_settings ->> 'resend_api_key_hint',
    false,
    false,
    false,
    NULL,
    NULLIF(p_settings ->> 'webhook_url', ''),
    NULL,
    NULL,
    NULL,
    private.caller_profile_id(),
    v_now
  )
  ON CONFLICT (tenant_id) DO UPDATE
    SET is_connected = EXCLUDED.is_connected,
        connection_verified_at = EXCLUDED.connection_verified_at,
        last_error = EXCLUDED.last_error,
        default_from_email = EXCLUDED.default_from_email,
        default_from_name = EXCLUDED.default_from_name,
        reply_to_email = EXCLUDED.reply_to_email,
        resend_api_key_encrypted = EXCLUDED.resend_api_key_encrypted,
        resend_api_key_hint = EXCLUDED.resend_api_key_hint,
        domain_authenticated = EXCLUDED.domain_authenticated,
        dkim_verified = EXCLUDED.dkim_verified,
        spf_verified = EXCLUDED.spf_verified,
        deliverability_score = EXCLUDED.deliverability_score,
        webhook_url = EXCLUDED.webhook_url,
        validation_snapshot = EXCLUDED.validation_snapshot,
        inbound_domain_proven = EXCLUDED.inbound_domain_proven,
        inbound_domain_proven_at = EXCLUDED.inbound_domain_proven_at,
        updated_at = EXCLUDED.updated_at
  RETURNING pg_catalog.jsonb_build_object(
    'id', s.id,
    'tenant_id', s.tenant_id,
    'is_connected', s.is_connected,
    'connection_verified_at', s.connection_verified_at,
    'last_error', s.last_error,
    'inbound_domain_proven', s.inbound_domain_proven,
    'inbound_domain_proven_at', s.inbound_domain_proven_at,
    'default_from_email', s.default_from_email,
    'default_from_name', s.default_from_name,
    'reply_to_email', s.reply_to_email,
    'resend_api_key_hint', s.resend_api_key_hint,
    'domain_authenticated', s.domain_authenticated,
    'dkim_verified', s.dkim_verified,
    'spf_verified', s.spf_verified,
    'deliverability_score', s.deliverability_score,
    'webhook_url', s.webhook_url,
    'validation_snapshot', s.validation_snapshot,
    'updated_at', s.updated_at
  ) INTO v_result;

  -- The sender is locked now, and a receiving key is saved only under that lock. So this sees every one that was
  -- saved before, whoever asked first. The release before AL-1806 sends no fingerprint and has no receiving keys.
  IF EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x
              WHERE x.tenant_id = v_ctx.tenant_id AND x.purpose = 'receiving_key'
                AND x.fingerprint = p_settings ->> 'resend_api_key_fingerprint') THEN
    RAISE EXCEPTION 'key_saved_for_receiving' USING ERRCODE = '23505';
  END IF;

  RETURN v_result;
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_status(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'connected', n.connection_id IS NOT NULL AND n.reason IS DISTINCT FROM 'disconnected',
             'revision', i.revision, 'state', COALESCE(n.state, 'unproved'),
             'reason', CASE WHEN n.connection_id IS NULL THEN 'disconnected' ELSE n.reason END,
             'paused_reason', n.paused_reason,
             'moved_domains', i.moved_domains,
             'other_environment', COALESCE(n.live, false) AND n.environment IS DISTINCT FROM p_environment,
             'route_id', CASE WHEN n.live AND n.qualified AND n.environment = p_environment THEN n.route_id END,
             'key_hint', n.key_hint, 'waiting_key_hint', n.waiting_key_hint,
             'account', n.account_outcome, 'account_checked_at', n.account_checked_at,
             'address', n.address_outcome, 'address_checked_at', n.address_checked_at,
             'missing_events', COALESCE(n.missing_events, '[]'::jsonb),
             'domains_answer', n.domains_outcome, 'domains_checked_at', n.domains_checked_at,
             'domains', COALESCE((
               SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        'name', d.name, 'state', c.domain_state, 'records', d.records, 'checked_at', d.checked_at,
                        'on_shared_path', private.mail_on_shared_path(p_tenant_id, d.name))
                        ORDER BY d.name)
                 FROM private.mail_receiving_domains(p_tenant_id, n.generation) AS d
                 JOIN private.mail_receiving_connections(p_tenant_id) AS c ON c.receiving_domain = d.name), '[]'::jsonb),
             'domains_complete', COALESCE(n.domains_complete, false),
             'recent_message', EXISTS (SELECT 1 FROM private.mail_receiving_sent(p_tenant_id)),
             'lookup_since', i.lookup_since, 'waiting_messages', i.waiting_messages,
             'held_messages', (SELECT held.messages FROM private.mail_receiving_held(p_tenant_id) AS held),
             'last_refused_at', (SELECT r.last_refused_at FROM private.tenant_resend_receiving AS r
                                  WHERE r.tenant_id = p_tenant_id AND n.live))
      FROM private.mail_receiving_impact(p_tenant_id) AS i
      LEFT JOIN private.mail_receiving_now(p_tenant_id) AS n ON true
  );
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_key_known(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_fingerprint text
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  RETURN (
    SELECT x.id FROM private.tenant_resend_secret_revisions AS x
     WHERE x.tenant_id = p_tenant_id AND x.purpose = 'receiving_key' AND x.fingerprint = p_fingerprint
     ORDER BY x.created_at DESC, x.id
     LIMIT 1
  );
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_save_key(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_key jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_connection uuid;
  v_sender text;
  v_row private.tenant_resend_receiving%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  SELECT s.id, s.resend_api_key_encrypted INTO v_connection, v_sender FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id AND s.is_connected FOR SHARE;
  IF NOT FOUND THEN
    RETURN '{"outcome":"not_connected"}'::jsonb;
  END IF;
  -- Only the server can open the sending key. It compared the two and names the sealed text that it opened.
  -- Another text means that somebody saved a sending key meanwhile, and it may be this one.
  IF v_sender IS DISTINCT FROM p_key ->> 'compared_with' THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;

  SELECT r.* INTO v_row FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id FOR UPDATE;
  IF COALESCE(v_row.revision, 0) IS DISTINCT FROM p_revision THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;
  IF v_row.tenant_id IS NOT NULL AND v_row.removed_at IS NULL AND v_row.environment IS DISTINCT FROM p_environment THEN
    RETURN '{"outcome":"other_environment"}'::jsonb;
  END IF;
  IF EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x
              WHERE x.tenant_id = p_tenant_id AND x.state = 'fenced' AND x.fingerprint = p_key ->> 'fingerprint') THEN
    RETURN '{"outcome":"key_stopped"}'::jsonb;
  END IF;

  -- The first key ever, or the first one after receiving ended: a new address and a new generation.
  IF v_row.tenant_id IS NULL OR v_row.removed_at IS NOT NULL THEN
    INSERT INTO private.tenant_resend_accounts (tenant_id, generation, connection_id, environment, started_by)
    VALUES (p_tenant_id, COALESCE(v_row.generation, 0) + 1, v_connection, p_environment, p_actor_user_id)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RETURN '{"outcome":"stale"}'::jsonb;
    END IF;
    INSERT INTO private.tenant_resend_receiving AS r
      (tenant_id, connection_id, environment, generation, route_id, created_by, changed_by)
    VALUES (p_tenant_id, v_connection, p_environment, COALESCE(v_row.generation, 0) + 1,
            pg_catalog.gen_random_uuid(), p_actor_user_id, p_actor_user_id)
    ON CONFLICT (tenant_id) DO UPDATE
      SET connection_id = EXCLUDED.connection_id, environment = EXCLUDED.environment,
          generation = EXCLUDED.generation, route_id = EXCLUDED.route_id, removed_at = NULL, last_refused_at = NULL;
  END IF;

  PERFORM private.end_receiving_secrets(p_tenant_id, 'retired', 'receiving_key', 'pending');
  UPDATE private.tenant_resend_receiving AS r
     SET revision = r.revision + 1, changed_by = p_actor_user_id, changed_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id
  RETURNING r.* INTO v_row;
  INSERT INTO private.tenant_resend_secret_revisions
    (tenant_id, id, connection_id, environment, generation, purpose, state, sealed, key_id, fingerprint, hint, created_by)
  VALUES (p_tenant_id, (p_key ->> 'id')::uuid, v_row.connection_id, v_row.environment, v_row.generation,
          'receiving_key', 'pending', p_key ->> 'sealed', p_key ->> 'key_id', p_key ->> 'fingerprint',
          p_key ->> 'hint', p_actor_user_id);
  PERFORM private.note_receiving_change(p_tenant_id, p_actor_user_id, 'key_saved',
    pg_catalog.jsonb_build_object('key', p_key ->> 'id'));
  RETURN '{"outcome":"saved"}'::jsonb;
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_check_context(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_now record;
  v_sender record;
  v_proof private.tenant_resend_evidence%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  SELECT s.connection_verified_at AS verified_at, s.resend_api_key_encrypted AS sealed INTO v_sender
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id AND s.is_connected FOR SHARE;
  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_tenant_id) AS n;
  IF v_sender.sealed IS NULL OR v_now.live IS NOT TRUE OR COALESCE(v_now.waiting_key_id, v_now.key_id) IS NULL THEN
    RETURN '{"outcome":"no_key"}'::jsonb;
  END IF;
  IF v_now.environment IS DISTINCT FROM p_environment THEN
    RETURN '{"outcome":"other_environment"}'::jsonb;
  END IF;
  IF EXISTS (SELECT 1 FROM private.tenant_resend_evidence AS e
              WHERE e.tenant_id = p_tenant_id AND e.checked_at > pg_catalog.now() - interval '10 seconds') THEN
    RETURN '{"outcome":"wait"}'::jsonb;
  END IF;

  SELECT e.* INTO v_proof FROM private.tenant_resend_evidence AS e
   WHERE e.tenant_id = p_tenant_id AND e.generation = v_now.generation AND e.kind = 'account' AND e.outcome = 'same'
   ORDER BY e.checked_at DESC, e.id DESC LIMIT 1;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ready', 'asked_at', pg_catalog.clock_timestamp(), 'connection_id', v_now.connection_id,
    'route_id', CASE WHEN v_now.qualified THEN v_now.route_id END, 'revision', v_now.revision,
    'key', (SELECT pg_catalog.jsonb_build_object('id', x.id, 'sealed', x.sealed, 'key_id', x.key_id)
              FROM private.tenant_resend_secret_revisions AS x
             WHERE x.tenant_id = p_tenant_id AND x.id = COALESCE(v_now.waiting_key_id, v_now.key_id)),
    'signing', (SELECT pg_catalog.jsonb_build_object('id', x.id, 'sealed', x.sealed, 'key_id', x.key_id,
                                                     'fingerprint', x.fingerprint)
                  FROM private.tenant_resend_secret_revisions AS x
                 WHERE x.tenant_id = p_tenant_id AND x.id = v_now.signing_id),
    'key_proved', v_now.waiting_key_id IS NULL AND v_now.key_proved,
    'sending_key', v_sender.sealed, 'sending_verified_at', v_sender.verified_at,
    'proved_sending_fingerprint', v_proof.sending_fingerprint,
    'known_webhook', (SELECT e.provider_object_id FROM private.tenant_resend_evidence AS e
                       WHERE e.tenant_id = p_tenant_id AND e.generation = v_now.generation
                         AND e.kind = 'signed_address' AND e.outcome IN ('ready', 'events_missing')
                       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1),
    'known_message', (SELECT e.provider_object_id FROM private.tenant_resend_evidence AS e
                       WHERE e.tenant_id = p_tenant_id AND e.generation = v_now.generation
                         AND e.kind = 'account' AND e.outcome = 'same' AND e.facts ->> 'basis' = 'message'
                       ORDER BY e.checked_at DESC, e.id DESC LIMIT 1),
    'sent', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', m.message_id, 'sent_at', m.sent_at))
                        FROM private.mail_receiving_sent(p_tenant_id) AS m), '[]'::jsonb));
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_record_check(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_check jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_asked_at timestamptz;
  v_verified_at timestamptz;
  v_row private.tenant_resend_receiving%ROWTYPE;
  v_key private.tenant_resend_secret_revisions%ROWTYPE;
  v_signing private.tenant_resend_secret_revisions%ROWTYPE;
  v_proof private.tenant_resend_evidence%ROWTYPE;
  v_now record;
  v_account jsonb;
  v_address jsonb;
  v_domains jsonb;
  v_secret jsonb;
  v_outcome text;
  v_address_outcome text;
  v_basis text;
  v_proved_by text;
  v_same_sender boolean;
  v_other_account boolean;
  v_good_before timestamptz;
  v_moved text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  v_asked_at := (p_check ->> 'asked_at')::timestamptz;
  v_account := p_check -> 'account';
  v_address := NULLIF(p_check -> 'address', 'null'::jsonb);
  v_domains := NULLIF(p_check -> 'domains', 'null'::jsonb);
  v_secret := NULLIF(p_check #> '{address,secret}', 'null'::jsonb);
  v_outcome := v_account ->> 'outcome';
  v_address_outcome := v_address ->> 'outcome';
  SELECT s.connection_verified_at INTO v_verified_at FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id AND s.is_connected FOR SHARE;
  SELECT r.* INTO v_row FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id FOR UPDATE;
  SELECT x.* INTO v_key FROM private.tenant_resend_secret_revisions AS x
   WHERE x.tenant_id = p_tenant_id AND x.id = (p_check ->> 'key_id')::uuid
     AND x.purpose = 'receiving_key' AND x.state IN ('pending', 'current');
  IF v_key.id IS NULL OR v_verified_at IS NULL OR v_row.removed_at IS NOT NULL
     OR v_row.environment IS DISTINCT FROM p_environment OR v_row.revision IS DISTINCT FROM p_revision
     OR v_verified_at IS DISTINCT FROM (v_account ->> 'sending_verified_at')::timestamptz
     OR NOT private.asked_in_time(v_asked_at) THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;

  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_tenant_id) AS n;
  SELECT e.* INTO v_proof FROM private.tenant_resend_evidence AS e
   WHERE e.tenant_id = p_tenant_id AND e.generation = v_row.generation AND e.kind = 'account' AND e.outcome = 'same'
   ORDER BY e.checked_at DESC, e.id DESC LIMIT 1;
  v_same_sender := v_proof.id IS NOT NULL AND v_proof.sending_fingerprint = v_account ->> 'sending_fingerprint';
  -- Both keys are new and nothing of the earlier account is there.
  v_other_account := v_proof.id IS NOT NULL AND v_proof.receiving_key_id <> v_key.id AND NOT v_same_sender
    AND (v_account ->> 'known_account')::boolean IS NOT TRUE;

  -- The database decides what can prove the account: a message this organization sent with the saved
  -- key, the address it registered there before while the sending key is still the same one, or both
  -- keys being the ones already proved. A key belongs to one account for good.
  IF v_key.fingerprint = v_account ->> 'sending_fingerprint' THEN
    v_outcome := 'same_key';
  ELSIF v_outcome = 'same' THEN
    IF v_account ->> 'message_id' IS NOT NULL
       AND EXISTS (SELECT 1 FROM private.mail_receiving_sent(p_tenant_id, v_account ->> 'message_id')) THEN
      v_basis := 'message';
      v_proved_by := v_account ->> 'message_id';
    ELSIF v_same_sender AND EXISTS (
        SELECT 1 FROM private.tenant_resend_evidence AS e
         WHERE e.tenant_id = p_tenant_id AND e.generation = v_row.generation AND e.kind = 'signed_address'
           AND e.outcome IN ('ready', 'events_missing') AND e.provider_object_id = v_account ->> 'webhook_id') THEN
      v_basis := 'webhook';
      v_proved_by := v_account ->> 'webhook_id';
    ELSIF v_same_sender AND v_now.key_proved AND v_now.key_id = v_key.id THEN
      v_basis := 'keys';
      v_proved_by := v_proof.provider_object_id;
    END IF;
    IF v_basis IS NULL THEN
      v_outcome := 'no_recent_message';
    ELSE
      -- Two organizations can prove the same account at the same moment. The second one waits here.
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mail_receiving_account', 0));
      -- One that has its address in this account keeps the account, whatever another one adds later.
      IF (v_other_account OR NOT EXISTS (
            SELECT 1 FROM private.tenant_resend_evidence AS e
             WHERE e.tenant_id = p_tenant_id AND e.generation = v_row.generation AND e.kind = 'signed_address'
               AND e.outcome IN ('ready', 'events_missing')))
         AND private.mail_receiving_elsewhere(p_tenant_id,
          ARRAY(SELECT hook.value FROM pg_catalog.jsonb_array_elements_text(p_check -> 'other_webhooks') AS hook(value)),
          ARRAY(SELECT held.value FROM pg_catalog.jsonb_array_elements_text(p_check -> 'domains_held') AS held(value))) THEN
        v_outcome := 'account_in_use';
      END IF;
    END IF;
  END IF;

  IF v_outcome = 'same' THEN
    IF v_other_account THEN
      -- The earlier account can still hold mail that Asym has not read. Its key and secret count for
      -- that mail only, and not for long.
      PERFORM private.owe_receiving_lookup(p_tenant_id, v_row.generation,
        private.last_good_receiving_check(p_tenant_id, v_row.generation));
      UPDATE private.tenant_resend_secret_revisions AS x
         SET state = 'overlap', overlap_until = pg_catalog.clock_timestamp() + interval '7 days'
       WHERE x.tenant_id = p_tenant_id AND x.state = 'current';
      IF NOT EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x
                      WHERE x.tenant_id = p_tenant_id AND x.generation = v_row.generation
                        AND x.purpose = 'receiving_key' AND x.state = 'overlap') THEN
        PERFORM private.end_receiving_lookup(p_tenant_id, v_row.generation, p_actor_user_id);
      END IF;
      INSERT INTO private.tenant_resend_accounts (tenant_id, generation, connection_id, environment, started_by)
      VALUES (p_tenant_id, v_row.generation + 1, v_row.connection_id, v_row.environment, p_actor_user_id);
      UPDATE private.tenant_resend_receiving AS r SET generation = r.generation + 1
       WHERE r.tenant_id = p_tenant_id RETURNING r.* INTO v_row;
    END IF;
    IF v_key.state = 'pending' THEN
      PERFORM private.end_receiving_secrets(p_tenant_id, 'retired', 'receiving_key', 'current');
      UPDATE private.tenant_resend_secret_revisions AS x SET state = 'current', generation = v_row.generation
       WHERE x.tenant_id = p_tenant_id AND x.id = v_key.id;
    END IF;
  ELSE
    v_address := NULL;
    v_domains := NULL;
  END IF;
  -- Nobody was shown an address yet, so there is nothing to find.
  IF NOT EXISTS (SELECT 1 FROM private.mail_receiving_sources AS source WHERE source.fact = 'receiving_address') THEN
    v_address := NULL;
  END IF;
  INSERT INTO private.tenant_resend_evidence
    (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, provider_object_id,
     sending_verified_at, sending_fingerprint, facts, checked_by, checked_at)
  VALUES (p_tenant_id, v_row.connection_id, v_row.environment, v_row.generation, 'account', v_outcome, v_key.id,
          v_proved_by, v_verified_at, v_account ->> 'sending_fingerprint',
          pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('basis', v_basis)), p_actor_user_id, v_asked_at);

  IF v_address IS NOT NULL THEN
    v_good_before := private.last_good_receiving_check(p_tenant_id, v_row.generation);
    IF v_secret IS NOT NULL AND v_address_outcome IN ('ready', 'events_missing') THEN
      SELECT x.* INTO v_signing FROM private.tenant_resend_secret_revisions AS x
       WHERE x.tenant_id = p_tenant_id AND x.purpose = 'signing_secret' AND x.state = 'current';
      IF EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x WHERE x.tenant_id = p_tenant_id
                    AND x.state = 'fenced' AND x.fingerprint = v_secret ->> 'fingerprint') THEN
        v_address_outcome := 'secret_stopped';
      ELSIF v_signing.fingerprint IS DISTINCT FROM v_secret ->> 'fingerprint' THEN
        -- Resend signs with the old and the new secret for one day after a change.
        PERFORM private.end_receiving_secrets(p_tenant_id, 'retired', 'signing_secret', 'overlap', v_row.generation);
        UPDATE private.tenant_resend_secret_revisions AS x
           SET state = 'overlap', overlap_until = pg_catalog.clock_timestamp() + interval '24 hours'
         WHERE x.tenant_id = p_tenant_id AND x.id = v_signing.id;
        INSERT INTO private.tenant_resend_secret_revisions
          (tenant_id, id, connection_id, environment, generation, purpose, state, sealed, key_id, fingerprint, created_by)
        VALUES (p_tenant_id, (v_secret ->> 'id')::uuid, v_row.connection_id, v_row.environment, v_row.generation,
                'signing_secret', 'current', v_secret ->> 'sealed', v_secret ->> 'key_id', v_secret ->> 'fingerprint',
                p_actor_user_id);
      ELSIF v_signing.id = (v_secret ->> 'id')::uuid THEN
        -- The same secret for the same row: the server could not open the stored text any more.
        UPDATE private.tenant_resend_secret_revisions AS x
           SET sealed = v_secret ->> 'sealed', key_id = v_secret ->> 'key_id'
         WHERE x.tenant_id = p_tenant_id AND x.id = v_signing.id;
      END IF;
    END IF;
    INSERT INTO private.tenant_resend_evidence
      (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, provider_object_id, facts,
       checked_by, checked_at)
    VALUES (p_tenant_id, v_row.connection_id, v_row.environment, v_row.generation, 'signed_address', v_address_outcome,
            v_key.id, v_address ->> 'webhook_id',
            pg_catalog.jsonb_build_object('missing_events', COALESCE(v_address -> 'missing_events', '[]'::jsonb)),
            p_actor_user_id, v_asked_at);
    -- Between two good checks nobody knows whether the address was there all the time. The very first
    -- good check looks back to when the address was made. A message on hold gets another look too: the
    -- other organization may have given up its domain by now.
    IF v_address_outcome = 'ready' THEN
      PERFORM private.owe_receiving_lookup(p_tenant_id, v_row.generation, LEAST(
        COALESCE(v_good_before, (v_address ->> 'created_at')::timestamptz,
          (SELECT a.started_at FROM private.tenant_resend_accounts AS a
            WHERE a.tenant_id = p_tenant_id AND a.generation = v_row.generation)),
        (SELECT held.since FROM private.mail_receiving_held(p_tenant_id) AS held)));
    END IF;
  END IF;
  IF v_domains IS NOT NULL THEN
    INSERT INTO private.tenant_resend_evidence
      (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, facts, checked_by, checked_at)
    VALUES (p_tenant_id, v_row.connection_id, v_row.environment, v_row.generation, 'domains', v_domains ->> 'outcome',
            v_key.id, pg_catalog.jsonb_build_object('complete', v_domains -> 'complete', 'items', v_domains -> 'items'),
            p_actor_user_id, v_asked_at);
  END IF;

  v_moved := private.note_moved_domains(p_tenant_id, p_actor_user_id);
  UPDATE private.tenant_resend_receiving AS r
     SET revision = r.revision + 1, changed_by = p_actor_user_id, changed_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id;
  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_tenant_id) AS n;
  PERFORM private.note_receiving_change(p_tenant_id, p_actor_user_id, 'checked', pg_catalog.jsonb_build_object(
    'key', v_key.id, 'account', v_outcome, 'address', CASE WHEN v_address IS NOT NULL THEN v_address_outcome END,
    'domains', v_domains ->> 'outcome', 'state', v_now.state, 'moved_domains', NULLIF(v_moved, '{}')));
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'state', v_now.state);
END;
$$;

-- One domain at a time, for the page that sets up a Support address. It needs a key that is already
-- proved. A paused connection can be asked too: this reads no mail.
CREATE FUNCTION tenant_guard.mail_receiving_domain_context(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_now record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_tenant_id) AS n;
  IF v_now.live IS NOT TRUE OR COALESCE(v_now.key_id, v_now.waiting_key_id) IS NULL THEN
    RETURN '{"outcome":"no_key"}'::jsonb;
  END IF;
  IF v_now.environment IS DISTINCT FROM p_environment THEN
    RETURN '{"outcome":"other_environment"}'::jsonb;
  END IF;
  IF NOT v_now.key_proved THEN
    RETURN '{"outcome":"key_unproved"}'::jsonb;
  END IF;
  IF EXISTS (SELECT 1 FROM private.tenant_resend_evidence AS e
              WHERE e.tenant_id = p_tenant_id AND e.checked_at > pg_catalog.now() - interval '10 seconds') THEN
    RETURN '{"outcome":"wait"}'::jsonb;
  END IF;
  RETURN (SELECT pg_catalog.jsonb_build_object(
                   'outcome', 'ready', 'asked_at', pg_catalog.clock_timestamp(),
                   'key', pg_catalog.jsonb_build_object('id', x.id, 'sealed', x.sealed, 'key_id', x.key_id))
            FROM private.tenant_resend_secret_revisions AS x
           WHERE x.tenant_id = p_tenant_id AND x.id = v_now.key_id);
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_record_domain(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_check jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_asked_at timestamptz;
  v_verified_at timestamptz;
  v_now record;
  v_name text;
  v_outcome text;
  v_item jsonb;
  v_moved text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  v_asked_at := (p_check ->> 'asked_at')::timestamptz;
  v_name := p_check ->> 'name';
  v_outcome := p_check ->> 'outcome';
  v_item := NULLIF(p_check -> 'item', 'null'::jsonb);
  IF v_name IS NULL OR v_name !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' OR pg_catalog.char_length(v_name) > 253
     OR (v_outcome = 'read') IS DISTINCT FROM (v_item ->> 'name' IS NOT DISTINCT FROM v_name) THEN
    RAISE EXCEPTION 'This finding about a domain is not known.' USING ERRCODE = '22023';
  END IF;
  SELECT s.connection_verified_at INTO v_verified_at FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id FOR SHARE;
  PERFORM 1 FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id FOR UPDATE;
  SELECT n.* INTO v_now FROM private.mail_receiving_now(p_tenant_id) AS n;
  IF v_now.live IS NOT TRUE OR v_now.environment IS DISTINCT FROM p_environment OR NOT v_now.key_proved
     OR v_now.key_id IS DISTINCT FROM (p_check ->> 'key_id')::uuid OR NOT private.asked_in_time(v_asked_at) THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;

  IF v_outcome IN ('key_refused', 'key_sends_only') THEN
    -- Resend refused the key, so this says something about the key and nothing about the domain.
    INSERT INTO private.tenant_resend_evidence
      (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, sending_verified_at,
       checked_by, checked_at)
    VALUES (p_tenant_id, v_now.connection_id, v_now.environment, v_now.generation, 'account', v_outcome, v_now.key_id,
            v_verified_at, p_actor_user_id, v_asked_at);
  ELSE
    -- Anyone can type a domain at Resend. Only one that Resend verified can collide with another's. A
    -- domain that has moved here stays here.
    IF v_item ->> 'state' = 'ready' AND NOT EXISTS (
          SELECT 1 FROM private.tenant_resend_moved_domains AS m
           WHERE m.tenant_id = p_tenant_id AND m.generation = v_now.generation AND m.domain = v_name)
       AND private.mail_receiving_elsewhere(p_tenant_id, '{}', ARRAY[v_name]) THEN
      v_outcome := 'in_use';
      v_item := NULL;
    END IF;
    INSERT INTO private.tenant_resend_evidence
      (tenant_id, connection_id, environment, generation, kind, outcome, receiving_key_id, facts, checked_by, checked_at)
    VALUES (p_tenant_id, v_now.connection_id, v_now.environment, v_now.generation, 'domain', v_outcome, v_now.key_id,
            pg_catalog.jsonb_build_object('name', v_name, 'item', v_item), p_actor_user_id, v_asked_at);
    v_moved := private.note_moved_domains(p_tenant_id, p_actor_user_id);
  END IF;
  PERFORM private.note_receiving_change(p_tenant_id, p_actor_user_id, 'domain_checked', pg_catalog.jsonb_build_object(
    'domain', v_name, 'outcome', v_outcome, 'moved_domains', NULLIF(v_moved, '{}')));
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'found', v_outcome, 'domain', (
    SELECT pg_catalog.jsonb_build_object('name', c.receiving_domain, 'state', c.domain_state,
                                         'checked_at', c.domain_checked_at)
      FROM private.mail_receiving_connections(p_tenant_id) AS c
     WHERE c.receiving_domain = v_name AND v_outcome = 'read'));
END;
$$;

CREATE FUNCTION tenant_guard.mail_receiving_change(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_change text,
  p_domain text DEFAULT NULL, p_impact jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row private.tenant_resend_receiving%ROWTYPE;
  v_state text;
  v_moved text[];
  v_since timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.require_receiving_administrator(p_tenant_id, p_membership_id, p_actor_user_id);
  IF (p_change = 'move_domain') IS DISTINCT FROM (p_domain IS NOT NULL) THEN
    RAISE EXCEPTION 'This change to receiving is not known.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.tenant_email_settings AS s WHERE s.tenant_id = p_tenant_id FOR SHARE;
  SELECT r.* INTO v_row FROM private.tenant_resend_receiving AS r WHERE r.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND OR v_row.removed_at IS NOT NULL OR v_row.revision IS DISTINCT FROM p_revision THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;
  IF p_change IN ('remove', 'stop_secrets') AND NOT private.mail_receiving_reviewed(p_tenant_id, p_impact) THEN
    RETURN '{"outcome":"stale"}'::jsonb;
  END IF;
  -- Another deployment can stop or end what it finds here. It cannot start anything.
  IF p_change IN ('resume', 'move_domain') AND v_row.environment IS DISTINCT FROM p_environment THEN
    RETURN '{"outcome":"other_environment"}'::jsonb;
  END IF;

  IF p_change = 'pause' THEN
    IF v_row.paused_at IS NOT NULL THEN
      RETURN '{"outcome":"not_needed"}'::jsonb;
    END IF;
    UPDATE private.tenant_resend_receiving AS r
       SET paused_reason = 'administrator', paused_at = pg_catalog.clock_timestamp() WHERE r.tenant_id = p_tenant_id;
  ELSIF p_change = 'stop_secrets' THEN
    PERFORM private.end_receiving_secrets(p_tenant_id, 'fenced');
    -- The account in use can get a new key, and then its look-up goes on. An earlier one cannot.
    PERFORM private.end_receiving_lookup(p_tenant_id, owed.generation, p_actor_user_id)
       FROM private.tenant_resend_lookups AS owed
      WHERE owed.tenant_id = p_tenant_id AND owed.generation < v_row.generation AND owed.since IS NOT NULL;
    UPDATE private.tenant_resend_receiving AS r
       SET paused_reason = 'compromised', paused_at = COALESCE(r.paused_at, pg_catalog.clock_timestamp())
     WHERE r.tenant_id = p_tenant_id;
  ELSIF p_change = 'resume' THEN
    IF v_row.paused_at IS NULL THEN
      RETURN '{"outcome":"not_needed"}'::jsonb;
    END IF;
    UPDATE private.tenant_resend_receiving AS r SET paused_reason = NULL, paused_at = NULL
     WHERE r.tenant_id = p_tenant_id;
    SELECT n.state INTO v_state FROM private.mail_receiving_now(p_tenant_id) AS n;
    IF v_row.paused_reason = 'compromised' AND v_state <> 'ready' THEN
      UPDATE private.tenant_resend_receiving AS r
         SET paused_reason = v_row.paused_reason, paused_at = v_row.paused_at WHERE r.tenant_id = p_tenant_id;
      RETURN '{"outcome":"not_ready"}'::jsonb;
    END IF;
    IF private.last_good_receiving_check(p_tenant_id, v_row.generation) IS NOT NULL THEN
      PERFORM private.owe_receiving_lookup(p_tenant_id, v_row.generation, v_row.paused_at);
    END IF;
    v_moved := private.note_moved_domains(p_tenant_id, p_actor_user_id);
  ELSIF p_change = 'move_domain' THEN
    IF EXISTS (SELECT 1 FROM private.tenant_resend_moved_domains AS m
                WHERE m.tenant_id = p_tenant_id AND m.generation = v_row.generation AND m.domain = p_domain) THEN
      RETURN '{"outcome":"not_needed"}'::jsonb;
    END IF;
    v_moved := private.note_moved_domains(p_tenant_id, p_actor_user_id, p_domain);
    IF pg_catalog.cardinality(v_moved) = 0 THEN
      RETURN '{"outcome":"not_ready"}'::jsonb;
    END IF;
  ELSIF p_change = 'cancel_key' THEN
    IF NOT EXISTS (SELECT 1 FROM private.tenant_resend_secret_revisions AS x
                    WHERE x.tenant_id = p_tenant_id AND x.purpose = 'receiving_key' AND x.state = 'pending') THEN
      RETURN '{"outcome":"not_needed"}'::jsonb;
    END IF;
    PERFORM private.end_receiving_secrets(p_tenant_id, 'retired', 'receiving_key', 'pending');
  ELSIF p_change = 'remove' THEN
    PERFORM private.end_receiving_secrets(p_tenant_id, 'retired');
    v_since := private.drop_receiving_lookups(p_tenant_id);
    UPDATE private.tenant_resend_receiving AS r
       SET removed_at = pg_catalog.clock_timestamp(), paused_reason = NULL, paused_at = NULL
     WHERE r.tenant_id = p_tenant_id;
  ELSE
    RAISE EXCEPTION 'This change to receiving is not known.' USING ERRCODE = '22023';
  END IF;

  UPDATE private.tenant_resend_receiving AS r
     SET revision = r.revision + 1, changed_by = p_actor_user_id, changed_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id;
  PERFORM private.note_receiving_change(p_tenant_id, p_actor_user_id, p_change, pg_catalog.jsonb_build_object(
    'moved_domains', NULLIF(v_moved, '{}'), 'not_looked_up_since', v_since));
  RETURN '{"outcome":"changed"}'::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.mail_receiving_status(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_key_known(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_save_key(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_check_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_check(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_domain_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_domain(uuid, uuid, uuid, text, jsonb),
  tenant_guard.mail_receiving_change(uuid, uuid, uuid, text, integer, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.mail_receiving_status(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_key_known(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_save_key(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_check_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_check(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_domain_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_domain(uuid, uuid, uuid, text, jsonb),
  tenant_guard.mail_receiving_change(uuid, uuid, uuid, text, integer, text, text, jsonb)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.disconnect_tenant_email_after_review(p_tenant_id uuid, p_impact jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.disconnect_tenant_email_settings(p_tenant_id, p_impact);
$$;
REVOKE ALL ON FUNCTION public.disconnect_tenant_email_after_review(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.disconnect_tenant_email_after_review(uuid, jsonb) TO authenticated;

-- The organization comes from the assignment the server authenticated, never from the request.
CREATE FUNCTION public.mail_receiving_status(p_membership_id uuid, p_actor_user_id uuid, p_environment text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_status(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment);
$$;
CREATE FUNCTION public.mail_receiving_key_known(
  p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_fingerprint text
)
RETURNS uuid LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_key_known(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_fingerprint);
$$;
CREATE FUNCTION public.mail_receiving_save_key(
  p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_key jsonb
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_save_key(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment, p_revision, p_key);
$$;
CREATE FUNCTION public.mail_receiving_check_context(p_membership_id uuid, p_actor_user_id uuid, p_environment text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_check_context(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment);
$$;
CREATE FUNCTION public.mail_receiving_record_check(
  p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_check jsonb
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_record_check(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment, p_revision, p_check);
$$;
CREATE FUNCTION public.mail_receiving_domain_context(p_membership_id uuid, p_actor_user_id uuid, p_environment text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_domain_context(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment);
$$;
CREATE FUNCTION public.mail_receiving_record_domain(
  p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_check jsonb
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_record_domain(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment, p_check);
$$;
CREATE FUNCTION public.mail_receiving_change(
  p_membership_id uuid, p_actor_user_id uuid, p_environment text, p_revision integer, p_change text,
  p_domain text DEFAULT NULL, p_impact jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.mail_receiving_change(
    (SELECT m.tenant_id FROM authz.memberships AS m WHERE m.id = p_membership_id),
    p_membership_id, p_actor_user_id, p_environment, p_revision, p_change, p_domain, p_impact);
$$;

CREATE FUNCTION public.mail_receiving_sealed(p_after uuid, p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tenant_id', held.tenant_id, 'connection_id', held.connection_id, 'environment', held.environment,
           'purpose', held.purpose, 'id', held.id, 'sealed', held.sealed, 'key_id', held.key_id) ORDER BY held.id),
         '[]'::jsonb)
    FROM (SELECT x.* FROM private.tenant_resend_secret_revisions AS x
           WHERE x.sealed IS NOT NULL AND (p_after IS NULL OR x.id > p_after)
           ORDER BY x.id LIMIT LEAST(p_limit, 500)) AS held;
$$;
COMMENT ON FUNCTION public.mail_receiving_sealed(uuid, integer) IS
  'AL-1806: the sealed receiving secrets that are still held, a page at a time, for the change of RESEND_ENCRYPTION_KEY. EXECUTE for service_role only.';

CREATE FUNCTION public.mail_receiving_reseal(
  p_tenant_id uuid, p_id uuid, p_expected text, p_sealed text, p_key_id text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE private.tenant_resend_secret_revisions AS x SET sealed = p_sealed, key_id = p_key_id
   WHERE x.tenant_id = p_tenant_id AND x.id = p_id AND x.sealed = p_expected;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.mail_receiving_reseal(uuid, uuid, text, text, text) IS
  'AL-1806: stores a receiving secret sealed under another encryption key, only while the stored text is the expected one. EXECUTE for service_role only.';

REVOKE ALL ON FUNCTION
  public.mail_receiving_status(uuid, uuid, text), public.mail_receiving_key_known(uuid, uuid, text, text),
  public.mail_receiving_save_key(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_check_context(uuid, uuid, text),
  public.mail_receiving_record_check(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_domain_context(uuid, uuid, text),
  public.mail_receiving_record_domain(uuid, uuid, text, jsonb),
  public.mail_receiving_change(uuid, uuid, text, integer, text, text, jsonb),
  public.mail_receiving_sealed(uuid, integer), public.mail_receiving_reseal(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.mail_receiving_status(uuid, uuid, text), public.mail_receiving_key_known(uuid, uuid, text, text),
  public.mail_receiving_save_key(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_check_context(uuid, uuid, text),
  public.mail_receiving_record_check(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_domain_context(uuid, uuid, text),
  public.mail_receiving_record_domain(uuid, uuid, text, jsonb),
  public.mail_receiving_change(uuid, uuid, text, integer, text, text, jsonb),
  public.mail_receiving_sealed(uuid, integer), public.mail_receiving_reseal(uuid, uuid, text, text, text)
  TO service_role;

COMMIT;
