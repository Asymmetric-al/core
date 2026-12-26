-- Rollback of 20270357366450. Both new data and the evidence it names must
-- be absent. Otherwise fix forward. Dropping the request table takes
-- ACCESS EXCLUSIVE on its referenced tenants, memberships, agents and entities.
-- Run in a quiet period and retry the transaction if a lock times out.

BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE authz.agent_authorization_requests, authz.agent_tokens, authz.agent_connections IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.agent_authorization_requests)
     OR EXISTS (SELECT 1 FROM authz.agent_connections)
     OR EXISTS (SELECT 1 FROM authz.agent_tokens) THEN
    RAISE EXCEPTION 'Agent credential evidence exists. Keep it and fix forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.exchange_agent_code(BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA);
DROP FUNCTION public.exchange_agent_refresh(BYTEA, TEXT, TEXT, BYTEA, BYTEA);
DROP FUNCTION public.end_agent_connection_by_token(BYTEA, TEXT);
DROP FUNCTION public.trim_agent_credentials(INTEGER);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.exchange_agent_code(UUID, BYTEA, TEXT, TEXT, TEXT, TEXT, BYTEA, BYTEA);
DROP FUNCTION tenant_guard.exchange_agent_refresh(UUID, BYTEA, TEXT, TEXT, BYTEA, BYTEA);
DROP FUNCTION tenant_guard.end_agent_connection_by_token(UUID, BYTEA, TEXT);
RESET ROLE;
DROP FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ);
DROP FUNCTION private.agent_exchange_refusal(authz.agent_connections, UUID, TEXT);
DROP FUNCTION private.end_live_agent_connection(authz.agent_connections, TEXT, UUID);
DROP FUNCTION private.close_agent_connection(UUID, UUID, TEXT, UUID);
DROP FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ);
DROP FUNCTION private.agent_client_host(TEXT);

DROP TRIGGER agent_connections_stay_ended ON authz.agent_connections;
DROP FUNCTION authz.refuse_agent_connection_reopening();
REVOKE INSERT, UPDATE (end_cause) ON authz.agent_connections FROM tenant_guard;
REVOKE INSERT, UPDATE (refresh_used_at, tries, tries_since) ON authz.agent_tokens FROM tenant_guard;
REVOKE SELECT (refresh_digest) ON authz.agent_tokens FROM service_role;
DROP INDEX authz.agent_connections_by_agent;
DROP INDEX authz.agent_connections_expiry;
DROP INDEX authz.agent_tokens_by_connection;
DROP INDEX authz.agent_tokens_one_unused;
DROP TABLE authz.agent_authorization_requests;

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
  END IF;
END;
$$;

COMMENT ON FUNCTION private.agent_connection_state(authz.agent_connections) IS
  'The one meaning of an ended connection (AL-2898): it has ended when cause is not NULL. cause is its own end_cause, expired when its end has passed, or agent_ and the agent''s stop_cause when the agent''s epoch is another one. An epoch that was raised without a stop gives agent_epoch and no time. EXECUTE for tenant_guard only.';

ALTER TABLE authz.agent_tokens
  DROP COLUMN refresh_digest, DROP COLUMN refresh_expires_at, DROP COLUMN refresh_used_at,
  DROP COLUMN tries, DROP COLUMN tries_since;

COMMENT ON TABLE authz.agent_connections IS
  'What a person allowed one program to do as one agent (ADR-0240, AL-2898): one Legal Entity, a set of rights, one web address, until one end. Every token of it ends with it. Kept as evidence. Ask private.agent_connection_state whether it has ended: ended_at is only one of its ends. tenant_guard reads and locks a row; no writer yet.';
COMMENT ON TABLE authz.agent_tokens IS
  'Access tokens of agents, one row for each, as SHA-256 digests (ADR-0240, AL-2898). The id is audit_logs.token_id. service_role reads the id, the digest and the organization, to find the organization of a request; tenant_guard reads the rest. No writer yet.';
COMMENT ON COLUMN public.audit_logs.token_id IS
  'The id of the credential the agent used (authz.agent_tokens), never the credential. Written by the trigger audit_logs_fill_agent alone.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
