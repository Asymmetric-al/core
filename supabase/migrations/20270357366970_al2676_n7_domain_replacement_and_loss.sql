-- AL-2676, N7 tasks 9.1 and 9.2: what Core does when an organization replaces or loses a public
-- website name.
--
-- 1. A fence. public.site_domains gains fenced_at, fenced_by, fenced_kind and fenced_reason, and
--    its generated column state answers 'fenced' for such a row. Every reader that admits a name
--    asks for state 'active' or 'ready', so each one refuses the name from the commit on, the
--    running release's readers included. A fence is final for its generation: a trigger refuses
--    every later change of the row except an actor set to NULL when that person's account goes.
--    The claim stays, so nobody else can claim the name.
-- 2. Two commands fence a name: tenant_guard.fence_site_domain for staff with sites.manage and a
--    fresh proof (kinds replacement and loss), and platform.fence_site_domain for an operator
--    (also stranger_control and operator). Both clear the Site's primary name when it is this one.
-- 3. platform.release_fenced_site_domain deletes a fenced claim. The application proves first that
--    DNS no longer points to Core and that the hosting provider no longer has the name; the command
--    refuses evidence that says anything else or is older than 10 minutes. The next claim of the
--    name takes a higher generation, because the sequence never goes back.
-- 4. Two commands move a Site's primary name to a successor or a spare, and can fence the old name
--    in the same transaction. A successor in state ready goes through private.activate_site_domain,
--    so it meets the same proofs as any activation. An operator starts a successor with the
--    existing platform.start_first_domain_verification, which never asked about a Site's primary.
-- 5. Evidence outlives its claim. The foreign key from public.site_domain_proof_evidence to
--    public.site_domains would stop every release, so a trigger replaces it: new evidence still
--    needs the live claim of that organization, name and generation.
--
-- Lock order: the agent_work queue, the organization, its onboarding row, the membership or the
-- operator, donor_portal_hosts, site_domains by host, sites, attempts.
--
-- Locks of this file: ACCESS EXCLUSIVE on public.site_domains, whose state column is computed again
-- for each row, and on public.site_domain_proof_evidence, until it commits. Both hold a few rows for
-- each organization. No stored state changes: no row has a fence yet.
--
-- Recovery. One transaction. After commit a second run stops with 42701 at ADD COLUMN and changes
-- nothing. This read-only check is true only after commit:
--   SELECT to_regprocedure('public.release_fenced_site_domain(uuid,text,bigint,text,timestamptz,jsonb)') IS NOT NULL;
-- Down: rollback_20270357366970_al2676_n7_domain_replacement_and_loss.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.site_domains
  ADD COLUMN fenced_at TIMESTAMPTZ,
  ADD COLUMN fenced_by UUID,
  ADD COLUMN fenced_kind TEXT,
  ADD COLUMN fenced_reason TEXT,
  ADD CONSTRAINT site_domains_fenced_by_fkey
    FOREIGN KEY (fenced_by) REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD CONSTRAINT site_domains_fenced_kind_check
    CHECK (fenced_kind IN ('loss', 'stranger_control', 'replacement', 'operator')),
  ADD CONSTRAINT site_domains_fence_complete CHECK (
    (fenced_at IS NULL) = (fenced_kind IS NULL)
    AND (fenced_at IS NULL) = (fenced_reason IS NULL)
    AND (fenced_by IS NULL OR fenced_at IS NOT NULL)
  );

ALTER TABLE public.site_domains
  ALTER COLUMN state SET EXPRESSION AS (
    CASE
      WHEN fenced_at IS NOT NULL THEN 'fenced'
      WHEN activation_proved_at IS NOT NULL THEN 'active'
      WHEN sign_in_ready_at IS NOT NULL THEN 'ready'
      ELSE 'claimed'
    END
  );

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'site_domains', field_key, surface, surface = 'mission_control', false, false, 'security'
  FROM unnest(ARRAY['fenced_at', 'fenced_by', 'fenced_kind', 'fenced_reason']) AS field_key
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surface;

ALTER TABLE public.site_domain_proof_evidence
  DROP CONSTRAINT site_domain_proof_evidence_tenant_id_host_generation_fkey,
  DROP CONSTRAINT site_domain_proof_evidence_proof_step_check,
  ADD CONSTRAINT site_domain_proof_evidence_proof_step_check CHECK (
    proof_step IN ('control', 'attachment', 'routing', 'https', 'sign_in_ready', 'refusals', 'activation', 'fence', 'release')
  );

