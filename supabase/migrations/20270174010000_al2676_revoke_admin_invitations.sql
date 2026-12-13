-- EXPAND-EXCEPTION: Temporary GRANT/REVOKE CREATE ON SCHEMA tenant_guard brackets in-place CREATE OR REPLACE of tenant_guard-owned functions whose signatures, owners, and EXECUTE grants stay unchanged. issue=AL-2676
-- AL-2676: revoke open organization invitations when an administrator loses
-- live administrator status in that organization, persist revocation_reason
-- on public.membership_invitations, and expose it via an additive reader.
--
-- Scope & authority:
--   1. Adds nullable public.membership_invitations.revocation_reason and its
--      five public.field_policies rows (mission_control visible, other surfaces
--      hidden, matching existing non-secret invitation audit metadata).
--   2. Installs two private postgres-owned triggers so losing live tenant
--      administrator status by any path (revoke_membership, change_membership_role,
--      auth.users deletion regardless of FK cascade/set-null order, or direct
--      UPDATE/DELETE on authz.memberships) revokes every open member_invite
--      issued by that person in that organization in the same transaction and
--      writes one public.audit_logs row per revoked invitation.
--   3. Preserves operator-issued administrator invitations
--      (purpose = 'operator_admin_invite', ADR-0228) untouched by the
--      membership trigger.
--   4. Updates tenant_guard.revoke_membership_invitation,
--      tenant_guard.change_membership_role (retaining live admin status across
--      sub-role changes and recording revocation_reason on superseded operator
--      invitations), and platform.issue_admin_invitation to persist
--      revocation_reason on revocation.
--   5. Keeps public.tenant_membership_invitations(uuid) intact for rolling
--      deployments and adds public.tenant_membership_invitations_list(uuid)
--      returning revoked_at and revocation_reason with identical caller checks.
--   6. Performs a one-time cleanup revoking already-orphaned open
--      member_invite rows whose issuer is missing or no longer a live
--      administrator in that organization.
--
-- Grants: docs/security/function-execute-grants/al-2676-revoke-admin-invitations.md.
-- Rollback: rollback_20270174010000_al2676_revoke_admin_invitations.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.membership_invitations
  ADD COLUMN IF NOT EXISTS revocation_reason TEXT;

COMMENT ON COLUMN public.membership_invitations.revocation_reason IS
  'Non-secret human-readable reason recorded when a membership invitation is '
  'revoked manually, superseded, or automatically revoked after its issuer '
  'loses live organization administrator status (AL-2676).';

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  'membership_invitations',
  'revocation_reason',
  s.surface,
  s.surface = 'mission_control',
  false,
  false,
  'internal'::public.field_sensitivity_category
FROM pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS s(surface)
ON CONFLICT (record_type, field_key, surface, tenant_id) DO NOTHING;

