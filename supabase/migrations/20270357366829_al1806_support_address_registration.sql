-- AL-1806. An administrator registers the address of a Support inbox. From then on its mail is kept, and
-- only then do forwarding or domain instructions show (REQ26-D25-R07, R08, R09, R17).
--
-- Adds:
-- 1. private.support_address_targets: every address whose mail Asym takes for a setup, and the public
--    address it stands for. One organization has an address, in any spelling, for good. A row is never
--    deleted, so late mail cannot reach anybody else.
-- 2. register_support_address_setup: a new address receives under its own name. An address people already
--    use receives through a forwarding address that nobody can guess, unless its mail already comes
--    straight to Asym. One public address keeps one forwarding address, so a second setup needs no change
--    at the mail service. Nothing is registered while a choice is missing, the email connection is not
--    ready, the mailbox is not proved, or another inbox gets this mail. When the last answer about a domain
--    is too old to tell whether its mail comes to Asym, it is asked for again first. A domain that the
--    shared path still serves has to be moved first, because its mail would not be kept. A domain rule that
--    sends the mail to another inbox stops for this address only after the administrator named that inbox.
-- 3. read_support_address_setup: one setup with everything its next step needs, and until it is registered
--    also the first thing that stands in the way of that. The domain records are left out until then.
-- 4. Four answers for the other owners of the mail path: support_address_target, support_address_generation,
--    support_owns_address and support_address_reserved. The last one takes the place of a definition that
--    always said no, and keeps its owner and its grants.
--
-- The email connection (20270357366821 and on) and the proofs of a mailbox and of a route (20270357366825
-- and on) belong to others. Each command looks their functions up when it runs. While one is absent, nothing
-- is registered and the page says that the step is not available yet. The older settings are those of
-- 20270357366820.
--
-- Locks: only new objects, and one function gets a new body. A command takes the organization, the
-- assignment, the settings lock, the setup row, the email connection, the proof and then the address row.
--
-- The running release knows none of this. The older routes ask support_address_reserved, which says no
-- until an address is registered. Registering needs SUPPORT_ADDRESS_SETUP_ENABLED.
--
-- Recovery. This file runs in one transaction. A second run fails at the first CREATE (42P07) and changes
-- nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.register_support_address_setup(uuid, uuid, uuid, integer, text)')
--   IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366829.
--
-- Grants: docs/security/function-execute-grants/al-1806-support-address.md.
-- Down: rollback_20270357366829_al1806_support_address_registration.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.support_address_targets (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  address text NOT NULL CHECK (private.support_address_is_canonical(address)),
  setup_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  public_address text NOT NULL CHECK (private.support_address_is_canonical(public_address)),
  forwarded boolean NOT NULL GENERATED ALWAYS AS (address <> public_address) STORED,
  address_policy text NOT NULL CHECK (address_policy ~ '^mailbox/[1-9][0-9]{0,3}$'),
  mailbox_proof_id uuid,
  registered_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  registered_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, address),
  FOREIGN KEY (tenant_id, setup_id) REFERENCES private.support_address_setups (tenant_id, id) ON DELETE RESTRICT,
  CHECK (NOT forwarded OR mailbox_proof_id IS NOT NULL)
);
COMMENT ON TABLE private.support_address_targets IS
  'AL-1806: an address whose mail Asym takes for a Support address setup. A row stays for good, so the address cannot pass to another organization. mailbox_proof_id is the proof that was current before the forwarding address showed.';
CREATE UNIQUE INDEX support_address_targets_one_owner
  ON private.support_address_targets (pg_catalog.lower(address));
CREATE INDEX support_address_targets_public
  ON private.support_address_targets (tenant_id, pg_catalog.lower(public_address));
CREATE INDEX support_address_targets_setup ON private.support_address_targets (tenant_id, setup_id);
CREATE INDEX support_address_targets_registered_by ON private.support_address_targets (registered_by);
ALTER TABLE private.support_address_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_address_targets FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_address_targets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,
      INSERT (tenant_id, address, setup_id, connection_id, public_address, address_policy, mailbox_proof_id,
              registered_by),
      UPDATE (address, setup_id, connection_id, public_address, address_policy, mailbox_proof_id,
              registered_by, registered_at)
  ON private.support_address_targets TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_address_targets FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.support_reserved_addresses(p_tenant_id uuid)
