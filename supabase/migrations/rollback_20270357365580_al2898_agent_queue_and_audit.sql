-- Rollback of 20270357365580_al2898_agent_queue_and_audit.sql. Operator use only; the migration
-- runner never applies it. Run it before the rollback of 20270357365578, and only after
-- everything that calls private.name_agent_for_audit is rolled back. It changes no row: what the
-- audit log already says about agents stays.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.change_membership_role(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_role TEXT,
  p_staff_role TEXT,
  p_is_tenant_admin BOOLEAN,
  p_reason TEXT,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL::TIMESTAMPTZ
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
  v_admin BOOLEAN;
  v_role authz.membership_role;
  v_staff authz.staff_role;
  v_tenant_status TEXT;
  v_target RECORD;
  v_existing RECORD;
  v_other_op RECORD;
  v_result UUID;
  v_admins UUID[];
  v_withdrawn JSONB;
  v_lost JSONB;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'The membership concurrency token is required; reload and try again'
      USING ERRCODE = '22004';
  END IF;

  v_reason := pg_catalog.regexp_replace(
    COALESCE(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  v_admin := COALESCE(p_is_tenant_admin, false);
  IF p_role IS NULL
     OR p_role NOT IN ('donor', 'missionary', 'staff')
     OR (p_role = 'staff' AND (
          p_staff_role IS NULL
          OR p_staff_role NOT IN ('finance', 'mobilizer', 'development', 'hr', 'member_care')
        ))
     OR (p_role <> 'staff' AND (p_staff_role IS NOT NULL OR v_admin)) THEN
    RAISE EXCEPTION 'This role cannot be granted by an organization administrator'
      USING ERRCODE = '42501';
  END IF;
  v_role := p_role::authz.membership_role;
  v_staff := p_staff_role::authz.staff_role;

  v_tenant_status := private.lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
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

  SELECT
    m.id,
    m.user_id,
    m.role,
    m.staff_role,
    m.is_tenant_admin,
    m.is_active,
    m.revoked_at,
    m.updated_at
  INTO v_target
  FROM authz.memberships AS m
  WHERE m.id = p_membership_id
    AND m.tenant_id = v_ctx.tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_target.is_active OR v_target.revoked_at IS NOT NULL THEN
    IF p_expected_updated_at IS NOT NULL
       AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
        USING ERRCODE = '40001';
    END IF;
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
      USING ERRCODE = '40001';
  END IF;

  IF v_target.user_id = v_ctx.actor_id
     AND NOT (
       v_target.role = 'staff'
       AND v_role = 'staff'
       AND v_target.staff_role IS NOT DISTINCT FROM v_staff
       AND v_target.is_tenant_admin
       AND NOT v_admin
     ) THEN
    RAISE EXCEPTION 'Administrators cannot change their own role'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role <> 'staff' OR v_role <> 'staff' THEN
    RAISE EXCEPTION 'A role change keeps the row''s class: change the sub-role or the administrator flag of a staff row. Give a row of another class by invitation, and end one with revoke_membership'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff
     AND v_target.is_tenant_admin = v_admin THEN
    RETURN pg_catalog.jsonb_build_object(
      'changed', false,
      'tenant_id', tenant_guard.current_tenant_id(),
      'user_id', v_target.user_id,
      'membership_id', v_target.id,
      'previous_membership_id', v_target.id,
      'role', v_role,
      'staff_role', v_staff,
      'is_tenant_admin', v_admin,
      'updated_at', v_target.updated_at
    );
  END IF;

  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS DISTINCT FROM v_staff
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.user_id = v_target.user_id
          AND m.tenant_id = v_ctx.tenant_id
          AND m.role = v_role
          AND m.staff_role IS NOT DISTINCT FROM v_staff
          AND m.is_active
     ) THEN
    RAISE EXCEPTION 'This person already holds that role in this organization; change or revoke that row instead'
      USING ERRCODE = '23505';
  END IF;

  IF v_target.is_tenant_admin AND NOT v_admin THEN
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

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_target.updated_at + INTERVAL '1 microsecond'
  );

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff THEN
    UPDATE authz.memberships AS m
       SET is_tenant_admin = v_admin,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;
    v_result := v_target.id;
  ELSE
    SELECT m.id
      INTO v_existing
      FROM authz.memberships AS m
     WHERE m.user_id = v_target.user_id
       AND m.tenant_id = v_ctx.tenant_id
       AND m.role = v_role
       AND m.staff_role IS NOT DISTINCT FROM v_staff
       FOR UPDATE;

    IF FOUND THEN
      UPDATE authz.memberships AS m
         SET is_active = true,
             is_tenant_admin = v_admin,
             granted_by = v_ctx.actor_id,
             updated_at = v_now
       WHERE m.id = v_existing.id
         AND m.tenant_id = v_ctx.tenant_id;
      v_result := v_existing.id;
    ELSE
      INSERT INTO authz.memberships (
        user_id,
        tenant_id,
        role,
        staff_role,
        is_tenant_admin,
        is_active,
        granted_by,
        updated_at
      )
      VALUES (
        v_target.user_id,
        v_ctx.tenant_id,
        v_role,
        v_staff,
        v_admin,
        true,
        v_ctx.actor_id,
        v_now
      )
      RETURNING id INTO v_result;
    END IF;

    UPDATE authz.memberships AS m
       SET is_active = false,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;

    FOR v_lost IN
      UPDATE authz.assignment_legal_entity_grants AS g
         SET withdrawn_at = v_now,
             withdrawn_by = v_ctx.actor_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.assignment_id = v_result
         AND g.withdrawn_at IS NULL
         AND NOT EXISTS (
           SELECT 1
             FROM authz.assignment_legal_entity_grants AS o
            WHERE o.tenant_id = g.tenant_id
              AND o.assignment_id = v_target.id
              AND o.legal_entity_id IS NOT DISTINCT FROM g.legal_entity_id
         )
      RETURNING pg_catalog.jsonb_build_object(
        'scope', g.scope,
        'legal_entity_id', g.legal_entity_id
      )
    LOOP
      v_withdrawn := COALESCE(v_withdrawn, '[]'::JSONB) || v_lost;
    END LOOP;

    SELECT pg_catalog.jsonb_agg(
             w.item ORDER BY w.item ->> 'scope', w.item ->> 'legal_entity_id'
           )
      INTO v_withdrawn
      FROM pg_catalog.jsonb_array_elements(v_withdrawn) AS w(item);

    INSERT INTO authz.assignment_legal_entity_grants (
      tenant_id, assignment_id, scope, legal_entity_id,
      granted_at, granted_by, withdrawn_at, withdrawn_by
    )
    SELECT o.tenant_id, v_result, o.scope, o.legal_entity_id,
           o.granted_at, o.granted_by, o.withdrawn_at, o.withdrawn_by
      FROM authz.assignment_legal_entity_grants AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.assignment_id = v_target.id
    ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO UPDATE
      SET granted_at = EXCLUDED.granted_at,
          granted_by = EXCLUDED.granted_by,
          withdrawn_at = EXCLUDED.withdrawn_at,
          withdrawn_by = EXCLUDED.withdrawn_by;
  END IF;

  IF v_admin THEN
    FOR v_other_op IN
      SELECT i.id, i.email_normalized, i.staff_role
        FROM public.membership_invitations AS i
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.purpose = 'operator_admin_invite'
         AND i.status = 'issued'
       ORDER BY i.id
         FOR UPDATE OF i
    LOOP
      UPDATE public.membership_invitations AS i
         SET status = 'revoked',
             revoked_at = v_now,
             revoked_by = v_ctx.actor_id,
             revocation_reason = 'Superseded when tenant administrator flag was granted',
             updated_at = v_now
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.id = v_other_op.id;

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        v_ctx.tenant_id,
        v_ctx.actor_id,
        'membership_invitation_revoked',
        'membership_invitation',
        v_other_op.id::TEXT,
        pg_catalog.jsonb_build_object(
          'reason', 'Superseded when tenant administrator flag was granted',
          'assignment_id', v_ctx.assignment_id,
          'invitation_id', v_other_op.id,
          'email', v_other_op.email_normalized,
          'role', 'staff',
          'staff_role', v_other_op.staff_role::TEXT,
          'is_tenant_admin', true,
          'purpose', 'operator_admin_invite',
          'revoked_at', v_now
        )
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_role_changed',
    'membership',
    v_result::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'target_user_id', v_target.user_id,
      'from', pg_catalog.jsonb_build_object(
        'membership_id', v_target.id,
        'role', v_target.role,
        'staff_role', v_target.staff_role,
        'is_tenant_admin', v_target.is_tenant_admin
      ),
      'to', pg_catalog.jsonb_build_object(
        'membership_id', v_result,
        'role', v_role,
        'staff_role', v_staff,
        'is_tenant_admin', v_admin
      )
    ) || CASE WHEN v_withdrawn IS NULL
              THEN '{}'::JSONB
              ELSE pg_catalog.jsonb_build_object('withdrawn_legal_entities', v_withdrawn) END
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'user_id', v_target.user_id,
    'membership_id', v_result,
    'previous_membership_id', v_target.id,
    'role', v_role,
    'staff_role', v_staff,
    'is_tenant_admin', v_admin,
    'updated_at', v_now
  );
END;
$$;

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

CREATE OR REPLACE FUNCTION private.share_agent_work(p_tenant_id UUID)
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

COMMENT ON FUNCTION private.share_agent_work(UUID) IS
  'Joins an organization''s agent_work queue as a sharer until the transaction ends: agents work side by side, and behind a command that waits in it (AL-2310). Take it before every row lock. EXECUTE for tenant_guard only.';

DROP FUNCTION private.hold_agent_work_for_organization(UUID);
DROP FUNCTION private.hold_agent_work_for_members(UUID);

DROP TRIGGER audit_logs_fill_agent ON public.audit_logs;
DROP FUNCTION private.fill_audit_agent();
DROP FUNCTION private.name_agent_for_audit(UUID, UUID, UUID);

COMMIT;
