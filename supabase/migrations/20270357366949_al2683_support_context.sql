-- AL-2683 (WP10, ADR-0228, decision 5). A support grant is a request context of its own.
--
-- The assignment header names the grant, as it names a membership for a member.
-- authz.request_support_grant() resolves it only when the request names it and its
-- organization, the grant is the caller's and still open, the organization is active and
-- the caller is on the operator list. Each request asks again, so a grant that ran out,
-- was ended or lost its operator admits nothing at the next one.
--
-- authz.current_tenant_id() gains the grant's organization as a second answer, used only
-- when no membership resolved. A grant's id is no membership's id, so a request acts
-- under one or the other and never both, and a grant that is over doesn't fall back to a
-- membership of the same person.
--
-- No membership check changes: authz.request_assignment(), assignment_is(), staff_read(),
-- has_staff_membership(), has_membership(), assignment_holds() and the command preamble
-- all still ask for a membership and refuse a grant. So do the definer readers that
-- call them, those of worker identity and member care among them. What admits a grant is
-- authz.support_read(), which the read policies of 20270357366950 call, and which also
-- asks for the session's second factor. field_policies, which holds no record of a
-- person, asks for the organization alone, and so admits a grant without it: a helper
-- behind the request's tenant may not read the token beyond its subject.
--
-- public.current_support_access() tells the server which grant the request resolved to,
-- with the one read-only bundle a grant carries.
--
-- The running release never names a grant, so for it current_tenant_id() answers as before.
--
-- Locks: none on a table.
--
-- It stops first if authz.current_tenant_id() is not the text it replaces.
--
-- Recovery. This file runs in one transaction. A second run stops at that check and
-- changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.current_support_access()') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366949.
--
-- Grants: docs/security/function-execute-grants/al-2683-operator-support-access.md.
-- Down: rollback_20270357366949_al2683_support_context.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.current_tenant_id()')
       AND pg_catalog.md5(p.prosrc) = '45ef0e6c02da6187eac38d86e33b2c92'
       AND p.proowner = 'postgres'::pg_catalog.regrole
       AND NOT p.prosecdef) THEN
    RAISE EXCEPTION 'al2683: authz.current_tenant_id() is not as 20261119135300 left it' USING ERRCODE = '55000';
  END IF;
END $check$;

CREATE FUNCTION authz.request_support_grant(
  OUT grant_id uuid, OUT tenant_id uuid, OUT operator_id uuid, OUT expires_at timestamptz)
LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_tenant uuid := authz.request_tenant_id();
  v_named uuid := authz.request_assignment_id();
BEGIN
  IF v_user IS NULL OR v_tenant IS NULL OR v_named IS NULL THEN
    RETURN;
  END IF;
  SELECT g.id, g.tenant_id, g.operator_id, g.expires_at
    INTO grant_id, tenant_id, operator_id, expires_at
    FROM authz.support_grants AS g
    JOIN public.tenants AS t ON t.id = g.tenant_id AND t.status = 'active'
   WHERE g.id = v_named
     AND g.tenant_id = v_tenant
     AND g.operator_id = v_user
     AND private.support_grant_state(g) = 'open';
END $$;

CREATE FUNCTION authz.support_grant_selected()
RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT g.grant_id IS NOT NULL FROM authz.request_support_grant() AS g;
$$;

CREATE FUNCTION authz.support_read()
RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT g.grant_id IS NOT NULL AND authz.caller_is_verified_operator()
    FROM authz.request_support_grant() AS g;
$$;

CREATE OR REPLACE FUNCTION authz.current_tenant_id()
RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(a.tenant_id, (SELECT g.tenant_id FROM authz.request_support_grant() AS g))
    FROM authz.request_assignment() AS a;
$$;

CREATE FUNCTION public.current_support_access()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'kind', 'operator_support',
           'grant_id', g.grant_id,
           'tenant_id', g.tenant_id,
           'operator_id', g.operator_id,
           'expires_at', g.expires_at,
           'capabilities', pg_catalog.jsonb_build_array('admin.dashboard.access', 'admin.reports.view'))
    FROM authz.request_support_grant() AS g
   WHERE g.grant_id IS NOT NULL AND authz.caller_is_verified_operator();
$$;

COMMENT ON FUNCTION authz.support_grant_selected() IS
  'Whether the request names an open support grant of its caller, whatever the session''s '
  'second factor. To close a read, never to admit one: authz.support_read() admits.';
COMMENT ON FUNCTION authz.support_read() IS
  'Whether the request acts under an operator''s open support grant, with a second factor (ADR-0228). For read '
  'policies of the allowed tables alone; no write policy and no command may call it.';

ALTER FUNCTION authz.request_support_grant() OWNER TO postgres;
ALTER FUNCTION authz.support_grant_selected() OWNER TO postgres;
ALTER FUNCTION authz.support_read() OWNER TO postgres;
ALTER FUNCTION public.current_support_access() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.request_support_grant(), authz.support_grant_selected(),
  authz.support_read(), public.current_support_access()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- The same callers as authz.request_assignment(), which current_tenant_id() calls beside it.
GRANT EXECUTE ON FUNCTION authz.request_support_grant(), authz.support_grant_selected(), authz.support_read()
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_support_access() TO authenticated;

COMMIT;
