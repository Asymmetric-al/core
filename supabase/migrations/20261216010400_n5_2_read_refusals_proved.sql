-- N5 part 2, PR 1c (AL-2671): the organization's read says where refusals
-- were checked.
--
-- Since 20261216010000 a website name is proved ready by a passing
-- refusals observation, and sign_in_ready_at holds that proof's time. An
-- older active name keeps the sign_in_ready_at of the earlier sign-in check,
-- which proved the opposite, so the time alone does not say that the name's
-- sign-in was refused. tenant_guard.read_tenant_domain_onboarding now adds
-- refusals_proved to each name: true when a passing refusals observation is
-- stored for the name's tenant, host and current generation. It reads
-- public.site_domain_proof_evidence, which tenant_guard already selects, and
-- writes nothing. The function keeps its owner (tenant_guard), signature and
-- grants; the field is added to the current definition, and the build stops
-- if the anchor is missing or not unique.
--
-- The way back (no rollback file ships; run by hand before real data):
--   In tenant_guard.read_tenant_domain_onboarding, remove the
--   'refusals_proved' entry with CREATE OR REPLACE from pg_get_functiondef
--   as tenant_guard (on a hosted database, under GRANT CREATE ON SCHEMA
--   tenant_guard TO tenant_guard and SET LOCAL ROLE tenant_guard, then RESET
--   ROLE and REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard). Grants
--   are unchanged throughout. The app reads a missing field as false.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $refusals_read$
DECLARE
  v_anchor constant text := E'''sign_in_ready_at'', d.sign_in_ready_at,';
  v_field constant text := E'\n               ''refusals_proved'', EXISTS (\n'
    '                 SELECT 1\n'
    '                   FROM public.site_domain_proof_evidence AS e\n'
    '                  WHERE e.tenant_id = d.tenant_id\n'
    '                    AND e.host = d.host\n'
    '                    AND e.generation = d.generation\n'
    '                    AND e.proof_step = ''refusals''\n'
    '                    AND e.passed\n'
    '               ),';
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'tenant_guard.read_tenant_domain_onboarding(uuid)'::regprocedure
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole
     AND pg_catalog.pg_get_userbyid(p.proowner) = current_user;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_anchor), 1) IS DISTINCT FROM 2
     OR pg_catalog.strpos(v_definition, 'refusals_proved') <> 0 THEN
    RAISE EXCEPTION 'read_tenant_domain_onboarding: the sign_in_ready_at entry is not found exactly once';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_anchor, v_anchor || v_field);
END $refusals_read$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