RETURNS text[]
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT DISTINCT pg_catalog.lower(a.address)
      FROM private.support_address_targets AS t
      JOIN private.support_address_setups AS u ON u.tenant_id = t.tenant_id AND u.id = t.setup_id
     CROSS JOIN LATERAL (VALUES (t.address, t.forwarded), (t.public_address, false)) AS a (address, for_good)
     WHERE t.tenant_id = p_tenant_id
       AND (a.for_good OR u.state <> 'canceled' AND u.receiving_address = t.address));
$$;
COMMENT ON FUNCTION private.support_reserved_addresses(uuid) IS
  'AL-1806: the addresses that guided Support address setups hold for the organization, in lower case. A setup holds its addresses from registration on. A cancel frees the public address and never the forwarding address.';
REVOKE ALL ON FUNCTION private.support_reserved_addresses(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_reserved_addresses(uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.support_address_reserved(p_tenant_id uuid, p_address text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.lower(p_address) = ANY (private.support_reserved_addresses(p_tenant_id)), false);
$$;
COMMENT ON FUNCTION private.support_address_reserved(uuid, text) IS
  'Whether a guided Support address setup holds this address for the organization (AL-1806): support_reserved_addresses has the rule. The old saved routes refuse an address that is held. The answer ignores letter case, because it only ever refuses: it never says who owns an address or where mail goes. EXECUTE for tenant_guard only.';

CREATE FUNCTION private.support_receiving_domains(p_tenant_id uuid)
RETURNS TABLE (connection_id uuid, state text, reason text, name text, domain_state text, checked_at timestamptz)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_receiving_connections(uuid)') IS NOT NULL THEN
    RETURN QUERY SELECT c.connection_id, c.state, c.reason, c.receiving_domain, c.domain_state, c.domain_checked_at
      FROM private.mail_receiving_connections(p_tenant_id) AS c;
    IF NOT FOUND THEN
      RETURN QUERY SELECT NULL::uuid, 'missing'::text, 'missing'::text, NULL::text, NULL::text, NULL::timestamptz;
    END IF;
  ELSE
    RETURN QUERY SELECT NULL::uuid, 'unavailable'::text, NULL::text, NULL::text, NULL::text, NULL::timestamptz;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.support_receiving_domains(uuid) IS
  'AL-1806: the receiving half of the email connection, one row per domain, as its owner tells it. Always at least one row: missing when there is no connection, unavailable while its owner is absent.';
REVOKE ALL ON FUNCTION private.support_receiving_domains(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_receiving_domains(uuid) TO tenant_guard;

CREATE FUNCTION private.support_address_proof(
  p_tenant_id uuid, p_method text, p_address text, p_setup_id uuid, p_generation integer)
RETURNS TABLE (proof_id uuid, state text, reason text, new_message_at timestamptz, reply_at timestamptz,
               proved_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_reply_destination_state(uuid, text, text, uuid, integer)') IS NOT NULL THEN
    RETURN QUERY SELECT d.proof_id, d.state, d.reason, d.new_message_at, d.reply_at, d.proved_at, d.expires_at
      FROM private.mail_reply_destination_state(p_tenant_id, p_method, p_address, p_setup_id, p_generation) AS d;
  ELSE
    RETURN QUERY SELECT NULL::uuid, 'unavailable'::text, NULL::text, NULL::timestamptz, NULL::timestamptz,
                        NULL::timestamptz, NULL::timestamptz;
  END IF;
END;
$$;
COMMENT ON FUNCTION private.support_address_proof(uuid, text, text, uuid, integer) IS
  'AL-1806: the proof of a mailbox or of a route, as its owner tells it. unavailable while its owner is absent.';
REVOKE ALL ON FUNCTION private.support_address_proof(uuid, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_proof(uuid, text, text, uuid, integer) TO tenant_guard;

CREATE FUNCTION private.support_address_goes_to(p_tenant_id uuid, p_address text)
RETURNS TABLE (inbox_id text, by_domain_rule boolean)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT m.inbox_id, pg_catalog.bool_and(m.source = 'domain_default')
    FROM private.support_route_matches(p_tenant_id, ARRAY[p_address]) AS m
   GROUP BY m.inbox_id ORDER BY m.inbox_id;
$$;
COMMENT ON FUNCTION private.support_address_goes_to(uuid, text) IS
  'AL-1806: the inboxes that the inbox addresses and saved routes send this address to, in any capitals. More than one means that a person has to choose.';
REVOKE ALL ON FUNCTION private.support_address_goes_to(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_goes_to(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_address_forwards(p_tenant_id uuid, p_path text, p_address text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT CASE p_path
    WHEN 'new' THEN false
    WHEN 'existing' THEN (
      SELECT CASE WHEN p_address IS NULL OR pg_catalog.bool_or(d.state IN ('missing', 'unavailable'))
                       OR pg_catalog.bool_or(d.domain_state = 'unknown' AND d.name = own.domain) THEN NULL
                  ELSE NOT COALESCE(pg_catalog.bool_or(
                         d.domain_state IN ('ready', 'unqualified', 'not_moved') AND d.name = own.domain), false) END
        FROM private.support_receiving_domains(p_tenant_id) AS d
       CROSS JOIN pg_catalog.split_part(p_address, '@', 2) AS own (domain)) END;
$$;
COMMENT ON FUNCTION private.support_address_forwards(uuid, text, text) IS
  'AL-1806: whether mail to this address has to be forwarded to reach Asym. NULL while that is not known.';
REVOKE ALL ON FUNCTION private.support_address_forwards(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_forwards(uuid, text, text) TO tenant_guard;

CREATE FUNCTION private.support_address_target(p_tenant_id uuid, p_receiving_address text)
RETURNS TABLE (setup_id uuid, generation integer, inbox_id text, public_address text, state text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT t.setup_id, u.generation, u.inbox_id, t.public_address,
         CASE WHEN u.receiving_address IS DISTINCT FROM t.address OR u.state = 'canceled' THEN 'retired'
              WHEN u.state = 'active' THEN 'active' ELSE 'capturing' END
    FROM private.support_address_targets AS t
    JOIN private.support_address_setups AS u ON u.tenant_id = t.tenant_id AND u.id = t.setup_id
   WHERE t.tenant_id = p_tenant_id AND t.address = p_receiving_address;
$$;
COMMENT ON FUNCTION private.support_address_target(uuid, text) IS
  'AL-1806: the setup that mail to exactly this address belongs to, or no row. retired: the setup uses it no more, and its mail stays in custody.';
REVOKE ALL ON FUNCTION private.support_address_target(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_target(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_address_generation(p_tenant_id uuid, p_setup_id uuid)
RETURNS TABLE (generation integer, path text, public_address text, receiving_address text, connection_id uuid,
               inbox_id text, state text)
LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT u.generation, u.path, u.public_address, u.receiving_address, u.connection_id, u.inbox_id,
         CASE WHEN u.state <> 'open' THEN u.state
              WHEN u.receiving_address IS NULL THEN 'draft' ELSE 'capturing' END
    FROM private.support_address_setups AS u
   WHERE u.tenant_id = p_tenant_id AND u.id = p_setup_id
     FOR SHARE;
$$;
COMMENT ON FUNCTION private.support_address_generation(uuid, uuid) IS
  'AL-1806: the exact choice a proof has to belong to, or no row. It stays as it is until COMMIT. Start a check only in capturing or active.';
REVOKE ALL ON FUNCTION private.support_address_generation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_generation(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.support_owns_address(p_tenant_id uuid, p_address text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM private.support_address_targets AS t
                  WHERE t.tenant_id = p_tenant_id AND t.address = p_address)
      OR EXISTS (SELECT FROM private.support_receiving_domains(p_tenant_id) AS d
                  WHERE d.domain_state IN ('ready', 'unknown', 'unqualified', 'not_moved')
                    AND d.name = pg_catalog.split_part(p_address, '@', 2))
      OR NOT EXISTS (SELECT FROM private.support_address_setups AS u
                      WHERE u.tenant_id = p_tenant_id AND u.state = 'open' AND u.path = 'existing'
                        AND pg_catalog.lower(u.public_address) = pg_catalog.lower(p_address))
         AND EXISTS (SELECT FROM private.support_address_goes_to(p_tenant_id, p_address) AS g
                      WHERE NOT g.by_domain_rule);
$$;
COMMENT ON FUNCTION private.support_owns_address(uuid, text) IS
  'AL-1806: whether mail to this address comes straight to Asym, so that a check of it would only reach ourselves. A domain keeps counting while the last answer about it is old. An address that is being connected from an outside mailbox is not ours yet.';
REVOKE ALL ON FUNCTION private.support_owns_address(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_owns_address(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_address_plan(p_setup private.support_address_setups, p_takes_from text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_missing jsonb;
  v_refusal jsonb;
  v_connection record;
  v_today text;
  v_domain text := pg_catalog.split_part(p_setup.public_address, '@', 2);
  v_forwards boolean;
  v_route record;
  v_proof record;
BEGIN
  SELECT pg_catalog.jsonb_agg(f.name ORDER BY f.place) INTO v_missing
    FROM (VALUES (1, 'inbox', p_setup.inbox_id IS NULL), (2, 'path', p_setup.path IS NULL),
                 (3, 'address', p_setup.path IS NOT NULL AND p_setup.public_address IS NULL)) AS f (place, name, absent)
   WHERE f.absent;
  IF v_missing IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'incomplete', 'missing', v_missing);
  END IF;

  SELECT d.connection_id, d.state, d.reason INTO v_connection
    FROM private.support_receiving_domains(p_setup.tenant_id) AS d
   ORDER BY d.state = 'ready' DESC LIMIT 1;
  IF v_connection.state = 'unavailable' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_refusal := private.support_address_conflict(
    p_setup.tenant_id, p_setup.id, p_setup.inbox_id, p_setup.public_address);
  IF v_refusal IS NOT NULL THEN
    RETURN v_refusal;
  END IF;
  SELECT g.inbox_id INTO v_today
    FROM private.support_address_goes_to(p_setup.tenant_id, p_setup.public_address) AS g
   WHERE g.inbox_id <> p_setup.inbox_id AND g.inbox_id IS DISTINCT FROM p_takes_from
   ORDER BY g.inbox_id LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'takes_from', 'inboxId', v_today);
  END IF;

  IF v_connection.state <> 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'connection_not_ready', 'reason', COALESCE(v_connection.reason, v_connection.state));
  END IF;
  IF p_setup.path = 'new' AND NOT EXISTS (
       SELECT FROM private.support_receiving_domains(p_setup.tenant_id) AS d WHERE d.name = v_domain) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'domain_unknown');
  END IF;
  IF EXISTS (SELECT FROM private.support_receiving_domains(p_setup.tenant_id) AS d
              WHERE d.name = v_domain AND d.domain_state = 'not_moved') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'domain_not_moved', 'domain', v_domain);
  END IF;
  v_forwards := private.support_address_forwards(p_setup.tenant_id, p_setup.path, p_setup.public_address);
  IF v_forwards IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'domain_unchecked', 'domain', v_domain);
  ELSIF NOT v_forwards THEN
    RETURN pg_catalog.jsonb_build_object('connection', v_connection.connection_id);
  END IF;

  IF p_setup.mail_service IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'incomplete', 'missing', '["mailService"]'::jsonb);
  END IF;
  SELECT t.address, d.name AS domain, d.domain_state INTO v_route
    FROM private.support_receiving_domains(p_setup.tenant_id) AS d
    LEFT JOIN private.support_address_targets AS t
      ON t.tenant_id = p_setup.tenant_id AND t.forwarded AND t.connection_id = d.connection_id
     AND pg_catalog.lower(t.public_address) = pg_catalog.lower(p_setup.public_address)
     AND pg_catalog.split_part(t.address, '@', 2) = d.name
   WHERE d.domain_state IN ('ready', 'unknown', 'not_moved')
   ORDER BY t.registered_at DESC NULLS LAST,
            pg_catalog.array_position(ARRAY['ready', 'unknown', 'not_moved'], d.domain_state), d.name, t.address
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'domain_not_ready');
  ELSIF v_route.domain_state <> 'ready' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_route.domain_state WHEN 'unknown' THEN 'domain_unchecked' ELSE 'domain_not_moved' END,
      'domain', v_route.domain);
  END IF;
  SELECT p.* INTO v_proof
    FROM private.support_address_proof(p_setup.tenant_id, 'external_mailbox', p_setup.public_address, NULL, NULL) AS p;
  IF v_proof.state = 'unavailable' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  ELSIF v_proof.state IS DISTINCT FROM 'proved' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'mailbox_unproved', 'state', COALESCE(v_proof.state, 'missing'), 'reason', v_proof.reason);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'connection', v_connection.connection_id, 'domain', v_route.domain, 'forwarding', v_route.address,
    'proof', v_proof.proof_id);
END;
$$;
COMMENT ON FUNCTION private.support_address_plan(private.support_address_setups, text) IS
  'AL-1806: why this setup cannot be registered now, or the connection and, when its mail has to be forwarded, the proof of the mailbox, the domain and the forwarding address this public address already has there.';
REVOKE ALL ON FUNCTION private.support_address_plan(private.support_address_setups, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_plan(private.support_address_setups, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_support_address_setup(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now private.support_address_setups;
  v_forwards boolean;
  v_connection uuid;
  v_goes_to record;
  v_plan jsonb;
  v_records jsonb;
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
  v_forwards := private.support_address_forwards(v_ctx.tenant_id, v_now.path, v_now.public_address);
  SELECT g.inbox_id, g.by_domain_rule INTO v_goes_to
    FROM private.support_address_goes_to(v_ctx.tenant_id, v_now.public_address) AS g
   ORDER BY g.inbox_id = v_now.inbox_id, g.inbox_id LIMIT 1;
  IF v_now.state = 'open' AND v_now.receiving_address IS NULL THEN
    v_plan := private.support_address_plan(v_now, v_goes_to.inbox_id);
  END IF;
  v_connection := v_now.connection_id;
  IF v_now.path = 'new' AND v_connection IS NOT NULL
     AND pg_catalog.to_regprocedure('private.mail_receiving_domain_records(uuid, uuid, text)') IS NOT NULL THEN
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'type', r.record_type, 'name', r.name, 'value', r.value, 'priority', r.priority,
             'status', r.status, 'checkedAt', r.checked_at)
             ORDER BY r.record_type, r.name, r.priority, r.value) INTO v_records
      FROM private.mail_receiving_domain_records(
        v_ctx.tenant_id, v_connection, pg_catalog.split_part(v_now.public_address, '@', 2)) AS r;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'allowed', true,
    'setup', private.support_address_setup_list(v_ctx.tenant_id, v_now.id) -> 0,
    'forwards', v_forwards,
    'goesTo', CASE WHEN v_goes_to.inbox_id IS NOT NULL THEN
      pg_catalog.jsonb_build_object('inboxId', v_goes_to.inbox_id, 'byDomainRule', v_goes_to.by_domain_rule) END,
    'obstacle', CASE WHEN v_plan ? 'outcome' THEN v_plan END,
    'connection', (
      SELECT pg_catalog.jsonb_build_object(
               'state', (pg_catalog.array_agg(d.state))[1], 'reason', (pg_catalog.array_agg(d.reason))[1],
               'domains', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'name', d.name, 'state', d.domain_state, 'checkedAt', d.checked_at) ORDER BY d.name)
                 FILTER (WHERE d.name IS NOT NULL), '[]'::jsonb))
        FROM private.support_receiving_domains(v_ctx.tenant_id) AS d),
    'mailbox', CASE WHEN v_forwards THEN (
      SELECT pg_catalog.jsonb_build_object(
               'state', p.state, 'reason', p.reason, 'newMessageAt', p.new_message_at, 'replyAt', p.reply_at,
               'provedAt', p.proved_at, 'expiresAt', p.expires_at)
        FROM private.support_address_proof(
          v_ctx.tenant_id, 'external_mailbox', v_now.public_address, NULL, NULL) AS p) END,
    'route', CASE WHEN v_now.receiving_address IS NOT NULL THEN (
      SELECT pg_catalog.jsonb_build_object(
               'state', p.state, 'reason', p.reason, 'newMessageAt', p.new_message_at, 'replyAt', p.reply_at,
               'provedAt', p.proved_at, 'expiresAt', p.expires_at)
        FROM private.support_address_proof(
          v_ctx.tenant_id, 'managed_route', v_now.public_address, v_now.id, v_now.generation) AS p) END,
    'records', COALESCE(v_records, '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_address_setup(uuid, uuid) IS
  'Human command (AL-1806): one email setup for a tenant administrator, with the email connection, the next thing that stands in the way of registering it, the proofs and, once registered, the domain records.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_address_setup(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_address_setup(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.register_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_takes_from_inbox_id text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_input jsonb;
  v_now private.support_address_setups;
  v_plan jsonb;
  v_connection uuid;
  v_receiving text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF pg_catalog.num_nulls(p_request_id, p_setup_id, p_expected_revision) > 0 THEN
    RAISE EXCEPTION 'support_address_setup_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_settings(v_ctx);

  v_input := pg_catalog.jsonb_build_object(
    'command', 'register', 'setup', p_setup_id, 'revision', p_expected_revision, 'takesFrom', p_takes_from_inbox_id);
  IF private.support_address_asked(v_ctx.tenant_id, p_request_id, v_input) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  ELSIF p_takes_from_inbox_id IS NOT NULL AND NOT EXISTS (
          SELECT FROM public.support_inboxes AS i
           WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_takes_from_inbox_id) THEN
    RAISE EXCEPTION 'support_inbox_not_found' USING ERRCODE = 'P0002';
  ELSIF v_now.state <> 'open' OR v_now.revision <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_now.state WHEN 'open' THEN 'changed' ELSE 'ended' END,
      'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;

  IF pg_catalog.to_regprocedure('private.lock_mail_receiving(uuid)') IS NOT NULL THEN
    PERFORM private.lock_mail_receiving(v_ctx.tenant_id);
  END IF;
  v_plan := private.support_address_plan(v_now, p_takes_from_inbox_id);
  IF v_plan ? 'outcome' THEN
    RETURN v_plan;
  END IF;
  v_connection := (v_plan ->> 'connection')::uuid;
  v_receiving := v_now.public_address;
  IF v_plan ? 'domain' THEN
    v_receiving := COALESCE(
      v_plan ->> 'forwarding',
      'support-' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') || '@' || (v_plan ->> 'domain'));
  END IF;

  UPDATE private.support_address_targets AS t
     SET address = v_receiving, setup_id = v_now.id, connection_id = v_connection,
         public_address = v_now.public_address, address_policy = v_now.address_policy,
         mailbox_proof_id = (v_plan ->> 'proof')::uuid,
         registered_by = v_ctx.actor_id, registered_at = pg_catalog.clock_timestamp()
   WHERE t.tenant_id = v_ctx.tenant_id AND pg_catalog.lower(t.address) = pg_catalog.lower(v_receiving);
  IF NOT FOUND THEN
    INSERT INTO private.support_address_targets (
      tenant_id, address, setup_id, connection_id, public_address, address_policy, mailbox_proof_id, registered_by)
    VALUES (v_ctx.tenant_id, v_receiving, v_now.id, v_connection, v_now.public_address, v_now.address_policy,
            (v_plan ->> 'proof')::uuid, v_ctx.actor_id)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'address_unavailable');
    END IF;
  END IF;

  INSERT INTO private.support_address_requests (tenant_id, id, setup_id, input_digest, actor_id)
  VALUES (v_ctx.tenant_id, p_request_id, v_now.id,
          pg_catalog.sha256(pg_catalog.convert_to(v_input::text, 'UTF8')), v_ctx.actor_id);
  IF (v_now.receiving_address, v_now.connection_id) IS DISTINCT FROM (v_receiving, v_connection) THEN
    UPDATE private.support_address_setups AS u
       SET receiving_address = v_receiving, connection_id = v_connection,
           revision = u.revision + 1, generation = u.generation + 1,
           changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = v_now.id;
    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
    VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'address_setup_registered',
            'Mail to an email address that is being set up is kept from now on.',
            pg_catalog.jsonb_build_object('setupId', v_now.id, 'revision', v_now.revision + 1));
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, v_now.id) -> 0);
END;
$$;
COMMENT ON FUNCTION tenant_guard.register_support_address_setup(uuid, uuid, uuid, integer, text) IS
  'Human command (AL-1806): a tenant administrator lets Asym keep the mail of the address that is being set up. It activates nothing.';
REVOKE ALL ON FUNCTION tenant_guard.register_support_address_setup(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.register_support_address_setup(uuid, uuid, uuid, integer, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_support_address_setup(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_address_setup(p_tenant_id, p_setup_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_address_setup(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_address_setup(uuid, uuid) TO authenticated;

CREATE FUNCTION public.register_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_takes_from_inbox_id text
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.register_support_address_setup(
    p_tenant_id, p_request_id, p_setup_id, p_expected_revision, p_takes_from_inbox_id);
$$;
REVOKE ALL ON FUNCTION public.register_support_address_setup(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_support_address_setup(uuid, uuid, uuid, integer, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
