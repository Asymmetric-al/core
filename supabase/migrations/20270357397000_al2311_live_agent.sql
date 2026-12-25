-- AL-2311 (#669 slice (d)): one check in the database that an agent may act now, for the
-- person who owns it (ADR-0224, decision 4; ADR-0240, section 5). It answers for a request
-- and for work that was queued earlier. No command calls it yet, and no agent exists.
--
-- 1. tenant_guard may read authz.service_accounts and its capability grants, in the
--    organization it has entered. It gets UPDATE on service_accounts.updated_at only,
--    because FOR SHARE needs an UPDATE privilege on one column. It writes to neither table.
-- 2. tenant_guard.lock_live_agent proves the owner's half with
--    tenant_guard.lock_live_assignment, and then the agent's: it is in this organization,
--    belongs to that membership, is active, has the epoch the caller names, and holds an
--    unexpired grant of exactly the right that is asked for. It answers with the owner's
--    command context. That carries the owner's whole authority, while only the named right
--    is proved for the agent, and it does not name the agent.
--
-- The caller has entered the organization (tenant_guard.enter) and has proved the
-- credential: the function proves authority only. A missing argument or a blank right is
-- 22023, because lock_live_assignment reads no right as "any missionary". Any isolation
-- level but READ COMMITTED is 25001, because a grant withdrawn after the transaction's
-- first statement would still be seen. Every other refusal is the one text of
-- lock_live_assignment, 42501, so a caller does not learn whether an id exists in another
-- organization.
--
-- Lock order: the organization, the owner's membership, the agent. All three stay locked
-- until the transaction ends. A grant has no lock of its own: whoever writes a grant first
-- locks the agent's row FOR UPDATE.
--
-- Locks of this file: the policies take ACCESS EXCLUSIVE on the two tables, which are empty
-- and which nothing reads.
--
-- Recovery. A second run stops at CREATE POLICY (42710) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.lock_live_agent(uuid,uuid,uuid,bigint,text)') IS NOT NULL;
-- Down: rollback_20270357397000_al2311_live_agent.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE POLICY tenant_guard_isolation
  ON authz.service_accounts
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON authz.service_account_capability_grants
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT ON TABLE authz.service_accounts, authz.service_account_capability_grants
  TO tenant_guard;
GRANT UPDATE (updated_at) ON TABLE authz.service_accounts TO tenant_guard;

COMMENT ON TABLE authz.service_accounts IS
  'Service accounts, the accounts agents act through (#669(c), AL-2310): one organization, one owner''s membership, no role. tenant_guard reads and locks a row (AL-2311); no writer yet.';
COMMENT ON TABLE authz.service_account_capability_grants IS
  'The rights a service account was given (#669(c), AL-2310). It may use one only while its owner holds it too. tenant_guard reads them (AL-2311); no writer yet. A writer first locks the row of the account FOR UPDATE.';

CREATE FUNCTION tenant_guard.lock_live_agent(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_owner_assignment_id UUID,
  p_credential_epoch BIGINT,
  p_capability TEXT
)
RETURNS tenant_guard.command_context
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_refusal CONSTANT TEXT := 'tenant_guard: the caller does not hold the authority this command requires';
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_tenant_id IS NULL
     OR p_agent_id IS NULL
     OR p_owner_assignment_id IS NULL
     OR p_credential_epoch IS NULL
     OR (p_capability ~ '[^[:space:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: an agent''s work names its organization, agent, owner, epoch and right'
      USING ERRCODE = '22023';
  END IF;

  IF tenant_guard.current_tenant_id() IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
  END IF;

  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_owner_assignment_id;
  SELECT owner.user_id
    INTO v_ctx.actor_id
    FROM authz.memberships AS owner
   WHERE owner.tenant_id = p_tenant_id
     AND owner.id = p_owner_assignment_id;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, p_capability);

  -- Read again under the lock: a role change may have committed while it was waited for.
  SELECT owner.role::TEXT, owner.staff_role::TEXT, owner.is_tenant_admin
    INTO v_ctx.role, v_ctx.staff_role, v_ctx.is_tenant_admin
    FROM authz.memberships AS owner
   WHERE owner.tenant_id = p_tenant_id
     AND owner.id = p_owner_assignment_id;

  PERFORM 1
     FROM authz.service_accounts AS agent
    WHERE agent.tenant_id = p_tenant_id
      AND agent.id = p_agent_id
      AND agent.owner_membership_id = p_owner_assignment_id
      AND agent.is_active
      AND agent.credential_epoch = p_credential_epoch
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
  END IF;

  -- clock_timestamp(), not now(): the transaction may have waited for a lock.
  IF NOT EXISTS (
    SELECT 1
      FROM authz.service_account_capability_grants AS given
     WHERE given.tenant_id = p_tenant_id
       AND given.service_account_id = p_agent_id
       AND given.capability = p_capability
       AND (given.expires_at IS NULL OR given.expires_at > pg_catalog.clock_timestamp())
  ) THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
  END IF;

  RETURN v_ctx;
END;
$$;

COMMENT ON FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT) IS
  'Proves that an agent may use one right at this moment, for the owner it is named with, and holds the organization, the membership and the agent FOR SHARE until the transaction ends (AL-2311). Refuses with 42501 and one text, and any isolation level but READ COMMITTED with 25001. Answers with the owner''s command context, which carries the owner''s whole authority: only the named right is proved for the agent, so ask again for a second right. The context does not name the agent: text that writes the audit log from it records the owner as if they had acted, so an agent''s command must write acted_by_agent, token_id and human_owner_id. The caller has proved the credential. EXECUTE for tenant_guard only.';

ALTER FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT)
  TO tenant_guard;

COMMIT;
