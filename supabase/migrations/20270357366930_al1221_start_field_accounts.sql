-- AL-1221. Finance starts one whole cohort once. Only a disposable database
-- can rehearse this with synthetic evidence. No production or earlier-balance
-- writer exists. The sealed opening supplies the first day and every zero.
--
-- Locks. New table only. A command holds the live assignment and entity
-- grants, the entity, Giving's start lock, the comparison and the review.
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_starts') IS NOT NULL;
-- Down: rollback_20270357366930_al1221_start_field_accounts.sql before use only.
-- Grants: docs/security/function-execute-grants/al-1221-start-field-accounts.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_starts (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  manifest_id UUID NOT NULL,
  readiness_id UUID NOT NULL,
  command_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  captured_cursor BIGINT NOT NULL CHECK (captured_cursor = 0),
  PRIMARY KEY (tenant_id, legal_entity_id, currency),
  UNIQUE (tenant_id, command_id),
  UNIQUE (tenant_id, legal_entity_id, currency, manifest_id),
  FOREIGN KEY (tenant_id, legal_entity_id, currency, manifest_id)
    REFERENCES private.field_account_opening_manifests(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, currency, readiness_id)
    REFERENCES private.field_account_readiness_manifests(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE private.field_account_starts OWNER TO postgres;
ALTER TABLE private.field_account_starts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_starts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_starts FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER field_account_starts_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_starts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_starts_no_truncate
  BEFORE TRUNCATE ON private.field_account_starts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_starts ENABLE ALWAYS TRIGGER field_account_starts_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_starts_no_truncate;

COMMENT ON TABLE private.field_account_starts IS
  'The sole Field Account cutover and operation receipt. Synthetic rehearsal only. No zero entries or second balance (AL-1221).';

CREATE FUNCTION private.field_account_start_receipt(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_command_id UUID,
  p_actor_id UUID, p_assignment_id UUID
)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'commandId', s.command_id, 'legalEntityId', s.legal_entity_id, 'currency', s.currency,
    'throughDate', m.through_date, 'timeZone', m.time_zone, 'startedAt', m.boundary_at,
    'recordedAt', s.recorded_at, 'readinessId', s.readiness_id, 'proofClass', r.proof_class)
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifests AS m
      ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
    JOIN private.field_account_readiness_manifests AS r
      ON r.tenant_id = s.tenant_id AND r.legal_entity_id = s.legal_entity_id AND r.currency = s.currency
     AND r.id = s.readiness_id AND r.manifest_id = s.manifest_id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND s.command_id = p_command_id AND s.recorded_by = p_actor_id
     AND s.recorded_by_assignment_id = p_assignment_id
     AND p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)
     AND private.environment_kind() = 'disposable' AND r.proof_class = 'synthetic';
$$;
ALTER FUNCTION private.field_account_start_receipt(UUID, UUID, TEXT, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_start_receipt(UUID, UUID, TEXT, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_start_receipt(UUID, UUID, TEXT, UUID, UUID, UUID)
  TO tenant_guard;

-- Only a committed row counts here. Giving's conservative busy answer is
-- appropriate for queuing, but would display an uncommitted start to staff.
CREATE FUNCTION private.field_account_practice_openings(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'currency', s.currency, 'throughDate', m.through_date) ORDER BY s.currency)
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifests AS m
      ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
    JOIN private.field_account_readiness_manifests AS r
      ON r.tenant_id = s.tenant_id AND r.id = s.readiness_id AND r.manifest_id = s.manifest_id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
     AND p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)
     AND private.environment_kind() = 'disposable' AND r.proof_class = 'synthetic';
