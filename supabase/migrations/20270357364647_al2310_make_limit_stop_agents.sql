-- AL-2310, next part (ADR-0240, sections 5 and 6): an administrator makes an agent, lends it
-- some of their own rights for as long as they choose, and stops it. An agent ends with its
-- owner. No agent can connect yet: there is no credential, and no page calls these commands.
--
-- 1. authz.agent_capabilities(): the only rights an agent may be given. It equals
--    packages/auth/capabilities/agent-capabilities.ts, which a test holds.
--    tenant_guard.lock_live_agent reads it too, so a right taken off the list ends for every
--    agent at once. That function is replaced whole from 20270357364365 with that condition
--    and the queue below; its signature, owner and grants stay.
-- 2. authz.service_accounts gets stopped_at and stop_cause. Stopping is final: a trigger
--    refuses to switch an agent on again. Two live agents of one organization never share a
--    name, whatever its case, its spacing or characters in it that show nothing. updated_at
--    is the version set_agent_rights compares, so it now moves with every change, also
--    within one transaction.
-- 3. Four commands, owned by tenant_guard, each with a wrapper in public:
--    make_agent and set_agent_rights (people.manage_members, just proved again),
--    stop_agent and list_agents (people.manage_members). The owner is always the person who
--    makes the agent, with the assignment they use, and only that assignment changes its
--    rights. Every administrator can stop every agent. At most 50 are live in an organization.
-- 4. A trigger on authz.memberships stops the agents of an owner whose membership ends or
--    stops being an administrator's, in the same transaction and by whichever command. It
--    raises their epoch, so no earlier credential works again when the membership comes back.
--
-- 5. A queue, a transaction advisory lock on 'agent_work:<organization id>'. An agent's request
--    holds its rows FOR SHARE until it ends, and a waiting row lock does not hold back a new
--    shared one, so overlapping requests could keep a stop waiting until its lock_timeout. That
--    is the fault 20270319010000 solved for suspending an organization, and this is its answer:
--    lock_live_agent joins the queue as a sharer, the three commands that write take it alone,
--    after the caller's right was shown without a lock. Later requests wait behind the command.
--    Held alone, it also puts the count of 50 in order, so the commands need only the shared
--    lock on the organization, through lock_live_assignment.
--
-- Lock order: the agent_work queue, the organization, the owner's membership, the agent, its
-- grants. The commands that end a membership do not join the queue yet; they lock memberships
-- and then, in the trigger, agents: the same direction. The trigger must not join it, because
-- it runs with the membership locked.
--
-- Data: the file refuses to run when an agent or a grant exists. None can: nothing wrote one.
--
-- Locks of this file: ACCESS EXCLUSIVE on the two agent tables, which are empty, and SHARE ROW
-- EXCLUSIVE on authz.memberships for CREATE TRIGGER, held until the file commits: reads go on,
-- writes to memberships wait. It reads and rewrites no membership.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regprocedure('public.stop_agent(uuid,uuid,text)') IS NOT NULL;
-- Down: rollback_20270357364647_al2310_make_limit_stop_agents.sql, which refuses while an agent
-- exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION authz.agent_capabilities()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT ARRAY['accounting.view']::TEXT[];
$$;

COMMENT ON FUNCTION authz.agent_capabilities() IS
  'The only rights an agent may be given and may use (AL-2310). Mirrors packages/auth/capabilities/agent-capabilities.ts. A right taken off this list ends for every agent at once, because tenant_guard.lock_live_agent reads it. EXECUTE for tenant_guard only.';

ALTER FUNCTION authz.agent_capabilities() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.agent_capabilities()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.agent_capabilities() TO tenant_guard;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.service_accounts)
     OR EXISTS (SELECT 1 FROM authz.service_account_capability_grants) THEN
    RAISE EXCEPTION 'An agent already exists, although nothing could write one before this file. Find out what wrote it first'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE authz.service_accounts
  ADD COLUMN stopped_at TIMESTAMPTZ,
  ADD COLUMN stop_cause TEXT
    CONSTRAINT service_accounts_stop_cause_check
    CHECK (stop_cause IN ('person', 'owner_left', 'owner_changed')),
  ADD CONSTRAINT service_accounts_stopped_check
    CHECK (
      CASE WHEN is_active
           THEN stopped_at IS NULL AND stop_cause IS NULL
           ELSE stopped_at IS NOT NULL AND stop_cause IS NOT NULL
      END
    );