CREATE FUNCTION private.revoke_invitations_on_admin_loss()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_text TEXT;
  v_claims_text TEXT;
  v_actor UUID := NULL;
  v_trigger_cause TEXT;
  v_reason TEXT;
  v_inv RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id = OLD.tenant_id
       AND NEW.user_id = OLD.user_id
       AND NEW.is_active
       AND NEW.revoked_at IS NULL
       AND NEW.is_tenant_admin THEN
      RETURN NULL;
    END IF;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'al2676_admin_loss:' || OLD.tenant_id::TEXT || ':' || OLD.user_id::TEXT,
      0
    )
  );

  IF EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = OLD.tenant_id
       AND m.user_id = OLD.user_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND m.is_tenant_admin
  ) THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = OLD.user_id) THEN
      v_trigger_cause := 'membership_deleted';
      v_reason := 'Issuer is no longer an active organization administrator';
    ELSE
      v_trigger_cause := 'issuer_account_deleted';
      v_reason := 'Issuer account was removed';
    END IF;
  ELSIF NEW.user_id IS DISTINCT FROM OLD.user_id
        OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    v_trigger_cause := 'membership_reassigned';
    v_reason := 'Issuer is no longer an active organization administrator';
  ELSIF NOT NEW.is_active OR NEW.revoked_at IS NOT NULL THEN
    v_trigger_cause := 'membership_revoked';
    v_reason := 'Issuer is no longer an active organization administrator';
  ELSE
    v_trigger_cause := 'admin_role_removed';
    v_reason := 'Issuer is no longer an active organization administrator';
  END IF;

  v_actor_text := NULLIF(
    pg_catalog.btrim(COALESCE(pg_catalog.current_setting('request.jwt.claim.sub', true), '')),
    ''
  );
  IF v_actor_text IS NULL THEN
    v_claims_text := NULLIF(
      pg_catalog.btrim(COALESCE(pg_catalog.current_setting('request.jwt.claims', true), '')),
      ''
    );
    IF v_claims_text IS NOT NULL AND v_claims_text IS JSON OBJECT THEN
      v_actor_text := NULLIF(
        pg_catalog.btrim(COALESCE(v_claims_text::JSONB ->> 'sub', '')),
        ''
      );
    END IF;
  END IF;

  IF v_actor_text IS NOT NULL AND pg_catalog.pg_input_is_valid(v_actor_text, 'uuid') THEN
    v_actor := v_actor_text::UUID;
    IF NOT EXISTS (
      SELECT 1
        FROM auth.users AS u
       WHERE u.id = v_actor
         AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL
    ) THEN
      v_actor := NULL;
    END IF;
  END IF;

  FOR v_inv IN
    SELECT
      i.id,
      i.email_normalized,
      i.role,
      i.staff_role,
      i.is_tenant_admin,
      i.purpose
    FROM public.membership_invitations AS i
    WHERE i.tenant_id = OLD.tenant_id
      AND i.invited_by = OLD.user_id
      AND i.purpose = 'member_invite'
      AND i.status = 'issued'
    ORDER BY i.id
    FOR UPDATE OF i
  LOOP
    v_now := pg_catalog.clock_timestamp();

    UPDATE public.membership_invitations AS i
       SET status = 'revoked',
           revoked_at = v_now,
           revoked_by = v_actor,
           revocation_reason = v_reason,
           updated_at = v_now
     WHERE i.tenant_id = OLD.tenant_id
       AND i.id = v_inv.id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      OLD.tenant_id,
      v_actor,
      'membership_invitation_revoked',
      'membership_invitation',
      v_inv.id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'automatic', true,
        'trigger_cause', v_trigger_cause,
        'issuer_user_id', OLD.user_id,
        'invitation_id', v_inv.id,
        'email', v_inv.email_normalized,
        'role', v_inv.role::TEXT,
        'staff_role', v_inv.staff_role::TEXT,
        'is_tenant_admin', v_inv.is_tenant_admin,
        'purpose', v_inv.purpose,
        'revoked_at', v_now
      )
    );
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.revoke_invitations_on_admin_loss() IS
  'Trigger function on authz.memberships (AL-2676): revokes open member_invite '
  'invitations issued by an administrator in the same organization whenever '
  'their last live is_tenant_admin membership ends by any path, without '
  'touching other tenants or operator_admin_invite rows.';

ALTER FUNCTION private.revoke_invitations_on_admin_loss() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.revoke_invitations_on_admin_loss()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER authz_memberships_revoke_admin_invitations
  AFTER UPDATE OR DELETE ON authz.memberships
  FOR EACH ROW
  WHEN (OLD.is_active AND OLD.revoked_at IS NULL AND OLD.is_tenant_admin)
  EXECUTE FUNCTION private.revoke_invitations_on_admin_loss();

CREATE FUNCTION private.revoke_invitation_on_issuer_cleared()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_text TEXT;
  v_claims_text TEXT;
  v_actor UUID := NULL;
  v_reason CONSTANT TEXT := 'Issuer account was removed';
  v_now TIMESTAMPTZ;
  v_email TEXT;
