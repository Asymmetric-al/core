-- Rollback of 20270357356000_al1048_xero_connection.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is rolled
-- back. It refuses while any Xero sign-in, grant or connection exists, and puts
-- the functions of 20270357339500 back as they were.
--
-- Run it in a quiet period. Dropping the new table takes ACCESS EXCLUSIVE on
-- public.tenants until this commits. While it waits for that lock (5 seconds at
-- most) and while it holds it, every read of public.tenants waits, giving
-- included.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_connection_attempts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_provider_grants IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_destination_connections IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_connection_attempts WHERE provider = 'xero')
     OR EXISTS (SELECT 1 FROM private.accounting_provider_grants WHERE provider = 'xero')
     OR EXISTS (SELECT 1 FROM private.accounting_destination_connections WHERE provider = 'xero') THEN
    RAISE EXCEPTION 'Xero connections hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION public.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'legal_entity_id', v_entity,
    'legal_entity_name', (
      SELECT COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name)
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'can_connect', private.outside_books_can_connect(v_ctx.tenant_id, v_entity),
    'connection', (
      SELECT pg_catalog.jsonb_build_object(
               'id', c.id,
               'attempt_id', c.attempt_id,
               'provider', c.provider,
               'environment', c.environment,
               'company_name', c.external_name,
               'company_id_ending', pg_catalog.right(c.external_id, 4),
               'country', c.external_country,
               'currency', c.external_currency,
               'connected_at', c.connected_at,
               'connected_by_name', NULLIF(
                 private.profile_display_name(c.connected_by), c.connected_by::TEXT)
             )
        FROM private.accounting_destination_connections AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.ended_at IS NULL
       ORDER BY c.destination_sequence DESC
       LIMIT 1
    ),
    'candidate', (
      SELECT pg_catalog.jsonb_build_object(
               'attempt_id', t.id,
               'provider', t.provider,
               'environment', t.environment,
               'company_name', t.external_name,
               'company_id_ending', pg_catalog.right(t.external_id, 4),
               'country', t.external_country,
               'currency', t.external_currency,
               'expires_at', t.expires_at
             )
        FROM private.accounting_connection_attempts AS t
       WHERE t.tenant_id = v_ctx.tenant_id
         AND t.legal_entity_id = v_entity
         AND t.status = 'review'
         AND private.accounting_attempt_problem(
               t, v_ctx.actor_id, v_ctx.assignment_id, 'review') IS NULL
       ORDER BY t.started_at DESC
       LIMIT 1
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_scopes TEXT[],
  p_state_sha256 TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_revision BIGINT;
  v_attempt UUID;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_provider IS NULL
     OR p_environment IS NULL
     OR p_scopes IS NULL
     OR p_state_sha256 IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_scopes IS DISTINCT FROM (
    CASE p_provider
      WHEN 'quickbooks_online' THEN ARRAY['com.intuit.quickbooks.accounting']
    END
  ) THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'superseded', sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.status IN ('started', 'consumed', 'review')
     AND t.expires_at <= pg_catalog.clock_timestamp();

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT r.revision INTO v_revision
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity;

  IF v_revision IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_attempt := pg_catalog.gen_random_uuid();

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'superseded', sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.status IN ('started', 'consumed', 'review')
     AND t.legal_entity_id = v_entity
     AND t.started_by = v_ctx.actor_id;

  INSERT INTO private.accounting_connection_attempts (
    tenant_id, id, legal_entity_id, provider, environment, scopes, setup_revision,
    state_sha256, grant_id, started_at, started_by, started_by_assignment_id,
    session_id, status, expires_at
  )
  VALUES (
    v_ctx.tenant_id, v_attempt, v_entity, p_provider, p_environment, p_scopes, v_revision,
    p_state_sha256, pg_catalog.gen_random_uuid(), v_now, v_ctx.actor_id, v_ctx.assignment_id,
    private.staff_request_session_id(), 'started', v_now + INTERVAL '10 minutes'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_started', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.reject_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_reason TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF (p_reason IN ('declined', 'provider_error')) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, v_attempt.legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'consumed');

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'failed'
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_rejected', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'reason', p_reason,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id
  );
END;
$$;

CREATE FUNCTION tenant_guard.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_external_id TEXT,
  p_external_name TEXT,
  p_external_country TEXT,
  p_external_currency TEXT,
  p_sealed_credentials TEXT,
  p_credential_key_id TEXT,
  p_access_expires_at TIMESTAMPTZ,
  p_refresh_expires_at TIMESTAMPTZ,
  p_refresh_hard_expires_at TIMESTAMPTZ,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_external_id IS NULL
     OR p_external_name IS NULL
     OR p_sealed_credentials IS NULL
     OR p_credential_key_id IS NULL
     OR p_access_expires_at IS NULL
     OR p_refresh_expires_at IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, v_attempt.legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);
  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'consumed');

  IF v_problem = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_refusal IS NOT NULL THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'failed'
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_rejected', 'legal_entity', v_entity::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'attempt_id', v_attempt.id,
        'reason', v_refusal,
        'correlation_id', p_correlation_id
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'review',
         expires_at = pg_catalog.clock_timestamp() + INTERVAL '30 minutes',
         external_id = p_external_id,
         external_name = p_external_name,
         external_country = p_external_country,
         external_currency = p_external_currency,
         sealed_credentials = p_sealed_credentials,
         credential_key_id = p_credential_key_id,
         access_expires_at = p_access_expires_at,
         refresh_expires_at = p_refresh_expires_at,
         refresh_hard_expires_at = p_refresh_hard_expires_at
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_company_read', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'credential_key_id', p_credential_key_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_attempt private.accounting_connection_attempts;
  v_done private.accounting_destination_connections;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
  v_connection UUID;
  v_constraint TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_provider IS NULL
     OR p_environment IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_done
    FROM private.accounting_destination_connections AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND (c.command_id = p_command_id OR c.attempt_id = p_attempt_id)
   ORDER BY c.command_id = p_command_id DESC
   LIMIT 1;

  IF FOUND THEN
    IF v_done.attempt_id <> p_attempt_id
       OR v_done.legal_entity_id <> v_entity
       OR v_done.connected_by <> v_ctx.actor_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', v_entity,
      'connection_id', v_done.id
    );
  END IF;

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  IF v_attempt.legal_entity_id <> v_entity THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'wrong_scope');
  END IF;

  v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);
  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'review');

  IF v_problem = 'expired' THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded', sealed_credentials = NULL
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;
  END IF;

  IF v_problem = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.provider <> p_provider OR v_attempt.environment <> p_environment THEN
    v_problem := 'wrong_scope';
  ELSE
    v_problem := v_refusal;
  END IF;

  IF v_problem IS NULL THEN
    v_now := pg_catalog.clock_timestamp();
    v_connection := pg_catalog.gen_random_uuid();

    BEGIN
      INSERT INTO private.accounting_destinations (
        tenant_id, legal_entity_id, sequence, kind, effective_from
      )
      VALUES (v_ctx.tenant_id, v_entity, 1, v_attempt.provider, v_now);

      INSERT INTO private.accounting_provider_grants (
        tenant_id, id, provider, environment, scopes,
        granted_at, granted_by, granted_by_assignment_id
      )
      VALUES (
        v_ctx.tenant_id, v_attempt.grant_id, v_attempt.provider, v_attempt.environment,
        v_attempt.scopes, v_attempt.consumed_at, v_ctx.actor_id, v_ctx.assignment_id
      );

      INSERT INTO private.accounting_grant_credentials (
        tenant_id, grant_id, generation, sealed_credentials, key_id,
        access_expires_at, refresh_expires_at, refresh_hard_expires_at, received_at
      )
      VALUES (
        v_ctx.tenant_id, v_attempt.grant_id, 1, v_attempt.sealed_credentials,
        v_attempt.credential_key_id, v_attempt.access_expires_at,
        v_attempt.refresh_expires_at, v_attempt.refresh_hard_expires_at,
        v_attempt.consumed_at
      );

      INSERT INTO private.accounting_destination_connections (
        tenant_id, id, legal_entity_id, destination_sequence, provider, environment,
        external_id, external_name, external_country, external_currency, attempt_id,
        grant_id, connected_at, connected_by, connected_by_assignment_id, command_id
      )
      VALUES (
        v_ctx.tenant_id, v_connection, v_entity, 1, v_attempt.provider, v_attempt.environment,
        v_attempt.external_id, v_attempt.external_name, v_attempt.external_country,
        v_attempt.external_currency, v_attempt.id, v_attempt.grant_id, v_now,
        v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      );
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

      IF v_constraint <> 'accounting_destination_connections_company_key' THEN
        RAISE;
      END IF;

      v_problem := 'company_not_available';
    END;
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = CASE WHEN v_problem IS NULL THEN 'connected' ELSE 'failed' END,
         sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  IF v_problem IS NULL OR v_refusal = 'books_exist' THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded', sealed_credentials = NULL
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.legal_entity_id = v_entity
       AND t.status IN ('started', 'consumed', 'review');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE WHEN v_problem IS NULL
      THEN 'accounting_connection_confirmed' ELSE 'accounting_connection_rejected' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'connection_id', CASE WHEN v_problem IS NULL THEN v_connection END,
      'grant_id', CASE WHEN v_problem IS NULL THEN v_attempt.grant_id END,
      'reason', v_problem,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ))
  );

  IF v_problem = 'wrong_scope' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_problem);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', v_entity,
    'connection_id', v_connection
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_external_id TEXT,
  p_external_name TEXT,
  p_external_country TEXT,
  p_external_currency TEXT,
  p_sealed_credentials TEXT,
  p_credential_key_id TEXT,
  p_access_expires_at TIMESTAMPTZ,
  p_refresh_expires_at TIMESTAMPTZ,
  p_refresh_hard_expires_at TIMESTAMPTZ,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.stage_accounting_connection(
    p_tenant_id, p_attempt_id, p_external_id, p_external_name, p_external_country, p_external_currency, p_sealed_credentials, p_credential_key_id, p_access_expires_at, p_refresh_expires_at, p_refresh_hard_expires_at, p_correlation_id
  );
