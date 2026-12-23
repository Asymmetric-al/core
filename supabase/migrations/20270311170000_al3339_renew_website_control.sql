-- EXPAND-EXCEPTION: The final REVOKE removes only the temporary CREATE privilege granted to tenant_guard in this transaction. Existing function privileges are unchanged. issue=AL-3339
-- AL-3339 / ISM-18. Renew control of the same unactivated website binding.
-- No release, transfer or provider operation. Keep the host lock, generation,
-- consumed attempts and proof history. The operator must confirm attachment
-- again before any new routing, HTTPS or refusals proof can make it ready.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $renew$
DECLARE
  definition text := pg_catalog.pg_get_functiondef(
    'private.claim_site_domain(uuid,uuid,timestamptz,jsonb)'::regprocedure);
  occupied constant text := 'IF v_existing_host IS NOT NULL THEN';
  insert_name constant text := 'INSERT INTO public.site_domains (';
  returning_name constant text := 'RETURNING * INTO STRICT v_domain;';
  audit_action constant text := $a$'site_domain_claimed'$a$;
  anchor text;
BEGIN
  FOREACH anchor IN ARRAY ARRAY[occupied, insert_name, returning_name, audit_action] LOOP
    IF pg_catalog.array_length(pg_catalog.string_to_array(definition, anchor), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'claim_site_domain: expected one occurrence of %', anchor;
    END IF;
  END LOOP;

  -- The worker has already locked the host, name, Site and pending attempt
  -- and reauthorized the checker. Only a staff TXT check after expiry can
  -- renew. Return the same opaque refusal for every other occupied name.
  definition := pg_catalog.replace(definition, occupied, $body$IF v_existing_host IS NOT NULL THEN
    v_now := pg_catalog.clock_timestamp();
  END IF;
  IF v_existing_host IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.site_domains d
      JOIN public.site_domain_verification_attempts prior
        ON prior.tenant_id = d.tenant_id AND prior.id = d.claim_attempt_id
     WHERE d.host = v_host AND d.tenant_id = p_tenant_id
       AND d.activation_proved_at IS NULL
       AND d.site_id = v_attempt.site_id AND prior.site_id = d.site_id
       AND d.surfaces = v_attempt.surfaces AND prior.surfaces = d.surfaces
       AND d.expected_project = v_attempt.expected_project AND prior.expected_project = d.expected_project
       AND prior.host = d.host AND prior.environment = v_attempt.environment
       AND prior.attempt_status = 'claimed' AND prior.expires_at <= v_now
       AND v_attempt.last_checked_by_kind = 'human'
       AND v_attempt.last_checked_at >= prior.expires_at
       AND COALESCE(p_observed_at, v_now) >= prior.expires_at
       AND v_attempt.expires_at > v_now
  ) THEN$body$);
  definition := pg_catalog.replace(definition, returning_name, returning_name || E'\n  END IF;');
  definition := pg_catalog.replace(definition, insert_name, $body$IF v_existing_host IS NOT NULL THEN
    UPDATE public.site_domains
       SET claim_attempt_id = v_attempt.id, control_proved_at = v_control_at,
           attached_at = NULL, attached_by = NULL, routing_proved_at = NULL,
           https_proved_at = NULL, sign_in_ready_at = NULL
     WHERE tenant_id = p_tenant_id AND host = v_host AND activation_proved_at IS NULL
    RETURNING * INTO STRICT v_domain;
  ELSE
    INSERT INTO public.site_domains ($body$);
  definition := pg_catalog.replace(definition, audit_action,
    $body$CASE WHEN v_existing_host IS NULL THEN 'site_domain_claimed' ELSE 'site_domain_control_renewed' END$body$);
  EXECUTE definition;
END $renew$;

-- A check can have read the old TXT digest before renewal. Its generation
-- still matches, but its result must never count against the new challenge.
-- Workers built before this migration omit the ID. Accept that only on
-- names whose original challenge has never been replaced.
DO $check$
DECLARE
  definition text := pg_catalog.pg_get_functiondef(
    'private.record_site_domain_check(uuid,bigint,timestamptz,text,uuid,uuid,jsonb)'::regprocedure);
  anchor constant text := $a$IF v_step = 'control' THEN$a$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, anchor), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'record_site_domain_check: expected one control branch';
  END IF;
  EXECUTE pg_catalog.replace(definition, anchor, anchor || $body$
      IF (v_evidence ->> 'claimAttemptId') IS DISTINCT FROM v_domain.claim_attempt_id::text
         AND (v_evidence ? 'claimAttemptId' OR EXISTS (
           SELECT 1 FROM public.site_domain_verification_attempts prior
            WHERE prior.tenant_id = p_tenant_id AND prior.host = v_domain.host
              AND prior.attempt_status = 'claimed' AND prior.id <> v_domain.claim_attempt_id
         )) THEN
        RAISE EXCEPTION 'record_site_domain_check: verification attempt changed' USING ERRCODE = '23514';
      END IF;$body$);
END $check$;

-- Use the existing staff Start again action. Project only the current
-- expired challenge, until another attempt for that scope takes its place.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $restart$
DECLARE
  definition text := pg_catalog.pg_get_functiondef(
    'tenant_guard.read_tenant_domain_onboarding(uuid)'::regprocedure);
  status_case constant text := $a$WHEN a.attempt_status = 'pending' AND a.expires_at <= pg_catalog.now() THEN 'expired'$a$;
  include_expired constant text := $a$a.attempt_status = 'expired'$a$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, status_case), 1) IS DISTINCT FROM 2
     OR pg_catalog.array_length(pg_catalog.string_to_array(definition, include_expired), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'read_tenant_domain_onboarding: expected one attempt expiry projection and filter';
  END IF;
  definition := pg_catalog.replace(definition, status_case,
    $body$WHEN a.attempt_status IN ('pending','claimed') AND a.expires_at <= pg_catalog.now() THEN 'expired'$body$);
  EXECUTE pg_catalog.replace(definition, include_expired, $body$a.attempt_status = 'claimed'
         AND a.expires_at <= pg_catalog.now()
         AND EXISTS (
           SELECT 1 FROM public.site_domains d
            WHERE d.tenant_id = a.tenant_id AND d.host = a.host AND d.claim_attempt_id = a.id
              AND d.site_id = a.site_id AND d.activation_proved_at IS NULL
              AND d.surfaces = ARRAY['website'] AND d.expected_project = 'donor'
              AND a.surfaces = d.surfaces AND a.expected_project = d.expected_project
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.site_domain_verification_attempts replacement
            WHERE replacement.tenant_id = a.tenant_id AND replacement.host = a.host
              AND replacement.environment = a.environment AND replacement.site_id = a.site_id
              AND replacement.attempt_status = 'pending'
         )
       )
       OR (
         a.attempt_status = 'expired'$body$);
END $restart$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
