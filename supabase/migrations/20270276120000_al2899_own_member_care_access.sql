-- AL-2899 (criterion 1): the only administrator of an organization can give
-- themselves the Member care role, and give it up again.
--
-- The accepted rule: openspec/contracts/platform-boundaries.md, "Member Care
-- Confidentiality And Support Hub Sealed Handoff". care.access stays off for
-- administrators; a small-organization administrator who serves in Member Care
-- may explicitly assign themselves staff:member_care, and that is recorded.
--
-- change_membership_role and revoke_membership refuse a person's own row, and
-- keep refusing it. This command takes no person, role or membership id: it
-- concerns the caller's own staff:member_care row without the administrator
-- flag, beside the administrator row, which it never writes.
--
-- On: allowed only while nobody else holds a live administrator row there.
-- Off: always allowed, also when a second administrator exists by then.
-- Asking for the state that already holds writes nothing.
--
-- Lock order (20261123040100): the tenant row, then memberships by id. Every
-- command that gives an administrator row takes the tenant lock too, so the
-- "nobody else" check cannot pass beside a promotion.
--
-- The record: public.audit_logs, membership_granted (as in 20261124020000) with
-- self_assigned, and membership_revoked in the shape revoke_membership writes.
--
-- EXPAND-EXCEPTION: the REVOKE takes back the schema CREATE this same transaction grants to tenant_guard for the owner of the new function; no lasting privilege is removed. issue=AL-2899
--
-- Down: rollback_20270276120000_al2899_own_member_care_access.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_own_member_care(
  p_tenant_id UUID,
  p_enabled BOOLEAN,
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
  v_care RECORD;
  v_live BOOLEAN;
  v_id UUID;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'Say whether Member Care access is given or given up'
      USING ERRCODE = '22023';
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
  IF pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'The reason is too long' USING ERRCODE = '22023';
  END IF;

  IF private.lock_tenant(v_ctx.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND ((m.is_tenant_admin AND m.is_active)
           OR m.id = v_ctx.assignment_id
           OR (m.user_id = v_ctx.actor_id
               AND m.role = 'staff'
               AND m.staff_role = 'member_care'))
    ORDER BY m.id
      FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF private.is_platform_operator(v_ctx.actor_id) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id, m.is_tenant_admin, m.is_active, m.revoked_at, m.updated_at
    INTO v_care
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.user_id = v_ctx.actor_id
     AND m.role = 'staff'
     AND m.staff_role = 'member_care';
  v_live := FOUND AND v_care.is_active AND v_care.revoked_at IS NULL;

  IF NOT p_enabled AND v_live AND v_care.is_tenant_admin THEN
    RAISE EXCEPTION 'This Member care role is also an administrator role and cannot be given up here'
      USING ERRCODE = '42501';
  END IF;

  IF v_live = p_enabled THEN
    RETURN pg_catalog.jsonb_build_object(
      'changed', false,
      'enabled', p_enabled,
      'tenant_id', tenant_guard.current_tenant_id(),
      'user_id', v_ctx.actor_id,
      'membership_id', CASE WHEN v_live THEN v_care.id END
    );
  END IF;

  IF p_enabled AND EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.user_id <> v_ctx.actor_id
       AND m.is_tenant_admin
       AND m.is_active
       AND m.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Another administrator must give you the Member care role'
      USING ERRCODE = '42501';
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_care.updated_at + INTERVAL '1 microsecond'
  );

  IF v_care.id IS NULL THEN
    INSERT INTO authz.memberships (
      user_id, tenant_id, role, staff_role, is_tenant_admin, is_active, granted_by, updated_at
    )
    VALUES (
      v_ctx.actor_id, v_ctx.tenant_id, 'staff', 'member_care', false, true, v_ctx.actor_id, v_now
    )
    RETURNING id INTO v_id;
  ELSIF p_enabled THEN
    UPDATE authz.memberships AS m
       SET is_active = true,
           is_tenant_admin = false,
           granted_by = v_ctx.actor_id,
           updated_at = v_now
     WHERE m.id = v_care.id
       AND m.tenant_id = v_ctx.tenant_id;
    v_id := v_care.id;
  ELSE
    UPDATE authz.memberships AS m
       SET is_active = false,
           updated_at = v_now
     WHERE m.id = v_care.id
       AND m.tenant_id = v_ctx.tenant_id;
    v_id := v_care.id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    CASE WHEN p_enabled THEN 'membership_granted' ELSE 'membership_revoked' END,
    'membership',
    v_id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'target_user_id', v_ctx.actor_id
    ) || CASE WHEN p_enabled THEN
      pg_catalog.jsonb_build_object(
        'self_assigned', true,
        'to', pg_catalog.jsonb_build_object(
          'membership_id', v_id,
          'role', 'staff',
          'staff_role', 'member_care',
          'is_tenant_admin', false
        )
      )
    ELSE
      pg_catalog.jsonb_build_object(
        'membership', pg_catalog.jsonb_build_object(
          'role', 'staff',
          'staff_role', 'member_care',
          'is_tenant_admin', false
        )
      )
    END
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'enabled', p_enabled,
    'tenant_id', tenant_guard.current_tenant_id(),
    'user_id', v_ctx.actor_id,
    'membership_id', v_id
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_own_member_care(UUID, BOOLEAN, TEXT) IS
  'Human command (AL-2899): the only administrator of the organization gives '
  'themselves a staff:member_care row beside their administrator row, or gives '
  'it up. Needs people.manage_members, a fresh proof and a reason; writes the '
  'membership and one audit row.';

REVOKE ALL ON FUNCTION tenant_guard.set_own_member_care(UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_own_member_care(UUID, BOOLEAN, TEXT) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_own_member_care(
  p_tenant_id UUID,
  p_enabled BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_own_member_care(p_tenant_id, p_enabled, p_reason);
$$;

COMMENT ON FUNCTION public.set_own_member_care(UUID, BOOLEAN, TEXT) IS
  'Wrapper of tenant_guard.set_own_member_care for the Data API (AL-2899). '
  'Runs as the caller; EXECUTE for authenticated only.';

ALTER FUNCTION public.set_own_member_care(UUID, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_own_member_care(UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_own_member_care(UUID, BOOLEAN, TEXT) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
