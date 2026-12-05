-- N5 part 2, PR 1c (AL-2671): a first challenge resumes only a website name.
--
-- Both first challenges (tenant_guard.start_domain_verification and
-- platform.start_first_domain_verification) resume a live pending attempt
-- for the same host, Site and surfaces instead of starting a new one. Since
-- 20261216010100 they refuse any surfaces but ARRAY['website'] in their
-- input, but the resumed attempt's own stored project was never checked, so
-- a live website attempt for another project was resumed. Each now refuses
-- that attempt with 23514 (Core serves only website names) before it
-- writes, as the claim and both TXT checks do, and the attempt is left
-- unchanged. Each function keeps its owner, signature and grants; the check
-- is added to the current definition after the resume condition, and the
-- build stops if the anchor is missing or not unique.
--
-- The way back (no rollback file ships; run by hand before real data):
--   In each function, remove the block that follows
--   "AND p_surfaces @> v_existing.surfaces THEN" and raises
--   'Core serves only website names', with CREATE OR REPLACE from
--   pg_get_functiondef as its owner: tenant_guard for
--   tenant_guard.start_domain_verification (on a hosted database, under
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard and SET LOCAL ROLE
--   tenant_guard, then RESET ROLE and REVOKE CREATE ON SCHEMA tenant_guard
--   FROM tenant_guard), postgres for platform.start_first_domain_verification.
--   Grants are unchanged throughout.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $platform_resume$
DECLARE
  v_anchor constant text := E'AND p_surfaces @> v_existing.surfaces THEN';
  v_check constant text := pg_catalog.format(
    E'\n      IF v_existing.surfaces IS DISTINCT FROM ARRAY[''website'']::text[]\n'
    '         OR v_existing.expected_project IS DISTINCT FROM ''donor'' THEN\n'
    '        RAISE EXCEPTION ''%s: Core serves only website names'' USING ERRCODE = ''23514'';\n'
    '      END IF;',
    'platform');
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'platform.start_first_domain_verification(uuid,text,uuid,text[],text,text)'::regprocedure
     AND p.prosecdef
     AND p.proowner = 'postgres'::regrole
     AND pg_catalog.pg_get_userbyid(p.proowner) = current_user;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_anchor), 1) IS DISTINCT FROM 2
     OR pg_catalog.strpos(v_definition, 'v_existing.expected_project') <> 0 THEN
    RAISE EXCEPTION 'start_first_domain_verification: the resume condition is not found exactly once';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_anchor, v_anchor || v_check);
END $platform_resume$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $guard_resume$
DECLARE
  v_anchor constant text := E'AND p_surfaces @> v_existing.surfaces THEN';
  v_check constant text := pg_catalog.format(
    E'\n      IF v_existing.surfaces IS DISTINCT FROM ARRAY[''website'']::text[]\n'
    '         OR v_existing.expected_project IS DISTINCT FROM ''donor'' THEN\n'
    '        RAISE EXCEPTION ''%s: Core serves only website names'' USING ERRCODE = ''23514'';\n'
    '      END IF;',
    'start_domain_verification');
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'tenant_guard.start_domain_verification(uuid,text,uuid,text[],text)'::regprocedure
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole
     AND pg_catalog.pg_get_userbyid(p.proowner) = current_user;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_anchor), 1) IS DISTINCT FROM 2
     OR pg_catalog.strpos(v_definition, 'v_existing.expected_project') <> 0 THEN
    RAISE EXCEPTION 'start_domain_verification: the resume condition is not found exactly once';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_anchor, v_anchor || v_check);
END $guard_resume$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
