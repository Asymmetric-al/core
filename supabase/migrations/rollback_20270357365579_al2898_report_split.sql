-- Rollback of 20270357365579_al2898_report_split.sql. Operator use only; the migration
-- runner never applies it. Run it only after everything that calls the inner functions
-- from another entry is rolled back. The functions only read, so nothing is lost.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_report(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_first_month DATE,
  p_last_month DATE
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
  v_books RECORD;
  v_opening DATE;
  v_today DATE;
  v_revision BIGINT;
  v_months JSONB;
  v_first DATE;
  v_last DATE;
  v_year DATE;
  v_scope JSONB;
  v_report JSONB;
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  LOOP
    SELECT COALESCE(pg_catalog.max(c.sequence), 0) INTO v_revision
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation;

    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'period_start', m.period_start,
               'period_end', m.period_end,
               'fiscal_year_start', m.fiscal_year_start,
               'state', m.state,
               'out_of_date', m.out_of_date
             ) ORDER BY m.period_start), '[]'::JSONB),
           COALESCE(p_last_month,
                    pg_catalog.max(m.period_start) FILTER (WHERE m.period_end < v_today),
                    pg_catalog.max(m.period_start))
      INTO v_months, v_last
      FROM private.native_periods(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS m
     WHERE m.period_start <= v_today;

    v_scope := pg_catalog.jsonb_build_object(
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'opening_date', v_opening,
      'months', v_months);

    IF v_last IS NULL OR v_last < v_opening OR p_first_month < v_opening THEN
      RETURN v_scope OPERATOR(pg_catalog.||)
        pg_catalog.jsonb_build_object('outcome', 'before_opening');
    END IF;

    SELECT m.fiscal_year_start INTO v_year
      FROM pg_catalog.jsonb_to_recordset(v_months)
             AS m(period_start DATE, fiscal_year_start DATE)
     WHERE m.period_start = v_last;

    v_first := COALESCE(p_first_month, v_year);

    IF v_year IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_months) AS m(period_start DATE)
       WHERE m.period_start = v_first
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
    ELSIF v_first < v_year OR v_first > v_last THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'months_not_in_one_year');
    END IF;

    v_report := private.accounting_report_figures(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_first, v_last);

    EXIT WHEN (v_report ->> 'period_revision')::BIGINT = v_revision;
  END LOOP;

  RETURN v_scope OPERATOR(pg_catalog.||) v_report OPERATOR(pg_catalog.-) 'period_revision';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_report_gaps(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_last_month DATE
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
  v_books RECORD;
  v_opening DATE;
  v_before DATE;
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
               + INTERVAL '1 month')::DATE;

  IF (v_before > v_opening AND v_before <= (
        SELECT pg_catalog.max(m.period_end) + 1
          FROM private.native_periods(
            v_ctx.tenant_id, v_entity, v_books.native_preparation,
            (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE) AS m
      )) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'entries', (
      SELECT pg_catalog.count(*)
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND e.entry_date < v_before
    ),
    'opening_recorded', EXISTS (
      SELECT 1
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND e.entry_date < v_before
         AND e.origin = 'opening'
    ),
    'gifts_not_released', private.accounting_gifts_not_released(
      v_ctx.tenant_id, v_entity, v_opening, v_before),
    'gifts_changed', private.accounting_posted_gifts_changed(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_before),
    'shared_cost_months', (
      SELECT pg_catalog.count(*)
        FROM pg_catalog.generate_series(
          v_opening::TIMESTAMP, v_before - INTERVAL '1 month', INTERVAL '1 month') AS m(starts)
       WHERE EXISTS (
         SELECT 1 FROM private.native_shared_cost_left(
           v_ctx.tenant_id, v_entity, v_books.native_preparation, m.starts::DATE))
    ),
    'activity_location', COALESCE((
      SELECT v.content::JSONB #>> '{choices,native_books,foreign_activity_location}'
        FROM private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS v
    ), 'not_decided')
  ) OPERATOR(pg_catalog.||) private.accounting_terms_not_decided(
    v_ctx.tenant_id, v_entity, v_opening, v_before);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_legal_entity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT legal_entity_id UUID,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_entities UUID[];
  v_allowed UUID[];
  v_started UUID[];
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(le.id ORDER BY le.id), ARRAY[]::UUID[])
    INTO v_entities
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id;

  SELECT authz.assignment_legal_entities(m.id)
    INTO v_allowed
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.user_id = tenant_guard.caller_id()
     AND m.id = COALESCE(tenant_guard.request_assignment_id(), m.id)
     AND m.is_active
     AND m.revoked_at IS NULL;

  IF p_legal_entity_id IS NOT NULL
     AND (p_legal_entity_id = ANY (v_allowed)) IS NOT TRUE THEN
    problem := 'not_found';
    RETURN;
  END IF;

  IF pg_catalog.cardinality(v_entities) = 0 THEN
    problem := 'legal_entity_missing';
    RETURN;
  END IF;

  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    problem := 'not_found';
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(r.legal_entity_id), ARRAY[]::UUID[])
    INTO v_started
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.legal_entity_id = ANY (v_allowed)
     AND (p_legal_entity_id IS NULL OR r.legal_entity_id = p_legal_entity_id);

  IF pg_catalog.cardinality(v_started) = 1 THEN
    legal_entity_id := v_started[1];
  ELSIF pg_catalog.cardinality(v_entities) > 1 THEN
    problem := 'multi_entity_not_ready';
  ELSE
    legal_entity_id := v_entities[1];
  END IF;
END;
$$;

DROP FUNCTION private.accounting_report_gaps(tenant_guard.command_context, UUID, DATE);
DROP FUNCTION private.accounting_report(tenant_guard.command_context, UUID, DATE, DATE);
DROP FUNCTION private.accounting_legal_entity_of(UUID, UUID, UUID);

COMMIT;