CREATE FUNCTION private.keep_site_domain_fenced()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_free CONSTANT text[] := ARRAY['state', 'attached_by', 'activation_proved_by', 'fenced_by'];
BEGIN
  -- state is generated and not computed yet in a BEFORE trigger. The three actors may only become
  -- NULL, which is what their foreign keys do when an account is deleted.
  IF pg_catalog.to_jsonb(NEW) - v_free IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - v_free
     OR (NEW.attached_by IS NOT NULL AND NEW.attached_by IS DISTINCT FROM OLD.attached_by)
     OR (NEW.activation_proved_by IS NOT NULL AND NEW.activation_proved_by IS DISTINCT FROM OLD.activation_proved_by)
     OR (NEW.fenced_by IS NOT NULL AND NEW.fenced_by IS DISTINCT FROM OLD.fenced_by) THEN
    RAISE EXCEPTION 'site_domains: a fenced domain cannot change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER site_domains_fence_is_final
  BEFORE UPDATE ON public.site_domains
  FOR EACH ROW
  WHEN (OLD.fenced_at IS NOT NULL)
  EXECUTE FUNCTION private.keep_site_domain_fenced();

CREATE FUNCTION private.check_site_domain_evidence()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_fenced_at timestamptz;
BEGIN
  SELECT d.fenced_at
    INTO v_fenced_at
    FROM public.site_domains AS d
   WHERE d.tenant_id = NEW.tenant_id
     AND d.host = NEW.host
     AND d.generation = NEW.generation
     FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'site_domain_proof_evidence: no claimed domain of that organization, host and generation'
      USING ERRCODE = '23503';
  END IF;
  IF (v_fenced_at IS NOT NULL) IS DISTINCT FROM (NEW.proof_step IN ('fence', 'release')) THEN
    RAISE EXCEPTION 'site_domain_proof_evidence: this step does not fit the state of the domain'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER site_domain_proof_evidence_needs_claim
  BEFORE INSERT ON public.site_domain_proof_evidence
  FOR EACH ROW
  EXECUTE FUNCTION private.check_site_domain_evidence();

REVOKE ALL ON FUNCTION private.keep_site_domain_fenced() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.check_site_domain_evidence() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.fence_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_generation bigint,
  p_kind text,
  p_reason text,
  p_actor_id uuid,
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_reason text := private.normalize_safety_text(p_reason);
  v_domain public.site_domains;
  v_now timestamptz;
  v_cleared_site boolean;
  v_cleared_home boolean;
BEGIN
  IF p_tenant_id IS NULL OR p_actor_id IS NULL OR p_generation IS NULL THEN
    RAISE EXCEPTION 'fence_site_domain: tenant, actor and generation are required' USING ERRCODE = '22004';
  END IF;
  IF (p_kind IN ('loss', 'stranger_control', 'replacement', 'operator')) IS NOT TRUE THEN
    RAISE EXCEPTION 'fence_site_domain: invalid kind' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'fence_site_domain: a reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- The caller holds the agent_work queue, the organization and its own right.
  PERFORM 1
     FROM public.donor_portal_hosts AS h
    WHERE h.tenant_id = p_tenant_id
      FOR UPDATE;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fence_site_domain: claimed domain not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.generation <> p_generation THEN
    RAISE EXCEPTION 'fence_site_domain: the domain was claimed again since' USING ERRCODE = '55000';
  END IF;
  IF v_domain.fenced_at IS NOT NULL THEN
    RAISE EXCEPTION 'fence_site_domain: the domain is already fenced' USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  UPDATE public.site_domains
     SET fenced_at = v_now,
         fenced_by = p_actor_id,
         fenced_kind = p_kind,
         fenced_reason = v_reason
   WHERE tenant_id = p_tenant_id
     AND host = v_host
  RETURNING * INTO STRICT v_domain;

  UPDATE public.sites
     SET primary_domain = NULL
   WHERE tenant_id = p_tenant_id
     AND primary_domain = v_host;
  v_cleared_site := FOUND;

  UPDATE public.donor_portal_hosts
     SET primary_domain = NULL
   WHERE tenant_id = p_tenant_id
     AND primary_domain = v_host;
  v_cleared_home := FOUND;

  -- A later claim needs a challenge that was issued after the fence.
  UPDATE public.site_domain_verification_attempts
     SET attempt_status = 'superseded',
         challenge_token = NULL,
         updated_at = v_now
   WHERE tenant_id = p_tenant_id
     AND host = v_host
     AND attempt_status = 'pending';

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id, v_host, v_domain.generation, 'fence', v_now, p_actor_id,
    pg_catalog.jsonb_build_object('kind', p_kind, 'reason', v_reason)
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, p_actor_id, 'site_domain_fenced', 'site_domain', v_host,
    pg_catalog.jsonb_build_object(
      'assignment_id', p_assignment_id,
      'generation', v_domain.generation,
      'site_id', v_domain.site_id,
      'kind', p_kind,
      'reason', v_reason,
      'cleared_site_primary', v_cleared_site,
      'cleared_home_primary', v_cleared_home
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'domain', pg_catalog.to_jsonb(v_domain),
    'cleared_site_primary', v_cleared_site
  );
END;
$$;

