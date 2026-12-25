-- EXPAND-EXCEPTION: The function REVOKEs clear default grants of the three functions this file creates, before the callers are granted by name. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. No existing function, table or grant changes. issue=AL-3339
-- AL-3339 (ISM-49): read the shared Eve model-policy versions older than the
-- catalog, so that a platform operator can evaluate or activate one of them.
--
-- public.read_eve_model_policy_catalog lists only the newest platform versions
-- (30 by default, at most 100). An eval-passed version behind 30 newer drafts
-- could not be activated, and an older draft could not be evaluated.
--
-- public.read_eve_model_policy_versions calls the tenant_guard function of the
-- same name. That one opens with tenant_guard.begin_eve_operator_command, as
-- the catalog does: a platform operator on an aal2 session who administers the
-- organization. It then reads private.eve_model_policy_versions: the platform
-- versions below p_before_version, newest first, at most p_limit rows (1 to
-- 100, 30 when null), each in the shape of a catalog row. The page is keyed on
-- the version, so newer drafts never make it skip or repeat a row. A null
-- p_before_version reads nothing.
--
-- Grants: docs/security/function-execute-grants/al-3339-ism-49-eve-model-policy-versions.md.
-- The release before this one never calls the new functions.
-- Locks: catalog only. No table is changed, and no row is read or written.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- CREATE FUNCTION (42723) and changes nothing. It has committed when this
-- read-only check is true:
--   SELECT pg_catalog.to_regprocedure('public.read_eve_model_policy_versions(uuid,integer,integer)') IS NOT NULL;
--
-- Down: rollback_20270357369000_al3339_eve_model_policy_versions.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.eve_model_policy_versions(
  p_before_version INTEGER,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.version DESC),
    '[]'::JSONB
  )
    FROM (
      SELECT id, scope_type, tenant_id, version, status, previous_policy_id,
             policy, policy_hash, eval_status, eval_summary, evaluated_at,
             activated_at, created_by_profile_id, created_at, updated_at
        FROM public.eve_model_policies
       WHERE scope_type = 'platform'
         AND tenant_id IS NULL
         AND version < p_before_version
       ORDER BY version DESC
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100)
    ) AS p;
$$;

ALTER FUNCTION private.eve_model_policy_versions(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_model_policy_versions(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_model_policy_versions(INTEGER, INTEGER) TO tenant_guard;

CREATE FUNCTION tenant_guard.read_eve_model_policy_versions(
  p_tenant_id UUID,
  p_before_version INTEGER,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN private.eve_model_policy_versions(p_before_version, p_limit);
END;
$$;

CREATE FUNCTION public.read_eve_model_policy_versions(
  p_tenant_id UUID,
  p_before_version INTEGER,
  p_limit INTEGER
) RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_eve_model_policy_versions(p_tenant_id, p_before_version, p_limit);
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.read_eve_model_policy_versions(UUID, INTEGER, INTEGER),
  public.read_eve_model_policy_versions(UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.read_eve_model_policy_versions(UUID, INTEGER, INTEGER),
  public.read_eve_model_policy_versions(UUID, INTEGER, INTEGER)
  TO authenticated;

ALTER FUNCTION public.read_eve_model_policy_versions(UUID, INTEGER, INTEGER) OWNER TO postgres;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.read_eve_model_policy_versions(UUID, INTEGER, INTEGER) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
