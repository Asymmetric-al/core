-- Rollback of 20270357364920_al2898_agent_queue_and_audit.sql. Operator use only; the migration
-- runner never applies it. Run it before the rollback of 20270357364900, and only after
-- everything that calls private.name_agent_for_audit is rolled back. It changes no row: what the
-- audit log already says about agents stays.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.revoke_membership(
  p_tenant_id UUID,
  p_membership_id UUID,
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
  v_target RECORD;
  v_admins UUID[];
  v_revoked_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND ((m.is_tenant_admin AND m.is_active)
           OR m.id = v_ctx.assignment_id
           OR m.id = p_membership_id)
    ORDER BY m.id
    FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id, m.user_id, m.role, m.staff_role, m.is_tenant_admin
    INTO v_target
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.is_active
     AND m.revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.user_id = v_ctx.actor_id THEN
    RAISE EXCEPTION 'Administrators cannot revoke their own membership'
      USING ERRCODE = '42501';
  END IF;

  -- A platform operator, with the role-change command's message (see the
  -- header).
  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.is_tenant_admin THEN
    SELECT pg_catalog.array_agg(m.id)
      INTO v_admins
      FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.is_tenant_admin
       AND m.is_active
       AND m.id <> v_target.id;
    IF v_admins IS NULL THEN
      RAISE EXCEPTION 'This is the organization''s last administrator; make someone else an administrator first'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- The lifecycle trigger stamps revoked_at and clears the flag (WP2a).
  UPDATE authz.memberships AS m
     SET is_active = false,
         updated_at = pg_catalog.now()
   WHERE m.id = v_target.id
  RETURNING m.revoked_at INTO v_revoked_at;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_revoked',
    'membership',
    v_target.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'target_user_id', v_target.user_id,
      'membership', pg_catalog.jsonb_build_object(
        'role', v_target.role,
        'staff_role', v_target.staff_role,
        'is_tenant_admin', v_target.is_tenant_admin
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'user_id', v_target.user_id,
    'membership_id', v_target.id,
    'revoked_at', v_revoked_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.set_assignment_legal_entity(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_scope TEXT,
  p_legal_entity_id UUID,
  p_is_granted BOOLEAN,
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
  v_target RECORD;
  v_now TIMESTAMPTZ;
  v_changed BOOLEAN;
  v_ended UUID[];
  v_hit UUID;
  v_hits UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_is_granted IS NULL
     OR (p_scope IN ('legal_entity', 'all_legal_entities')) IS NOT TRUE
     OR (p_scope = 'all_legal_entities') <> (p_legal_entity_id IS NULL) THEN
    RAISE EXCEPTION 'Name one Legal Entity, or All entities, and whether it is given or withdrawn'
      USING ERRCODE = '22023';
  END IF;

  IF private.share_lock_tenant(v_ctx.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND (
        m.id IN (v_ctx.assignment_id, p_membership_id)
        OR m.user_id = (
          SELECT t.user_id
            FROM authz.memberships AS t
           WHERE t.tenant_id = v_ctx.tenant_id
             AND t.id = p_membership_id
        )
      )
    ORDER BY m.id
      FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id, m.user_id
    INTO v_target
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_membership_id
     AND m.role = 'staff'
     AND m.is_active
     AND m.revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live staff membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.user_id = v_ctx.actor_id THEN
    RAISE EXCEPTION 'Administrators cannot change their own Legal Entities'
      USING ERRCODE = '42501';
  END IF;

  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s Legal Entities cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF p_legal_entity_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.legal_entities AS le
        WHERE le.tenant_id = v_ctx.tenant_id
          AND le.id = p_legal_entity_id
     ) THEN
    RAISE EXCEPTION 'No Legal Entity with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF p_is_granted THEN
    INSERT INTO authz.assignment_legal_entity_grants AS g (
      tenant_id, assignment_id, scope, legal_entity_id, granted_at, granted_by
    )
    VALUES (
      v_ctx.tenant_id, v_target.id, p_scope, p_legal_entity_id, v_now, v_ctx.actor_id
    )
    ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO UPDATE
      SET granted_at = EXCLUDED.granted_at,
          granted_by = EXCLUDED.granted_by,
          withdrawn_at = NULL,
          withdrawn_by = NULL
      WHERE g.withdrawn_at IS NOT NULL;
    v_changed := FOUND;
  ELSE
    IF p_legal_entity_id IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM authz.assignment_legal_entity_grants AS g
          WHERE g.tenant_id = v_ctx.tenant_id
            AND g.assignment_id = v_target.id
            AND g.scope = 'all_legal_entities'
            AND g.withdrawn_at IS NULL
       ) THEN
      RAISE EXCEPTION 'This person holds All entities; withdraw that first'
        USING ERRCODE = '22023';
    END IF;

    FOR v_hit IN
      UPDATE authz.assignment_legal_entity_grants AS g
         SET withdrawn_at = v_now,
             withdrawn_by = v_ctx.actor_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.withdrawn_at IS NULL
         AND (
           (
             g.assignment_id = v_target.id
             AND g.legal_entity_id IS NOT DISTINCT FROM p_legal_entity_id
           )
           OR (
             g.assignment_id IN (
               SELECT m.id
                 FROM authz.memberships AS m
                WHERE m.tenant_id = v_ctx.tenant_id
                  AND m.user_id = v_target.user_id
                  AND m.role = 'staff'
                  AND NOT m.is_active
             )
             AND (
               g.legal_entity_id IS NOT DISTINCT FROM p_legal_entity_id
               OR g.scope = 'all_legal_entities'
             )
           )
         )
      RETURNING g.assignment_id
    LOOP
      v_hits := pg_catalog.array_append(v_hits, v_hit);
    END LOOP;

    SELECT pg_catalog.count(*) > 0,
           pg_catalog.array_agg(DISTINCT w.assignment_id)
             FILTER (WHERE w.assignment_id <> v_target.id)
      INTO v_changed, v_ended
      FROM pg_catalog.unnest(v_hits) AS w(assignment_id);
  END IF;

  IF v_changed THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      CASE WHEN p_is_granted
           THEN 'assignment_legal_entity_granted'
           ELSE 'assignment_legal_entity_withdrawn' END,
      'membership',
      v_target.id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'assignment_id', v_ctx.assignment_id,
        'target_user_id', v_target.user_id,
        'scope', p_scope,
        'legal_entity_id', p_legal_entity_id
      ) || CASE WHEN v_ended IS NULL
                THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('ended_assignment_ids', v_ended) END
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'tenant_id', v_ctx.tenant_id,
    'membership_id', v_target.id,
    'scope', p_scope,
    'legal_entity_id', p_legal_entity_id,
    'is_granted', p_is_granted
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.lock_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::TEXT, 0));
  SELECT t.status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR NO KEY UPDATE;
