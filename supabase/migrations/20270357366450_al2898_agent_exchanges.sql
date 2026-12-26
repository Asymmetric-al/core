-- LOCK-REVIEWED: issue=AL-2898 No writer existed for agent_tokens. Lock and prove it empty before adding required columns and building the indexes.
-- AL-2898, step 6 C1 (ADR-0224, ADR-0240). The server shows digests only.
-- Lock the presented credential before joining any queue. Nobody holding the
-- queue may wait for that credential. The duplicate takes agent_work alone
-- before the organization and the connection, never upgrading a shared lock.
-- The request keys briefly block writes to tenants, memberships, agents and
-- legal entities. On a lock timeout retry the whole file in a quieter period.
--
-- Recovery. One transaction. After commit a second run stops with 42P07
-- at CREATE TABLE. This read-only check is true only after commit:
--   SELECT to_regclass('authz.agent_authorization_requests') IS NOT NULL;
-- Down: rollback_20270357366450_al2898_agent_exchanges.sql (empty tables only).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE authz.agent_authorization_requests (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  assignment_id UUID NOT NULL,
  session_id UUID NOT NULL,
  client_id TEXT NOT NULL CHECK (pg_catalog.char_length(client_id) BETWEEN 1 AND 2048),
  redirect_uri TEXT NOT NULL CHECK (pg_catalog.char_length(redirect_uri) BETWEEN 1 AND 2048),
  client_name TEXT CHECK (
    pg_catalog.char_length(client_name) BETWEEN 1 AND 120
    AND client_name COLLATE "C" !~ U&'[\0001-\001f\007f-\009f\061c\200e\200f\2028-\202e\2066-\2069]'
  ),
  client_read_at TIMESTAMPTZ,
  client_state TEXT CHECK (client_state COLLATE "C" ~ '^[ -~]+$' AND pg_catalog.char_length(client_state) <= 1024),
  code_challenge TEXT NOT NULL CHECK (code_challenge COLLATE "C" ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
  capabilities_asked TEXT[] CHECK (capabilities_asked IS NULL OR private.agent_scope_ok(capabilities_asked)),
  issued_for_host TEXT COLLATE "C" NOT NULL CHECK (
    pg_catalog.octet_length(issued_for_host) <= 253 AND
    issued_for_host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
  ),
  host_generation BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  expires_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(expires_at)),
  decision TEXT CHECK (decision IN ('allowed', 'refused')),
  decided_at TIMESTAMPTZ,
  service_account_id UUID,
  credential_epoch BIGINT CHECK (credential_epoch >= 0),
  legal_entity_id UUID,
  capabilities TEXT[] CHECK (capabilities IS NULL OR private.agent_scope_ok(capabilities)),
  code_digest BYTEA UNIQUE CHECK (pg_catalog.octet_length(code_digest) = 32),
  code_expires_at TIMESTAMPTZ CHECK (pg_catalog.isfinite(code_expires_at)),
  tries INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  FOREIGN KEY (assignment_id, tenant_id) REFERENCES authz.memberships(id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (service_account_id, tenant_id) REFERENCES authz.service_accounts(id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((client_name IS NULL) = (client_read_at IS NULL)),
  CHECK ((decision IS NULL) = (decided_at IS NULL)),
  CHECK (CASE WHEN decision = 'allowed' THEN
    client_read_at IS NOT NULL AND pg_catalog.num_nulls(service_account_id, credential_epoch,
      legal_entity_id, capabilities, code_digest, code_expires_at) = 0
    ELSE pg_catalog.num_nonnulls(service_account_id, credential_epoch,
      legal_entity_id, capabilities, code_digest, code_expires_at) = 0 END)
);

CREATE INDEX agent_requests_per_person ON authz.agent_authorization_requests (tenant_id, assignment_id, created_at);
CREATE INDEX agent_requests_allowed ON authz.agent_authorization_requests (tenant_id, service_account_id)
  WHERE decision = 'allowed';
CREATE INDEX agent_requests_expiry ON authz.agent_authorization_requests (expires_at);

ALTER TABLE authz.agent_authorization_requests OWNER TO postgres;
ALTER TABLE authz.agent_authorization_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.agent_authorization_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON authz.agent_authorization_requests FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON TABLE authz.agent_authorization_requests FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE authz.agent_authorization_requests TO tenant_guard;
GRANT UPDATE (client_name, client_read_at, decision, decided_at, service_account_id, credential_epoch,
  legal_entity_id, capabilities, code_digest, code_expires_at, tries) ON authz.agent_authorization_requests TO tenant_guard;
GRANT SELECT (id, code_digest, tenant_id) ON authz.agent_authorization_requests TO service_role;

LOCK TABLE authz.agent_tokens IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.agent_tokens) THEN
    RAISE EXCEPTION 'Existing tokens need a separate migration' USING ERRCODE = '55000';
  END IF;
END;
$$;

ALTER TABLE authz.agent_tokens
  ADD COLUMN refresh_digest BYTEA NOT NULL UNIQUE CHECK (pg_catalog.octet_length(refresh_digest) = 32),
  ADD COLUMN refresh_expires_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(refresh_expires_at)),
  ADD COLUMN refresh_used_at TIMESTAMPTZ CHECK (pg_catalog.isfinite(refresh_used_at)),
  ADD COLUMN tries INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  ADD COLUMN tries_since TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now();
