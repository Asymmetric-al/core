-- AL-3339 ISM-25b. Return only the batch holding the organization's
-- commit/reverse slot. The predicate matches import_batches_tenant_commit_reverse_uidx.
-- Grants in docs/security/function-execute-grants/al-3339-active-import.md.
-- EXPAND-EXCEPTION: Only the temporary CREATE grant made in this transaction is removed from tenant_guard. issue=AL-3339
--
-- Check begins
-- SELECT to_regprocedure('public.read_active_import()'),
--        to_regprocedure('tenant_guard.read_active_import(uuid)');
-- Check ends
--
-- Down begins
-- BEGIN;
-- DROP FUNCTION public.read_active_import();
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.read_active_import(uuid);
-- RESET ROLE;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_active_import(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_batch_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF tenant_guard.request_assignment_id() IS NULL
     OR v_ctx.role IS DISTINCT FROM 'staff'
     OR v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: active tenant administrator staff assignment is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  SELECT b.id INTO v_batch_id
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND (b.state IN ('committing', 'reversing')
          OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')));

  RETURN pg_catalog.jsonb_build_object('batch_id', v_batch_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_active_import(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.read_active_import(UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_active_import()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_active_import(v_tenant_id);
END;
$$;

ALTER FUNCTION public.read_active_import() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_active_import()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.read_active_import() TO authenticated;

COMMIT;
