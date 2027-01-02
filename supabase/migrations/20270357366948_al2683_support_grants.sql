-- AL-2683 (WP10, ADR-0228, decision 4). An operator's support access is a record of its
-- own, never a membership.
--
-- authz.support_grants holds who may look into which organization, why, who granted it,
-- until when, and when it was ended early. Each visit is a new row, and no command
-- changes an earlier one. Three platform commands use it, each after the shared check of
-- the operator list and the second factor:
--   platform.open_support_access   opens one for the caller, fifteen minutes unless the
--                                  caller says otherwise, sixty at most, with a reason;
--   platform.end_support_access    ends any operator's grant early;
--   platform.open_support_grants   lists the grants that are open now.
-- Opening and ending each write one audit row of the organization. A grant that runs out
-- writes none: its own row says when it ended.
--
-- private.support_grant_state is the one rule for whether a grant still holds. A person
-- who leaves the operator list loses their grants, and joining it again revives none.
--
-- Nothing reads a grant as authority until 20270357366949. New objects only, so apps and
-- database can ship in either order.
--
-- Locks: SHARE ROW EXCLUSIVE on public.tenants, for the foreign key. Each wait is at most
-- five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- CREATE and changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.open_support_grants()') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366948.
--
-- Grants: docs/security/function-execute-grants/al-2683-operator-support-access.md.
-- Down: rollback_20270357366948_al2683_support_grants.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE authz.support_grants (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  operator_id uuid NOT NULL,
  granted_by uuid NOT NULL,
  reason text NOT NULL
    CONSTRAINT support_grants_reason_given CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 500),
  opened_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  ended_by uuid,
  CONSTRAINT support_grants_at_most_an_hour
    CHECK (expires_at > opened_at AND expires_at <= opened_at + interval '60 minutes'),
  CONSTRAINT support_grants_end_recorded
    CHECK ((ended_at IS NULL) = (ended_by IS NULL) AND ended_at >= opened_at)
);
CREATE INDEX support_grants_tenant_idx ON authz.support_grants (tenant_id, opened_at DESC);
CREATE INDEX support_grants_unended_idx ON authz.support_grants (expires_at) WHERE ended_at IS NULL;
ALTER TABLE authz.support_grants OWNER TO postgres;
ALTER TABLE authz.support_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.support_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.support_grants FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE authz.support_grants IS
  'An operator''s read-only, time-boxed access to one organization (ADR-0228). Written by '
  'platform.open_support_access and platform.end_support_access alone. Not a membership.';

CREATE FUNCTION private.support_grant_state(p_grant authz.support_grants)
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_grant.ended_at IS NOT NULL THEN 'ended'
    WHEN p_grant.expires_at <= pg_catalog.statement_timestamp() THEN 'expired'
    WHEN NOT EXISTS (
      SELECT 1 FROM authz.platform_operators AS o
       WHERE o.user_id = p_grant.operator_id AND o.added_at <= p_grant.opened_at
    ) THEN 'withdrawn'
    ELSE 'open'
  END;
$$;

CREATE FUNCTION private.support_grant_json(p_grant authz.support_grants)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'grant_id', p_grant.id,
    'tenant_id', p_grant.tenant_id,
    'operator_id', p_grant.operator_id,
    'reason', p_grant.reason,
    'opened_at', p_grant.opened_at,
    'expires_at', p_grant.expires_at);
$$;