BEGIN
  v_actor_text := NULLIF(
    pg_catalog.btrim(COALESCE(pg_catalog.current_setting('request.jwt.claim.sub', true), '')),
    ''
  );
  IF v_actor_text IS NULL THEN
    v_claims_text := NULLIF(
      pg_catalog.btrim(COALESCE(pg_catalog.current_setting('request.jwt.claims', true), '')),
      ''
    );
    IF v_claims_text IS NOT NULL AND v_claims_text IS JSON OBJECT THEN
      v_actor_text := NULLIF(
        pg_catalog.btrim(COALESCE(v_claims_text::JSONB ->> 'sub', '')),
        ''
      );
    END IF;
  END IF;

  IF v_actor_text IS NOT NULL AND pg_catalog.pg_input_is_valid(v_actor_text, 'uuid') THEN
    v_actor := v_actor_text::UUID;
    IF NOT EXISTS (
      SELECT 1
        FROM auth.users AS u
       WHERE u.id = v_actor
         AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL
    ) THEN
      v_actor := NULL;
    END IF;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_email := COALESCE(OLD.email_normalized, public.normalize_email(NEW.email));

  NEW.status := 'revoked';
  NEW.revoked_at := v_now;
  NEW.revoked_by := v_actor;
  NEW.revocation_reason := v_reason;
  NEW.updated_at := v_now;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    NEW.tenant_id,
    v_actor,
    'membership_invitation_revoked',
    'membership_invitation',
    NEW.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'automatic', true,
      'trigger_cause', 'issuer_account_deleted',
      'issuer_user_id', OLD.invited_by,
      'invitation_id', NEW.id,
      'email', v_email,
      'role', NEW.role::TEXT,
      'staff_role', NEW.staff_role::TEXT,
      'is_tenant_admin', NEW.is_tenant_admin,
      'purpose', NEW.purpose,
      'revoked_at', v_now
    )
  );

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.revoke_invitation_on_issuer_cleared() IS
  'BEFORE UPDATE trigger function on public.membership_invitations (AL-2676): '
  'handles auth.users deletion when ON DELETE SET NULL clears invited_by '
  'before authz.memberships ON DELETE CASCADE runs, revoking open '
  'member_invite rows and writing one audit row.';

ALTER FUNCTION private.revoke_invitation_on_issuer_cleared() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.revoke_invitation_on_issuer_cleared()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER membership_invitations_revoke_on_issuer_cleared
  BEFORE UPDATE ON public.membership_invitations
  FOR EACH ROW
  WHEN (
    OLD.invited_by IS NOT NULL
    AND NEW.invited_by IS NULL
    AND OLD.purpose = 'member_invite'
    AND OLD.status = 'issued'
    AND NEW.status = 'issued'
  )
  EXECUTE FUNCTION private.revoke_invitation_on_issuer_cleared();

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
         revocation_reason = v_reason,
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
           revocation_reason = v_reason,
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

CREATE FUNCTION public.tenant_membership_invitations_list(p_tenant_id UUID)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  email TEXT,
  role TEXT,
  staff_role TEXT,
  is_tenant_admin BOOLEAN,
  purpose TEXT,
  delivery_mode TEXT,
  status TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  mail_delivery TEXT,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_assignment UUID;