COMMENT ON COLUMN authz.service_accounts.stopped_at IS
  'When the agent was stopped. Set exactly when is_active is false. Stopping is final.';
COMMENT ON COLUMN authz.service_accounts.stop_cause IS
  'person: an administrator stopped it. owner_left: its owner''s membership ended. owner_changed: its owner moved to another team or stopped being an administrator.';
COMMENT ON TABLE authz.service_accounts IS
  'Service accounts, the accounts agents act through (#669(c), AL-2310): one organization, one owner''s membership, no role. Written by tenant_guard.make_agent, set_agent_rights and stop_agent, and by the trigger that ends an agent with its owner.';
COMMENT ON TABLE authz.service_account_capability_grants IS
  'The rights a service account was given (#669(c), AL-2310). It may use one only while its owner holds it too and authz.agent_capabilities() names it. Written as one whole set by tenant_guard.make_agent and set_agent_rights. A writer first locks the row of the account FOR UPDATE.';

CREATE UNIQUE INDEX service_accounts_live_name_uq
  ON authz.service_accounts (tenant_id, pg_catalog.lower(private.normalize_safety_text(display_name)))
  WHERE is_active;
CREATE INDEX service_accounts_owner_idx
  ON authz.service_accounts (tenant_id, owner_membership_id, is_active);
CREATE INDEX service_accounts_list_idx
  ON authz.service_accounts (tenant_id, is_active, created_at, id);

CREATE OR REPLACE FUNCTION authz.set_service_account_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := GREATEST(
    pg_catalog.clock_timestamp(),
    OLD.updated_at + INTERVAL '1 microsecond'
  );
  RETURN NEW;
END;
$$;

CREATE FUNCTION authz.refuse_service_account_restart()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'A stopped agent stays stopped; make a new one'
    USING ERRCODE = '23514';
END;
$$;

ALTER FUNCTION authz.refuse_service_account_restart() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.refuse_service_account_restart()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER service_accounts_refuse_restart
  BEFORE UPDATE ON authz.service_accounts
  FOR EACH ROW
  WHEN (NOT OLD.is_active AND NEW.is_active)
  EXECUTE FUNCTION authz.refuse_service_account_restart();

GRANT INSERT (id, tenant_id, owner_membership_id, display_name)
  ON TABLE authz.service_accounts TO tenant_guard;
GRANT UPDATE (is_active, credential_epoch, stopped_at, stop_cause)
  ON TABLE authz.service_accounts TO tenant_guard;
GRANT INSERT (tenant_id, service_account_id, capability, granted_by_assignment_id, expires_at)
  ON TABLE authz.service_account_capability_grants TO tenant_guard;
GRANT DELETE ON TABLE authz.service_account_capability_grants TO tenant_guard;

CREATE FUNCTION private.share_agent_work(p_tenant_id UUID)
RETURNS VOID
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('agent_work:' || p_tenant_id::TEXT, 0));
$$;

CREATE FUNCTION private.hold_agent_work(p_tenant_id UUID)
RETURNS VOID
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('agent_work:' || p_tenant_id::TEXT, 0));
$$;

COMMENT ON FUNCTION private.share_agent_work(UUID) IS
  'Joins an organization''s agent_work queue as a sharer until the transaction ends: agents work side by side, and behind a command that waits in it (AL-2310). Take it before every row lock. EXECUTE for tenant_guard only.';
COMMENT ON FUNCTION private.hold_agent_work(UUID) IS
  'Takes an organization''s agent_work queue alone until the transaction ends: waits for the agents'' requests under way and holds back later ones, so stopping never waits for a gap between them (AL-2310). Take it before every row lock, and only after the caller''s right was shown. EXECUTE for tenant_guard only.';