CREATE UNIQUE INDEX agent_tokens_one_unused ON authz.agent_tokens (connection_id) WHERE refresh_used_at IS NULL;
CREATE INDEX agent_tokens_by_connection ON authz.agent_tokens (connection_id, created_at);
CREATE INDEX agent_connections_by_agent ON authz.agent_connections (tenant_id, service_account_id, created_at);
CREATE INDEX agent_connections_expiry ON authz.agent_connections (expires_at);
GRANT SELECT (refresh_digest) ON authz.agent_tokens TO service_role;
GRANT INSERT, UPDATE (refresh_used_at, tries, tries_since) ON authz.agent_tokens TO tenant_guard;
GRANT INSERT, UPDATE (end_cause) ON authz.agent_connections TO tenant_guard;

COMMENT ON TABLE authz.agent_authorization_requests IS
  'Consent and the code digest. A connection with the same id records that the code was exchanged. The program name is its own claim.';
COMMENT ON TABLE authz.agent_tokens IS
  'One pair of SHA-256 digests per issue. Access lives until its own end or the connection ends. Only the newest refresh digest is unused.';
COMMENT ON TABLE authz.agent_connections IS
  'One program, agent, scope, address, entity and owner assignment per consent. An end here stops all the tokens. Retained as evidence.';
COMMENT ON COLUMN public.audit_logs.token_id IS
  'The credential id of an agent, or the authorization request id before issue. Never the credential or its digest.';

CREATE FUNCTION authz.refuse_agent_connection_reopening()
RETURNS TRIGGER LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'An ended connection cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION authz.refuse_agent_connection_reopening() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER agent_connections_stay_ended BEFORE UPDATE ON authz.agent_connections
  FOR EACH ROW EXECUTE FUNCTION authz.refuse_agent_connection_reopening();