CREATE FUNCTION private.replace_site_primary_domain(
  p_tenant_id uuid,
  p_site_id uuid,
  p_host text,
  p_generation bigint,
  p_old_host text,
  p_fence_kind text,
  p_reason text,
  p_actor_id uuid,
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_reason text := private.normalize_safety_text(p_reason);
  v_site public.sites;
  v_domain public.site_domains;
  v_old_generation bigint;
  v_activated boolean := false;
  v_replaced jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_actor_id IS NULL OR p_site_id IS NULL OR p_generation IS NULL THEN
    RAISE EXCEPTION 'replace_site_primary_domain: tenant, actor, Site and generation are required'
      USING ERRCODE = '22004';
  END IF;
  IF p_fence_kind IS NOT NULL AND (p_old_host IS NULL OR p_fence_kind NOT IN ('replacement', 'loss')) THEN
    RAISE EXCEPTION 'replace_site_primary_domain: invalid fence of the old domain' USING ERRCODE = '22023';
  END IF;
  IF (p_fence_kind IS NOT NULL AND v_reason IS NULL) OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'replace_site_primary_domain: a reason of 1 to 500 characters is required'
      USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- The caller holds the agent_work queue, the organization and its own right.
  PERFORM 1
     FROM public.donor_portal_hosts AS h
    WHERE h.tenant_id = p_tenant_id
      FOR UPDATE;
  PERFORM 1
     FROM public.site_domains AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.host IN (v_host, p_old_host)
    ORDER BY d.host
      FOR UPDATE;
  SELECT *
    INTO v_site
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.id = p_site_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'replace_site_primary_domain: Site not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.site_id = p_site_id
     AND d.host = v_host;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'replace_site_primary_domain: the Site has no such domain' USING ERRCODE = 'P0002';
  END IF;

  IF v_site.primary_domain IS DISTINCT FROM p_old_host THEN
    RAISE EXCEPTION 'replace_site_primary_domain: the primary domain changed since' USING ERRCODE = '55000';
  END IF;
  IF v_host = p_old_host THEN
    RAISE EXCEPTION 'replace_site_primary_domain: the domain is already the primary' USING ERRCODE = '55000';
  END IF;
  IF v_domain.generation <> p_generation
     OR v_domain.state NOT IN ('ready', 'active')
     OR NOT ('website' = ANY (v_domain.surfaces)) THEN
    RAISE EXCEPTION 'replace_site_primary_domain: the successor is not a ready or active website domain'
      USING ERRCODE = '55000';
  END IF;

  IF v_domain.state = 'ready' THEN
    IF private.is_domain_onboarding_enabled(p_tenant_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'replace_site_primary_domain: domain onboarding is not enabled for this organization'
        USING ERRCODE = '42501';
    END IF;
    PERFORM private.activate_site_domain(p_tenant_id, v_host, p_actor_id, p_assignment_id);
    v_activated := true;
  END IF;

  UPDATE public.sites
     SET primary_domain = v_host
   WHERE tenant_id = p_tenant_id
     AND id = p_site_id
     AND primary_domain IS DISTINCT FROM v_host;

  IF p_fence_kind IS NOT NULL THEN
    SELECT d.generation
      INTO STRICT v_old_generation
      FROM public.site_domains AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.host = p_old_host;
    v_replaced := private.fence_site_domain(
      p_tenant_id, p_old_host, v_old_generation, p_fence_kind, v_reason, p_actor_id, p_assignment_id
    ) -> 'domain';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, p_actor_id, 'site_primary_domain_replaced', 'site', p_site_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', p_assignment_id,
      'from', p_old_host,
      'to', v_host,
      'generation', p_generation,
      'activated', v_activated,
      'old_fenced_as', p_fence_kind,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'site_id', p_site_id,
    'primary_domain', v_host,
    'activated', v_activated,
    'replaced', v_replaced
  );
END;
$$;

REVOKE ALL ON FUNCTION private.fence_site_domain(uuid, text, bigint, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.fence_site_domain(uuid, text, bigint, text, text, uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text, uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.claim_site_domain(p_tenant_id uuid, p_attempt_id uuid, p_observed_at timestamp with time zone, p_evidence jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_peek record;
  v_actor_kind text;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean := false;
  v_assignment record;
  v_assignment_found boolean := false;
  v_operator_found boolean := false;
  v_existing_host text;
  v_site_found boolean := false;
  v_attempt public.site_domain_verification_attempts;
  v_host text;
  v_now timestamptz := pg_catalog.now();
  v_control_at timestamptz;
  v_domain public.site_domains;
  v_evidence jsonb := COALESCE(p_evidence, '{}'::jsonb);
BEGIN
  IF p_tenant_id IS NULL OR p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'claim_site_domain: tenant and attempt are required' USING ERRCODE = '22004';
  END IF;
  IF pg_catalog.jsonb_typeof(v_evidence) <> 'object' THEN
    RAISE EXCEPTION 'claim_site_domain: evidence must be a JSON object' USING ERRCODE = '22023';
  END IF;

  SELECT a.host,
         a.site_id,
         COALESCE(a.last_checked_by_kind, a.started_by_kind) AS actor_kind,
         COALESCE(a.last_checked_by, a.started_by) AS actor_id,
         COALESCE(a.last_checked_assignment_id, a.started_assignment_id) AS assignment_id
    INTO v_peek
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'UNKNOWN_ATTEMPT',
      'tenant_id', p_tenant_id
    );
  END IF;

  v_actor_kind := v_peek.actor_kind;
  v_actor_id := v_peek.actor_id;
  v_assignment_id := v_peek.assignment_id;

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> memberships / platform_operators -> host -> site_domains -> sites -> attempts.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  IF v_actor_kind = 'human' AND v_assignment_id IS NOT NULL THEN
    SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
      INTO v_assignment
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_assignment_id
       FOR SHARE;
    v_assignment_found := FOUND;
  ELSIF v_actor_kind = 'operator' AND v_actor_id IS NOT NULL THEN
    PERFORM 1
       FROM authz.platform_operators AS o
      WHERE o.user_id = v_actor_id
        FOR SHARE;
    v_operator_found := FOUND;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_domains:host:' || v_peek.host, 0)
  );

  SELECT d.host
    INTO v_existing_host
    FROM public.site_domains AS d
   WHERE d.host = v_peek.host
     FOR UPDATE;

  IF v_peek.site_id IS NOT NULL THEN
    PERFORM 1
       FROM public.sites AS s
      WHERE s.tenant_id = p_tenant_id
        AND s.id = v_peek.site_id
        FOR SHARE;
    v_site_found := FOUND;
  END IF;

  SELECT *
    INTO v_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'UNKNOWN_ATTEMPT',
      'tenant_id', p_tenant_id
    );
  END IF;

  IF COALESCE(v_attempt.last_checked_by_kind, v_attempt.started_by_kind) IS DISTINCT FROM v_actor_kind
     OR COALESCE(v_attempt.last_checked_by, v_attempt.started_by) IS DISTINCT FROM v_actor_id
     OR COALESCE(v_attempt.last_checked_assignment_id, v_attempt.started_assignment_id) IS DISTINCT FROM v_assignment_id THEN
    RAISE EXCEPTION 'claim_site_domain: attempt actor changed concurrently' USING ERRCODE = '40001';
  END IF;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'claim_site_domain: organization is not active' USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'claim_site_domain: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;

  IF v_actor_kind = 'human' THEN
    IF v_actor_id IS NULL
       OR v_assignment_found IS NOT TRUE
       OR v_assignment.user_id IS DISTINCT FROM v_actor_id
       OR v_assignment.tenant_id IS DISTINCT FROM p_tenant_id
       OR v_assignment.is_active IS NOT TRUE
       OR v_assignment.revoked_at IS NOT NULL
       OR ('sites.manage' = ANY (authz.assignment_capabilities(v_assignment_id))) IS NOT TRUE THEN
      RAISE EXCEPTION 'claim_site_domain: starter or checker no longer holds sites.manage' USING ERRCODE = '42501';
    END IF;
  ELSIF v_actor_kind = 'operator' THEN
    IF v_actor_id IS NULL OR v_operator_found IS NOT TRUE THEN
      RAISE EXCEPTION 'claim_site_domain: operator is no longer authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'claim_site_domain: invalid actor kind' USING ERRCODE = '42501';
  END IF;

  IF v_attempt.attempt_status <> 'pending'
     OR v_attempt.consumed_at IS NOT NULL
     OR v_attempt.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'claim_site_domain: verification attempt is no longer pending' USING ERRCODE = '55000';
  END IF;

  IF v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'claim_site_domain: verification attempt has expired' USING ERRCODE = '55000';
  END IF;

  v_host := private.validate_domain_host(v_attempt.host);
  IF private.is_reserved_domain_host(v_host) THEN
    RAISE EXCEPTION 'claim_site_domain: host is reserved and cannot be claimed' USING ERRCODE = '22023';
  END IF;

  IF v_existing_host IS NOT NULL THEN
    v_now := pg_catalog.clock_timestamp();
  END IF;
  IF v_existing_host IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.site_domains d
      JOIN public.site_domain_verification_attempts prior
        ON prior.tenant_id = d.tenant_id AND prior.id = d.claim_attempt_id
     WHERE d.host = v_host AND d.tenant_id = p_tenant_id
       AND d.fenced_at IS NULL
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
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'DOMAIN_UNAVAILABLE',
      'tenant_id', p_tenant_id
    );
  END IF;

  IF v_attempt.site_id IS NOT NULL AND v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'claim_site_domain: bound Site not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_observed_at IS NOT NULL AND p_observed_at > v_now THEN
    RAISE EXCEPTION 'claim_site_domain: observation time cannot be in the future' USING ERRCODE = '23514';
  END IF;
  v_control_at := COALESCE(p_observed_at, v_now);
  IF v_control_at < v_attempt.created_at THEN
    RAISE EXCEPTION 'claim_site_domain: control proof cannot pre-date verification attempt' USING ERRCODE = '23514';
  END IF;

  IF v_attempt.surfaces IS DISTINCT FROM ARRAY['website']::text[]
     OR v_attempt.expected_project IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'claim_site_domain: Core serves only website names' USING ERRCODE = '23514';
  END IF;
  UPDATE public.site_domain_verification_attempts
     SET attempt_status = 'claimed',
         consumed_at = v_now,
         challenge_token = NULL,
         last_checked_at = v_now,
         updated_at = v_now
   WHERE tenant_id = p_tenant_id
     AND id = v_attempt.id
     AND attempt_status = 'pending'
     AND consumed_at IS NULL;

  IF v_existing_host IS NOT NULL THEN
    UPDATE public.site_domains
       SET claim_attempt_id = v_attempt.id, control_proved_at = v_control_at,
           attached_at = NULL, attached_by = NULL, routing_proved_at = NULL,
           https_proved_at = NULL, sign_in_ready_at = NULL
     WHERE tenant_id = p_tenant_id AND host = v_host AND activation_proved_at IS NULL
    RETURNING * INTO STRICT v_domain;
  ELSE
    INSERT INTO public.site_domains (
    host, tenant_id, site_id, surfaces, expected_project, control_proved_at, claim_attempt_id
  )
  VALUES (
    v_host,
    p_tenant_id,
    v_attempt.site_id,
    v_attempt.surfaces,
    v_attempt.expected_project,
    v_control_at,
    v_attempt.id
  )
  RETURNING * INTO STRICT v_domain;
  END IF;

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id,
    v_domain.host,
    v_domain.generation,
    'control',
    v_control_at,
    v_actor_id,
    v_evidence
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_actor_id,
    CASE WHEN v_existing_host IS NULL THEN 'site_domain_claimed' ELSE 'site_domain_control_renewed' END,
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'generation', v_domain.generation,
      'claim_attempt_id', v_attempt.id,
      'site_id', v_domain.site_id,
      'surfaces', v_domain.surfaces,
      'expected_project', v_domain.expected_project,
      'actor_kind', v_actor_kind,
      'assignment_id', v_assignment_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'claimed', true,
    'tenant_id', p_tenant_id,
    'domain', pg_catalog.to_jsonb(v_domain)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.save_website_recheck(p_tenant_id uuid, p_generation bigint, p_observed_at timestamp with time zone, p_control boolean, p_https boolean, p_refusals boolean, p_registration text, p_expires_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF (p_registration IN ('unknown','ok','warning','critical') AND (p_registration='unknown')=(p_expires_at IS NULL)
    AND p_control IS NOT NULL AND p_https IS NOT NULL AND p_refusals IS NOT NULL
    AND p_observed_at<=clock_timestamp()) IS NOT TRUE THEN
    RAISE invalid_parameter_value;
  END IF;
  UPDATE public.site_domains d SET website_recheck=jsonb_build_object('observed_at',p_observed_at,
    'status',CASE WHEN p_control AND p_https AND p_refusals THEN 'healthy' ELSE 'degraded' END,
    'control',p_control,'https',p_https,'refusals',p_refusals,'registration',p_registration,'expires_at',p_expires_at)
   WHERE d.tenant_id=p_tenant_id AND d.tenant_id=nullif(current_setting('app.current_tenant_id',true),'')::uuid AND d.generation=p_generation
     AND d.attached_at IS NOT NULL AND d.fenced_at IS NULL AND d.surfaces=ARRAY['website'] AND d.expected_project='donor'
     AND NOT private.is_reserved_domain_host(d.host)
     AND NOT EXISTS (SELECT 1 FROM private.core_surface_hosts h WHERE h.host=d.host)
     AND EXISTS (SELECT 1 FROM public.tenants t WHERE t.id=d.tenant_id AND t.status='active')
     AND (d.website_recheck IS NULL OR (d.website_recheck->>'observed_at')::timestamptz<p_observed_at);
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.website_recheck_page(p_after bigint)
 RETURNS TABLE(generation text, host text, record_name text, digest text, observed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.generation::text,d.host,a.challenge_record_name,encode(a.challenge_sha256,'hex'),statement_timestamp()
    FROM public.site_domains d JOIN public.tenants t ON t.id=d.tenant_id AND t.status='active'
    LEFT JOIN public.site_domain_verification_attempts a ON a.tenant_id=d.tenant_id AND a.id=d.claim_attempt_id
   WHERE d.generation>p_after AND d.attached_at IS NOT NULL AND d.fenced_at IS NULL AND d.surfaces=ARRAY['website'] AND d.expected_project='donor'
     AND NOT private.is_reserved_domain_host(d.host)
     AND NOT EXISTS (SELECT 1 FROM private.core_surface_hosts h WHERE h.host=d.host)
   ORDER BY d.generation LIMIT 20;
$function$;

CREATE FUNCTION platform.fence_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_generation bigint,
  p_kind text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;
  PERFORM private.hold_agent_work(p_tenant_id);
  -- Any status of the organization: a closed one can lose its name too.
  IF private.share_lock_tenant(p_tenant_id) IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  RETURN private.fence_site_domain(p_tenant_id, p_host, p_generation, p_kind, p_reason, v_operator, NULL);
END;
$$;

CREATE FUNCTION platform.replace_site_primary_domain(
  p_tenant_id uuid,
  p_site_id uuid,
  p_host text,
  p_generation bigint,
  p_old_host text,
  p_fence_kind text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_tenant_status text;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;
  IF private.normalize_safety_text(p_reason) IS NULL THEN
    RAISE EXCEPTION 'platform: a non-blank reason is required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_agent_work(p_tenant_id);
  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  PERFORM private.is_domain_onboarding_enabled(p_tenant_id);
  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();
  IF v_tenant_status IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_tenant_status <> 'active' THEN
    RAISE EXCEPTION 'platform: organization is not active' USING ERRCODE = '42501';
  END IF;

  RETURN private.replace_site_primary_domain(
    p_tenant_id, p_site_id, p_host, p_generation, p_old_host, p_fence_kind, p_reason, v_operator, NULL
  );
END;
$$;

CREATE FUNCTION platform.release_fenced_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_generation bigint,
  p_reason text,
  p_observed_at timestamptz,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text := private.normalize_safety_text(p_reason);
  v_host text;
  v_domain public.site_domains;
  v_now timestamptz;
  v_observed_at timestamptz;
BEGIN
  IF p_tenant_id IS NULL OR p_generation IS NULL OR p_observed_at IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id, generation and observation time are required' USING ERRCODE = '22004';
  END IF;
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);

  IF private.share_lock_tenant(p_tenant_id) IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: claimed domain not found for organization' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.fenced_at IS NULL OR v_domain.generation <> p_generation THEN
    RAISE EXCEPTION 'platform: only the fenced generation of a domain can be released' USING ERRCODE = '55000';
  END IF;

  -- The application's clock stamps the observation, so it may run up to a minute ahead.
  v_now := pg_catalog.clock_timestamp();
  IF p_observed_at < v_now - interval '10 minutes' OR p_observed_at > v_now + interval '1 minute' THEN
    RAISE EXCEPTION 'platform: the proofs of removal must be at most 10 minutes old' USING ERRCODE = '23514';
  END IF;
  IF (p_evidence #>> '{dns,result}' = 'not_pointing'
      AND p_evidence #>> '{hosting,kind}' = 'not_attached') IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a release needs DNS that points elsewhere and a removal the hosting provider confirms'
      USING ERRCODE = '23514';
  END IF;
  v_observed_at := LEAST(p_observed_at, v_now);

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (p_tenant_id, v_host, v_domain.generation, 'release', v_observed_at, v_operator, p_evidence);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_operator, 'site_domain_released', 'site_domain', v_host,
    pg_catalog.jsonb_build_object(
      'operator_id', v_operator,
      'reason', v_reason,
      'generation', v_domain.generation,
      'site_id', v_domain.site_id,
      'claim_attempt_id', v_domain.claim_attempt_id,
      'fenced_at', v_domain.fenced_at,
      'fenced_kind', v_domain.fenced_kind,
      'observed_at', v_observed_at,
      'evidence', p_evidence
    )
  );

  DELETE FROM public.site_domains
   WHERE tenant_id = p_tenant_id
     AND host = v_host
     AND generation = v_domain.generation;

  RETURN pg_catalog.jsonb_build_object('host', v_host, 'generation', v_domain.generation);
END;
$$;

CREATE OR REPLACE FUNCTION platform.read_operator_domain_onboarding(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator uuid := platform.require_operator();
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_home_primary text;
  v_sites jsonb;
  v_domains jsonb;
  v_attempts jsonb;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  IF v_tenant_status IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT h.primary_domain
    INTO v_home_primary
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'is_default', s.is_default,
               'status', s.status,
               'primary_domain', s.primary_domain
             )
             ORDER BY s.is_default DESC, s.name, s.id
           ),
           '[]'::jsonb
         )
    INTO v_sites
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'host', d.host,
               'generation', d.generation,
               'site_id', d.site_id,
               'surfaces', d.surfaces,
               'expected_project', d.expected_project,
               'state', d.state,
               'is_home', (v_home_primary IS NOT NULL AND d.host = v_home_primary),
               'control_proved_at', d.control_proved_at,
               'attached_at', d.attached_at,
               'attached_by', d.attached_by,
               'routing_proved_at', d.routing_proved_at,
               'https_proved_at', d.https_proved_at,
               'sign_in_ready_at', d.sign_in_ready_at,
               'refusals_check', (
                 SELECT pg_catalog.jsonb_build_object(
                          'result', CASE WHEN e.passed THEN 'passed' ELSE 'failed' END,
                          'observed_at', e.observed_at
                        )
                   FROM public.site_domain_proof_evidence AS e
                  WHERE e.tenant_id = d.tenant_id
                    AND e.host = d.host
                    AND e.generation = d.generation
                    AND e.proof_step = 'refusals'
                  ORDER BY e.observed_at DESC, e.passed ASC, e.created_at DESC, e.ctid DESC
                  LIMIT 1
               ),
               'activation_proved_at', d.activation_proved_at,
               'fenced_at', d.fenced_at,
               'fenced_by', d.fenced_by,
               'fenced_kind', d.fenced_kind,
               'fenced_reason', d.fenced_reason,
               'claim_attempt_id', d.claim_attempt_id,
               'claim_challenge_record_name', ca.challenge_record_name,
               'claim_challenge_sha256', CASE
                 WHEN ca.challenge_sha256 IS NOT NULL THEN pg_catalog.encode(ca.challenge_sha256, 'hex')
                 ELSE NULL
               END
             )
             ORDER BY (v_home_primary IS NOT NULL AND d.host = v_home_primary) DESC, d.host
           ),
           '[]'::jsonb
         )
    INTO v_domains
    FROM public.site_domains AS d
    LEFT JOIN public.site_domain_verification_attempts AS ca
      ON ca.tenant_id = d.tenant_id
     AND ca.id = d.claim_attempt_id
   WHERE d.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', a.id,
               'environment', a.environment,
               'host', a.host,
               'site_id', a.site_id,
               'surfaces', a.surfaces,
               'expected_project', a.expected_project,
               'challenge_record_name', a.challenge_record_name,
               'challenge_token', CASE
                 WHEN a.started_by_kind = 'operator'
                      AND v_home_primary IS NULL
                      AND a.attempt_status = 'pending'
                      AND a.expires_at > pg_catalog.now()
                 THEN a.challenge_token
                 ELSE NULL
               END,
               'attempt_status', CASE
                 WHEN a.attempt_status = 'pending' AND a.expires_at <= pg_catalog.now() THEN 'expired'
                 ELSE a.attempt_status
               END,
               'last_checked_at', a.last_checked_at,
               'expires_at', a.expires_at,
               'created_at', a.created_at
             )
             ORDER BY a.created_at DESC
           ),
           '[]'::jsonb
         )
    INTO v_attempts
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND (
       a.attempt_status = 'pending'
       OR (
         a.attempt_status = 'expired'
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domain_verification_attempts AS live
            WHERE live.tenant_id = a.tenant_id
              AND live.environment = a.environment
              AND live.host = a.host
              AND live.attempt_status = 'pending'
              AND live.expires_at > pg_catalog.now()
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domains AS d
            WHERE d.tenant_id = a.tenant_id
              AND d.host = a.host
         )
       )
     );

  RETURN pg_catalog.jsonb_build_object(
    'onboarding_enabled', v_onboarding_enabled,
    'tenant_status', v_tenant_status,
    'home_primary_domain', v_home_primary,
    'sites', v_sites,
    'domains', v_domains,
    'attempts', v_attempts
  );
