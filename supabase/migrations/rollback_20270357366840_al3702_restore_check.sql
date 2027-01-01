-- Rollback of 20270357366840_al3702_restore_check.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while 20270357366841 is still applied, and while any set of books has
-- started, was held or was checked. It restores
-- the bodies that 20270357348000 gave private.native_period_admission and
-- tenant_guard.change_accounting_period, the body that 20270357363500 gave
-- private.correction_answer, and the comment that 20270357110000 gave
-- private.native_books_can_start. From private.accounting_refund_candidate and
-- tenant_guard.settle_bank_reconciliation it takes only the lines that the migration
-- added, and stops when it doesn't find them.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_book_checks IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.native_transfer_entry(jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366841 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_book_checks) THEN
    RAISE EXCEPTION 'the checks of the books hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_accounting_book_check(UUID, UUID);
DROP FUNCTION public.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_book_check(UUID, UUID);
DROP FUNCTION tenant_guard.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.change_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_period_start DATE,
  p_expected_revision BIGINT,
  p_reason TEXT,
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
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_books RECORD;
  v_period RECORD;
  v_from_hard_close BOOLEAN;
  v_change private.accounting_period_changes;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_period_start IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE
     OR (p_action IN ('soft_close', 'reopen_to_soft_closed', 'reopen_to_open')) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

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

  SELECT * INTO v_change
    FROM private.accounting_period_changes AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF (v_change.changed_by = v_ctx.actor_id
        AND v_change.legal_entity_id = v_entity
        AND v_change.period_start = p_period_start
        AND v_change.sequence = p_expected_revision + 1
        AND v_change.reason = v_reason
        AND CASE
              WHEN v_change.to_state = 'open' THEN 'reopen_to_open'
              WHEN v_change.to_state = 'soft_closed' AND v_change.from_state = 'hard_closed'
                THEN 'reopen_to_soft_closed'
              WHEN v_change.to_state = 'soft_closed' THEN 'soft_close'
            END = p_action) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'period_start', v_change.period_start,
      'revision', v_change.sequence
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  ELSIF p_expected_revision <> (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT p.* INTO v_period
    FROM private.native_periods(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, (
        SELECT (pg_catalog.clock_timestamp()
                AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
      )) AS p
   WHERE p.period_start = p_period_start;

  v_from_hard_close := v_period.state = 'hard_closed'
    OR (v_period.state = 'soft_closed' AND (
      SELECT c.from_state
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.native_preparation = v_books.native_preparation
         AND c.period_start = p_period_start
       ORDER BY c.sequence DESC
       LIMIT 1
    ) = 'hard_closed');

  v_problem := CASE
    WHEN v_period.period_start IS NULL THEN 'period_unknown'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN p_action = 'soft_close' THEN v_period.soft_close_refusal
    WHEN v_period.state = 'open' THEN 'period_is_open'
    WHEN p_action = 'reopen_to_soft_closed' AND v_period.state = 'soft_closed'
      THEN 'period_is_soft_closed'
    WHEN p_action = 'reopen_to_open' AND v_from_hard_close
         AND ('accounting.open_closed_periods'
                = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
      THEN 'full_opening_not_allowed'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  IF v_from_hard_close THEN
    PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  END IF;

  INSERT INTO private.accounting_period_changes (
    tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
    to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_revision + 1,
    p_period_start, v_period.state,
    CASE p_action WHEN 'reopen_to_open' THEN 'open' ELSE 'soft_closed' END,
    v_reason, pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  RETURNING * INTO v_change;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE p_action WHEN 'soft_close' THEN 'accounting_period_soft_closed'
      ELSE 'accounting_period_reopened' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_change.native_preparation,
      'period_start', v_change.period_start,
      'from_state', v_change.from_state,
      'to_state', v_change.to_state,
      'revision', v_change.sequence,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'period_start', v_change.period_start,
    'revision', v_change.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.target, v.old_text, v.new_text
      FROM (VALUES
      ('tenant_guard.settle_bank_reconciliation(uuid,uuid,uuid,text,text,bigint,uuid,uuid)',
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := private.native_books_hold(
    v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  SELECT s.starts_on INTO v_starts_on
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT s.starts_on INTO v_starts_on
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)',
       $old$      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;

  v_reason := private.native_books_hold(p_tenant_id, p_legal_entity_id, native_preparation);

  IF v_reason IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', v_reason);
  END IF;
$old$,
       $new$      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;
$new$)
      ) AS v(target, old_text, new_text)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %', change.target;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.correction_answer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_content JSONB,
  p_booking TEXT,
  p_cause TEXT,
  p_source_effective_date DATE,
  p_discovered_on DATE,
  p_provider_posting_date DATE,
  p_treatment TEXT,
  p_reason TEXT,
  p_person tenant_guard.command_context
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_settled_by TEXT;
  v_entry_kind TEXT := CASE p_cause
    WHEN 'accounting_policy_or_mapping_correction' THEN 'adjusting' ELSE 'release' END;
  v_gate RECORD;
  v_month RECORD;
  v_book RECORD;
  v_today DATE;
  v_start DATE;
  v_rule JSONB;
  v_status TEXT;
  v_because TEXT;
  v_treatments TEXT[] := ARRAY[]::TEXT[];
  v_recommended TEXT;
  v_treatment TEXT;
  v_first_open DATE;
  v_later_year BOOLEAN := FALSE;
  v_accounting_date DATE;
BEGIN
  IF (p_booking IN ('correction', 'late_first_booking')) IS NOT TRUE
     OR p_source_effective_date IS NULL
     OR NOT pg_catalog.isfinite(p_source_effective_date)
     OR p_discovered_on IS NULL
     OR NOT pg_catalog.isfinite(p_discovered_on) THEN
    RAISE EXCEPTION 'correction_question_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT k.settled_by INTO v_settled_by
    FROM private.correction_causes() AS k
   WHERE k.cause = p_cause;

  SELECT * INTO v_gate
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, p_source_effective_date, v_entry_kind, p_person, p_reason);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  <<asked>>
  BEGIN
    IF p_booking = 'late_first_booking' AND p_cause IS NOT NULL THEN
      v_status := 'refused';
      v_because := 'cause_not_expected';
      EXIT asked;
    ELSIF p_booking = 'correction' AND v_settled_by IS NULL THEN
      v_status := 'refused';
      v_because := 'cause_unknown';
      EXIT asked;
    ELSIF v_settled_by = 'accountant' THEN
      v_status := 'accountant';
      v_because := 'potential_prior_period_error';
      EXIT asked;
    ELSIF v_settled_by = 'provider' THEN
      v_status := CASE WHEN v_gate.status = 'books_not_native'
        THEN 'not_covered_yet' ELSE 'does_not_apply' END;
      v_because := 'only_a_provider_causes_it';
      EXIT asked;
    ELSIF v_gate.status = 'books_not_native' OR p_content IS NULL THEN
      v_status := 'not_confirmed';
      v_because := 'no_version_for_these_books';
      EXIT asked;
    ELSIF p_provider_posting_date IS NOT NULL THEN
      v_status := 'refused';
      v_because := 'provider_date_not_expected';
      EXIT asked;
    ELSIF GREATEST(p_source_effective_date, p_discovered_on) > v_today THEN
      v_status := 'refused';
      v_because := 'date_in_future';
      EXIT asked;
    ELSIF p_discovered_on < p_source_effective_date THEN
      v_status := 'refused';
      v_because := 'discovered_before_it_happened';
      EXIT asked;
    ELSIF v_gate.status = 'reason_missing' THEN
      v_status := 'refused';
      v_because := 'reason_missing';
      EXIT asked;
    ELSIF v_entry_kind = 'adjusting' AND v_gate.period_state = 'soft_closed'
          AND v_gate.status = 'admitted' AND pg_catalog.char_length(p_reason) > 500 THEN
      v_status := 'refused';
      v_because := 'reason_too_long';
      EXIT asked;
    END IF;

    v_rule := p_content -> 'months' -> CASE v_gate.status
      WHEN 'admitted' THEN 'open'
      WHEN 'release_waits' THEN 'soft_closed'
      WHEN 'permission_needed' THEN 'soft_closed'
      WHEN 'period_hard_closed' THEN 'hard_closed'
      WHEN 'before_opening' THEN 'before_opening'
    END;

    IF v_rule IS NULL THEN
      RAISE EXCEPTION 'correction_month_unknown'
        USING ERRCODE = '55000';
    END IF;

    v_treatments := ARRAY(
      SELECT t.treatment
        FROM pg_catalog.jsonb_array_elements_text(v_rule -> 'treatments')
          WITH ORDINALITY AS t(treatment, place)
       ORDER BY t.place
    );
    v_recommended := v_rule ->> 'recommended';

    IF 'first_open_month' = ANY (v_treatments) THEN
      SELECT p.opening_date, p.fiscal_year_first_month
        INTO v_book
        FROM private.accounting_native_preparations AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.legal_entity_id = p_legal_entity_id
         AND p.preparation = v_gate.native_preparation;

      v_start := GREATEST(
        pg_catalog.date_trunc('month', p_source_effective_date::TIMESTAMP)::DATE,
        v_book.opening_date);

      WHILE v_start <= v_today LOOP
        SELECT * INTO v_month
          FROM private.native_period_admission(
            p_tenant_id, p_legal_entity_id, v_start, 'ordinary', NULL, NULL);

        v_first_open := CASE WHEN v_month.status = 'admitted'
          THEN COALESCE(v_first_open, v_start) END;
        v_start := (v_start + INTERVAL '1 month')::DATE;
      END LOOP;

      IF v_first_open IS NULL THEN
        v_treatments := pg_catalog.array_remove(v_treatments, 'first_open_month');
        v_recommended := NULLIF(v_recommended, 'first_open_month');
      ELSE
        SELECT y.booked > y.happened
          INTO v_later_year
          FROM (
            SELECT pg_catalog.date_trunc('month', d.happened::TIMESTAMP)
                     - pg_catalog.make_interval(months =>
                         (EXTRACT(MONTH FROM d.happened)::INTEGER
                          - v_book.fiscal_year_first_month + 12) % 12) AS happened,
                   pg_catalog.date_trunc('month', d.booked::TIMESTAMP)
                     - pg_catalog.make_interval(months =>
                         (EXTRACT(MONTH FROM d.booked)::INTEGER
                          - v_book.fiscal_year_first_month + 12) % 12) AS booked
              FROM (SELECT p_source_effective_date AS happened, v_first_open AS booked) AS d
          ) AS y;
      END IF;
    END IF;

    IF pg_catalog.cardinality(v_treatments) = 0 THEN
      v_status := 'accountant';
      v_because := CASE WHEN pg_catalog.jsonb_array_length(v_rule -> 'treatments') = 0
        THEN 'policy_names_no_treatment' ELSE 'no_open_month' END;
      EXIT asked;
    ELSIF (p_treatment IS NULL OR p_treatment = ANY (v_treatments)) IS NOT TRUE THEN
      v_status := 'refused';
      v_because := 'treatment_not_permitted';
      EXIT asked;
    ELSIF v_later_year OR pg_catalog.cardinality(v_treatments) > 1 THEN
      v_because := CASE
        WHEN p_treatment IS NULL THEN NULL
        WHEN (p_person).assignment_id IS NULL THEN 'person_needed'
        WHEN ('accounting.adjust_closed_periods'
                = ANY (authz.assignment_capabilities((p_person).assignment_id))) IS NOT TRUE
          THEN 'permission_needed'
        WHEN (v_later_year OR p_treatment IS DISTINCT FROM v_recommended)
             AND (p_reason ~ '[^[:space:]]') IS NOT TRUE THEN 'reason_missing'
        WHEN pg_catalog.char_length(p_reason) > 500 THEN 'reason_too_long'
      END;

      IF v_because IS NOT NULL THEN
        v_status := 'refused';
        EXIT asked;
      ELSIF p_treatment IS NULL THEN
        v_status := 'choose';
        v_because := CASE WHEN v_later_year THEN 'later_fiscal_year' ELSE 'several_ways' END;
        EXIT asked;
      END IF;
    END IF;

    v_treatment := COALESCE(p_treatment, v_treatments[1]);
    v_because := CASE
      WHEN v_gate.status IN ('release_waits', 'permission_needed') THEN 'month_soft_closed'
      WHEN v_treatment = 'reopen_own_month' THEN 'month_must_be_reopened'
      WHEN v_treatment = 'first_open_month' THEN 'own_month_takes_nothing'
      ELSE 'own_month_takes_it'
    END;
    v_status := CASE
      WHEN v_because IN ('month_soft_closed', 'month_must_be_reopened') THEN 'waits_for_person'
      WHEN v_later_year OR pg_catalog.cardinality(v_treatments) > 1 THEN 'chosen'
      ELSE 'recommended'
    END;
    v_accounting_date := CASE
      WHEN v_status = 'waits_for_person' THEN NULL
      WHEN v_treatment = 'first_open_month' THEN v_first_open
      ELSE p_source_effective_date
    END;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'because', v_because,
    'treatments', pg_catalog.to_jsonb(v_treatments),
    'recommended', v_recommended,
    'treatment', v_treatment,
    'first_open_month', v_first_open,
    'later_fiscal_year', v_later_year,
    'period_state', v_gate.period_state,
    'source_effective_date', p_source_effective_date,
    'discovered_on', p_discovered_on,
    'accounting_effective_date', v_accounting_date,
    'provider_posting_date', NULL,
    'provider_posting_date_is_empty_because', CASE WHEN v_gate.status = 'books_not_native'
      THEN 'not_covered_yet' ELSE 'these_books_have_no_provider' END
  );
END;
$$;

REVOKE ALL ON FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context
) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_period_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry_date DATE,
  p_entry_kind TEXT,
  p_person tenant_guard.command_context,
  p_reason TEXT,
  OUT status TEXT,
  OUT native_preparation BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_opening DATE;
  v_permitted BOOLEAN;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_entry_date IS NULL
     OR NOT pg_catalog.isfinite(p_entry_date)
     OR (p_entry_kind IN ('ordinary', 'adjusting', 'reconciling', 'release')) IS NOT TRUE
     OR (p_person).tenant_id <> p_tenant_id THEN
    RAISE EXCEPTION 'native_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id);

  IF v_books.state <> 'native' THEN
    status := 'books_not_native';
    RETURN;
  END IF;

  native_preparation := v_books.native_preparation;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = v_books.native_preparation;

  IF p_entry_date < v_opening THEN
    status := 'before_opening';
    RETURN;
  END IF;

  period_start := pg_catalog.date_trunc('month', p_entry_date::TIMESTAMP)::DATE;
  period_state := private.native_period_state(
    p_tenant_id, p_legal_entity_id, v_books.native_preparation, period_start);
  v_permitted := COALESCE(
    'accounting.adjust_closed_periods'
      = ANY (authz.assignment_capabilities((p_person).assignment_id)), FALSE);

  status := CASE
    WHEN period_state = 'open' THEN 'admitted'
    WHEN period_state = 'hard_closed' THEN 'period_hard_closed'
    WHEN p_entry_kind = 'ordinary' THEN 'period_soft_closed'
    WHEN p_entry_kind = 'release' THEN
      CASE WHEN v_permitted THEN 'admitted' ELSE 'release_waits' END
    WHEN NOT v_permitted THEN 'permission_needed'
    WHEN (p_reason ~ '[^[:space:]]') IS NOT TRUE THEN 'reason_missing'
    ELSE 'admitted'
  END;
END;
$$;

REVOKE ALL ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_books_can_start(UUID, UUID) IS
  'Whether a Legal Entity may start Native books. No, until Core has the entries, periods, close and reports to keep them, the confirmed policy covers U.S. dollars and field offices, and nothing from a restore is unresolved. The slice that delivers those replaces this function. Before the answer becomes yes, approve_native_books must release gifts dated on or after the opening date instead of refusing them, and must take the approver''s choice of how often releases are made (AL-3702).';

DROP TRIGGER accounting_entries_wait_for_check ON private.accounting_entries;
DROP TRIGGER accounting_period_changes_wait_for_check ON private.accounting_period_changes;
DROP TRIGGER accounting_destinations_books_started ON private.accounting_destinations;
DROP FUNCTION private.native_book_check_shown(TEXT, INTEGER);
DROP FUNCTION private.native_book_check_result(UUID, UUID, BIGINT, JSONB);
DROP FUNCTION private.native_book_check_progress(UUID, UUID, BIGINT);
DROP FUNCTION private.native_book_faults(UUID, UUID, BIGINT);
DROP FUNCTION private.native_closed_month_refuses(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.native_book_guards();
DROP FUNCTION private.native_entry_faults(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION private.native_release_entry_holds(private.accounting_entries);
DROP FUNCTION private.native_opening_entry_holds(private.accounting_entries);
DROP FUNCTION private.native_refund_intent_holds(private.accounting_posting_intents);
DROP FUNCTION private.hold_native_books(UUID, UUID, TEXT);
DROP FUNCTION private.accounting_books_wait_for_check();
DROP FUNCTION private.native_books_hold(UUID, UUID, BIGINT);
DROP FUNCTION private.record_native_books_started();
DROP TABLE private.accounting_book_check_parts;
DROP TABLE private.accounting_book_checks;
DROP FUNCTION private.database_identity();
COMMIT;
