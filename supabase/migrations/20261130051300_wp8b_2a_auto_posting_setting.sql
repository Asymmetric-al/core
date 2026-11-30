-- AL-2681 (WP8b PR 2a, M4 Phase A; plan line 431): auto-posting setting on
-- public.contribution_approval_policies (default OFF, monotonic version) and
-- its caller-token human command tenant_guard.set_auto_posting_enabled /
-- public.set_auto_posting_enabled (contributions.manage_settings, reason 3-500,
-- SHA-256 digest-only command log). The auto-posting worker and money_due_work
-- wiring land in Phase B after WP8c PR 1 merges (Coordinator Ruling 2).
--
-- Locks, taken first and held to COMMIT:
--   ACCESS EXCLUSIVE on public.contribution_approval_policies (columns + check).
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- ADD COLUMN auto_posting_enabled (42701).
-- This file has committed when this read-only check returns true:
--   SELECT to_regprocedure('public.set_auto_posting_enabled(uuid,boolean,text)') IS NOT NULL AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261130051300.
--
-- Down (operator last resort, in one transaction; refuses with 55000 while any
-- organization has auto_posting_enabled = true):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.contribution_approval_policies IN ACCESS EXCLUSIVE MODE;
--   DO $$ BEGIN
--     IF EXISTS (
--       SELECT 1
--         FROM public.contribution_approval_policies
--        WHERE auto_posting_enabled
--     ) THEN
--       RAISE EXCEPTION 'Down of 20261130051300 refused: auto_posting_enabled is true for at least one organization'
--         USING ERRCODE = '55000';
--     END IF;
--   END $$;
--   DROP TRIGGER contribution_approval_policies_auto_posting_version_guard
--     ON public.contribution_approval_policies;
--   DROP FUNCTION private.contribution_approval_policies_auto_posting_version_guard();
--   DROP FUNCTION public.set_auto_posting_enabled(uuid, boolean, text);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.set_auto_posting_enabled(uuid, boolean, text);
--   RESET ROLE;
--   REVOKE SELECT (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by),
--          INSERT (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by),
--          UPDATE (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by)
--     ON TABLE public.contribution_approval_policies FROM tenant_guard;
--   ALTER TABLE public.contribution_approval_policies
--     DROP CONSTRAINT contribution_approval_policies_auto_posting_version_check,
--     DROP COLUMN auto_posting_updated_by,
--     DROP COLUMN auto_posting_updated_at,
--     DROP COLUMN auto_posting_version,
--     DROP COLUMN auto_posting_enabled;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.contribution_approval_policies IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.contribution_approval_policies
  ADD COLUMN auto_posting_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN auto_posting_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN auto_posting_updated_at TIMESTAMPTZ,
  ADD COLUMN auto_posting_updated_by UUID;

ALTER TABLE public.contribution_approval_policies
  ADD CONSTRAINT contribution_approval_policies_auto_posting_version_check
  CHECK (auto_posting_version > 0) NOT VALID;

ALTER TABLE public.contribution_approval_policies
  VALIDATE CONSTRAINT contribution_approval_policies_auto_posting_version_check;

CREATE FUNCTION private.contribution_approval_policies_auto_posting_version_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.auto_posting_enabled IS TRUE THEN
      RAISE EXCEPTION 'auto_posting_insert_enabled_refused'
        USING ERRCODE = '23514',
              DETAIL = 'Automatic posting cannot be enabled on insert; create the row off and enable it through the command update.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.auto_posting_version < OLD.auto_posting_version THEN
    RAISE EXCEPTION 'auto_posting_version_cannot_decrease'
      USING ERRCODE = '23514',
            DETAIL = 'auto_posting_version is strictly monotonic.';
  END IF;

  IF NEW.auto_posting_enabled IS DISTINCT FROM OLD.auto_posting_enabled THEN
    IF NEW.auto_posting_version <= OLD.auto_posting_version THEN
      NEW.auto_posting_version := OLD.auto_posting_version + 1;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.contribution_approval_policies_auto_posting_version_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.contribution_approval_policies_auto_posting_version_guard()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER contribution_approval_policies_auto_posting_version_guard
  BEFORE INSERT OR UPDATE ON public.contribution_approval_policies
  FOR EACH ROW
  EXECUTE FUNCTION private.contribution_approval_policies_auto_posting_version_guard();

GRANT SELECT (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by),
      INSERT (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by),
      UPDATE (auto_posting_enabled, auto_posting_version, auto_posting_updated_at, auto_posting_updated_by)
  ON TABLE public.contribution_approval_policies TO tenant_guard;

CREATE FUNCTION tenant_guard.set_auto_posting_enabled(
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
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_before_enabled BOOLEAN;
  v_before_version INTEGER;
  v_next_version INTEGER;
  v_changed BOOLEAN;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'auto_posting_enabled_required'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'auto_posting_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.contribution_approval_policies (tenant_id, updated_by)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id)
  ON CONFLICT (tenant_id) DO NOTHING;

  SELECT p.auto_posting_enabled, p.auto_posting_version
    INTO v_before_enabled, v_before_version
    FROM public.contribution_approval_policies AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     FOR UPDATE;

  v_changed := v_before_enabled IS DISTINCT FROM p_enabled;
  v_next_version := CASE WHEN v_changed THEN v_before_version + 1 ELSE v_before_version END;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.contribution_approval_policies AS p
     SET auto_posting_enabled = p_enabled,
         auto_posting_version = v_next_version,
         auto_posting_updated_at = v_now,
         auto_posting_updated_by = v_ctx.actor_id,
         updated_at = v_now,
         updated_by = v_ctx.actor_id
   WHERE p.tenant_id = v_ctx.tenant_id;

  v_payload := pg_catalog.jsonb_build_object(
    'enabled', p_enabled,
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.auto_posting.set_enabled',
    'contribution_approval_policy',
    v_ctx.tenant_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'auto_posting_enabled', p_enabled,
      'auto_posting_version', v_next_version,
      'changed', v_changed
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'auto_posting_setting_updated',
    'contribution_approval_policy',
    v_ctx.tenant_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'before_enabled', v_before_enabled,
      'after_enabled', p_enabled,
      'version', v_next_version,
      'changed', v_changed,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'auto_posting_enabled', p_enabled,
    'auto_posting_version', v_next_version,
    'changed', v_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_auto_posting_enabled(UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_auto_posting_enabled(UUID, BOOLEAN, TEXT)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.set_auto_posting_enabled(UUID, BOOLEAN, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_auto_posting_enabled(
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
  SELECT tenant_guard.set_auto_posting_enabled(p_tenant_id, p_enabled, p_reason);
$$;

ALTER FUNCTION public.set_auto_posting_enabled(UUID, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_auto_posting_enabled(UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_auto_posting_enabled(UUID, BOOLEAN, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