$function$;

COMMENT ON FUNCTION private.lock_tenant(uuid) IS
  'Shared tenant-row serialization lock (AL-2676 WP3c, F1, R17). Locks public.tenants FOR NO KEY UPDATE and returns its status so tenant_guard commands serialize with platform.issue_admin_invitation without blocking concurrent FOR KEY SHARE foreign-key inserts or granting tenant_guard SELECT on public.tenants. It first joins the tenant_status queue as private.share_lock_tenant does (AL-2671 FR-55).';

COMMENT ON FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT) IS
  'Proves that an agent may use one right at this moment, for the owner it is named with, and holds the organization, the membership and the agent FOR SHARE until the transaction ends (AL-2311). It first joins the agent_work queue, so a waiting stop is not passed by later requests, and refuses a right that is not in authz.agent_capabilities() (AL-2310). Refuses with 42501 and one text, and any isolation level but READ COMMITTED with 25001. Answers with the owner''s command context, which carries the owner''s whole authority: only the named right is proved for the agent, so ask again for a second right. The context does not name the agent: text that writes the audit log from it records the owner as if they had acted, so an agent''s command must write acted_by_agent, token_id and human_owner_id. The caller has proved the credential. EXECUTE for tenant_guard only.';

DROP TRIGGER audit_logs_fill_agent ON public.audit_logs;
DROP FUNCTION private.fill_audit_agent();
DROP FUNCTION private.name_agent_for_audit(UUID, UUID, UUID);

COMMIT;