CREATE FUNCTION private.agent_client_host(p_client_id TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN p_client_id = 'asym' THEN 'asym'
              ELSE pg_catalog.lower(pg_catalog.substring(p_client_id COLLATE "C", '^https://([^/:?#@]+)(?::443)?/')) END;
$$;

CREATE OR REPLACE FUNCTION private.agent_connection_state(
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
    RETURN;
  END IF;

  SELECT token.refresh_expires_at, 'idle'
    INTO ended_at, cause
    FROM authz.agent_tokens AS token
   WHERE token.tenant_id = p_connection.tenant_id
     AND token.connection_id = p_connection.id
     AND token.refresh_used_at IS NULL
     AND token.refresh_expires_at <= pg_catalog.clock_timestamp();
END;
$$;

COMMENT ON FUNCTION private.agent_connection_state(authz.agent_connections) IS
  'The connection is over at its explicit end, its expiry, a different agent epoch or the expiry of its one unused refresh token (idle). No token means no idle end.';

CREATE FUNCTION private.issue_agent_token(
  p_connection authz.agent_connections, p_access_digest BYTEA, p_refresh_digest BYTEA,
  p_tries INTEGER, p_tries_since TIMESTAMPTZ
)
RETURNS authz.agent_tokens LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_token authz.agent_tokens;
BEGIN
  IF pg_catalog.octet_length(p_access_digest) IS DISTINCT FROM 32
     OR pg_catalog.octet_length(p_refresh_digest) IS DISTINCT FROM 32
     OR p_access_digest = p_refresh_digest THEN
    RAISE EXCEPTION 'Two distinct token digests are required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO authz.agent_tokens (
    tenant_id, connection_id, created_at, access_digest, access_expires_at,
    refresh_digest, refresh_expires_at, tries, tries_since
  ) VALUES (
    p_connection.tenant_id, p_connection.id, v_now, p_access_digest,
    LEAST(v_now + INTERVAL '30 minutes', p_connection.expires_at),
    p_refresh_digest, LEAST(v_now + INTERVAL '35 days', p_connection.expires_at), p_tries, p_tries_since
  ) RETURNING * INTO v_token;
  RETURN v_token;
END;
$$;

-- The caller holds agent_work alone, then the organization's shared lock.
CREATE FUNCTION private.close_agent_connection(
  p_tenant_id UUID, p_connection_id UUID, p_cause TEXT, p_actor_id UUID
)
RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_connection authz.agent_connections;
BEGIN
  SELECT c.* INTO v_connection FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = p_connection_id FOR UPDATE;
  IF NOT FOUND OR (SELECT s.cause IS NOT NULL FROM private.agent_connection_state(v_connection) AS s) THEN
    RETURN false;
  END IF;

  UPDATE authz.agent_connections SET ended_at = pg_catalog.clock_timestamp(), end_cause = p_cause
   WHERE tenant_id = p_tenant_id AND id = p_connection_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, p_actor_id, 'agent_connection_ended', 'service_account', v_connection.service_account_id::TEXT,
          pg_catalog.jsonb_build_object('connection_id', p_connection_id, 'cause', p_cause,
                                        'client_host', private.agent_client_host(v_connection.client_id)));
  RETURN true;
END;
$$;

-- Only replay and the program's revoke come here. A dead credential costs
-- no queue place. Never call on the path that already shares agent_work.
CREATE FUNCTION private.end_live_agent_connection(p_connection authz.agent_connections, p_cause TEXT, p_owner_id UUID)
RETURNS VOID LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF (SELECT s.cause IS NULL FROM private.agent_connection_state(p_connection) AS s) THEN
    PERFORM private.hold_agent_work(p_connection.tenant_id);
    PERFORM private.share_lock_tenant(p_connection.tenant_id);
    PERFORM private.close_agent_connection(p_connection.tenant_id, p_connection.id, p_cause, p_owner_id);
  END IF;
END;
$$;

