-- AL-2898 (an agent's request, step 5, part 2): how the database proves who is asking when an
-- agent outside the app presents its access token (ADR-0224, amendment of 25 December 2026;
-- ADR-0240, section 5). No agent can connect yet: nothing writes the two tables, and no entry
-- calls the proof. The entries of a later part will.
--
-- 1. authz.agent_connections: what one administrator allowed one program to do as one agent:
--    Legal Entity, rights, web address, epoch, since, until, ended, cause. One change of this
--    row ends every token of it.
-- 2. authz.agent_tokens: one row per access token. Only its SHA-256 digest is stored. The row's
--    id is audit_logs.token_id.
--    Both force row security and let tenant_guard read its own organization. It may also lock a
--    connection (UPDATE of ended_at, which FOR SHARE needs). service_role reads id, digest and
--    organization of a token and nothing else: a wrapper finds the organization by them. Nobody
--    may insert. The keys carry the organization and are RESTRICT: agents are never deleted, and
--    the rows are evidence.
-- 3. private.agent_connection_state says whether a connection has ended, private.agent_home_address
--    which web address agents use, private.agent_request_host how a request's address is read.
-- 4. tenant_guard.begin_agent_command proves, in the transaction that does the work: the digest,
--    the agent, its owner, the organization and the right (tenant_guard.lock_live_agent), the
--    connection, its scope, that the owner may still act in its Legal Entity, and its address. It
--    then takes one of the places for requests at the same moment (private.take_agent_slot): 2 for
--    each agent, 5 for each organization. A token that is over is refused before any lock.
-- 5. A refusal is an answer, not an error: an error would roll back its audit row. The answer has
--    one of three words: credential, right or busy. private.agent_refusal finds the exact cause,
--    which only the audit row gets. An error that is not lock_live_agent's own refusal, such as a
--    missing grant, stays an error.
--
-- Lock order: the three queues for agents' work, tenant_status, the organization, the owner's
-- membership, the agent, the connection. The address is compared and not locked: a shared lock on
-- public.sites or public.site_domains would let overlapping requests hold off people's commands.
--
-- Locks of this file: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants,
-- public.legal_entities, authz.memberships and authz.service_accounts until it commits: reads go
-- on, writes to them wait. The comments take SHARE UPDATE EXCLUSIVE on public.audit_logs, beside
-- which reads and writes go on. No row is read or written. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind. After one
-- that committed, a second run stops at CREATE FUNCTION private.agent_scope_ok (42723) and
-- changes nothing. This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.begin_agent_command(uuid,bytea,text,text)') IS NOT NULL;
-- Down: rollback_20270357366430_al2898_begin_agent_command.sql, which refuses while a
-- connection exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.agent_scope_ok(p_capabilities TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.cardinality(p_capabilities), 0) > 0
     AND NOT EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(p_capabilities) AS named(capability)
        WHERE (named.capability ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$') IS NOT TRUE
     );
$$;

COMMENT ON FUNCTION private.agent_scope_ok(TEXT[]) IS
  'True for a list of at least one right in which every name has the form that sa_grants_capability_check asks for, and none is NULL (AL-2898). For the check of authz.agent_connections. EXECUTE for tenant_guard only.';

ALTER FUNCTION private.agent_scope_ok(TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.agent_scope_ok(TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.agent_scope_ok(TEXT[]) TO tenant_guard;

CREATE TABLE authz.agent_connections (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL,
  service_account_id UUID NOT NULL,
  credential_epoch BIGINT NOT NULL
    CONSTRAINT agent_connections_credential_epoch_check
    CHECK (credential_epoch >= 0),
  legal_entity_id UUID NOT NULL,
  capabilities TEXT[] NOT NULL
    CONSTRAINT agent_connections_capabilities_check
    CHECK (private.agent_scope_ok(capabilities)),
  issued_for_host TEXT COLLATE "C" NOT NULL
    CONSTRAINT agent_connections_issued_for_host_check
    CHECK (
      pg_catalog.octet_length(issued_for_host) <= 253
      AND issued_for_host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
    ),
  host_generation BIGINT NOT NULL,
  client_id TEXT NOT NULL
    CONSTRAINT agent_connections_client_id_check
    CHECK (pg_catalog.char_length(client_id) BETWEEN 1 AND 2048),
  client_name TEXT NOT NULL
    CONSTRAINT agent_connections_client_name_check
    CHECK (pg_catalog.char_length(client_name) BETWEEN 1 AND 120),
  allowed_by_assignment_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  expires_at TIMESTAMPTZ NOT NULL
    CONSTRAINT agent_connections_expires_at_check
    CHECK (pg_catalog.isfinite(expires_at)),
  ended_at TIMESTAMPTZ
    CONSTRAINT agent_connections_ended_at_check
    CHECK (pg_catalog.isfinite(ended_at)),
  end_cause TEXT
    CONSTRAINT agent_connections_end_cause_check
    CHECK (end_cause IN ('person', 'client', 'reuse', 'address_lost')),
  CONSTRAINT agent_connections_ended_check
    CHECK ((ended_at IS NULL) = (end_cause IS NULL)),
  CONSTRAINT agent_connections_id_tenant_uq UNIQUE (id, tenant_id),
  CONSTRAINT agent_connections_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT agent_connections_service_account_fk
    FOREIGN KEY (service_account_id, tenant_id)
    REFERENCES authz.service_accounts (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT agent_connections_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT agent_connections_allowed_by_fk
    FOREIGN KEY (allowed_by_assignment_id, tenant_id)
    REFERENCES authz.memberships (id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE authz.agent_tokens (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL,
  connection_id UUID NOT NULL,
  access_digest BYTEA NOT NULL
    CONSTRAINT agent_tokens_access_digest_check
    CHECK (pg_catalog.octet_length(access_digest) = 32),
  access_expires_at TIMESTAMPTZ NOT NULL
    CONSTRAINT agent_tokens_access_expires_at_check
    CHECK (pg_catalog.isfinite(access_expires_at)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT agent_tokens_access_digest_uq UNIQUE (access_digest),
  CONSTRAINT agent_tokens_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT agent_tokens_connection_fk
    FOREIGN KEY (connection_id, tenant_id)
    REFERENCES authz.agent_connections (id, tenant_id) ON DELETE RESTRICT
);

ALTER TABLE authz.agent_connections OWNER TO postgres;
ALTER TABLE authz.agent_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.agent_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE authz.agent_tokens OWNER TO postgres;
ALTER TABLE authz.agent_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.agent_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_guard_isolation
  ON authz.agent_connections
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON authz.agent_tokens
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

REVOKE ALL ON TABLE authz.agent_connections, authz.agent_tokens
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE authz.agent_connections, authz.agent_tokens TO tenant_guard;
GRANT UPDATE (ended_at) ON TABLE authz.agent_connections TO tenant_guard;
GRANT SELECT (id, access_digest, tenant_id) ON TABLE authz.agent_tokens TO service_role;

COMMENT ON TABLE authz.agent_connections IS
  'What a person allowed one program to do as one agent (ADR-0240, AL-2898): one Legal Entity, a set of rights, one web address, until one end. Every token of it ends with it. Kept as evidence. Ask private.agent_connection_state whether it has ended: ended_at is only one of its ends. tenant_guard reads and locks a row; no writer yet.';
COMMENT ON COLUMN authz.agent_connections.credential_epoch IS
  'The agent''s epoch when the person allowed this. Stopping the agent raises the agent''s, which ends the connection.';
COMMENT ON COLUMN authz.agent_connections.capabilities IS
  'The scope: at most these rights, and each only while the agent was given it and its owner holds it.';
COMMENT ON COLUMN authz.agent_connections.host_generation IS
  'The generation of issued_for_host in public.site_domains, so a name that was released and claimed again is another address.';
COMMENT ON COLUMN authz.agent_connections.client_name IS
  'What the program calls itself. A claim, not a proven fact.';
COMMENT ON COLUMN authz.agent_connections.end_cause IS
  'person: somebody ended it. client: the program did. reuse: a code or a refresh token was used twice. address_lost: the organization''s address changed.';
COMMENT ON TABLE authz.agent_tokens IS
  'Access tokens of agents, one row for each, as SHA-256 digests (ADR-0240, AL-2898). The id is audit_logs.token_id. service_role reads the id, the digest and the organization, to find the organization of a request; tenant_guard reads the rest. No writer yet.';

COMMENT ON COLUMN public.audit_logs.acted_by_agent IS
  'The service account that acted (ADR-0240). NULL when a person or Core itself acted. Written by the trigger audit_logs_fill_agent alone.';
COMMENT ON COLUMN public.audit_logs.token_id IS
  'The id of the credential the agent used (authz.agent_tokens), never the credential. Written by the trigger audit_logs_fill_agent alone.';
COMMENT ON COLUMN public.audit_logs.human_owner_id IS
  'The login of the person the agent acted for, as user_id names a login. Written by the trigger audit_logs_fill_agent alone.';
COMMENT ON FUNCTION private.name_agent_for_audit(UUID, UUID, UUID) IS
  'Names the agent, its token and its owner''s login for the audit log until the transaction ends (ADR-0240, section 5, AL-2898): the trigger audit_logs_fill_agent writes them into every audit row. It proves nothing. Call it outside a nested block, because one that is rolled back takes the names with it. Called by tenant_guard.begin_agent_command. EXECUTE for tenant_guard only.';

CREATE TYPE tenant_guard.agent_command AS (
  person tenant_guard.command_context,
  agent_id UUID,
  connection_id UUID,
  token_id UUID,
  legal_entity_id UUID,
  refusal TEXT
);

COMMENT ON TYPE tenant_guard.agent_command IS
  'The answer of tenant_guard.begin_agent_command (AL-2898). Either refusal is credential, right or busy and every other field is NULL, or refusal is NULL. person is the owner''s command context: only the right that was asked for is proved for the agent. legal_entity_id is the connection''s, and the owner may still act in it.';

CREATE FUNCTION private.agent_connection_state(
  p_connection authz.agent_connections,
  OUT ended_at TIMESTAMPTZ,
  OUT cause TEXT
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_agent RECORD;
BEGIN
  IF p_connection.end_cause IS NOT NULL THEN
    ended_at := p_connection.ended_at;
    cause := p_connection.end_cause;
    RETURN;
  END IF;

  IF (p_connection.expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    ended_at := p_connection.expires_at;
    cause := 'expired';
    RETURN;
  END IF;

  SELECT agent.credential_epoch, agent.stopped_at, agent.stop_cause
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = p_connection.tenant_id
     AND agent.id = p_connection.service_account_id;

  IF (v_agent.credential_epoch = p_connection.credential_epoch) IS NOT TRUE THEN
    ended_at := v_agent.stopped_at;
    cause := 'agent_' || COALESCE(v_agent.stop_cause, 'epoch');
  END IF;
END;
$$;

COMMENT ON FUNCTION private.agent_connection_state(authz.agent_connections) IS
  'The one meaning of an ended connection (AL-2898): it has ended when cause is not NULL. cause is its own end_cause, expired when its end has passed, or agent_ and the agent''s stop_cause when the agent''s epoch is another one. An epoch that was raised without a stop gives agent_epoch and no time. EXECUTE for tenant_guard only.';

CREATE FUNCTION private.agent_request_host(p_address TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN pg_catalog.octet_length(p_address) <= 300
           THEN pg_catalog.lower(
                  pg_catalog.regexp_replace(p_address COLLATE "C", '\.?(:[0-9]+)?$', '')
                )
         END;
$$;

COMMENT ON FUNCTION private.agent_request_host(TEXT) IS
  'The host an agent''s request came to, written as public.site_domains stores it, by the rule of public.resolve_verified_host: lower case, without one trailing dot and a port (AL-2898). EXECUTE for tenant_guard only.';

CREATE FUNCTION private.agent_home_address(
  p_tenant_id UUID,
  OUT host TEXT,
  OUT generation BIGINT
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT name.host, name.generation
    FROM public.sites AS site
    JOIN public.site_domains AS name
      ON name.tenant_id = site.tenant_id
     AND name.site_id = site.id
     AND name.host = site.primary_domain
   WHERE site.tenant_id = p_tenant_id
     AND site.is_default
     AND site.status = 'active'
     AND name.state = 'active'
     AND 'website' = ANY (name.surfaces);
$$;

COMMENT ON FUNCTION private.agent_home_address(UUID) IS
  'The one web address that agents of an organization use (AL-2898): the main address of its default Site while that name is active, the fact public.organization_website_host() reads. NULL when there is none. It does not ask website_recheck: a short DNS fault gives the same control: false there as a lost name. EXECUTE for tenant_guard only.';

CREATE FUNCTION private.agent_refusal(
  p_tenant_id UUID,
  p_token_id UUID,
  p_address TEXT,
  p_capability TEXT,
  OUT reason TEXT,
  OUT cause TEXT
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_access_expires_at TIMESTAMPTZ;
  v_connection authz.agent_connections;
  v_ended TEXT;
  v_agent RECORD;
  v_owner RECORD;
  v_home RECORD;
BEGIN
  reason := 'credential';

  SELECT token.access_expires_at
    INTO v_access_expires_at
    FROM authz.agent_tokens AS token
   WHERE token.tenant_id = p_tenant_id
     AND token.id = p_token_id;

  SELECT connection.*
    INTO v_connection
    FROM authz.agent_tokens AS token
    JOIN authz.agent_connections AS connection
      ON connection.tenant_id = token.tenant_id
     AND connection.id = token.connection_id
   WHERE token.tenant_id = p_tenant_id
     AND token.id = p_token_id;

  SELECT state.cause
    INTO v_ended
    FROM private.agent_connection_state(v_connection) AS state;

  IF v_connection.end_cause IS NOT NULL THEN
    cause := 'credential_ended';
    RETURN;
  END IF;

  IF v_ended NOT LIKE 'agent\_%'
     OR (v_access_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    cause := 'credential_expired';
    RETURN;
  END IF;

  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    cause := 'tenant_inactive';
    RETURN;
  END IF;

  SELECT agent.owner_membership_id, agent.is_active, agent.credential_epoch
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = p_tenant_id
     AND agent.id = v_connection.service_account_id;

  SELECT owner.is_active, owner.revoked_at
    INTO v_owner
    FROM authz.memberships AS owner
   WHERE owner.tenant_id = p_tenant_id
     AND owner.id = v_agent.owner_membership_id;

  IF v_owner.revoked_at IS NOT NULL THEN
    cause := 'owner_revoked';
    RETURN;
  END IF;

  IF v_owner.is_active IS NOT TRUE THEN
    cause := 'owner_inactive';
    RETURN;
  END IF;

  IF v_agent.is_active IS NOT TRUE THEN
    cause := 'inactive';
    RETURN;
  END IF;

  IF v_agent.credential_epoch IS DISTINCT FROM v_connection.credential_epoch THEN
    cause := 'epoch_mismatch';
    RETURN;
  END IF;

  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(p_tenant_id) AS home;

  IF (
    private.agent_request_host(p_address) = v_connection.issued_for_host
    AND v_home.host = v_connection.issued_for_host
    AND v_home.generation = v_connection.host_generation
  ) IS NOT TRUE THEN
    cause := 'address';
    RETURN;
  END IF;

  reason := 'right';

  IF (p_capability = ANY (v_connection.capabilities)) IS NOT TRUE THEN
    cause := 'scope';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM authz.service_account_capability_grants AS given
     WHERE given.tenant_id = p_tenant_id
       AND given.service_account_id = v_connection.service_account_id
       AND given.capability = p_capability
       AND given.capability = ANY (authz.agent_capabilities())
       AND (given.expires_at IS NULL OR given.expires_at > pg_catalog.clock_timestamp())
  ) THEN
    cause := 'grant';
    RETURN;
  END IF;

  IF (p_capability = ANY (authz.assignment_capabilities(v_agent.owner_membership_id))) IS NOT TRUE THEN
    cause := 'right';
    RETURN;
  END IF;

  IF (
    v_connection.legal_entity_id = ANY (authz.assignment_legal_entities(v_agent.owner_membership_id))
  ) IS NOT TRUE THEN
    cause := 'entity';
    RETURN;
  END IF;

  reason := 'credential';
  cause := 'changed_meanwhile';
END;
$$;

COMMENT ON FUNCTION private.agent_refusal(UUID, UUID, TEXT, TEXT) IS
  'Why tenant_guard.begin_agent_command refused, asked after it did (AL-2898). reason is what the caller learns: credential, or right when everything but a right was seen live. cause is for the audit log alone: credential_ended, credential_expired, tenant_inactive, owner_revoked, owner_inactive, inactive, epoch_mismatch, address, scope, grant, right, entity, or changed_meanwhile when nothing is wrong any more. The first in that order wins. It decides nothing: the proof has refused already. EXECUTE for tenant_guard only.';

CREATE FUNCTION private.take_agent_slot(p_tenant_id UUID, p_agent_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  FOR v_place IN 1..2 LOOP
    IF pg_catalog.pg_try_advisory_xact_lock(
         pg_catalog.hashtextextended(
           'agent_slot:' || p_agent_id::TEXT || ':' || v_place::TEXT, 0)
       ) THEN
      FOR v_shared_place IN 1..5 LOOP
        IF pg_catalog.pg_try_advisory_xact_lock(
             pg_catalog.hashtextextended(
               'agent_slots:' || p_tenant_id::TEXT || ':' || v_shared_place::TEXT, 0)
           ) THEN
          RETURN true;
        END IF;
      END LOOP;

      RETURN false;
    END IF;
  END LOOP;

  RETURN false;
END;
$$;

COMMENT ON FUNCTION private.take_agent_slot(UUID, UUID) IS
  'Takes one of an agent''s 2 places and one of its organization''s 5 for requests at the same moment, until the transaction ends (AL-2898). False when none is free. It never waits. The places count requests that have passed the proof. A request that still waits for a person''s command holds none and is not counted. A transaction that asks twice gets the places it has. The two numbers have no source but this file. EXECUTE for tenant_guard only.';

CREATE FUNCTION tenant_guard.begin_agent_command(
  p_tenant_id UUID,
  p_access_digest BYTEA,
  p_address TEXT,
  p_capability TEXT
)
RETURNS tenant_guard.agent_command
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_refusal CONSTANT TEXT := 'tenant_guard: the caller does not hold the authority this command requires';
  v_shown RECORD;
  v_person tenant_guard.command_context;
  v_connection authz.agent_connections;
  v_home RECORD;
  v_message TEXT;
  v_proved BOOLEAN := false;
  v_why RECORD;
  v_answer tenant_guard.agent_command;
BEGIN
  IF tenant_guard.caller_id() IS NOT NULL OR tenant_guard.request_assignment_id() IS NOT NULL THEN
    RAISE EXCEPTION 'tenant_guard: an agent''s command does not run in a person''s request'
      USING ERRCODE = '42501';
  END IF;

  SELECT token.id AS token_id,
         token.access_expires_at,
         connection.id AS connection_id,
         connection.credential_epoch,
         connection.end_cause,
         connection.expires_at AS connection_expires_at,
         agent.id AS agent_id,
         agent.owner_membership_id,
         owner.user_id AS owner_id
    INTO v_shown
    FROM authz.agent_tokens AS token
    JOIN authz.agent_connections AS connection
      ON connection.tenant_id = token.tenant_id
     AND connection.id = token.connection_id
    JOIN authz.service_accounts AS agent
      ON agent.tenant_id = connection.tenant_id
     AND agent.id = connection.service_account_id
    JOIN authz.memberships AS owner
      ON owner.tenant_id = agent.tenant_id
     AND owner.id = agent.owner_membership_id
   WHERE token.tenant_id = p_tenant_id
     AND token.access_digest = p_access_digest;

  IF NOT FOUND THEN
    v_answer.refusal := 'credential';
    RETURN v_answer;
  END IF;

  -- Outside the nested block below: a refusal rolls that one back, and the names with it.
  PERFORM private.name_agent_for_audit(v_shown.agent_id, v_shown.token_id, v_shown.owner_id);

  -- A token that is over stays over, so it waits for nobody and locks no row. A stopped agent is
  -- not asked for here: its cause has a later place in the order of private.agent_refusal.
  IF v_shown.end_cause IS NULL
     AND v_shown.connection_expires_at > pg_catalog.clock_timestamp()
     AND v_shown.access_expires_at > pg_catalog.clock_timestamp() THEN
    BEGIN
      v_person := tenant_guard.lock_live_agent(
        p_tenant_id, v_shown.agent_id, v_shown.owner_membership_id,
        v_shown.credential_epoch, p_capability
      );
      v_proved := true;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
      IF v_message IS DISTINCT FROM v_refusal THEN
        RAISE;
      END IF;
    END;
  END IF;

  IF v_proved THEN
    SELECT connection.*
      INTO v_connection
      FROM authz.agent_connections AS connection
     WHERE connection.tenant_id = p_tenant_id
       AND connection.id = v_shown.connection_id
       FOR SHARE;

    SELECT home.host, home.generation
      INTO v_home
      FROM private.agent_home_address(p_tenant_id) AS home;

    v_proved := (
      v_connection.id IS NOT NULL
      AND (SELECT state.cause IS NULL FROM private.agent_connection_state(v_connection) AS state)
      AND v_shown.access_expires_at > pg_catalog.clock_timestamp()
      AND v_connection.legal_entity_id = ANY (authz.assignment_legal_entities(v_person.assignment_id))
      AND p_capability = ANY (v_connection.capabilities)
      AND private.agent_request_host(p_address) = v_connection.issued_for_host
      AND v_home.host = v_connection.issued_for_host
      AND v_home.generation = v_connection.host_generation
    ) IS TRUE;
  END IF;

  IF NOT v_proved THEN
    SELECT refused.reason, refused.cause
      INTO v_why
      FROM private.agent_refusal(p_tenant_id, v_shown.token_id, p_address, p_capability) AS refused;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id,
      v_shown.owner_id,
      'agent_request_refused',
      'service_account',
      v_shown.agent_id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_why.reason,
        'cause', v_why.cause,
        'right', p_capability,
        'connection_id', v_shown.connection_id
      )
    );

    v_answer.refusal := v_why.reason;
    RETURN v_answer;
  END IF;

  IF NOT private.take_agent_slot(p_tenant_id, v_shown.agent_id) THEN
    v_answer.refusal := 'busy';
    RETURN v_answer;
  END IF;

  v_answer.person := v_person;
  v_answer.agent_id := v_shown.agent_id;
  v_answer.connection_id := v_shown.connection_id;
  v_answer.token_id := v_shown.token_id;
  v_answer.legal_entity_id := v_connection.legal_entity_id;
  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION tenant_guard.begin_agent_command(UUID, BYTEA, TEXT, TEXT) IS
  'The opening of every agent''s entry (ADR-0224, amendment of 25 December 2026, AL-2898). The entry calls it once in a transaction, right after tenant_guard.enter, with one literal right, and returns when refusal is not NULL. It proves the credential, the organization, the agent, its owner, the right, the scope, the owner''s place in the connection''s Legal Entity and the address, and holds the queues, the organization, the owner''s membership, the agent and the connection until the transaction ends. The server passes what it received: the SHA-256 digest of the access token and the address the request came to. It refuses with an answer: credential, right or busy. A refused attempt with a known token leaves one audit row with the cause; busy leaves none. A token that has ended or expired is refused before any of those locks. It raises 42501 in a request that carries a signed-in person or an assignment and, for a token that is not over, 25001 outside READ COMMITTED and 22023 for a blank right. EXECUTE for tenant_guard only.';

ALTER FUNCTION private.agent_connection_state(authz.agent_connections) OWNER TO postgres;
ALTER FUNCTION private.agent_request_host(TEXT) OWNER TO postgres;
ALTER FUNCTION private.agent_home_address(UUID) OWNER TO postgres;
ALTER FUNCTION private.agent_refusal(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION private.take_agent_slot(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION tenant_guard.begin_agent_command(UUID, BYTEA, TEXT, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION private.agent_connection_state(authz.agent_connections)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_request_host(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_home_address(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_refusal(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.take_agent_slot(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.begin_agent_command(UUID, BYTEA, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.agent_connection_state(authz.agent_connections) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_request_host(TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_home_address(UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_refusal(UUID, UUID, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.take_agent_slot(UUID, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_agent_command(UUID, BYTEA, TEXT, TEXT) TO tenant_guard;

COMMIT;