$$;

ALTER FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_attempt_id, p_provider, p_environment,
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

DROP TRIGGER drop_accounting_candidates ON private.accounting_connection_attempts;
DROP FUNCTION private.drop_accounting_candidates();
DROP FUNCTION private.accounting_login_family(UUID, TEXT, TEXT, TEXT);
DROP TABLE private.accounting_connection_candidates;

ALTER TABLE private.accounting_destination_connections
  DROP CONSTRAINT accounting_destination_connections_xero_check,
  DROP COLUMN provider_connection_id,
  DROP COLUMN candidate_id;

ALTER TABLE private.accounting_connection_attempts
  DROP CONSTRAINT accounting_connection_attempts_company_check,
  DROP CONSTRAINT accounting_connection_attempts_credentials_check,
  DROP COLUMN login_issued_at,
  DROP COLUMN login_sha256,
  DROP COLUMN family_grant_id,
  DROP COLUMN grant_generation,
  DROP COLUMN reached_connection_ids,
  ADD CONSTRAINT accounting_connection_attempts_credentials_check CHECK (
    CASE WHEN status = 'review'
      THEN external_id IS NOT NULL
           AND external_name IS NOT NULL
           AND sealed_credentials IS NOT NULL
           AND credential_key_id IS NOT NULL
           AND access_expires_at IS NOT NULL
           AND refresh_expires_at IS NOT NULL
      ELSE sealed_credentials IS NULL
    END
  );

ALTER TABLE private.accounting_grant_credentials
  DROP COLUMN login_issued_at;

DROP INDEX private.accounting_provider_grants_login_key;
DROP INDEX private.accounting_provider_grants_tenant_login_key;

ALTER TABLE private.accounting_provider_grants
  DROP CONSTRAINT accounting_provider_grants_login_check,
  DROP COLUMN login_sha256;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
