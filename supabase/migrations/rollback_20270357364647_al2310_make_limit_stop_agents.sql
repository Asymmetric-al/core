-- Rollback of 20270357364647_al2310_make_limit_stop_agents.sql. Operator use only; the migration
-- runner never applies it. Run it before the rollback of 20270357364365_al2311_live_agent.sql.
-- It refuses while an agent exists, stopped ones too: without the trigger a live one would come
-- back with its owner's old team, and why and when one stopped would be lost.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE authz.memberships IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE authz.service_accounts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.service_accounts) THEN
    RAISE EXCEPTION 'An agent exists, so its owner''s changes must go on ending it'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP TRIGGER authz_memberships_stop_agents ON authz.memberships;
DROP FUNCTION private.stop_agents_of_ended_owner();

DROP FUNCTION public.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID);
DROP FUNCTION public.stop_agent(UUID, UUID, TEXT);
DROP FUNCTION public.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION public.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.stop_agent(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ);
DROP FUNCTION tenant_guard.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ);
RESET ROLE;
DROP FUNCTION tenant_guard.lendable_agent_rights(UUID, TEXT[], TIMESTAMPTZ);
DROP FUNCTION tenant_guard.agent_rights(UUID, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.lock_live_agent(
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

DROP FUNCTION private.hold_agent_work(UUID);
DROP FUNCTION private.share_agent_work(UUID);
DROP FUNCTION authz.agent_capabilities();

REVOKE DELETE ON TABLE authz.service_account_capability_grants FROM tenant_guard;
REVOKE INSERT (tenant_id, service_account_id, capability, granted_by_assignment_id, expires_at)
  ON TABLE authz.service_account_capability_grants FROM tenant_guard;
REVOKE UPDATE (is_active, credential_epoch, stopped_at, stop_cause)
  ON TABLE authz.service_accounts FROM tenant_guard;
REVOKE INSERT (id, tenant_id, owner_membership_id, display_name)
  ON TABLE authz.service_accounts FROM tenant_guard;

DROP TRIGGER service_accounts_refuse_restart ON authz.service_accounts;
DROP FUNCTION authz.refuse_service_account_restart();

CREATE OR REPLACE FUNCTION authz.set_service_account_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

DROP INDEX authz.service_accounts_list_idx;
DROP INDEX authz.service_accounts_owner_idx;
DROP INDEX authz.service_accounts_live_name_uq;
ALTER TABLE authz.service_accounts
  DROP CONSTRAINT service_accounts_stopped_check,
  DROP COLUMN stop_cause,
  DROP COLUMN stopped_at;

COMMENT ON TABLE authz.service_accounts IS
  'Service accounts, the accounts agents act through (#669(c), AL-2310): one organization, one owner''s membership, no role. tenant_guard reads and locks a row (AL-2311); no writer yet.';
COMMENT ON TABLE authz.service_account_capability_grants IS
  'The rights a service account was given (#669(c), AL-2310). It may use one only while its owner holds it too. tenant_guard reads them (AL-2311); no writer yet. A writer first locks the row of the account FOR UPDATE.';

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