-- A code supplies the proposed connection. A refresh supplies a stored
-- connection, which we read again under lock after proving the owner.
CREATE FUNCTION private.agent_exchange_refusal(
  p_connection authz.agent_connections, p_owner_assignment_id UUID, p_address TEXT,
  OUT outcome TEXT, OUT cause TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_proved BOOLEAN := false;
  v_capability TEXT;
  v_status TEXT;
  v_current authz.agent_connections;
  v_ended TEXT;
  v_home RECORD;
BEGIN
  FOREACH v_capability IN ARRAY p_connection.capabilities LOOP
    BEGIN
      PERFORM tenant_guard.lock_live_agent(
        p_connection.tenant_id, p_connection.service_account_id, p_owner_assignment_id,
        p_connection.credential_epoch, v_capability
      );
      v_proved := true;
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'tenant_guard: the caller does not hold the authority this command requires' THEN
        RAISE;
      END IF;
    END;
    EXIT WHEN v_proved;
  END LOOP;

  -- A failed subtransaction released its locks, including the organization.
  IF NOT v_proved THEN
    v_status := private.share_lock_tenant(p_connection.tenant_id);
  ELSE
    v_status := 'active';
  END IF;
  SELECT c.* INTO v_current FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_connection.tenant_id AND c.id = p_connection.id FOR SHARE;
  IF NOT FOUND THEN
    v_current := p_connection;
  END IF;

  SELECT s.cause INTO v_ended FROM private.agent_connection_state(v_current) AS s;
  outcome := 'credential';
  IF v_ended IS NOT NULL THEN
    cause := CASE
      WHEN v_ended IN ('expired', 'idle') THEN 'credential_expired'
      WHEN v_ended = 'agent_epoch' THEN 'epoch_mismatch'
      WHEN v_ended IN ('agent_owner_left', 'agent_owner_changed') THEN 'owner_revoked'
      WHEN v_ended = 'agent_person' THEN 'inactive'
      ELSE 'credential_ended' END;
    RETURN;
  END IF;
  -- Before any answer that differs from the one an unknown credential gets.
  SELECT home.* INTO v_home FROM private.agent_home_address(v_current.tenant_id) AS home;
  IF (private.agent_request_host(p_address) = v_current.issued_for_host
      AND v_home.host = v_current.issued_for_host AND v_home.generation = v_current.host_generation) IS NOT TRUE THEN
    cause := 'address';
    RETURN;
  END IF;
  IF v_status IS DISTINCT FROM 'active' THEN
    IF v_status = 'suspended' THEN
      outcome := 'wait';
    END IF;
    cause := 'tenant_inactive';
    RETURN;
  END IF;
  IF (v_current.legal_entity_id = ANY (authz.assignment_legal_entities(p_owner_assignment_id))) IS NOT TRUE THEN
    outcome := 'right';
    cause := 'entity';
    RETURN;
  END IF;
  IF v_proved THEN
    outcome := NULL;
    RETURN;
  END IF;

  -- Diagnosis only. A right that came back after a failed proof cannot
  -- authorize issuance without locks, and a retry may still succeed.
  outcome := 'right';
  cause := 'grant';
  FOR v_capability IN
    SELECT g.capability FROM authz.service_account_capability_grants AS g
     WHERE g.tenant_id = v_current.tenant_id AND g.service_account_id = v_current.service_account_id
       AND g.capability = ANY (v_current.capabilities) AND g.capability = ANY (authz.agent_capabilities())
       AND (g.expires_at IS NULL OR g.expires_at > pg_catalog.clock_timestamp())
  LOOP
    cause := 'right';
    IF v_capability = ANY (authz.assignment_capabilities(p_owner_assignment_id)) THEN
      outcome := 'wait';
      cause := 'changed_meanwhile';
      RETURN;
    END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION private.refuse_agent_exchange(
  p_connection authz.agent_connections, p_owner_id UUID, p_step TEXT, p_outcome TEXT,
  p_cause TEXT, p_tries INTEGER, p_since TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_details JSONB;
  v_retry INTEGER;
BEGIN
  IF p_tries <= 21 THEN
    v_details := pg_catalog.jsonb_build_object('connection_id', p_connection.id,
      'client_host', private.agent_client_host(p_connection.client_id), 'step', p_step);
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (p_connection.tenant_id, p_owner_id,
      CASE WHEN p_tries = 21 THEN 'agent_refresh_limit_reached' ELSE 'agent_request_refused' END,
      'service_account', p_connection.service_account_id::TEXT,
      v_details || CASE WHEN p_tries = 21 THEN pg_catalog.jsonb_build_object('since', p_since)
        ELSE pg_catalog.jsonb_build_object('cause', p_cause, 'reason', p_outcome) END);
  END IF;
  IF p_outcome = 'wait' THEN
    v_retry := CASE
      WHEN p_cause = 'limit' THEN GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (p_since + INTERVAL '1 hour' - pg_catalog.clock_timestamp())))::INTEGER)
      WHEN p_cause = 'tenant_inactive' THEN 3600 ELSE 5 END;
    RETURN pg_catalog.jsonb_build_object('outcome', 'wait', 'retry_after_seconds', v_retry,
      'because', CASE WHEN p_cause = 'limit' THEN 'limit' ELSE 'paused' END);
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', p_outcome);
END;
$$;

