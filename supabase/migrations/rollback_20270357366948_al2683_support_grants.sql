-- Down for 20270357366948_al2683_support_grants.sql (AL-2683). Reverse 20270357366949 to
-- 20270357366951 first. It stops while a grant is on record: the table is the record of
-- which operator looked into which organization and why.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE authz.support_grants IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.support_grants) THEN
    RAISE EXCEPTION 'Support access was granted. Keep this migration and fix forward.';
  END IF;
END $$;

DROP FUNCTION public.open_support_grants();
DROP FUNCTION public.end_support_access(uuid);
DROP FUNCTION public.open_support_access(uuid, text, integer);
DROP FUNCTION platform.open_support_grants();
DROP FUNCTION platform.end_support_access(uuid);
DROP FUNCTION platform.open_support_access(uuid, text, integer);
DROP FUNCTION private.support_grant_json(authz.support_grants);
DROP FUNCTION private.support_grant_state(authz.support_grants);
DROP TABLE authz.support_grants;

COMMIT;
