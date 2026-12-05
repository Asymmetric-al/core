-- N5 part 2, PR 1b (AL-2671): a website name is proved ready by its tested
-- refusals. Expand only: proof 5 (sign_in_ready_at, its two constraints, the
-- generated state and the timestamp order of 20261125010000) stays.
--
-- 1. site_domain_proof_evidence.proof_step admits 'refusals'. Old rows stay.
-- 2. private.record_site_domain_check takes 'refusals' in place of
--    'sign_in_ready': a passing refusals observation sets sign_in_ready_at,
--    a failure clears it while the name is not active, and a new
--    'sign_in_ready' observation is refused (22023). An observation time
--    more than 5 seconds ahead or more than 2 minutes behind the database's
--    time is refused (23514). The observation is stored with the time the
--    check supplied (or, with none, the database's clock at the call), and
--    the per-step back-dating refusal compares those times, so of two
--    checks the later-stamped one outranks the other whatever the app
--    server's clock, and a newer observed failure outranks an older success
--    that commits later. A pass with the same time as the
--    step's last failure is refused, so a failure wins a tie. The name's
--    proof columns take the supplied time capped at the database's time.
-- 3. private.activate_site_domain reads the latest 'refusals' observation and
--    never 'sign_in_ready', so old login-ready evidence cannot activate a
--    name. Of two observations of a step with the same time, the failure
--    is the latest. Each observation time is capped at activation's own
--    time before it is compared. tenant_guard.activate_domain calls it
--    unchanged.
-- 4. sign_in_ready_at is cleared on every name not yet active, so no name
--    stays ready on old evidence. Active names keep theirs.
-- Both functions keep their owner (postgres), signature and grants.
--
-- The way back (no rollback file ships; run by hand before real data):
--   a. Restore private.record_site_domain_check and
--      private.activate_site_domain from 20261201040100 with CREATE OR
--      REPLACE, as postgres; their EXECUTE grant to tenant_guard alone stays.
--   b. DELETE FROM public.site_domain_proof_evidence
--        WHERE proof_step = 'refusals';
--   c. ALTER TABLE public.site_domain_proof_evidence
--        DROP CONSTRAINT site_domain_proof_evidence_proof_step_check,
--        ADD CONSTRAINT site_domain_proof_evidence_proof_step_check
--        CHECK (proof_step IN ('control', 'attachment', 'routing', 'https',
--          'sign_in_ready', 'activation'));
--   Names cleared by item 4 become ready again only by a new check.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.site_domain_proof_evidence
  DROP CONSTRAINT site_domain_proof_evidence_proof_step_check,
  ADD CONSTRAINT site_domain_proof_evidence_proof_step_check
  CHECK (proof_step IN ('control', 'attachment', 'routing', 'https', 'sign_in_ready', 'refusals', 'activation'));

CREATE OR REPLACE FUNCTION private.record_site_domain_check(
  p_tenant_id uuid,
  p_generation bigint,
  p_observed_at timestamptz,
  p_observed_by_kind text,
  p_observed_by uuid,
  p_observed_assignment_id uuid,
  p_observations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status text;
  v_onboarding_enabled boolean := false;
  v_assignment record;
  v_assignment_found boolean := false;
  v_operator_found boolean := false;
  v_domain public.site_domains;
  v_attempt public.site_domain_verification_attempts;
  v_attempt_found boolean := false;
  v_now timestamptz := pg_catalog.now();
  v_supplied_at timestamptz;
  v_observed_at timestamptz;
  v_last_observed timestamptz;
  v_last_passed boolean;
  v_item jsonb;
  v_step text;
  v_passed boolean;
  v_evidence jsonb;
  v_summary jsonb := '[]'::jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_generation IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: tenant and generation are required' USING ERRCODE = '22004';
  END IF;
  IF p_observed_by_kind NOT IN ('human', 'operator') OR p_observed_by IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: valid actor is required' USING ERRCODE = '22023';
  END IF;
  IF p_observations IS NULL
     OR pg_catalog.jsonb_typeof(p_observations) <> 'array'
     OR pg_catalog.jsonb_array_length(p_observations) < 1
     OR pg_catalog.jsonb_array_length(p_observations) > 8 THEN
    RAISE EXCEPTION 'record_site_domain_check: observations must be a non-empty JSON array' USING ERRCODE = '22023';
  END IF;
  IF p_observed_at IS NOT NULL AND p_observed_at > v_now + INTERVAL '5 seconds' THEN
    RAISE EXCEPTION 'record_site_domain_check: observation time cannot be in the future' USING ERRCODE = '23514';
  END IF;
  IF p_observed_at IS NOT NULL AND p_observed_at < v_now - INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'record_site_domain_check: cannot back-date proof evidence' USING ERRCODE = '23514';
  END IF;
  v_supplied_at := COALESCE(p_observed_at, pg_catalog.clock_timestamp());
  v_observed_at := LEAST(v_supplied_at, v_now);

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> memberships / platform_operators -> site_domains -> attempts.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  IF p_observed_by_kind = 'human' AND p_observed_assignment_id IS NOT NULL THEN
    SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
      INTO v_assignment
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_observed_assignment_id
       FOR SHARE;
    v_assignment_found := FOUND;
  ELSIF p_observed_by_kind = 'operator' THEN
    PERFORM 1
       FROM authz.platform_operators AS o
      WHERE o.user_id = p_observed_by
        FOR SHARE;
    v_operator_found := FOUND;
  END IF;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.generation = p_generation
     FOR UPDATE;

  IF v_domain.claim_attempt_id IS NOT NULL THEN
    SELECT *
      INTO v_attempt
      FROM public.site_domain_verification_attempts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.id = v_domain.claim_attempt_id
       FOR SHARE;
    v_attempt_found := FOUND;
  END IF;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'record_site_domain_check: organization is not active' USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'record_site_domain_check: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;

  IF p_observed_by_kind = 'human' THEN
    IF v_assignment_found IS NOT TRUE
       OR v_assignment.user_id IS DISTINCT FROM p_observed_by
       OR v_assignment.tenant_id IS DISTINCT FROM p_tenant_id
       OR v_assignment.is_active IS NOT TRUE
       OR v_assignment.revoked_at IS NOT NULL
       OR ('sites.manage' = ANY (authz.assignment_capabilities(p_observed_assignment_id))) IS NOT TRUE THEN
      RAISE EXCEPTION 'record_site_domain_check: actor does not hold sites.manage' USING ERRCODE = '42501';
    END IF;
  ELSIF v_operator_found IS NOT TRUE THEN
    RAISE EXCEPTION 'record_site_domain_check: operator is not authorized' USING ERRCODE = '42501';
  END IF;

  IF v_domain.host IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: claimed domain not found' USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_observations) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'record_site_domain_check: each observation must be a JSON object' USING ERRCODE = '22023';
    END IF;
    v_step := v_item ->> 'proof_step';
    IF v_step IS NULL OR v_step NOT IN ('control', 'routing', 'https', 'refusals') THEN
      RAISE EXCEPTION 'record_site_domain_check: invalid proof step' USING ERRCODE = '22023';
    END IF;
    IF pg_catalog.jsonb_typeof(v_item -> 'passed') <> 'boolean' THEN
      RAISE EXCEPTION 'record_site_domain_check: observation passed flag must be boolean' USING ERRCODE = '22023';
    END IF;
    v_passed := (v_item ->> 'passed')::boolean;
    v_evidence := COALESCE(v_item -> 'evidence', '{}'::jsonb);
    IF pg_catalog.jsonb_typeof(v_evidence) <> 'object' THEN
      RAISE EXCEPTION 'record_site_domain_check: observation evidence must be a JSON object' USING ERRCODE = '22023';
    END IF;

    v_last_observed := NULL;
    v_last_passed := NULL;
    SELECT e.observed_at, e.passed
      INTO v_last_observed, v_last_passed
      FROM public.site_domain_proof_evidence AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.host = v_domain.host
       AND e.generation = v_domain.generation
       AND e.proof_step = v_step
     ORDER BY e.observed_at DESC, e.passed ASC
     LIMIT 1;
    IF v_last_observed IS NOT NULL
       AND (v_supplied_at < v_last_observed
            OR (v_supplied_at = v_last_observed AND v_passed IS TRUE AND v_last_passed IS NOT TRUE)) THEN
      RAISE EXCEPTION 'record_site_domain_check: cannot back-date proof evidence' USING ERRCODE = '23514';
    END IF;

    IF v_step = 'control' THEN
      IF v_passed IS TRUE THEN
        IF v_attempt_found IS NOT TRUE OR v_attempt.expires_at <= v_now THEN
          RAISE EXCEPTION 'record_site_domain_check: control verification attempt has expired; start a new verification' USING ERRCODE = '23514';
        END IF;
        IF v_observed_at < v_attempt.created_at THEN
          RAISE EXCEPTION 'record_site_domain_check: control proof cannot pre-date verification attempt' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF v_step = 'routing' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.attached_at IS NULL OR v_observed_at < v_domain.attached_at THEN
          RAISE EXCEPTION 'record_site_domain_check: routing requires prior attachment without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.routing_proved_at IS NOT NULL AND v_observed_at < v_domain.routing_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date routing proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET routing_proved_at = COALESCE(routing_proved_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET routing_proved_at = NULL,
               https_proved_at = NULL,
               sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    ELSIF v_step = 'https' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.routing_proved_at IS NULL OR v_observed_at < v_domain.routing_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: https requires prior routing proof without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.https_proved_at IS NOT NULL AND v_observed_at < v_domain.https_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date https proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET https_proved_at = COALESCE(https_proved_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET https_proved_at = NULL,
               sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    ELSIF v_step = 'refusals' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.https_proved_at IS NULL OR v_observed_at < v_domain.https_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: refusals proof requires prior https proof without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.sign_in_ready_at IS NOT NULL AND v_observed_at < v_domain.sign_in_ready_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date refusals proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET sign_in_ready_at = COALESCE(sign_in_ready_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    END IF;

    INSERT INTO public.site_domain_proof_evidence (
      tenant_id, host, generation, proof_step, passed, observed_at, observed_by, evidence
    )
    VALUES (
      p_tenant_id,
      v_domain.host,
      v_domain.generation,
      v_step,
      v_passed,
      v_supplied_at,
      p_observed_by,
      v_evidence
    );

    v_summary := v_summary || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('proof_step', v_step, 'passed', v_passed)
    );
  END LOOP;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    p_observed_by,
    'site_domain_proof_recorded',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'generation', v_domain.generation,
      'observations', v_summary,
      'observed_at', v_supplied_at,
      'actor_kind', p_observed_by_kind,
      'assignment_id', p_observed_assignment_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'recorded', true,
    'tenant_id', p_tenant_id,
    'domain', pg_catalog.to_jsonb(v_domain)
  );
END;
$$;
REVOKE ALL ON FUNCTION private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.activate_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_actor_id uuid,
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_now timestamptz;
  v_fresh_after timestamptz;
  v_domain public.site_domains;
  v_attempt public.site_domain_verification_attempts;
  v_attempt_found boolean := false;
  v_site public.sites;
  v_control_at timestamptz;
  v_control_passed boolean;
  v_routing_at timestamptz;
  v_routing_passed boolean;
  v_https_at timestamptz;
  v_https_passed boolean;
  v_refusals_at timestamptz;
  v_refusals_passed boolean;
  v_mail_ready boolean := false;
  v_bound_primary boolean := false;
  v_evidence jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'activate_site_domain: tenant and actor are required' USING ERRCODE = '22004';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- Caller (tenant_guard.activate_domain) already holds tenants, domain_onboarding_enabled_tenants, and memberships FOR SHARE.
  -- Continue strict lock order: donor_portal_hosts -> site_domains -> sites.
  PERFORM 1
     FROM public.donor_portal_hosts AS h
    WHERE h.tenant_id = p_tenant_id
      FOR SHARE;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'activate_site_domain: claimed domain not found' USING ERRCODE = 'P0002';
  END IF;

  IF 'website' = ANY (v_domain.surfaces) THEN
    SELECT *
      INTO v_site
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_domain.site_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'activate_site_domain: bound Site not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_domain.claim_attempt_id IS NOT NULL THEN
    SELECT *
      INTO v_attempt
      FROM public.site_domain_verification_attempts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.id = v_domain.claim_attempt_id
       FOR SHARE;
    v_attempt_found := FOUND;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_fresh_after := v_now - INTERVAL '10 minutes';

  IF v_domain.activation_proved_at IS NOT NULL THEN
    RAISE EXCEPTION 'activate_site_domain: domain is already active' USING ERRCODE = '55000';
  END IF;

  IF v_domain.claim_attempt_id IS NULL
     OR v_attempt_found IS NOT TRUE
     OR v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'activate_site_domain: verification attempt has expired after 7 days; start a new verification before activation'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'control'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'control'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'routing'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'routing'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'https'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'https'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'refusals'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'refusals')
    INTO v_control_at, v_control_passed,
         v_routing_at, v_routing_passed,
         v_https_at, v_https_passed,
         v_refusals_at, v_refusals_passed
    FROM (
      SELECT DISTINCT ON (e.proof_step)
             e.proof_step,
             LEAST(e.observed_at, v_now) AS observed_at,
             e.passed
        FROM public.site_domain_proof_evidence AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.host = v_domain.host
         AND e.generation = v_domain.generation
         AND e.proof_step IN ('control', 'routing', 'https', 'refusals')
       ORDER BY e.proof_step, e.observed_at DESC, e.passed ASC, e.created_at DESC, e.ctid DESC
    ) AS latest;

  IF v_domain.control_proved_at IS NULL
     OR v_domain.attached_at IS NULL
     OR v_domain.routing_proved_at IS NULL
     OR v_domain.https_proved_at IS NULL
     OR v_domain.sign_in_ready_at IS NULL
     OR v_control_at IS NULL
     OR v_control_passed IS NOT TRUE
     OR v_routing_at IS NULL
     OR v_routing_passed IS NOT TRUE
     OR v_https_at IS NULL
     OR v_https_passed IS NOT TRUE
     OR v_refusals_at IS NULL
     OR v_refusals_passed IS NOT TRUE THEN
    RAISE EXCEPTION 'activate_site_domain: activation requires passing control, routing, https and refusals proof evidence'
      USING ERRCODE = '23514';
  END IF;

  IF v_control_at > v_now
     OR v_routing_at > v_now
     OR v_https_at > v_now
     OR v_refusals_at > v_now
     OR v_domain.sign_in_ready_at > v_now THEN
    RAISE EXCEPTION 'activate_site_domain: proof evidence cannot be dated in the future'
      USING ERRCODE = '23514';
  END IF;

  IF v_control_at < v_fresh_after
     OR v_routing_at < v_fresh_after
     OR v_https_at < v_fresh_after
     OR v_refusals_at < v_fresh_after THEN
    RAISE EXCEPTION 'activate_site_domain: control, routing, https and refusals proofs must be refreshed within 10 minutes before activation'
      USING ERRCODE = '23514';
  END IF;

  IF v_routing_at < v_domain.attached_at
     OR v_https_at < v_routing_at
     OR v_refusals_at < v_https_at
     OR v_now < v_domain.sign_in_ready_at THEN
    RAISE EXCEPTION 'activate_site_domain: proof evidence ordering is invalid for activation'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.tenant_email_settings AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.is_connected IS TRUE
       AND e.domain_authenticated IS TRUE
       AND e.resend_api_key_encrypted IS NOT NULL
       AND pg_catalog.btrim(COALESCE(e.default_from_email, '')) <> ''
  )
    INTO v_mail_ready;
  IF v_mail_ready IS NOT TRUE THEN
    RAISE EXCEPTION 'activate_site_domain: tenant mail sender is not ready' USING ERRCODE = '55000';
  END IF;

  UPDATE public.site_domains
     SET activation_proved_at = v_now,
         activation_proved_by = p_actor_id
   WHERE tenant_id = p_tenant_id
     AND host = v_host
  RETURNING * INTO STRICT v_domain;

  IF 'website' = ANY (v_domain.surfaces) AND v_site.primary_domain IS NULL THEN
    UPDATE public.sites
       SET primary_domain = v_domain.host
     WHERE tenant_id = p_tenant_id
       AND id = v_site.id;
    v_bound_primary := true;
  END IF;

  v_evidence := pg_catalog.jsonb_build_object(
    'source', 'database_verified',
    'freshness_window_seconds', 600,
    'control_observed_at', v_control_at,
    'routing_observed_at', v_routing_at,
    'https_observed_at', v_https_at,
    'refusals_observed_at', v_refusals_at,
    'mail_ready', true
  );

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id,
    v_domain.host,
    v_domain.generation,
    'activation',
    v_now,
    p_actor_id,
    v_evidence
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    p_actor_id,
    'site_domain_activated',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'assignment_id', p_assignment_id,
      'generation', v_domain.generation,
      'site_id', v_domain.site_id,
      'bound_site_primary', v_bound_primary
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'domain', pg_catalog.to_jsonb(v_domain),
    'bound_site_primary', v_bound_primary
  );
END;
$$;
REVOKE ALL ON FUNCTION private.activate_site_domain(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.activate_site_domain(uuid, text, uuid, uuid) TO tenant_guard;

UPDATE public.site_domains
   SET sign_in_ready_at = NULL
 WHERE activation_proved_at IS NULL
   AND sign_in_ready_at IS NOT NULL;

COMMIT;