$$;
ALTER FUNCTION private.field_account_practice_openings(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_practice_openings(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_practice_openings(UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_field_accounts_doorway(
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
  v_allowed UUID[];
  v_answer JSONB;
  v_practice JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view');

  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_legal_entity_id IS NOT NULL
     AND (p_legal_entity_id = ANY (v_allowed)) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF NOT EXISTS (
    SELECT FROM public.legal_entities AS le WHERE le.tenant_id = v_ctx.tenant_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'legal_entity_missing');
  ELSIF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF p_legal_entity_id IS NULL AND pg_catalog.cardinality(v_allowed) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multi_entity_not_ready');
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'status', 'not_started',
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'observed_at', pg_catalog.statement_timestamp()
         )
    INTO v_answer
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = COALESCE(p_legal_entity_id, v_allowed[1]);

  IF 'field_accounts.start' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)) THEN
    v_practice := private.field_account_practice_openings(
      v_ctx.tenant_id, COALESCE(p_legal_entity_id, v_allowed[1]));
    IF v_practice IS NOT NULL THEN
      v_answer := v_answer || pg_catalog.jsonb_build_object('status', 'practice_started', 'practice', v_practice);
    END IF;
  END IF;
  RETURN v_answer;
END;
$$;

CREATE FUNCTION tenant_guard.read_field_account_start(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_command_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s'
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_receipt JSONB;
  v_session UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.start');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.start');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  -- Let a start that lost its connection finish before looking for its receipt.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  v_session := private.staff_request_session_id();
  IF private.staff_session_required(v_ctx.actor_id, v_session)
     AND NOT private.staff_session_is_current(v_ctx.actor_id, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  v_receipt := private.field_account_start_receipt(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_command_id, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_receipt IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'receipt', v_receipt);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_field_account_start(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_start(UUID, UUID, TEXT, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_start(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_command_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_account_start(p_tenant_id, p_legal_entity_id, p_currency, p_command_id);
$$;
ALTER FUNCTION public.read_field_account_start(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_start(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_start(UUID, UUID, TEXT, UUID) TO authenticated;
-- Keep the original signatures and owners. Restoring rehearsal data into
-- another environment must not make a synthetic start effective there.
CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  OUT started_at TIMESTAMPTZ, OUT cutover_zone TEXT
)
RETURNS RECORD LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.boundary_at, m.time_zone
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifests AS m ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND private.environment_kind() = 'disposable';
$$;

CREATE OR REPLACE FUNCTION private.field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  OUT basis TEXT, OUT through_date DATE, OUT captured_cursor BIGINT,
  OUT manifest_id UUID, OUT manifest_sha256 TEXT
)
RETURNS RECORD LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.basis, m.through_date, s.captured_cursor, s.manifest_id, m.manifest_sha256
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifests AS m ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND private.environment_kind() = 'disposable';
$$;

CREATE OR REPLACE FUNCTION private.field_account_opening_positions(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TABLE (field_account_id UUID, amount_minor BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p.field_account_id, p.position_minor
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifest_positions AS p
      ON p.tenant_id = s.tenant_id AND p.manifest_id = s.manifest_id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND private.environment_kind() = 'disposable';
$$;

INSERT INTO private.field_records_purposes
  (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES ('field_account_start', 'decisions', 'replaced', 'field_accounts.start',
        ARRAY['private.field_account_starts'], ARRAY['activity_log']);

CREATE FUNCTION private.field_records_of_field_account_start(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT s.currency, s.recorded_at, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         ARRAY(SELECT a.support_assignment_id
                 FROM private.field_account_opening_manifest_positions AS p
                 JOIN private.field_accounts AS a ON a.tenant_id = p.tenant_id AND a.id = p.field_account_id
                WHERE p.tenant_id = s.tenant_id AND p.manifest_id = s.manifest_id),
         '{}'::UUID[], NULL::BIGINT, s.currency, 'synthetic'::TEXT
    FROM private.field_account_starts AS s
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id;
$$;
ALTER FUNCTION private.field_records_of_field_account_start(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_records_of_field_account_start(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Only this function may change the three readers' answer. The guard has
-- no rights on the start, on ingestion, or on Giving's work queue.
CREATE FUNCTION private.record_field_account_start(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID,
  p_readiness_sha256 TEXT, p_actor_id UUID, p_assignment_id UUID, p_command_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_review private.field_account_readiness_manifests;
  v_prior private.field_account_starts;
  v_scope TEXT;
  v_faults TEXT[];
  v_readers TEXT;
  v_receipt JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
       pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_start_scope' USING ERRCODE = '42501';
  END IF;
  IF private.environment_kind() IS DISTINCT FROM 'disposable' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_scope := p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('field_accounts:' || v_scope, 0));

  -- A retry must find its own receipt even when a gift has since changed.
  SELECT * INTO v_prior FROM private.field_account_starts AS s
   WHERE s.tenant_id = p_tenant_id AND s.command_id = p_command_id;
  IF FOUND THEN
    IF (v_prior.legal_entity_id, v_prior.currency, v_prior.recorded_by, v_prior.recorded_by_assignment_id)
       IS DISTINCT FROM (p_legal_entity_id, p_currency, p_actor_id, p_assignment_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    IF v_prior.readiness_id IS DISTINCT FROM p_readiness_id OR NOT EXISTS (
      SELECT 1 FROM private.field_account_readiness_manifests AS r
       WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id AND r.currency = p_currency
         AND r.id = p_readiness_id AND r.readiness_sha256 = p_readiness_sha256) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    v_receipt := private.field_account_start_receipt(
      p_tenant_id, p_legal_entity_id, p_currency, p_command_id, p_actor_id, p_assignment_id);
    IF v_receipt IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'receipt', v_receipt);
  END IF;

  SELECT r.* INTO v_review
    FROM private.field_account_readiness_manifests AS r
    JOIN private.field_account_opening_manifests AS m
      ON m.tenant_id = r.tenant_id AND m.legal_entity_id = r.legal_entity_id AND m.currency = r.currency
     AND m.id = r.manifest_id AND m.manifest_sha256 = r.manifest_sha256
   WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id AND r.currency = p_currency
     AND r.id = p_readiness_id AND r.readiness_sha256 = p_readiness_sha256
     AND r.recorded_by = p_actor_id AND r.recorded_by_assignment_id = p_assignment_id
     AND r.proof_class = 'synthetic' AND m.state = 'prepared' AND m.basis = 'no_prior_position';
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM private.field_account_starts AS s
              WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_started');
  END IF;

  -- A refusal also rolls back the hold's cleanup of work from a failed start.
  BEGIN
    PERFORM private.hold_field_account_gifts(p_tenant_id, p_legal_entity_id, p_currency);
    v_scope := v_scope || ':' || p_currency;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'field_account_opening_shadow:' || v_scope, 0));
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'field_account_readiness:' || v_scope, 0));

    SELECT proof_sha256 INTO v_readers
      FROM private.field_support_reader_proof(p_tenant_id, p_legal_entity_id, p_currency);

    -- New statement, new READ COMMITTED snapshot after every wait. D27
    -- rechecks the sealed D17 opening and comparison as well as its own pins.
    v_faults := private.field_account_rehearsal_faults(
      p_tenant_id, p_legal_entity_id, p_currency, p_readiness_id, p_readiness_sha256,
      p_actor_id, p_assignment_id);
    IF v_faults IS DISTINCT FROM '{}'::TEXT[] THEN
      RAISE EXCEPTION 'review_changed' USING ERRCODE = 'P1221';
    END IF;

    INSERT INTO private.field_account_starts (
      tenant_id, legal_entity_id, currency, manifest_id, readiness_id, command_id,
      recorded_by, recorded_by_assignment_id, captured_cursor
    ) VALUES (
      p_tenant_id, p_legal_entity_id, p_currency, v_review.manifest_id, p_readiness_id,
      p_command_id, p_actor_id, p_assignment_id, 0
    ) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'operation_taken' USING ERRCODE = 'P1222';
    END IF;

    -- This basis admits no occurrences. The independent capture must agree.
    IF private.capture_field_account_ingestion(p_tenant_id, p_legal_entity_id, p_currency)
       IS DISTINCT FROM 0 THEN
      v_faults := ARRAY['accounts_in_use'];
      RAISE EXCEPTION 'prior_position' USING ERRCODE = 'P1221';
    END IF;
    v_faults := private.field_account_opening_faults(p_tenant_id, p_legal_entity_id, p_currency, TRUE);
    IF v_faults IS DISTINCT FROM '{}'::TEXT[] THEN
      RAISE EXCEPTION 'opening_changed' USING ERRCODE = 'P1221';
    END IF;

    DELETE FROM private.field_account_opening_shadow_lines AS w
     WHERE w.tenant_id = p_tenant_id AND w.shadow_id = v_review.shadow_id;
    DELETE FROM private.field_account_opening_shadow_gifts AS w
     WHERE w.tenant_id = p_tenant_id AND w.shadow_id = v_review.shadow_id;

    PERFORM private.queue_field_account_gifts_since_start(p_tenant_id, p_legal_entity_id, p_currency);
    v_faults := private.field_support_reader_faults(p_tenant_id, p_legal_entity_id, p_currency, v_readers);
    IF v_faults IS DISTINCT FROM '{}'::TEXT[] THEN
      RAISE EXCEPTION 'readers_changed' USING ERRCODE = 'P1221';
    END IF;
    -- A Finance save takes its own entity lock. Take the shared lock last
    -- and compare with the reviewed choice, including a repeat selection.
    v_faults := private.field_account_publication_faults(
      p_tenant_id, p_legal_entity_id, v_review.content::JSONB #>> '{evidence,publicationSha256}');
    IF v_faults IS DISTINCT FROM '{}'::TEXT[] THEN
      RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'P1221';
    END IF;
    v_receipt := private.field_account_start_receipt(
      p_tenant_id, p_legal_entity_id, p_currency, p_command_id, p_actor_id, p_assignment_id);
    IF v_receipt IS NULL THEN
      RAISE EXCEPTION 'receipt_missing' USING ERRCODE = 'P1222';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P1221' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'blocked',
        'cause', CASE WHEN 'publication_changed' = ANY (v_faults) THEN 'publication_changed'
                      ELSE COALESCE(v_faults[1], 'review_changed') END);
    WHEN SQLSTATE 'P1222' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END;
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'receipt', v_receipt);
END;
$$;
ALTER FUNCTION private.record_field_account_start(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_field_account_start(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_field_account_start(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, UUID)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_field_accounts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID,
  p_readiness_sha256 TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s'
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
  v_session UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.start');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_currency ~ '^[a-z]{3}$' AND p_readiness_sha256 ~ '^[0-9a-f]{64}$'
      AND pg_catalog.num_nonnulls(p_legal_entity_id, p_readiness_id, p_command_id, p_correlation_id) = 4)
     IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.start');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_result := private.record_field_account_start(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_readiness_id, p_readiness_sha256,
    v_ctx.actor_id, v_ctx.assignment_id, p_command_id);
  v_session := private.staff_request_session_id();
  IF private.staff_session_required(v_ctx.actor_id, v_session)
     AND NOT private.staff_session_is_current(v_ctx.actor_id, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  IF v_result ->> 'outcome' = 'applied' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_accounts_started', 'legal_entity',
            p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
              'correlation_id', p_correlation_id, 'currency', p_currency,
              'readiness_id', p_readiness_id, 'proof_class', 'synthetic'));
  END IF;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_field_accounts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID,
  p_readiness_sha256 TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.start_field_accounts(p_tenant_id, p_legal_entity_id, p_currency,
    p_readiness_id, p_readiness_sha256, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  TO authenticated;


DO $capability$
DECLARE
  v_anchor CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.prepare_opening''),\n';
  v_line CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.start''),\n';
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_anchor, ''))
       <> pg_catalog.length(v_anchor)
     OR pg_catalog.strpos(v_text, v_line) > 0 THEN
    RAISE EXCEPTION 'authz.assignment_capabilities has another text than expected'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_anchor, v_anchor || v_line);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
