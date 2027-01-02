-- Down for 20270357366913_al2683_lock_login.sql (AL-2683).
-- It stops while a lock is on record: the table is the record of who was locked and why,
-- and a ban that is still owed would be lost with it. A ban at the auth server stays.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.login_locks IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.login_locks) THEN
    RAISE EXCEPTION 'A login was locked. Keep this migration and fix forward.';
  END IF;
END $$;

DROP FUNCTION public.lock_login(uuid, text);
DROP FUNCTION platform.lock_login(uuid, text);
DROP FUNCTION private.login_exists(uuid);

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
     AND COALESCE(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

DROP TABLE private.login_locks;

COMMIT;