ALTER FUNCTION private.share_agent_work(UUID) OWNER TO postgres;
ALTER FUNCTION private.hold_agent_work(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.share_agent_work(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.hold_agent_work(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.share_agent_work(UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.hold_agent_work(UUID) TO tenant_guard;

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

  PERFORM private.share_agent_work(p_tenant_id);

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
       AND given.capability = ANY (authz.agent_capabilities())
       AND (given.expires_at IS NULL OR given.expires_at > pg_catalog.clock_timestamp())
  ) THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
  END IF;

  RETURN v_ctx;
END;
$$;

COMMENT ON FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT) IS
  'Proves that an agent may use one right at this moment, for the owner it is named with, and holds the organization, the membership and the agent FOR SHARE until the transaction ends (AL-2311). It first joins the agent_work queue, so a waiting stop is not passed by later requests, and refuses a right that is not in authz.agent_capabilities() (AL-2310). Refuses with 42501 and one text, and any isolation level but READ COMMITTED with 25001. Answers with the owner''s command context, which carries the owner''s whole authority: only the named right is proved for the agent, so ask again for a second right. The context does not name the agent: text that writes the audit log from it records the owner as if they had acted, so an agent''s command must write acted_by_agent, token_id and human_owner_id. The caller has proved the credential. EXECUTE for tenant_guard only.';

CREATE FUNCTION tenant_guard.agent_rights(p_tenant_id UUID, p_agent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'capabilities', COALESCE(
             pg_catalog.jsonb_agg(given.capability ORDER BY given.capability COLLATE "C"),
             '[]'::JSONB
           ),
           'expires_at', pg_catalog.max(given.expires_at)
         )
    FROM authz.service_account_capability_grants AS given
   WHERE given.tenant_id = p_tenant_id
     AND given.service_account_id = p_agent_id;
$$;

COMMENT ON FUNCTION tenant_guard.agent_rights(UUID, UUID) IS
  'The whole set of rights an agent was given and their one end, as make_agent and set_agent_rights compare and record it (AL-2310). EXECUTE for tenant_guard only.';

ALTER FUNCTION tenant_guard.agent_rights(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.agent_rights(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.agent_rights(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.lendable_agent_rights(
  p_assignment_id UUID,
  p_capabilities TEXT[],
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_wanted TEXT[];
BEGIN
  IF p_capabilities IS NULL
     OR EXISTS (
       SELECT 1 FROM pg_catalog.unnest(p_capabilities) AS asked(capability)
        WHERE asked.capability IS NULL
     ) THEN
    RAISE EXCEPTION 'Name the rights of the agent, or none'
      USING ERRCODE = '22023';
  END IF;

  IF p_expires_at IS NOT NULL
     AND NOT (
       pg_catalog.isfinite(p_expires_at)
       AND p_expires_at > pg_catalog.clock_timestamp()
     ) THEN
    RAISE EXCEPTION 'The end must be a date later than now'
      USING ERRCODE = '22023', HINT = 'AGENT_END_NOT_LATER';
  END IF;

  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT asked.capability COLLATE "C"
                                ORDER BY asked.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    INTO v_wanted
    FROM pg_catalog.unnest(p_capabilities) AS asked(capability);

  IF NOT (v_wanted OPERATOR(pg_catalog.<@) authz.agent_capabilities()) THEN
    RAISE EXCEPTION 'This right cannot be given to an agent'
      USING ERRCODE = '42501', HINT = 'AGENT_RIGHT_NOT_OFFERED';
  END IF;

  IF NOT (v_wanted OPERATOR(pg_catalog.<@) authz.assignment_capabilities(p_assignment_id)) THEN
    RAISE EXCEPTION 'You can give an agent only a right you hold yourself'
      USING ERRCODE = '42501', HINT = 'AGENT_RIGHT_NOT_HELD';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'capabilities', pg_catalog.to_jsonb(v_wanted),
    'expires_at', CASE WHEN pg_catalog.cardinality(v_wanted) > 0 THEN p_expires_at END
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.lendable_agent_rights(UUID, TEXT[], TIMESTAMPTZ) IS
  'The asked rights as one set, in the form of agent_rights, or a refusal: each must be in authz.agent_capabilities() and held by the assignment now, and the end must be later than now. An empty set has no end (AL-2310). The caller has locked the assignment. EXECUTE for tenant_guard only.';

ALTER FUNCTION tenant_guard.lendable_agent_rights(UUID, TEXT[], TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lendable_agent_rights(UUID, TEXT[], TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lendable_agent_rights(UUID, TEXT[], TIMESTAMPTZ)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.make_agent(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_name TEXT,
  p_capabilities TEXT[],
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_name TEXT;
  v_rights JSONB;
  v_agent RECORD;
  v_updated_at TIMESTAMPTZ;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_agent_id IS NULL THEN
    RAISE EXCEPTION 'The agent''s id is required' USING ERRCODE = '22004';
  END IF;

  -- The audit log shows agents by name, so a name must show something, and characters that
  -- reorder or break text are refused. Joiners and variation selectors belong to real names:
  -- they stay in the name, and normalize_safety_text leaves them out when two are compared.
  v_name := pg_catalog.normalize(
    pg_catalog.regexp_replace(COALESCE(p_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    'NFC'
  );
  IF pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 120
     OR private.normalize_safety_text(v_name) IS NULL
     OR v_name ~ E'[\u0001-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]' THEN
    RAISE EXCEPTION 'Give the agent a name of 1 to 120 visible characters'
      USING ERRCODE = '22023', HINT = 'AGENT_NAME_INVALID';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  v_rights := tenant_guard.lendable_agent_rights(
    v_ctx.assignment_id, p_capabilities, p_expires_at
  );

  SELECT agent.owner_membership_id, agent.display_name, agent.is_active, agent.updated_at
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = v_ctx.tenant_id
     AND agent.id = p_agent_id;

  v_changed := NOT FOUND;
  IF NOT v_changed THEN
    IF NOT (
      v_agent.is_active
      AND v_agent.owner_membership_id = v_ctx.assignment_id
      AND v_agent.display_name = v_name
      AND tenant_guard.agent_rights(v_ctx.tenant_id, p_agent_id) = v_rights
    ) THEN
      RAISE EXCEPTION 'An agent cannot be made with this id; try again with a new one'
        USING ERRCODE = '23505', HINT = 'AGENT_ID_TAKEN';
    END IF;
    v_updated_at := v_agent.updated_at;
  ELSE
    IF EXISTS (
      SELECT 1
        FROM authz.service_accounts AS agent
       WHERE agent.tenant_id = v_ctx.tenant_id
         AND agent.is_active
         AND pg_catalog.lower(private.normalize_safety_text(agent.display_name))
             = pg_catalog.lower(private.normalize_safety_text(v_name))
    ) THEN
      RAISE EXCEPTION 'Another agent of this organization already has this name'
        USING ERRCODE = '23505', HINT = 'AGENT_NAME_TAKEN';
    END IF;

    IF (
      SELECT pg_catalog.count(*)
        FROM authz.service_accounts AS agent
       WHERE agent.tenant_id = v_ctx.tenant_id
         AND agent.is_active
    ) >= 50 THEN
      RAISE EXCEPTION 'This organization already has 50 agents; stop one first'
        USING ERRCODE = '55000', HINT = 'AGENT_LIMIT_REACHED';
    END IF;

    -- The id may belong to another organization, whose rows this role cannot see.
    INSERT INTO authz.service_accounts (id, tenant_id, owner_membership_id, display_name)
    VALUES (p_agent_id, v_ctx.tenant_id, v_ctx.assignment_id, v_name)
    ON CONFLICT (id) DO NOTHING
    RETURNING updated_at INTO v_updated_at;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'An agent cannot be made with this id; try again with a new one'
        USING ERRCODE = '23505', HINT = 'AGENT_ID_TAKEN';
    END IF;

    INSERT INTO authz.service_account_capability_grants (
      tenant_id, service_account_id, capability, granted_by_assignment_id, expires_at
    )
    SELECT v_ctx.tenant_id, p_agent_id, lent.capability, v_ctx.assignment_id,
           (v_rights ->> 'expires_at')::TIMESTAMPTZ
      FROM pg_catalog.jsonb_array_elements_text(v_rights -> 'capabilities') AS lent(capability);

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'agent_made',
      'service_account',
      p_agent_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'name', v_name,
        'rights', v_rights
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'tenant_id', v_ctx.tenant_id,
    'agent_id', p_agent_id,
    'name', v_name,
    'updated_at', v_updated_at
  ) || v_rights;
END;
$$;

COMMENT ON FUNCTION tenant_guard.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ) IS
  'Human command (ADR-0240, AL-2310): makes an agent owned by the caller''s assignment and lends it rights the caller holds now. Needs people.manage_members and fresh proof. The caller chooses the id, so the same call again answers changed: false.';

CREATE FUNCTION tenant_guard.set_agent_rights(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_capabilities TEXT[],
  p_expires_at TIMESTAMPTZ,
  p_expected_updated_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent RECORD;
  v_before JSONB;
  v_rights JSONB;
  v_updated_at TIMESTAMPTZ;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_agent_id IS NULL OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'The agent''s id and the version you saw are required; reload and try again'
      USING ERRCODE = '22004';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  SELECT agent.owner_membership_id, agent.display_name, agent.is_active, agent.updated_at
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = v_ctx.tenant_id
     AND agent.id = p_agent_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No agent with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  IF v_agent.owner_membership_id <> v_ctx.assignment_id THEN
    RAISE EXCEPTION 'Only the person who made this agent, in the role they made it with, can change its rights'
      USING ERRCODE = '42501', HINT = 'AGENT_NOT_YOURS';
  END IF;

  IF NOT v_agent.is_active THEN
    RAISE EXCEPTION 'This agent was stopped; make a new one'
      USING ERRCODE = '55000', HINT = 'AGENT_STOPPED';
  END IF;

  IF v_agent.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This agent was changed in the meantime; reload and try again'
      USING ERRCODE = '40001';
  END IF;

  v_rights := tenant_guard.lendable_agent_rights(
    v_ctx.assignment_id, p_capabilities, p_expires_at
  );
  v_before := tenant_guard.agent_rights(v_ctx.tenant_id, p_agent_id);
  v_changed := v_before <> v_rights;
  v_updated_at := v_agent.updated_at;

  IF v_changed THEN
    DELETE FROM authz.service_account_capability_grants AS given
     WHERE given.tenant_id = v_ctx.tenant_id
       AND given.service_account_id = p_agent_id;

    INSERT INTO authz.service_account_capability_grants (
      tenant_id, service_account_id, capability, granted_by_assignment_id, expires_at
    )
    SELECT v_ctx.tenant_id, p_agent_id, lent.capability, v_ctx.assignment_id,
           (v_rights ->> 'expires_at')::TIMESTAMPTZ
      FROM pg_catalog.jsonb_array_elements_text(v_rights -> 'capabilities') AS lent(capability);

    UPDATE authz.service_accounts AS agent
       SET updated_at = pg_catalog.clock_timestamp()
     WHERE agent.tenant_id = v_ctx.tenant_id
       AND agent.id = p_agent_id
    RETURNING agent.updated_at INTO v_updated_at;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'agent_rights_changed',
      'service_account',
      p_agent_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'name', v_agent.display_name,
        'from', v_before,
        'to', v_rights
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'tenant_id', v_ctx.tenant_id,
    'agent_id', p_agent_id,
    'updated_at', v_updated_at
  ) || v_rights;
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Human command (ADR-0240, AL-2310): replaces the whole set of rights of a live agent, and their one end. Needs people.manage_members, fresh proof and the assignment that owns the agent. 40001 when the agent changed since the caller read it.';

CREATE FUNCTION tenant_guard.stop_agent(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_agent RECORD;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  IF p_agent_id IS NULL THEN
    RAISE EXCEPTION 'The agent''s id is required' USING ERRCODE = '22004';
  END IF;

  v_reason := NULLIF(
    pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
  IF pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'The reason is too long' USING ERRCODE = '22023';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  SELECT agent.owner_membership_id, agent.display_name, agent.is_active,
         agent.stopped_at, agent.stop_cause
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = v_ctx.tenant_id
     AND agent.id = p_agent_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No agent with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  v_changed := v_agent.is_active;

  IF v_changed THEN
    UPDATE authz.service_accounts AS agent
       SET is_active = false,
           credential_epoch = agent.credential_epoch + 1,
           stopped_at = pg_catalog.clock_timestamp(),
           stop_cause = 'person'
     WHERE agent.tenant_id = v_ctx.tenant_id
       AND agent.id = p_agent_id
    RETURNING agent.stopped_at, agent.stop_cause
         INTO v_agent.stopped_at, v_agent.stop_cause;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'agent_stopped',
      'service_account',
      p_agent_id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'assignment_id', v_ctx.assignment_id,
        'name', v_agent.display_name,
        'owner_membership_id', v_agent.owner_membership_id,
        'stop_cause', v_agent.stop_cause
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'tenant_id', v_ctx.tenant_id,
    'agent_id', p_agent_id,
    'stopped_at', v_agent.stopped_at,
    'stop_cause', v_agent.stop_cause
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.stop_agent(UUID, UUID, TEXT) IS
  'Human command (ADR-0240, AL-2310): stops any agent of the organization for good and raises its epoch. Needs people.manage_members and no fresh proof, because stopping must be quick. A reason is optional. A stopped agent answers changed: false.';

CREATE FUNCTION tenant_guard.list_agents(
  p_tenant_id UUID,
  p_after_is_active BOOLEAN DEFAULT NULL,
  p_after_made_at TIMESTAMPTZ DEFAULT NULL,
  p_after_agent_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agents JSONB;
  v_next JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  IF pg_catalog.num_nulls(p_after_is_active, p_after_made_at, p_after_agent_id) NOT IN (0, 3) THEN
    RAISE EXCEPTION 'The key to continue has three parts' USING ERRCODE = '22023';
  END IF;

  WITH page AS (
    SELECT agent.id, agent.owner_membership_id, agent.display_name, agent.is_active,
           agent.created_at, agent.updated_at, agent.stopped_at, agent.stop_cause,
           pg_catalog.row_number() OVER (
             ORDER BY agent.is_active DESC, agent.created_at DESC, agent.id DESC
           ) AS place
      FROM authz.service_accounts AS agent
     WHERE agent.tenant_id = v_ctx.tenant_id
       AND (agent.is_active, agent.created_at, agent.id) < (
             COALESCE(p_after_is_active, true),
             COALESCE(p_after_made_at, 'infinity'::TIMESTAMPTZ),
             COALESCE(p_after_agent_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::UUID)
           )
     ORDER BY agent.is_active DESC, agent.created_at DESC, agent.id DESC
     LIMIT 51
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'agent_id', page.id,
               'name', page.display_name,
               'is_active', page.is_active,
               'owner_membership_id', page.owner_membership_id,
               'owner_name', NULLIF(private.profile_display_name(owner.user_id), owner.user_id::TEXT),
               'is_own', page.owner_membership_id = v_ctx.assignment_id,
               'rights', given.rights,
               'expires_at', given.expires_at,
               'made_at', page.created_at,
               'updated_at', page.updated_at,
               'stopped_at', page.stopped_at,
               'stop_cause', page.stop_cause
             ) ORDER BY page.place
           ) FILTER (WHERE page.place <= 50),
           '[]'::JSONB
         ),
         CASE WHEN pg_catalog.count(*) > 50 THEN
           (pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'is_active', page.is_active,
               'made_at', page.created_at,
               'agent_id', page.id
             )
           ) FILTER (WHERE page.place = 50)) -> 0
         END
    INTO v_agents, v_next
    FROM page
    JOIN authz.memberships AS owner
      ON owner.tenant_id = v_ctx.tenant_id
     AND owner.id = page.owner_membership_id
   CROSS JOIN LATERAL (
     SELECT authz.assignment_capabilities(page.owner_membership_id) AS capabilities
   ) AS held
   CROSS JOIN LATERAL (
     SELECT COALESCE(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'capability', lent.capability,
                  'offered', lent.capability = ANY (authz.agent_capabilities()),
                  'held_by_owner', lent.capability = ANY (held.capabilities)
                ) ORDER BY lent.capability COLLATE "C"
              ),
              '[]'::JSONB
            ) AS rights,
            pg_catalog.max(lent.expires_at) AS expires_at
       FROM authz.service_account_capability_grants AS lent
      WHERE lent.tenant_id = v_ctx.tenant_id
        AND lent.service_account_id = page.id
   ) AS given;

  RETURN pg_catalog.jsonb_build_object('agents', v_agents, 'next', v_next);
END;
$$;

COMMENT ON FUNCTION tenant_guard.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID) IS
  'Human read (ADR-0240, AL-2310): every agent of the organization, live ones first, each group newest first, 50 at a time; next is the key to continue, or null. Needs people.manage_members. For each right it says whether agents may still have it and whether the owner holds it now. It shows no epoch and no credential.';

REVOKE ALL ON FUNCTION tenant_guard.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.stop_agent(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_agent(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.make_agent(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_name TEXT,
  p_capabilities TEXT[],
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.make_agent(p_tenant_id, p_agent_id, p_name, p_capabilities, p_expires_at);
$$;

CREATE FUNCTION public.set_agent_rights(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_capabilities TEXT[],
  p_expires_at TIMESTAMPTZ,
  p_expected_updated_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_agent_rights(
    p_tenant_id, p_agent_id, p_capabilities, p_expires_at, p_expected_updated_at
  );
$$;

CREATE FUNCTION public.stop_agent(p_tenant_id UUID, p_agent_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.stop_agent(p_tenant_id, p_agent_id, p_reason);
$$;

CREATE FUNCTION public.list_agents(
  p_tenant_id UUID,
  p_after_is_active BOOLEAN DEFAULT NULL,
  p_after_made_at TIMESTAMPTZ DEFAULT NULL,
  p_after_agent_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.list_agents(
    p_tenant_id, p_after_is_active, p_after_made_at, p_after_agent_id
  );
$$;

COMMENT ON FUNCTION public.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ) IS
  'Wrapper of tenant_guard.make_agent for the Data API (AL-2310). Runs as the caller; EXECUTE for authenticated only.';
COMMENT ON FUNCTION public.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Wrapper of tenant_guard.set_agent_rights for the Data API (AL-2310). Runs as the caller; EXECUTE for authenticated only.';
COMMENT ON FUNCTION public.stop_agent(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.stop_agent for the Data API (AL-2310). Runs as the caller; EXECUTE for authenticated only.';
COMMENT ON FUNCTION public.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID) IS
  'Wrapper of tenant_guard.list_agents for the Data API (AL-2310). Runs as the caller; EXECUTE for authenticated only.';

ALTER FUNCTION public.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.stop_agent(UUID, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stop_agent(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.make_agent(UUID, UUID, TEXT, TEXT[], TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_agent_rights(UUID, UUID, TEXT[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.stop_agent(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_agents(UUID, BOOLEAN, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION private.stop_agents_of_ended_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent RECORD;
  v_cause TEXT := 'owner_left';
BEGIN
  -- change_membership_role makes the row of the new team live before it ends the old one.
  IF (NEW.is_active AND NEW.revoked_at IS NULL)
     OR EXISTS (
       SELECT 1
         FROM authz.memberships AS other
        WHERE other.tenant_id = OLD.tenant_id
          AND other.user_id = OLD.user_id
          AND other.id <> OLD.id
          AND other.role = OLD.role
          AND other.is_active
          AND other.revoked_at IS NULL
     ) THEN
    v_cause := 'owner_changed';
  END IF;

  FOR v_agent IN
    SELECT agent.id, agent.display_name
      FROM authz.service_accounts AS agent
     WHERE agent.tenant_id = OLD.tenant_id
       AND agent.owner_membership_id = OLD.id
       AND agent.is_active
     ORDER BY agent.id
       FOR UPDATE OF agent
  LOOP
    UPDATE authz.service_accounts AS agent
       SET is_active = false,
           credential_epoch = agent.credential_epoch + 1,
           stopped_at = pg_catalog.clock_timestamp(),
           stop_cause = v_cause
     WHERE agent.tenant_id = OLD.tenant_id
       AND agent.id = v_agent.id;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      OLD.tenant_id,
      auth.uid(),
      'agent_stopped',
      'service_account',
      v_agent.id::TEXT,
      pg_catalog.jsonb_build_object(
        'automatic', true,
        'name', v_agent.display_name,
        'owner_membership_id', OLD.id,
        'owner_user_id', OLD.user_id,
        'stop_cause', v_cause
      )
    );
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.stop_agents_of_ended_owner() IS
  'Trigger function on authz.memberships (ADR-0240, AL-2310): stops the live agents of an owner whose membership ends or stops being an administrator''s, raises their epoch and writes one audit row each, in the transaction of the change. Membership rows are reused, so without it an agent would come back with its owner''s old team. It must not take the agent_work queue: it runs with the membership locked, and an agent''s request that holds the queue and waits for that membership would wait for it for ever.';

ALTER FUNCTION private.stop_agents_of_ended_owner() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.stop_agents_of_ended_owner()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER authz_memberships_stop_agents
  AFTER UPDATE ON authz.memberships
  FOR EACH ROW
  WHEN (
    (OLD.is_active AND OLD.revoked_at IS NULL
      AND NOT (NEW.is_active AND NEW.revoked_at IS NULL))
    OR (OLD.is_tenant_admin AND NOT NEW.is_tenant_admin)
  )
  EXECUTE FUNCTION private.stop_agents_of_ended_owner();

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
