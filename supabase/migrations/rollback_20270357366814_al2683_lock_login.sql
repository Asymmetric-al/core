-- Down for 20270357366814_al2683_lock_login.sql (AL-2683).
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
DROP TABLE private.login_locks;

COMMIT;
