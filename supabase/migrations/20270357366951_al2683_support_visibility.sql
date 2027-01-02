-- AL-2683 (WP10, ADR-0228, decision 4). An organization's administrators see who from Asym
-- looked in, why and until when, and can end it.
--
-- public.tenant_support_access answers a tenant administrator of the request's own
-- organization, and nobody else, an operator under a grant included. Open grants come
-- first, then the newest earlier ones, fifty in all. It names the operator and gives no
-- address or login of theirs.
--
-- public.end_tenant_support_access is the tenant command that ends one of them early. It
-- takes access away and never gives any: opening stays with platform.open_support_access,
-- behind the operator list and the second factor. An administrator of the grant's own
-- organization may call it, on that organization's request. The grant of another
-- organization is not found. It writes the same audit row as the operators' command, and
-- a second call changes nothing. The guard role gains the grant rows of the organization
-- it has entered, and may write who ended one and when.
--
-- New functions, one policy and the guard role's privileges only.
--
-- Locks: ACCESS EXCLUSIVE on authz.support_grants, for the policy. Each wait is at most
-- five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- CREATE and changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.end_tenant_support_access(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366951.
--
-- Grants: docs/security/function-execute-grants/al-2683-operator-support-access.md.
-- Down: rollback_20270357366951_al2683_support_visibility.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.tenant_support_access(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_is_tenant_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'support access is shown to the organization''s administrators'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(
    (SELECT pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'grant_id', s.id,
                'operator_name', s.operator_name,
                'reason', s.reason,
                'state', s.state,
                'opened_at', s.opened_at,
                'expires_at', s.expires_at,
                'ended_at', s.ended_at)
              ORDER BY (s.state = 'open') DESC, s.opened_at DESC, s.id)
       FROM (
         SELECT g.id, g.reason, g.opened_at, g.expires_at, g.ended_at, st.state,
                (SELECT COALESCE(
                          NULLIF(pg_catalog.btrim(p.display_name), ''),
                          NULLIF(pg_catalog.btrim(p.full_name), ''),
                          NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), ''))
                   FROM public.profiles AS p WHERE p.user_id = g.operator_id) AS operator_name
           FROM authz.support_grants AS g
          CROSS JOIN LATERAL (SELECT private.support_grant_state(g) AS state) AS st
          WHERE g.tenant_id = p_tenant_id
          ORDER BY (st.state = 'open') DESC, g.opened_at DESC, g.id
          LIMIT 50
       ) AS s),
    '[]'::jsonb);
END $$;

CREATE POLICY tenant_guard_isolation ON authz.support_grants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, UPDATE (ended_at, ended_by) ON TABLE authz.support_grants TO tenant_guard;
COMMENT ON TABLE authz.support_grants IS
  'An operator''s read-only, time-boxed access to one organization (ADR-0228). Opened by '
  'platform.open_support_access alone; ended by platform.end_support_access or, for its own '
  'organization, tenant_guard.end_tenant_support_access. Not a membership.';

CREATE FUNCTION tenant_guard.end_tenant_support_access(p_tenant_id uuid, p_grant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_grant authz.support_grants;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  IF v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'support access is ended by the organization''s administrators'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.* INTO v_grant
    FROM authz.support_grants AS g
   WHERE g.id = p_grant_id AND g.tenant_id = v_ctx.tenant_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support access not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_grant.ended_at IS NOT NULL OR v_grant.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object(
      'grant_id', v_grant.id, 'outcome', 'already_over',
      'ended_at', COALESCE(v_grant.ended_at, v_grant.expires_at));
  END IF;

  UPDATE authz.support_grants AS g
     SET ended_at = pg_catalog.clock_timestamp(), ended_by = v_ctx.actor_id
   WHERE g.id = v_grant.id AND g.tenant_id = v_ctx.tenant_id
  RETURNING g.* INTO v_grant;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'support_access_ended', 'support_grant', v_grant.id::text,
          pg_catalog.jsonb_build_object(
            'grant_id', v_grant.id,
            'tenant_id', v_grant.tenant_id,
            'operator_id', v_grant.operator_id,
            'reason', v_grant.reason,
            'opened_at', v_grant.opened_at,
            'expires_at', v_grant.expires_at,
            'ended_at', v_grant.ended_at,
            'ended_by', v_grant.ended_by,
            'assignment_id', v_ctx.assignment_id));
  RETURN pg_catalog.jsonb_build_object(
    'grant_id', v_grant.id, 'outcome', 'ended', 'ended_at', v_grant.ended_at);
END $$;

CREATE FUNCTION public.end_tenant_support_access(p_tenant_id uuid, p_grant_id uuid)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.end_tenant_support_access(p_tenant_id, p_grant_id);
$$;

ALTER FUNCTION public.tenant_support_access(uuid) OWNER TO postgres;
ALTER FUNCTION public.end_tenant_support_access(uuid, uuid) OWNER TO postgres;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.end_tenant_support_access(uuid, uuid) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
REVOKE ALL ON FUNCTION public.tenant_support_access(uuid), public.end_tenant_support_access(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.tenant_support_access(uuid), public.end_tenant_support_access(uuid, uuid)
  TO authenticated;

-- As its owner: hosted postgres is no superuser and can't change these rights.
SET LOCAL ROLE tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.end_tenant_support_access(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_tenant_support_access(uuid, uuid) TO authenticated;
RESET ROLE;

COMMIT;
