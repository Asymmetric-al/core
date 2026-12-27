-- Rollback of 20270357366430_al2898_begin_agent_command.sql. Operator use only; the migration
-- runner never applies it. Run it before the rollback of 20270357366420, and only after every
-- function that calls tenant_guard.begin_agent_command is rolled back. It refuses while a
-- connection of an agent exists: the rows are evidence. The audit log keeps its rows.
-- Dropping the two tables takes ACCESS EXCLUSIVE on what their keys point to: public.tenants,
-- public.legal_entities, authz.memberships and authz.service_accounts. Readers wait too, until
-- it commits. Run it when little is happening. If it stops at lock_timeout it has changed
-- nothing: run it again.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE authz.agent_connections, authz.agent_tokens IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.agent_connections)
     OR EXISTS (SELECT 1 FROM authz.agent_tokens) THEN
    RAISE EXCEPTION 'A connection of an agent exists. Keep it, and fix forward'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION tenant_guard.begin_agent_command(UUID, BYTEA, TEXT, TEXT);
DROP FUNCTION private.take_agent_slot(UUID, UUID);
DROP FUNCTION private.agent_refusal(UUID, UUID, TEXT, TEXT);
DROP FUNCTION private.agent_home_address(UUID);
DROP FUNCTION private.agent_request_host(TEXT);
DROP FUNCTION private.agent_connection_state(authz.agent_connections);
DROP TYPE tenant_guard.agent_command;
DROP TABLE authz.agent_tokens;
DROP TABLE authz.agent_connections;
DROP FUNCTION private.agent_scope_ok(TEXT[]);

COMMENT ON COLUMN public.audit_logs.acted_by_agent IS
  'The service account that acted (ADR-0240). NULL when a person or Core itself acted. No writer yet.';
COMMENT ON COLUMN public.audit_logs.token_id IS
  'The id of the credential the agent used, never the credential. No writer yet.';
COMMENT ON COLUMN public.audit_logs.human_owner_id IS
  'The login of the person the agent acted for, as user_id names a login. No writer yet.';
COMMENT ON FUNCTION private.name_agent_for_audit(UUID, UUID, UUID) IS
  'Names the agent, its token and its owner''s login for the audit log until the transaction ends (ADR-0240, section 5, AL-2898): the trigger audit_logs_fill_agent writes them into every audit row. It proves nothing. Call it outside a nested block, because one that is rolled back takes the names with it. Nothing calls it yet. EXECUTE for tenant_guard only.';

COMMIT;
