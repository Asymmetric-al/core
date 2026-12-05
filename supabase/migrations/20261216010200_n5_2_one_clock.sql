-- N5 part 2, PR 1c (AL-2671): one clock orders the checks of a name.
--
-- The start of a domain check is issued by the database. The app asks for it
-- before its first outbound request and passes that one value as
-- p_observed_at for every observation of the check, so the order of two
-- checks is the order the database issued their starts, whatever the clocks
-- of the app servers that ran them.
--
-- 1. public.issue_domain_check_start() returns pg_catalog.clock_timestamp().
--    It reads no table. SECURITY INVOKER, empty search path, owner postgres,
--    EXECUTE for service_role alone (the client that records the check).
-- 2. private.record_site_domain_check refuses a supplied time ahead of the
--    database's own clock at the moment it checks (clock_timestamp(), the
--    clock it already stamps a check with when none is supplied), with
--    23514 and no allowance: a time the database issued earlier is never
--    ahead of it. The 2 minute floor, the tie rule (a pass tied with the
--    step's last failure is refused, so the failure is the latest) and the
--    caps at the transaction's time stay. It keeps its owner (postgres),
--    signature and grant; only that comparison changes, and the build stops
--    if it is not found exactly once.
--
-- Between this migration and the deploy, the older build stamps its own
-- clock at a check's entry: a stamp still ahead of the database when the
-- check records is refused, the check answers 409 PROOF_RECORD_FAILED and
-- records nothing. The new build without this migration answers 503 and
-- sends no request.
--
-- The way back (no rollback file ships; run by hand before real data):
--   a. In private.record_site_domain_check, as postgres, put back
--      "p_observed_at > v_now + INTERVAL '5 seconds' THEN" in place of
--      "p_observed_at > pg_catalog.clock_timestamp() THEN" with CREATE OR
--      REPLACE from pg_get_functiondef; its EXECUTE grant to tenant_guard
--      alone stays.
--   b. Once no build that asks for it serves:
--      DROP FUNCTION public.issue_domain_check_start();

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.issue_domain_check_start()
RETURNS timestamptz
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.clock_timestamp()
$$;
ALTER FUNCTION public.issue_domain_check_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_domain_check_start() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_domain_check_start() TO service_role;

CREATE FUNCTION pg_temp.replace_once(
  p_signature regprocedure,
  p_old text,
  p_new text
) RETURNS void LANGUAGE plpgsql AS $replace$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = p_signature
     AND p.prosecdef
     AND p.proowner = 'postgres'::regrole
     AND pg_catalog.array_length(pg_catalog.string_to_array(p.prosrc, p_old), 1) = 2
     AND pg_catalog.strpos(p.prosrc, p_new) = 0;
  EXECUTE pg_catalog.replace(v_definition, p_old, p_new);
END $replace$;

SELECT pg_temp.replace_once(
  'private.record_site_domain_check(uuid,bigint,timestamp with time zone,text,uuid,uuid,jsonb)',
  E'p_observed_at > v_now + INTERVAL ''5 seconds'' THEN',
  E'p_observed_at > pg_catalog.clock_timestamp() THEN');

NOTIFY pgrst, 'reload schema';
COMMIT;
