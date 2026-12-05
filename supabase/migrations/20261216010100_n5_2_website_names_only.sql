-- N5 part 2, PR 1b (AL-2671): domain commands are limited to website names.
--
-- Core serves an organization's name only as its public website, so every
-- domain command accepts only surfaces = ARRAY['website'] and
-- expected_project = 'donor', called directly or through its public wrapper:
-- 1. Both first challenges (tenant_guard.start_domain_verification and
--    platform.start_first_domain_verification) refuse any other surfaces with
--    23514, after their own admission and input checks.
-- 2. On an older attempt or name that serves other surfaces, the claim
--    (private.claim_site_domain), both TXT checks
--    (tenant_guard.touch_domain_verification_check and
--    platform.touch_operator_domain_verification_check), attachment
--    (platform.record_domain_attachment), proof recording
--    (private.record_site_domain_check) and activation
--    (private.activate_site_domain) refuse with 23514 before they write.
--    Such rows stay readable and resolvable; nothing here changes them.
-- 3. Both home commands (tenant_guard.designate_home and
--    platform.designate_first_home) keep their admission (staff with
--    sites.manage and a fresh proof; a platform operator) and then always
--    refuse with 42501. Existing home designations are unchanged.
-- Each function keeps its owner, signature and grants; the checks are added
-- to the current definition, and the build stops if an anchor is missing or
-- not unique.
--
-- The way back (no rollback file ships; run by hand before real data):
--   a. Restore tenant_guard.designate_home from 20261201040100 and re-apply
--      the fresh-proof line of 20261205010100, as tenant_guard; restore
--      platform.designate_first_home from 20261201040100, as postgres.
--   b. In each function of items 1 and 2, remove the block that raises
--      'Core serves only website names', with CREATE OR REPLACE as its
--      owner (tenant_guard for the tenant_guard functions, postgres for the
--      others). Grants are unchanged throughout.
--   On a hosted database, where postgres is not a superuser, re-create the
--   three tenant_guard functions in one transaction under GRANT CREATE ON
--   SCHEMA tenant_guard TO tenant_guard and SET LOCAL ROLE tenant_guard,
--   then RESET ROLE and REVOKE CREATE ON SCHEMA tenant_guard FROM
--   tenant_guard.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.add_website_only_check(
  p_signature regprocedure,
  p_anchor text,
  p_check text,
  p_before boolean
) RETURNS void LANGUAGE plpgsql AS $add$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc p
   WHERE p.oid = p_signature
     AND p.prosecdef
     AND pg_catalog.array_length(pg_catalog.string_to_array(p.prosrc, p_anchor), 1) = 2
     AND pg_catalog.strpos(p.prosrc, 'Core serves only website names') = 0;
  EXECUTE pg_catalog.replace(
    v_definition,
    p_anchor,
    CASE WHEN p_before THEN p_check || p_anchor ELSE p_anchor || p_check END
  );
END $add$;

CREATE FUNCTION pg_temp.website_only(p_record text, p_command text)
RETURNS text LANGUAGE sql IMMUTABLE AS $wo$
  SELECT pg_catalog.format(
    E'\n  IF %1$s.surfaces IS DISTINCT FROM ARRAY[''website'']::text[]\n'
    '     OR %1$s.expected_project IS DISTINCT FROM ''donor'' THEN\n'
    '    RAISE EXCEPTION ''%2$s: Core serves only website names'' USING ERRCODE = ''23514'';\n'
    '  END IF;',
    p_record, p_command)
$wo$;

CREATE FUNCTION pg_temp.website_only_input(p_command text)
RETURNS text LANGUAGE sql IMMUTABLE AS $woi$
  SELECT pg_catalog.format(
    E'\n  IF p_surfaces IS DISTINCT FROM ARRAY[''website'']::text[] THEN\n'
    '    RAISE EXCEPTION ''%s: Core serves only website names'' USING ERRCODE = ''23514'';\n'
    '  END IF;',
    p_command)
$woi$;

SELECT pg_temp.add_website_only_check(
  'platform.start_first_domain_verification(uuid,text,uuid,text[],text,text)',
  E'invalid surfaces or Site binding'' USING ERRCODE = ''22023'';\n  END IF;',
  pg_temp.website_only_input('platform'), false);

SELECT pg_temp.add_website_only_check(
  'private.claim_site_domain(uuid,uuid,timestamp with time zone,jsonb)',
  E'\n  UPDATE public.site_domain_verification_attempts',
  pg_temp.website_only('v_attempt', 'claim_site_domain'), true);

SELECT pg_temp.add_website_only_check(
  'platform.touch_operator_domain_verification_check(uuid,uuid)',
  E'\n  UPDATE public.site_domain_verification_attempts',
  pg_temp.website_only('v_attempt', 'platform'), true);

SELECT pg_temp.add_website_only_check(
  'platform.record_domain_attachment(uuid,text,text)',
  E'\n  UPDATE public.site_domains',
  pg_temp.website_only('v_domain', 'platform'), true);

SELECT pg_temp.add_website_only_check(
  'private.record_site_domain_check(uuid,bigint,timestamp with time zone,text,uuid,uuid,jsonb)',
  E'record_site_domain_check: claimed domain not found'' USING ERRCODE = ''P0002'';\n  END IF;',
  pg_temp.website_only('v_domain', 'record_site_domain_check'), false);

SELECT pg_temp.add_website_only_check(
  'private.activate_site_domain(uuid,text,uuid,uuid)',
  E'activate_site_domain: claimed domain not found'' USING ERRCODE = ''P0002'';\n  END IF;',
  pg_temp.website_only('v_domain', 'activate_site_domain'), false);

CREATE OR REPLACE FUNCTION platform.designate_first_home(p_tenant_id uuid, p_host text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RAISE EXCEPTION 'platform: Core does not designate an organization''s name as its home'
    USING ERRCODE = '42501';
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

SELECT pg_temp.add_website_only_check(
  'tenant_guard.start_domain_verification(uuid,text,uuid,text[],text)',
  E'invalid surfaces or Site binding'' USING ERRCODE = ''22023'';\n  END IF;',
  pg_temp.website_only_input('start_domain_verification'), false);

SELECT pg_temp.add_website_only_check(
  'tenant_guard.touch_domain_verification_check(uuid,uuid)',
  E'\n  UPDATE public.site_domain_verification_attempts',
  pg_temp.website_only('v_attempt', 'touch_domain_verification_check'), true);

CREATE OR REPLACE FUNCTION tenant_guard.designate_home(p_tenant_id uuid, p_host text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  RAISE EXCEPTION 'designate_home: Core does not designate an organization''s name as its home'
    USING ERRCODE = '42501';
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