CREATE FUNCTION tenant_guard.exchange_agent_code(
  p_tenant_id UUID, p_code_digest BYTEA, p_client_id TEXT, p_redirect_uri TEXT, p_challenge TEXT,
  p_address TEXT, p_access_digest BYTEA, p_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_request authz.agent_authorization_requests;
  v_connection authz.agent_connections;
  v_owner UUID;
  v_used BOOLEAN;
  v_outcome TEXT;
  v_cause TEXT;
  v_token authz.agent_tokens;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_authorization_requests AS r SET tries = r.tries + 1
   WHERE r.tenant_id = p_tenant_id AND r.code_digest = p_code_digest AND r.decision = 'allowed'
   RETURNING r.* INTO v_request;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;

  -- A new statement sees the first exchange if the UPDATE just waited for it.
  SELECT c.* INTO v_connection FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = v_request.id;
  v_used := FOUND;
  SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_request.assignment_id;
  PERFORM private.name_agent_for_audit(v_request.service_account_id, v_request.id, v_owner);

  v_outcome := 'credential';
  IF v_used THEN
    -- A code can leak through a browser's history or a log. Alone, without the program's own
    -- verifier, it must not end what the person allowed (OAuth 2.1, section 7.5.2).
    IF p_client_id = v_request.client_id AND p_redirect_uri = v_request.redirect_uri
       AND p_challenge = v_request.code_challenge THEN
      PERFORM private.end_live_agent_connection(v_connection, 'reuse', v_owner);
    END IF;
    v_cause := 'reuse';
  ELSE
    v_connection.id := v_request.id;
    v_connection.tenant_id := v_request.tenant_id;
    v_connection.service_account_id := v_request.service_account_id;
    v_connection.credential_epoch := v_request.credential_epoch;
    v_connection.legal_entity_id := v_request.legal_entity_id;
    v_connection.capabilities := v_request.capabilities;
    v_connection.issued_for_host := v_request.issued_for_host;
    v_connection.host_generation := v_request.host_generation;
    v_connection.client_id := v_request.client_id;
    v_connection.client_name := v_request.client_name;
    v_connection.allowed_by_assignment_id := v_request.assignment_id;
    v_connection.created_at := pg_catalog.clock_timestamp();
    v_connection.expires_at := v_connection.created_at + INTERVAL '90 days';

    v_cause := CASE
      WHEN p_access_digest IS NULL THEN 'not_issued'
      WHEN v_request.tries > 20 THEN 'limit'
      WHEN v_request.code_expires_at <= pg_catalog.clock_timestamp() THEN 'credential_expired'
      WHEN p_client_id IS DISTINCT FROM v_request.client_id THEN 'client'
      WHEN p_redirect_uri IS DISTINCT FROM v_request.redirect_uri THEN 'redirect'
      WHEN p_challenge IS DISTINCT FROM v_request.code_challenge THEN 'challenge' END;
    IF v_cause IS NULL THEN
      SELECT refusal.outcome, refusal.cause INTO v_outcome, v_cause
        FROM private.agent_exchange_refusal(v_connection, v_request.assignment_id, p_address) AS refusal;
      IF v_request.code_expires_at <= pg_catalog.clock_timestamp() THEN
        v_outcome := 'credential';
        v_cause := 'credential_expired';
      END IF;
    END IF;
  END IF;

  IF v_outcome IS NOT NULL THEN
    RETURN private.refuse_agent_exchange(v_connection, v_owner, 'code', v_outcome,
      v_cause, v_request.tries, v_request.decided_at);
  END IF;

  INSERT INTO authz.agent_connections SELECT v_connection.*;
  v_token := private.issue_agent_token(v_connection, p_access_digest, p_refresh_digest, 0, pg_catalog.clock_timestamp());
  PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_token.id, v_owner);
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, v_owner, 'agent_connected', 'service_account', v_connection.service_account_id::TEXT,
          pg_catalog.jsonb_build_object('connection_id', v_connection.id,
            'client_host', private.agent_client_host(v_connection.client_id)));
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'scope', v_connection.capabilities,
    'access_expires_at', v_token.access_expires_at);
END;
$$;