END;
$function$;

REVOKE ALL ON FUNCTION platform.fence_site_domain(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.fence_site_domain(uuid, text, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.fence_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_generation bigint,
  p_kind text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  IF (p_kind IN ('replacement', 'loss')) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: an organization fences its own domain as replacement or loss'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM private.share_lock_tenant(v_ctx.tenant_id);
  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id = v_ctx.assignment_id
      FOR SHARE;
  -- The waits are over and the membership is held: ask again.
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  RETURN private.fence_site_domain(
    v_ctx.tenant_id, p_host, p_generation, p_kind, p_reason, v_ctx.actor_id, v_ctx.assignment_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.replace_site_primary_domain(
  p_tenant_id uuid,
  p_site_id uuid,
  p_host text,
  p_generation bigint,
  p_old_host text,
  p_fence_kind text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM private.share_lock_tenant(v_ctx.tenant_id);
  PERFORM private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id = v_ctx.assignment_id
      FOR SHARE;
  -- The waits are over and the membership is held: ask again.
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  RETURN private.replace_site_primary_domain(
    v_ctx.tenant_id, p_site_id, p_host, p_generation, p_old_host, p_fence_kind, p_reason,
    v_ctx.actor_id, v_ctx.assignment_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_tenant_domain_onboarding(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_onboarding_enabled boolean;
  v_home_primary text;
  v_domains jsonb;
  v_attempts jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);

  SELECT h.primary_domain
    INTO v_home_primary
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = v_ctx.tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'host', d.host,
               'generation', d.generation,
               'site_id', d.site_id,
               'surfaces', d.surfaces,
               'expected_project', d.expected_project,
               'state', d.state,
               'is_home', (v_home_primary IS NOT NULL AND d.host = v_home_primary),
               'control_proved_at', d.control_proved_at,
               'attached_at', d.attached_at,
               'attached_by', d.attached_by,
               'routing_proved_at', d.routing_proved_at,
               'https_proved_at', d.https_proved_at,
               'sign_in_ready_at', d.sign_in_ready_at,
               'refusals_check', (
                 SELECT pg_catalog.jsonb_build_object(
                          'result', CASE WHEN e.passed THEN 'passed' ELSE 'failed' END,
                          'observed_at', e.observed_at
                        )
                   FROM public.site_domain_proof_evidence AS e
                  WHERE e.tenant_id = d.tenant_id
                    AND e.host = d.host
                    AND e.generation = d.generation
                    AND e.proof_step = 'refusals'
                  ORDER BY e.observed_at DESC, e.passed ASC, e.created_at DESC, e.ctid DESC
                  LIMIT 1
               ),
               'activation_proved_at', d.activation_proved_at,
               'fenced_at', d.fenced_at,
               'fenced_by', d.fenced_by,
               'fenced_kind', d.fenced_kind,
               'fenced_reason', d.fenced_reason,
               'claim_attempt_id', d.claim_attempt_id,
               'claim_challenge_record_name', ca.challenge_record_name,
               'claim_challenge_sha256', CASE
                 WHEN ca.challenge_sha256 IS NOT NULL THEN pg_catalog.encode(ca.challenge_sha256, 'hex')
                 ELSE NULL
               END
             )
             ORDER BY (v_home_primary IS NOT NULL AND d.host = v_home_primary) DESC, d.host
           ),
           '[]'::jsonb
         )
    INTO v_domains
    FROM public.site_domains AS d
    LEFT JOIN public.site_domain_verification_attempts AS ca
      ON ca.tenant_id = d.tenant_id
     AND ca.id = d.claim_attempt_id
   WHERE d.tenant_id = v_ctx.tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', a.id,
               'environment', a.environment,
               'host', a.host,
               'site_id', a.site_id,
               'surfaces', a.surfaces,
               'expected_project', a.expected_project,
               'challenge_record_name', a.challenge_record_name,
               'challenge_token', CASE
                 WHEN a.attempt_status = 'pending' AND a.expires_at > pg_catalog.now() THEN a.challenge_token
                 ELSE NULL
               END,
               'attempt_status', CASE
                 WHEN a.attempt_status IN ('pending','claimed') AND a.expires_at <= pg_catalog.now() THEN 'expired'
                 ELSE a.attempt_status
               END,
               'last_checked_at', a.last_checked_at,
               'expires_at', a.expires_at,
               'created_at', a.created_at
             )
             ORDER BY a.created_at DESC
           ),
           '[]'::jsonb
         )
    INTO v_attempts
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND (
       a.attempt_status = 'pending'
       OR (
         a.attempt_status = 'claimed'
         AND a.expires_at <= pg_catalog.now()
         AND EXISTS (
           SELECT 1 FROM public.site_domains d
            WHERE d.tenant_id = a.tenant_id AND d.host = a.host AND d.claim_attempt_id = a.id
              AND d.site_id = a.site_id AND d.activation_proved_at IS NULL
              AND d.fenced_at IS NULL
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
         a.attempt_status = 'expired'
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domain_verification_attempts AS live
            WHERE live.tenant_id = a.tenant_id
              AND live.environment = a.environment
              AND live.host = a.host
              AND live.attempt_status = 'pending'
              AND live.expires_at > pg_catalog.now()
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domains AS d
            WHERE d.tenant_id = a.tenant_id
              AND d.host = a.host
         )
       )
     );

  RETURN pg_catalog.jsonb_build_object(
    'onboarding_enabled', v_onboarding_enabled,
    'home_primary_domain', v_home_primary,
    'domains', v_domains,
    'attempts', v_attempts
  );
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.fence_site_domain(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.fence_site_domain(uuid, text, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.fence_site_domain(p_tenant_id uuid, p_host text, p_generation bigint, p_kind text, p_reason text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$ SELECT tenant_guard.fence_site_domain(p_tenant_id, p_host, p_generation, p_kind, p_reason); $$;

CREATE FUNCTION public.replace_site_primary_domain(
  p_tenant_id uuid, p_site_id uuid, p_host text, p_generation bigint, p_old_host text, p_fence_kind text, p_reason text
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$ SELECT tenant_guard.replace_site_primary_domain(p_tenant_id, p_site_id, p_host, p_generation, p_old_host, p_fence_kind, p_reason); $$;

CREATE FUNCTION public.operator_fence_site_domain(p_tenant_id uuid, p_host text, p_generation bigint, p_kind text, p_reason text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$ SELECT platform.fence_site_domain(p_tenant_id, p_host, p_generation, p_kind, p_reason); $$;

CREATE FUNCTION public.operator_replace_site_primary_domain(
  p_tenant_id uuid, p_site_id uuid, p_host text, p_generation bigint, p_old_host text, p_fence_kind text, p_reason text
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$ SELECT platform.replace_site_primary_domain(p_tenant_id, p_site_id, p_host, p_generation, p_old_host, p_fence_kind, p_reason); $$;

CREATE FUNCTION public.release_fenced_site_domain(
  p_tenant_id uuid, p_host text, p_generation bigint, p_reason text, p_observed_at timestamptz, p_evidence jsonb
)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$ SELECT platform.release_fenced_site_domain(p_tenant_id, p_host, p_generation, p_reason, p_observed_at, p_evidence); $$;

REVOKE ALL ON FUNCTION public.fence_site_domain(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.operator_fence_site_domain(uuid, text, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.operator_replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fence_site_domain(uuid, text, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.operator_fence_site_domain(uuid, text, bigint, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.operator_replace_site_primary_domain(uuid, uuid, text, bigint, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_fenced_site_domain(uuid, text, bigint, text, timestamptz, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
