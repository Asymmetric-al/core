-- Down for 20270357366837_al2683_close_account.sql (AL-2683).
-- It stops once an account was closed: a closure can't be undone, and its owner's next
-- call and the deletion of the login still need the record.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.account_closures IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.account_closures) THEN
    RAISE EXCEPTION 'An account was closed. Keep this migration and fix forward.';
  END IF;
END $$;

DROP FUNCTION public.close_account(uuid, uuid);
DROP FUNCTION public.prove_closure_code(uuid, uuid, bytea);
DROP FUNCTION public.issue_closure_code(uuid, uuid, bytea);
DROP FUNCTION private.login_session_is_live(uuid, uuid);
DROP TABLE private.closure_codes;
DROP TABLE private.account_closures;

COMMIT;