CREATE FUNCTION tenant_guard.exchange_agent_refresh(
  p_tenant_id UUID, p_refresh_digest BYTEA, p_client_id TEXT, p_address TEXT,
  p_access_digest BYTEA, p_new_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shown authz.agent_tokens;
  v_connection authz.agent_connections;
  v_owner UUID;
  v_outcome TEXT;
  v_cause TEXT;
  v_token authz.agent_tokens;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_tokens AS t SET
    tries = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp() THEN 1 ELSE t.tries + 1 END,
    tries_since = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
      THEN pg_catalog.statement_timestamp() ELSE t.tries_since END
   WHERE t.tenant_id = p_tenant_id AND t.refresh_digest = p_refresh_digest
   RETURNING t.* INTO v_shown;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;
  SELECT c.* INTO STRICT v_connection FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = v_shown.connection_id;
  SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_connection.allowed_by_assignment_id;
  PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_shown.id, v_owner);

  v_outcome := 'credential';
  IF v_shown.refresh_used_at IS NOT NULL THEN
    PERFORM private.end_live_agent_connection(v_connection, 'reuse', v_owner);
    v_cause := 'reuse';
  ELSIF p_access_digest IS NULL THEN
    v_cause := 'not_issued';
  ELSIF p_client_id IS DISTINCT FROM v_connection.client_id THEN
    v_cause := 'client';
  ELSIF v_shown.refresh_expires_at <= pg_catalog.clock_timestamp() THEN
    v_cause := 'credential_expired';
  ELSIF v_shown.tries > 20 THEN
    v_cause := 'limit';
    -- Only the connection's own address learns more than an unknown token would.
    IF EXISTS (
      SELECT 1 FROM private.agent_home_address(p_tenant_id) AS home
       WHERE home.host = v_connection.issued_for_host AND home.generation = v_connection.host_generation
         AND home.host = private.agent_request_host(p_address)
    ) THEN
      v_outcome := 'wait';
    END IF;
  ELSE
    SELECT refusal.outcome, refusal.cause INTO v_outcome, v_cause
      FROM private.agent_exchange_refusal(v_connection, v_connection.allowed_by_assignment_id, p_address) AS refusal;
  END IF;
  IF v_outcome IS NOT NULL THEN
    RETURN private.refuse_agent_exchange(v_connection, v_owner, 'refresh', v_outcome,
      v_cause, v_shown.tries, v_shown.tries_since);
  END IF;

  UPDATE authz.agent_tokens SET refresh_used_at = pg_catalog.clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = v_shown.id;
  v_token := private.issue_agent_token(v_connection, p_access_digest, p_new_refresh_digest,
    v_shown.tries, v_shown.tries_since);
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'scope', v_connection.capabilities,
    'access_expires_at', v_token.access_expires_at);
END;
$$;

CREATE FUNCTION tenant_guard.end_agent_connection_by_token(p_tenant_id UUID, p_digest BYTEA, p_client_id TEXT)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shown authz.agent_tokens;
  v_connection authz.agent_connections;
  v_owner UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_tokens AS t SET
    tries = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp() THEN 1 ELSE t.tries + 1 END,
    tries_since = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
      THEN pg_catalog.statement_timestamp() ELSE t.tries_since END
   WHERE t.tenant_id = p_tenant_id AND (t.access_digest = p_digest OR t.refresh_digest = p_digest)
   RETURNING t.* INTO v_shown;
  IF FOUND THEN
    SELECT c.* INTO STRICT v_connection FROM authz.agent_connections AS c
     WHERE c.tenant_id = p_tenant_id AND c.id = v_shown.connection_id;
    SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id AND m.id = v_connection.allowed_by_assignment_id;
    PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_shown.id, v_owner);
    IF p_client_id = v_connection.client_id THEN
      PERFORM private.end_live_agent_connection(v_connection, 'client', v_owner);
    ELSE
      PERFORM private.refuse_agent_exchange(v_connection, v_owner, 'revoke', 'credential',
        'client', v_shown.tries, v_shown.tries_since);
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'done');
END;
$$;

