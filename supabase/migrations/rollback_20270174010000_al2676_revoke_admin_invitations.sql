-- Companion rollback for 20270174010000_al2676_revoke_admin_invitations.sql (AL-2676).
-- Run only after rolling back application builds that call
-- public.tenant_membership_invitations_list(uuid) or read revocation_reason.
-- Revocations already performed by triggers or one-time cleanup remain revoked.
-- Security warning: rolling back drops the administrator-loss triggers and
-- reopens the window where an issuer losing administrator status leaves
-- previously issued member invitations usable until 20270174010000 is reapplied.
-- Recovery note: pause releases/rebuilds, verify schema vs ledger drift, and
-- remove 20270174010000 from supabase_migrations.schema_migrations only when it
-- is still the newest recorded entry (otherwise stop and repair forward) before
-- redispatching db push.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS authz_memberships_revoke_admin_invitations
  ON authz.memberships;
DROP TRIGGER IF EXISTS membership_invitations_revoke_on_issuer_cleared
  ON public.membership_invitations;

DROP FUNCTION IF EXISTS private.revoke_invitations_on_admin_loss();
DROP FUNCTION IF EXISTS private.revoke_invitation_on_issuer_cleared();
DROP FUNCTION IF EXISTS public.tenant_membership_invitations_list(UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.revoke_membership_invitation(
  p_tenant_id UUID,
  p_invitation_id UUID,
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
  v_tenant_status TEXT;
  v_caller_active BOOLEAN;
  v_caller_revoked TIMESTAMPTZ;
  v_inv RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  v_reason := pg_catalog.regexp_replace(
    COALESCE(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'Invitation id is required' USING ERRCODE = '22004';
  END IF;

  v_tenant_status := private.lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  SELECT m.is_active, m.revoked_at
    INTO v_caller_active, v_caller_revoked
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR UPDATE;

  IF NOT FOUND
     OR NOT v_caller_active
     OR v_caller_revoked IS NOT NULL
     OR NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    i.id,
    i.email_normalized,
    i.role,
    i.staff_role,
    i.is_tenant_admin,
    i.purpose,
    i.status,
    i.expires_at
  INTO v_inv
  FROM public.membership_invitations AS i
  WHERE i.tenant_id = v_ctx.tenant_id
    AND i.id = p_invitation_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No membership invitation with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.status <> 'issued' OR v_inv.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'Only pending unexpired invitations can be revoked'
      USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.membership_invitations AS i
     SET status = 'revoked',
         revoked_at = v_now,
         revoked_by = v_ctx.actor_id,
         updated_at = v_now
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.id = v_inv.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_invitation_revoked',
    'membership_invitation',
    v_inv.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'invitation_id', v_inv.id,
      'email', v_inv.email_normalized,
      'role', v_inv.role::TEXT,
      'staff_role', v_inv.staff_role::TEXT,
      'is_tenant_admin', v_inv.is_tenant_admin,
      'purpose', v_inv.purpose,
      'revoked_at', v_now
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_inv.id,
    'tenant_id', tenant_guard.current_tenant_id(),
    'status', 'revoked',
    'revoked_at', v_now
  );
END;
$$;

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
    UPDATE authz.memberships AS m
       SET is_active = false,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;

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
    )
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION platform.issue_admin_invitation(
  p_tenant_id UUID,
  p_email TEXT,
  p_staff_role TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_reason TEXT;
  v_email TEXT;
  v_email_norm TEXT;
  v_staff_text TEXT;
  v_staff authz.staff_role;
  v_tenant_status TEXT;
  v_tenant_found BOOLEAN;
  v_prior RECORD;
  v_revoke_now TIMESTAMPTZ;
  v_issued RECORD;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Organization id is required' USING ERRCODE = '22004';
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

  v_email := pg_catalog.btrim(COALESCE(p_email, ''));
  v_email_norm := public.normalize_email(v_email);
  IF v_email_norm IS NULL
     OR v_email_norm !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'A valid email address is required' USING ERRCODE = '22023';
  END IF;

  v_staff_text := NULLIF(pg_catalog.btrim(COALESCE(p_staff_role, '')), '');
  IF v_staff_text IS NULL THEN
    v_staff_text := 'development';
  END IF;
  IF v_staff_text NOT IN ('finance', 'mobilizer', 'development', 'hr', 'member_care') THEN
    RAISE EXCEPTION 'Invalid staff role for administrator invitation' USING ERRCODE = '22023';
  END IF;
  v_staff := v_staff_text::authz.staff_role;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR NO KEY UPDATE;
  v_tenant_found := FOUND;

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;

  PERFORM platform.require_operator();

  IF NOT v_tenant_found THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Organization is not active; administrator invitations require an active organization'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND m.is_tenant_admin
  ) THEN
    RAISE EXCEPTION 'Organization already has a live administrator'
      USING ERRCODE = '42501';
  END IF;

  FOR v_prior IN
    SELECT i.id, i.email_normalized, i.staff_role
      FROM public.membership_invitations AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.purpose = 'operator_admin_invite'
       AND i.status = 'issued'
     ORDER BY i.id
       FOR UPDATE OF i
  LOOP
    v_revoke_now := pg_catalog.clock_timestamp();

    UPDATE public.membership_invitations AS i
       SET status = 'revoked',
           revoked_at = v_revoke_now,
           revoked_by = v_operator,
           updated_at = v_revoke_now
     WHERE i.tenant_id = p_tenant_id
       AND i.id = v_prior.id;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id,
      v_operator,
      'membership_invitation_revoked',
      'membership_invitation',
      v_prior.id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'operator_id', v_operator,
        'superseded_by_operator_admin_invite', true,
        'invitation_id', v_prior.id,
        'email', v_prior.email_normalized,
        'role', 'staff',
        'staff_role', v_prior.staff_role::TEXT,
        'is_tenant_admin', true,
        'purpose', 'operator_admin_invite',
        'revoked_at', v_revoke_now
      )
    );
  END LOOP;

  SELECT i.invitation_id, i.selector, i.verifier, i.expires_at
    INTO v_issued
    FROM tenant_guard.issue_membership_invitation(
      p_tenant_id,
      v_email,
      'staff'::authz.membership_role,
      v_staff,
      true,
      'operator_admin_invite',
      'operator_handoff',
      v_operator,
      v_reason,
      INTERVAL '24 hours'
    ) AS i;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_operator,
    'operator_admin_invitation_issued',
    'membership_invitation',
    v_issued.invitation_id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'operator_id', v_operator,
      'invitation_id', v_issued.invitation_id,
      'email', v_email_norm,
      'role', 'staff',
      'staff_role', v_staff::TEXT,
      'is_tenant_admin', true,
      'purpose', 'operator_admin_invite',
      'delivery_mode', 'operator_handoff',
      'expires_at', v_issued.expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_issued.invitation_id,
    'tenant_id', p_tenant_id,
    'selector', v_issued.selector,
    'verifier', v_issued.verifier,
    'expires_at', v_issued.expires_at,
    'staff_role', v_staff::TEXT
  );
END;
$$;

DELETE FROM public.field_policies
 WHERE record_type = 'membership_invitations'
   AND field_key = 'revocation_reason';

ALTER TABLE public.membership_invitations
  DROP COLUMN IF EXISTS revocation_reason;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
