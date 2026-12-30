-- Rollback of 20270357366685_al2898_refusal_count.sql. Operator use only; the
-- migration runner never applies it. Locks authz.agent_authorization_requests
-- and authz.agent_tokens in ACCESS EXCLUSIVE MODE and refuses with SQLSTATE
-- 55000 if any authorization request holds refusal counts (or non-clean tries
-- without a matching post-decision connection) or if any token holds an active
-- refusal window within 1 hour 1 minute of now() or a recent try window within
-- 2 hours 1 minute of now(), aligning rollback eligibility with immediate
-- forward replay. Keep exchanges and revocations idle while rolled back because
-- the restored 20270357366450 functions count all tries together. Otherwise
-- restores the 20270357366450 exchange and revocation functions, drops the two
-- new private overloads, and drops the separate refused_tries and
-- refused_tries_since columns while keeping all rows intact.
-- The same one-second budget as the upgrade covers both scans together.
-- On 55P03 or 57014 roll back the transaction. Keep the counters and fix
-- forward if validation cannot finish with exchange and revocation idle.

BEGIN;
SET LOCAL lock_timeout = '1s';

-- One statement checks both histories. Keep a shorter operator timeout.
SELECT pg_catalog.set_config(
  'al2898.previous_statement_timeout',
  pg_catalog.current_setting('statement_timeout'),
  TRUE
);
SELECT pg_catalog.set_config('statement_timeout', '1s', TRUE)
  FROM pg_catalog.pg_settings
 WHERE name = 'statement_timeout'
   AND (setting::INTEGER = 0 OR setting::INTEGER > 1000);

LOCK TABLE authz.agent_authorization_requests, authz.agent_tokens IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF pg_catalog.row_security_active('authz.agent_authorization_requests'::regclass)
     OR pg_catalog.row_security_active('authz.agent_connections'::regclass)
     OR pg_catalog.row_security_active('authz.agent_tokens'::regclass) THEN
    RAISE EXCEPTION
      'Rollback requires BYPASSRLS to verify existing agent credential rows'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM authz.agent_authorization_requests AS r
     WHERE r.refused_tries > 0
        OR (
          r.tries > 0
          AND NOT (
            r.decision = 'allowed'
            AND r.tries = 1
            AND EXISTS (
              SELECT 1
                FROM authz.agent_connections AS c
               WHERE c.tenant_id = r.tenant_id
                 AND c.id = r.id
                 AND c.created_at >= r.created_at
                 AND c.created_at >= r.decided_at
                 AND c.created_at < r.code_expires_at
                 AND c.expires_at = c.created_at + INTERVAL '90 days'
                 AND c.service_account_id = r.service_account_id
                 AND c.credential_epoch = r.credential_epoch
                 AND c.legal_entity_id = r.legal_entity_id
                 AND c.capabilities = r.capabilities
                 AND c.issued_for_host = r.issued_for_host
                 AND c.host_generation = r.host_generation
                 AND c.client_id = r.client_id
                 AND c.client_name = r.client_name
                 AND c.allowed_by_assignment_id = r.assignment_id
            )
          )
        )
  ) THEN
    RAISE EXCEPTION
      'Authorization request refusal counts exist; keep them and fix forward'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM authz.agent_tokens AS t
     WHERE (
       t.refused_tries > 0
       AND (
         t.refused_tries_since IS NULL
         OR t.refused_tries_since > pg_catalog.now() - INTERVAL '1 hour 1 minute'
       )
     )
        OR (
          t.tries > 0
          AND t.tries_since > pg_catalog.now() - INTERVAL '2 hours 1 minute'
        )
  ) THEN
    RAISE EXCEPTION
      'Active or recent agent token refusal or try windows exist; wait for them to clear or fix forward'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

SELECT pg_catalog.set_config(
  'statement_timeout',
  pg_catalog.current_setting('al2898.previous_statement_timeout'),
  TRUE
);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.exchange_agent_code(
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

CREATE OR REPLACE FUNCTION tenant_guard.exchange_agent_refresh(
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

CREATE OR REPLACE FUNCTION tenant_guard.end_agent_connection_by_token(p_tenant_id UUID, p_digest BYTEA, p_client_id TEXT)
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ);

REVOKE UPDATE (refused_tries, refused_tries_since) ON authz.agent_tokens FROM tenant_guard;
REVOKE UPDATE (refused_tries) ON authz.agent_authorization_requests FROM tenant_guard;

ALTER TABLE authz.agent_authorization_requests
  DROP COLUMN refused_tries;

ALTER TABLE authz.agent_tokens
  DROP COLUMN refused_tries,
  DROP COLUMN refused_tries_since;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