CREATE FUNCTION public.exchange_agent_code(
  p_code_digest BYTEA, p_client_id TEXT, p_redirect_uri TEXT, p_challenge TEXT,
  p_address TEXT, p_access_digest BYTEA, p_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '8s'
SET lock_timeout = '7s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT r.tenant_id INTO v_tenant_id FROM authz.agent_authorization_requests AS r
   WHERE r.code_digest = p_code_digest;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;
  RETURN tenant_guard.exchange_agent_code(v_tenant_id, p_code_digest, p_client_id, p_redirect_uri,
    p_challenge, p_address, p_access_digest, p_refresh_digest);
END;
$$;

CREATE FUNCTION public.exchange_agent_refresh(
  p_refresh_digest BYTEA, p_client_id TEXT, p_address TEXT,
  p_access_digest BYTEA, p_new_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '8s'
SET lock_timeout = '7s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT t.tenant_id INTO v_tenant_id FROM authz.agent_tokens AS t WHERE t.refresh_digest = p_refresh_digest;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;
  RETURN tenant_guard.exchange_agent_refresh(v_tenant_id, p_refresh_digest, p_client_id, p_address,
    p_access_digest, p_new_refresh_digest);
END;
$$;

CREATE FUNCTION public.end_agent_connection_by_token(p_digest BYTEA, p_client_id TEXT)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '8s'
SET lock_timeout = '7s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT t.tenant_id INTO v_tenant_id FROM authz.agent_tokens AS t
   WHERE t.access_digest = p_digest OR t.refresh_digest = p_digest;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'done');
  END IF;
  RETURN tenant_guard.end_agent_connection_by_token(v_tenant_id, p_digest, p_client_id);
END;
$$;

-- The retention clock follows the original expiry even after early revocation.
CREATE FUNCTION public.trim_agent_credentials(p_limit INTEGER)
RETURNS INTEGER LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_requests INTEGER;
  v_tokens INTEGER;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'A batch of 1 to 10000 rows is required' USING ERRCODE = '22023';
  END IF;
  -- Repeating a locking subquery inside a nested loop can select a fresh batch on each pass.
  WITH expired AS MATERIALIZED (
    SELECT r.id FROM authz.agent_authorization_requests AS r
      LEFT JOIN authz.agent_connections AS c ON c.id = r.id AND c.tenant_id = r.tenant_id
     WHERE r.expires_at < pg_catalog.now() - INTERVAL '1 day'
       AND (c.id IS NULL OR c.expires_at < pg_catalog.now() - INTERVAL '90 days')
     ORDER BY r.expires_at, r.id LIMIT p_limit FOR UPDATE OF r SKIP LOCKED
  )
  DELETE FROM authz.agent_authorization_requests AS gone
   USING expired WHERE gone.id = expired.id;
  GET DIAGNOSTICS v_requests = ROW_COUNT;

  WITH expired AS MATERIALIZED (
    SELECT t.id FROM authz.agent_connections AS c
      JOIN authz.agent_tokens AS t ON t.tenant_id = c.tenant_id AND t.connection_id = c.id
     WHERE c.expires_at < pg_catalog.now() - INTERVAL '90 days'
     ORDER BY c.expires_at, t.created_at, t.id LIMIT (p_limit - v_requests) FOR UPDATE OF t SKIP LOCKED
  )
  DELETE FROM authz.agent_tokens AS gone
   USING expired WHERE gone.id = expired.id;
  GET DIAGNOSTICS v_tokens = ROW_COUNT;
  RETURN v_requests + v_tokens;
END;
$$;

REVOKE ALL ON FUNCTION private.agent_client_host(TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_connection_state(authz.agent_connections) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.close_agent_connection(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.end_live_agent_connection(authz.agent_connections, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_exchange_refusal(authz.agent_connections, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.exchange_agent_code(UUID, BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.exchange_agent_refresh(UUID, BYTEA, TEXT, TEXT, BYTEA, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.end_agent_connection_by_token(UUID, BYTEA, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.exchange_agent_code(BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.exchange_agent_refresh(BYTEA, TEXT, TEXT, BYTEA, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.end_agent_connection_by_token(BYTEA, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trim_agent_credentials(INTEGER) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.agent_client_host(TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_connection_state(authz.agent_connections) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.close_agent_connection(UUID, UUID, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.end_live_agent_connection(authz.agent_connections, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_exchange_refusal(authz.agent_connections, UUID, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.exchange_agent_code(UUID, BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.exchange_agent_refresh(UUID, BYTEA, TEXT, TEXT, BYTEA, BYTEA) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_agent_connection_by_token(UUID, BYTEA, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_agent_code(BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_agent_refresh(BYTEA, TEXT, TEXT, BYTEA, BYTEA) TO service_role;
GRANT EXECUTE ON FUNCTION public.end_agent_connection_by_token(BYTEA, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.trim_agent_credentials(INTEGER) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.exchange_agent_code(UUID, BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.exchange_agent_refresh(UUID, BYTEA, TEXT, TEXT, BYTEA, BYTEA) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.end_agent_connection_by_token(UUID, BYTEA, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
