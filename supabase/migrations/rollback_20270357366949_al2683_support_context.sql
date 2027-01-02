-- Down for 20270357366949_al2683_support_context.sql (AL-2683). Reverse 20270357366950 and
-- 20270357366951 first. authz.current_tenant_id() returns to its text of 20261119135300,
-- unless a later migration replaced it: then this stops.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.current_tenant_id()')
       AND pg_catalog.md5(p.prosrc) = 'e6d822575434343c3b2d9f8761809a7e'
       AND p.proowner = 'postgres'::pg_catalog.regrole
       AND NOT p.prosecdef) THEN
    RAISE EXCEPTION 'al2683: authz.current_tenant_id() is not as 20270357366949 left it' USING ERRCODE = '55000';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION authz.current_tenant_id()
RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT a.tenant_id FROM authz.request_assignment() AS a;
$$;

DROP FUNCTION public.current_support_access();
DROP FUNCTION authz.support_read();
DROP FUNCTION authz.support_grant_selected();
DROP FUNCTION authz.request_support_grant();

COMMIT;
