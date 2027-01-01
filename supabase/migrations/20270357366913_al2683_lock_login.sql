-- AL-2683 (WP10, ADR-0239, decision 6). A platform operator locks a compromised login.
--
-- platform.lock_login is an operator's command: it needs the operator list, a session
-- with the second factor and a reason. It ends the login's sessions at once and owes a
-- ban at the auth server (20270357366910). A ban, not a deletion: the login, its
-- profile, links and memberships all stay. Until the ban is through, the login can
-- sign in again, so the server carries it out straight away and the obligation stays
-- open until the database sees the ban.
--
-- An operator can't lock their own login, so a lock always leaves an operator.
--
-- The shared operator check now requires the current Auth session and an
-- unlocked login. It keeps the operator list, second factor and grants.
-- A ban pending at Auth must not leave an operator command available.
--
-- An Eve command or read doesn't call that check. It opens with
-- tenant_guard.begin_eve_operator_command, as the guard role, which may not read
-- private.login_locks. The opening already calls private.lock_platform_operator_row,
-- a postgres-owned definer that the guard may execute, for the caller's row on the
-- operator list. That function now also refuses a locked login, with the refusal of
-- the shared check. The opening, every owner and every grant stay as they are.
--
-- The 29 eve_admin_select policies open no command: a direct SELECT asks only
-- authz.caller_is_verified_operator(). That function is now false for a locked login
-- too, so its live session reads no Eve row. Its owner, marks and grants stay.
--
-- Locks: SHARE ROW EXCLUSIVE on auth.users, for the foreign key. Each wait is at most
-- five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- CREATE TABLE and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.lock_login(uuid,text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366913.
--
-- Grants: docs/security/function-execute-grants/al-2683-identity-lifecycle.md.
-- Down: rollback_20270357366913_al2683_lock_login.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.login_locks (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  operator_id uuid NOT NULL,
  reason text NOT NULL CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 500),
  locked_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX login_locks_user_idx ON private.login_locks (user_id);
ALTER TABLE private.login_locks OWNER TO postgres;
ALTER TABLE private.login_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.login_locks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.login_locks FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc AS p
       WHERE p.oid = 'platform.require_operator()'::pg_catalog.regprocedure)
       IS DISTINCT FROM 'f0535ef4b29f676f47f976f9cba47070' THEN
    RAISE EXCEPTION 'Unexpected operator check. Review the active definition before migrating.';
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc AS p
       WHERE p.oid = 'private.lock_platform_operator_row(uuid)'::pg_catalog.regprocedure)
       IS DISTINCT FROM '4814072dad3ceb6ad59977acaae69a44' THEN
    RAISE EXCEPTION 'Unexpected operator row lock. Review the active definition before migrating.';
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc AS p
       WHERE p.oid = 'authz.caller_is_verified_operator()'::pg_catalog.regprocedure)
       IS DISTINCT FROM '0cd5af22b8f5b47c551f10993b345908' THEN
    RAISE EXCEPTION 'Unexpected Eve row predicate. Review the active definition before migrating.';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION platform.require_operator()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_actor UUID := tenant_guard.caller_id();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'platform: a platform command needs a signed-in caller'
      USING ERRCODE = '42501';
  END IF;

  IF NOT COALESCE(platform.caller_on_operator_list(), false) THEN
    RAISE EXCEPTION 'platform: the caller is not a platform operator'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'platform: a platform command needs a session verified with a second factor'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM private.login_locks AS l WHERE l.user_id = v_actor) THEN
    RAISE EXCEPTION 'platform: a live operator session is required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.login_session_is_live(v_actor, private.staff_request_session_id()) THEN
    RAISE EXCEPTION 'platform: a live operator session is required'
      USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  RETURN v_actor;
END;
$$;

CREATE OR REPLACE FUNCTION private.lock_platform_operator_row(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET lock_timeout TO '5s'
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = p_user_id
      FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: the caller is not a platform operator'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM private.login_locks AS l WHERE l.user_id = p_user_id) THEN
    RAISE EXCEPTION 'platform: a live operator session is required' USING ERRCODE = '42501';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION authz.caller_is_verified_operator()
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(private.is_platform_operator(auth.uid()), false)
     AND COALESCE(auth.jwt() ->> 'aal', '') = 'aal2'
     AND NOT EXISTS (SELECT 1 FROM private.login_locks AS l WHERE l.user_id = auth.uid());
$$;

-- False for a login that the auth server has deleted.
CREATE FUNCTION private.login_exists(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = p_user_id AND pg_catalog.to_jsonb(u) ->> 'deleted_at' IS NULL);
$$;

CREATE FUNCTION platform.lock_login(p_user_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
  v_lock uuid;
  v_outcome jsonb;
BEGIN
  IF (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  -- No two operators may remove one another's access in the same instant.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('platform.lock_login', 0));
  PERFORM 1 FROM authz.platform_operators AS o WHERE o.user_id = v_operator FOR SHARE;
  PERFORM platform.require_operator();
  IF p_user_id = v_operator THEN
    RAISE EXCEPTION 'platform: an operator can''t lock their own login' USING ERRCODE = '42501';
  END IF;
  IF NOT private.login_exists(p_user_id) THEN
    RAISE EXCEPTION 'platform: login not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO private.login_locks (user_id, operator_id, reason)
  VALUES (p_user_id, v_operator, v_reason) RETURNING id INTO v_lock;
  PERFORM private.end_login_sessions(p_user_id);
  v_outcome := pg_catalog.jsonb_build_object(
    'outcome', 'lock_recorded',
    'user_id', p_user_id,
    'lock_id', v_lock,
    'login_obligation_id', private.owe_login(p_user_id, 'ban_login', 'lock', v_lock));
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (NULL, v_operator, 'login_locked', 'login', p_user_id::text,
          v_outcome || pg_catalog.jsonb_build_object('operator_user_id', v_operator, 'reason', v_reason));
  RETURN v_outcome;
END $$;

CREATE FUNCTION public.lock_login(p_user_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT platform.lock_login(p_user_id, p_reason);
$$;

ALTER FUNCTION private.login_exists(uuid) OWNER TO postgres;
ALTER FUNCTION platform.lock_login(uuid, text) OWNER TO postgres;
ALTER FUNCTION public.lock_login(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.login_exists(uuid), platform.lock_login(uuid, text), public.lock_login(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION platform.lock_login(uuid, text), public.lock_login(uuid, text) TO authenticated;

COMMIT;