CREATE FUNCTION platform.open_support_access(p_tenant_id uuid, p_reason text, p_minutes integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
  v_now timestamptz;
  v_status text;
  v_grant authz.support_grants;
BEGIN
  IF (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  IF (p_minutes BETWEEN 1 AND 60) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: support access lasts 1 to 60 minutes' USING ERRCODE = '22023';
  END IF;

  -- One operator opens one grant at a time; the operator script waits for it.
  PERFORM 1 FROM authz.platform_operators AS o WHERE o.user_id = v_operator FOR NO KEY UPDATE;
  PERFORM platform.require_operator();

  SELECT t.status INTO v_status FROM public.tenants AS t WHERE t.id = p_tenant_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'active' THEN
    RAISE EXCEPTION 'platform: the organization is not active'
      USING ERRCODE = '55000', HINT = 'ORGANIZATION_NOT_ACTIVE';
  END IF;
  IF EXISTS (
    SELECT 1 FROM authz.support_grants AS g
     WHERE g.operator_id = v_operator AND g.tenant_id = p_tenant_id
       AND private.support_grant_state(g) = 'open'
  ) THEN
    RAISE EXCEPTION 'platform: the operator''s support access to this organization is already open'
      USING ERRCODE = '55000', HINT = 'ALREADY_OPEN';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  INSERT INTO authz.support_grants (tenant_id, operator_id, granted_by, reason, opened_at, expires_at)
  VALUES (p_tenant_id, v_operator, v_operator, v_reason, v_now,
          v_now + pg_catalog.make_interval(mins => p_minutes))
  RETURNING * INTO v_grant;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, v_operator, 'support_access_opened', 'support_grant', v_grant.id::text,
          private.support_grant_json(v_grant) || pg_catalog.jsonb_build_object('granted_by', v_operator));
  RETURN private.support_grant_json(v_grant);
END $$;

CREATE FUNCTION platform.end_support_access(p_grant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_grant authz.support_grants;
BEGIN
  PERFORM 1 FROM authz.platform_operators AS o WHERE o.user_id = v_operator FOR SHARE;
  PERFORM platform.require_operator();

  SELECT g.* INTO v_grant FROM authz.support_grants AS g WHERE g.id = p_grant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: support access not found' USING ERRCODE = 'P0002';
  END IF;
  IF private.support_grant_state(v_grant) IN ('ended', 'expired') THEN
    RETURN private.support_grant_json(v_grant) || pg_catalog.jsonb_build_object(
      'outcome', 'already_over', 'ended_at', COALESCE(v_grant.ended_at, v_grant.expires_at));
  END IF;

  UPDATE authz.support_grants AS g
     SET ended_at = pg_catalog.clock_timestamp(), ended_by = v_operator
   WHERE g.id = p_grant_id
  RETURNING g.* INTO v_grant;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_grant.tenant_id, v_operator, 'support_access_ended', 'support_grant', v_grant.id::text,
          private.support_grant_json(v_grant)
            || pg_catalog.jsonb_build_object('ended_at', v_grant.ended_at, 'ended_by', v_operator));
  RETURN private.support_grant_json(v_grant)
      || pg_catalog.jsonb_build_object('outcome', 'ended', 'ended_at', v_grant.ended_at);
END $$;

CREATE FUNCTION platform.open_support_grants()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RETURN COALESCE(
    (SELECT pg_catalog.jsonb_agg(
              private.support_grant_json(g) || pg_catalog.jsonb_build_object(
                'tenant_name', t.name, 'own', g.operator_id = v_operator)
              ORDER BY g.opened_at DESC, g.id)
       FROM authz.support_grants AS g
       JOIN public.tenants AS t ON t.id = g.tenant_id
      WHERE g.ended_at IS NULL
        AND g.expires_at > pg_catalog.statement_timestamp()
        AND private.support_grant_state(g) = 'open'),
    '[]'::jsonb);
END $$;

CREATE FUNCTION public.open_support_access(p_tenant_id uuid, p_reason text, p_minutes integer DEFAULT 15)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT platform.open_support_access(p_tenant_id, p_reason, p_minutes);
$$;

CREATE FUNCTION public.end_support_access(p_grant_id uuid)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT platform.end_support_access(p_grant_id);
$$;

CREATE FUNCTION public.open_support_grants()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT platform.open_support_grants();
$$;

ALTER FUNCTION private.support_grant_state(authz.support_grants) OWNER TO postgres;
ALTER FUNCTION private.support_grant_json(authz.support_grants) OWNER TO postgres;
ALTER FUNCTION platform.open_support_access(uuid, text, integer) OWNER TO postgres;
ALTER FUNCTION platform.end_support_access(uuid) OWNER TO postgres;
ALTER FUNCTION platform.open_support_grants() OWNER TO postgres;
ALTER FUNCTION public.open_support_access(uuid, text, integer) OWNER TO postgres;
ALTER FUNCTION public.end_support_access(uuid) OWNER TO postgres;
ALTER FUNCTION public.open_support_grants() OWNER TO postgres;
REVOKE ALL ON FUNCTION
  private.support_grant_state(authz.support_grants), private.support_grant_json(authz.support_grants),
  platform.open_support_access(uuid, text, integer), platform.end_support_access(uuid),
  platform.open_support_grants(), public.open_support_access(uuid, text, integer),
  public.end_support_access(uuid), public.open_support_grants()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  platform.open_support_access(uuid, text, integer), platform.end_support_access(uuid),
  platform.open_support_grants(), public.open_support_access(uuid, text, integer),
  public.end_support_access(uuid), public.open_support_grants()
  TO authenticated;

COMMIT;