BEGIN
  v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
  IF v_assignment IS NULL
     OR NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_assignment))) THEN
    RAISE EXCEPTION 'Forbidden: listing invitations requires people.manage_members in this tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT
      i.id,
      i.tenant_id,
      i.email,
      i.role::TEXT,
      i.staff_role::TEXT,
      i.is_tenant_admin,
      i.purpose,
      i.delivery_mode,
      i.status,
      i.expires_at,
      i.created_at,
      CASE
        WHEN r.id IS NULL THEN NULL
        WHEN l.status IN ('sent','delivered') THEN 'sent'
        WHEN l.status = 'bounced' AND l.error_code = 'email.suppressed' THEN 'suppressed'
        WHEN l.status = 'bounced' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'bounce') THEN 'bounced'
        WHEN l.status = 'complained' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'spam') THEN 'spam'
        WHEN l.status = 'suppressed' AND l.error_code = 'do_not_contact' THEN 'do_not_contact'
        WHEN l.status = 'suppressed' THEN 'suppressed'
        WHEN l.status IN ('unknown','submitting') THEN 'uncertain'
        WHEN l.status = 'not_sent' AND l.error_code = 'sender_missing' THEN 'sender_unready'
        WHEN l.status IN ('failed','not_sent') THEN 'not_sent'
        WHEN r.last_error_code = 'invitation_sender_unready' THEN 'sender_unready'
        WHEN r.last_error_code = 'invitation_reissue_required' OR r.status = 'dead_letter' THEN 'not_sent'
        ELSE 'waiting'
      END,
      i.revoked_at,
      i.revocation_reason
    FROM public.membership_invitations AS i
    LEFT JOIN public.workflow_dispatch_requests AS r
      ON r.id = i.dispatch_id AND r.tenant_id = i.tenant_id AND r.subject_id = i.id::text
      AND r.product_area = 'identity' AND r.subject_type = 'membership_invitation'
      AND r.workflow_name = 'membership/invitation.requested'
      AND i.status = 'issued' AND i.purpose = 'member_invite' AND i.delivery_mode = 'email'
    LEFT JOIN public.email_send_logs AS l
      ON l.tenant_id = r.tenant_id AND l.source_kind = 'auth_request' AND l.source_id = i.id
      AND l.purpose = 'auth_invitation'
      AND l.idempotency_key = 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
    WHERE i.tenant_id = p_tenant_id
    ORDER BY i.created_at DESC, i.id;
END;
$$;

COMMENT ON FUNCTION public.tenant_membership_invitations_list(UUID) IS
  'Expand-only non-secret listing of membership invitations for a tenant, '
  'including revoked_at and revocation_reason, callable only by a live staff '
  'assignment holding people.manage_members in an active tenant (AL-2676). '
  'Never exposes selector or verifier_digest.';

ALTER FUNCTION public.tenant_membership_invitations_list(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_membership_invitations_list(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_membership_invitations_list(UUID) TO authenticated;

DO $$
DECLARE
  v_inv RECORD;
  v_now TIMESTAMPTZ;
  v_reason TEXT;
  v_trigger_cause TEXT;
BEGIN
  FOR v_inv IN
    SELECT
      i.id,
      i.tenant_id,
      i.email_normalized,
      i.role,
      i.staff_role,
      i.is_tenant_admin,
      i.purpose,
      i.invited_by
    FROM public.membership_invitations AS i
    WHERE i.purpose = 'member_invite'
      AND i.status = 'issued'
      AND (
        i.invited_by IS NULL
        OR NOT EXISTS (
          SELECT 1
            FROM authz.memberships AS m
           WHERE m.tenant_id = i.tenant_id
             AND m.user_id = i.invited_by
             AND m.is_active
             AND m.revoked_at IS NULL
             AND m.is_tenant_admin
        )
      )
    ORDER BY i.tenant_id, i.id
    FOR UPDATE OF i
  LOOP
    v_now := pg_catalog.clock_timestamp();
    IF v_inv.invited_by IS NULL THEN
      v_reason := 'Issuer account was removed';
      v_trigger_cause := 'migration_cleanup_missing_issuer';
    ELSE
      v_reason := 'Issuer is no longer an active organization administrator';
      v_trigger_cause := 'migration_cleanup_inactive_admin';
    END IF;

    UPDATE public.membership_invitations AS i
       SET status = 'revoked',
           revoked_at = v_now,
           revoked_by = NULL,
           revocation_reason = v_reason,
           updated_at = v_now
     WHERE i.tenant_id = v_inv.tenant_id
       AND i.id = v_inv.id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_inv.tenant_id,
      NULL,
      'membership_invitation_revoked',
      'membership_invitation',
      v_inv.id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'automatic', true,
        'trigger_cause', v_trigger_cause,
        'issuer_user_id', v_inv.invited_by,
        'invitation_id', v_inv.id,
        'email', v_inv.email_normalized,
        'role', v_inv.role::TEXT,
        'staff_role', v_inv.staff_role::TEXT,
        'is_tenant_admin', v_inv.is_tenant_admin,
        'purpose', v_inv.purpose,
        'revoked_at', v_now
      )
    );
  END LOOP;
END;
$$;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
