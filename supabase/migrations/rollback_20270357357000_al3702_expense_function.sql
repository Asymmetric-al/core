-- Rollback of 20270357357000_al3702_expense_function.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that asks the two questions is rolled back. It
-- refuses while the books hold any line. It restores the bodies that 20270357339600
-- and 20270357339800 gave the functions this migration replaced.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entry_lines IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entry_lines) THEN
    RAISE EXCEPTION 'the books hold entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_fund_id UUID,
  p_chart_entry_id UUID,
  p_after_entry_id UUID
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
  v_after private.accounting_entries;
  v_entries JSONB;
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

  IF p_after_entry_id IS NOT NULL THEN
    SELECT * INTO v_after
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_entity
       AND e.native_preparation = v_books.native_preparation
       AND e.id = p_after_entry_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
    END IF;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'entry_id', s.id,
             'entry_date', s.entry_date,
             'entry_kind', s.entry_kind,
             'origin', s.origin,
             'amount', s.amount,
             'reason', s.reason,
             'reference', s.reference,
             'correction', s.correction,
             'corrects_entry_id', s.corrects_entry_id,
             'corrected_by_entry_id', (
               SELECT n.id FROM private.accounting_entries AS n
                WHERE n.tenant_id = s.tenant_id AND n.corrects_entry_id = s.id
             ),
             'posted_at', s.posted_at,
             'posted_by_name', NULLIF(
               private.profile_display_name(s.posted_by), s.posted_by::TEXT)
           ) ORDER BY s.entry_date DESC, s.posted_at DESC, s.id DESC), '[]'::JSONB)
    INTO v_entries
    FROM (
      SELECT e.*
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND (p_period_start IS NULL
              OR e.entry_date >= p_period_start
                 AND e.entry_date < p_period_start + INTERVAL '1 month')
         AND (p_fund_id IS NULL OR EXISTS (
               SELECT 1 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id
                  AND l.fund_id = p_fund_id))
         AND (p_chart_entry_id IS NULL OR EXISTS (
               SELECT 1 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id
                  AND l.account_id = p_chart_entry_id))
         AND (p_after_entry_id IS NULL
              OR (e.entry_date, e.posted_at, e.id)
                 < (v_after.entry_date, v_after.posted_at, v_after.id))
       ORDER BY e.entry_date DESC, e.posted_at DESC, e.id DESC
       LIMIT 51
    ) AS s;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'today', (
      SELECT (pg_catalog.clock_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'roles_by_hand', (
      SELECT pg_catalog.jsonb_object_agg(r.account_role, r.donor_restrictions)
        FROM private.accounting_account_roles() AS r
       WHERE private.native_entry_role_problem(r.account_role, 'by_hand') IS NULL
    ),
    'entries', CASE WHEN pg_catalog.jsonb_array_length(v_entries) > 50
      THEN v_entries - 50 ELSE v_entries END,
    'more', pg_catalog.jsonb_array_length(v_entries) > 50
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_periods(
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
  v_books RECORD;
  v_today DATE;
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

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'state', v_books.state,
      'today', v_today,
      'revision', (
        SELECT COALESCE(pg_catalog.max(c.sequence), 0)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.legal_entity_id = v_entity
           AND c.native_preparation = v_books.native_preparation
      ),
      'two_people', EXISTS (
        SELECT 1 FROM public.contribution_approval_policies AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.ownership_mode = 'separation_of_duties'
      ),
      'may_open_fully', COALESCE(
        'accounting.open_closed_periods'
          = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
      'periods', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_start', p.period_start,
                   'period_end', p.period_end,
                   'fiscal_year_start', p.fiscal_year_start,
                   'number_in_year', p.number_in_year,
                   'state', p.state,
                   'out_of_date', p.out_of_date,
                   'soft_close_refusal', p.soft_close_refusal,
                   'changes', (
                     SELECT COALESCE(pg_catalog.jsonb_agg(
                              pg_catalog.jsonb_build_object(
                                'sequence', c.sequence,
                                'from_state', c.from_state,
                                'to_state', c.to_state,
                                'reason', c.reason,
                                'changed_at', c.changed_at,
                                'changed_by_name', NULLIF(
                                  private.profile_display_name(c.changed_by),
                                  c.changed_by::TEXT),
                                'command_id', c.command_id
                              ) ORDER BY c.sequence DESC), '[]'::JSONB)
                       FROM private.accounting_period_changes AS c
                      WHERE c.tenant_id = v_ctx.tenant_id
                        AND c.legal_entity_id = v_entity
                        AND c.native_preparation = v_books.native_preparation
                        AND c.period_start = p.period_start
                   )
                 ) ORDER BY p.period_start), '[]'::JSONB)
          FROM private.native_periods(
            v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS p
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_periods(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_periods(UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_content(
  p_entry private.accounting_entries,
  p_lines JSONB
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'format', 'native_entry.v1',
    'tenant_id', (p_entry).tenant_id,
    'id', (p_entry).id,
    'legal_entity_id', (p_entry).legal_entity_id,
    'native_preparation', (p_entry).native_preparation,
    'origin', (p_entry).origin,
    'entry_kind', (p_entry).entry_kind,
    'entry_date', pg_catalog.to_char((p_entry).entry_date, 'YYYY-MM-DD'),
    'currency', (p_entry).currency,
    'amount', (p_entry).amount,
    'reason', (p_entry).reason,
    'reference', (p_entry).reference,
    'correction', (p_entry).correction,
    'corrects_entry_id', (p_entry).corrects_entry_id,
    'policy_version', (p_entry).policy_version,
    'policy_sha256', (p_entry).policy_sha256,
    'request_sha256', (p_entry).request_sha256,
    'command_id', (p_entry).command_id,
    'posted_at', pg_catalog.to_char(
      (p_entry).posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'posted_by', (p_entry).posted_by,
    'posted_by_assignment_id', (p_entry).posted_by_assignment_id,
    'lines', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.account_id,
                 'account_role', l.account_role,
                 'debit_amount', l.debit_amount,
                 'credit_amount', l.credit_amount,
                 'fund_id', l.fund_id,
                 'donor_restriction', l.donor_restriction)
               ORDER BY l.ordinal)
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
          credit_amount BIGINT, fund_id UUID, donor_restriction TEXT)
    )
  )::TEXT;
$$;

ALTER FUNCTION private.native_entry_content(private.accounting_entries, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB) IS
  'The canonical text of an entry and its lines. The posting stores it, and the commit check builds it again from the stored rows (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_entry_reversed_lines(p_tenant_id UUID, p_entry_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'account_id', l.account_id,
             'account_role', l.account_role,
             'debit_amount', l.credit_amount,
             'credit_amount', l.debit_amount,
             'fund_id', l.fund_id,
             'donor_restriction', l.donor_restriction)
           ORDER BY l.ordinal)
    FROM private.accounting_entry_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.entry_id = p_entry_id;
$$;

ALTER FUNCTION private.native_entry_reversed_lines(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_reversed_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_reversed_lines(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_reversed_lines(UUID, UUID) IS
  'The lines that exactly reverse a posted entry: the same lines, each on the other side (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_entry_request(p_entry JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^[1-9][0-9]{0,12}$';
  v_valid BOOLEAN;
BEGIN
  v_valid := pg_catalog.jsonb_typeof(p_entry) = 'object';

  IF v_valid THEN
    v_valid := p_entry - ARRAY['entry_date', 'entry_kind', 'reason', 'reference',
                               'correction', 'corrects_entry_id', 'lines'] = '{}'::JSONB
      AND p_entry ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND p_entry ->> 'entry_kind' IN ('ordinary', 'adjusting', 'reconciling', 'release')
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reason'), 'null') IN ('string', 'null')
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reference'), 'null') IN ('string', 'null')
      AND CASE p_entry ->> 'correction'
            WHEN 'reversal' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND p_entry ->> 'lines' IS NULL
            WHEN 'adjustment' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
            ELSE p_entry ->> 'correction' IS NULL
              AND p_entry ->> 'corrects_entry_id' IS NULL
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
          END;
  END IF;

  IF v_valid AND p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN
    v_valid := pg_catalog.jsonb_array_length(p_entry -> 'lines') <= 200
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines') AS l(line)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
                  l.line - ARRAY['account_id', 'account_role', 'debit_amount', 'credit_amount',
                                 'fund_id', 'donor_restriction'] = '{}'::JSONB
                  AND (l.line ->> 'account_id' ~ c_uuid) IS NOT FALSE
                  AND COALESCE(l.line ->> 'account_id', l.line ->> 'account_role') IS NOT NULL
                  AND l.line ->> 'fund_id' ~ c_uuid
                  AND (l.line ->> 'debit_amount' ~ c_cents) IS NOT FALSE
                  AND (l.line ->> 'credit_amount' ~ c_cents) IS NOT FALSE
                  AND pg_catalog.num_nonnulls(
                        l.line ->> 'debit_amount', l.line ->> 'credit_amount') = 1
                  AND (l.line ->> 'donor_restriction' IN (
                        'with_donor_restrictions', 'without_donor_restrictions',
                        'not_applicable')) IS NOT FALSE
                END) IS NOT TRUE
      );
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'entry_date', (p_entry ->> 'entry_date')::DATE,
    'entry_kind', p_entry ->> 'entry_kind',
    'reason', CASE WHEN p_entry ->> 'reason' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reason', E' \t\r\n') END,
    'reference', CASE WHEN p_entry ->> 'reference' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reference', E' \t\r\n') END,
    'correction', p_entry ->> 'correction',
    'corrects_entry_id', p_entry ->> 'corrects_entry_id',
    'lines', CASE WHEN p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.line ->> 'account_id',
                 'account_role', l.line ->> 'account_role',
                 'debit_amount', (l.line ->> 'debit_amount')::BIGINT,
                 'credit_amount', (l.line ->> 'credit_amount')::BIGINT,
                 'fund_id', l.line ->> 'fund_id',
                 'donor_restriction', l.line ->> 'donor_restriction')
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  );
END;
$$;

ALTER FUNCTION private.native_entry_request(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_request(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_request(JSONB) IS
  'The one form of a request for an entry, or SQLSTATE 22023 where it does not say what it is. Two requests are the same when this answer is (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_entry_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_request JSONB,
  OUT refusals JSONB,
  OUT entry private.accounting_entries,
  OUT lines JSONB,
  OUT basis_sha256 TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_gate RECORD;
  v_taken RECORD;
  v_line RECORD;
  v_original private.accounting_entries;
  v_next UUID;
  v_found JSONB[] := ARRAY[]::JSONB[];
  v_problem TEXT;
  v_role TEXT;
  v_account UUID;
  v_asked JSONB;
  v_retired BOOLEAN;
  v_settles BOOLEAN;
  v_restrictions TEXT[];
  v_restriction TEXT;
BEGIN
  refusals := '[]'::JSONB;
  lines := '[]'::JSONB;

  IF p_origin = 'by_hand' AND p_request ->> 'entry_kind' = 'release' THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(p_tenant_id::TEXT, 2896)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_gate
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, (p_request ->> 'entry_date')::DATE,
      p_request ->> 'entry_kind', p_person, p_request ->> 'reason');

  IF v_gate.status = 'books_not_native' THEN
    refusals := '[{"reason": "books_not_started"}]'::JSONB;
    RETURN;
  END IF;

  entry.tenant_id := p_tenant_id;
  entry.legal_entity_id := p_legal_entity_id;
  entry.native_preparation := v_gate.native_preparation;
  entry.origin := p_origin;
  entry.entry_kind := p_request ->> 'entry_kind';
  entry.entry_date := (p_request ->> 'entry_date')::DATE;
  entry.currency := 'usd';
  entry.reason := p_request ->> 'reason';
  entry.reference := p_request ->> 'reference';
  entry.correction := p_request ->> 'correction';
  entry.corrects_entry_id := (p_request ->> 'corrects_entry_id')::UUID;
  entry.request_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex');

  v_problem := CASE
    WHEN entry.reason IS NULL
      AND (p_origin <> 'source_fact' OR (p_person).actor_id IS NOT NULL) THEN 'reason_missing'
    WHEN pg_catalog.char_length(entry.reason) > 500 THEN 'reason_too_long'
    WHEN entry.reason ~ '[[:cntrl:]]' THEN 'reason_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN pg_catalog.char_length(entry.reference) > 100 THEN 'reference_too_long'
    WHEN entry.reference ~ '[[:cntrl:]]' THEN 'reference_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN p_origin = 'by_hand' AND entry.entry_date > (
      SELECT (pg_catalog.clock_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
    ) THEN 'date_in_future'
    WHEN v_gate.status <> 'admitted' THEN v_gate.status
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  IF entry.corrects_entry_id IS NOT NULL THEN
    SELECT * INTO v_original
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = v_gate.native_preparation
       AND e.id = entry.corrects_entry_id;

    SELECT e.id INTO v_next
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.corrects_entry_id = v_original.id;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_original.id IS NULL THEN '{"reason": "entry_unknown"}'::JSONB
      WHEN p_origin = 'by_hand' AND v_original.origin = 'source_fact'
        THEN '{"reason": "entry_from_source"}'::JSONB
      WHEN v_next IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'reason', 'entry_already_corrected', 'entry_id', v_next)
      WHEN entry.correction = 'reversal' AND entry.entry_date < v_original.entry_date
        THEN '{"reason": "reversal_before_original"}'::JSONB
    END);
  END IF;

  v_asked := CASE WHEN entry.correction = 'reversal'
    THEN private.native_entry_reversed_lines(p_tenant_id, v_original.id)
    ELSE p_request -> 'lines' END;

  FOR v_line IN
    SELECT l.*
      FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
             credit_amount BIGINT, fund_id UUID, donor_restriction TEXT)
     ORDER BY l.ordinal
  LOOP
    v_role := v_line.account_role;
    v_account := v_line.account_id;
    v_restriction := v_line.donor_restriction;
    v_settles := FALSE;

    IF v_account IS NOT NULL THEN
      SELECT a.account_role, a.retired_at IS NOT NULL INTO v_role, v_retired
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.native_preparation = v_gate.native_preparation
         AND a.account_id = v_account
         AND a.account_role = COALESCE(v_line.account_role, a.account_role);

      IF v_retired THEN
        SELECT EXISTS (
                 SELECT 1 FROM private.accounting_entry_lines AS o
                  WHERE o.tenant_id = p_tenant_id
                    AND o.entry_id = v_original.id
                    AND o.account_id = v_account
               )
               OR COALESCE(
                 asked.net * held.net < 0
                 AND pg_catalog.abs(asked.net) <= pg_catalog.abs(held.net), FALSE)
          INTO v_settles
          FROM (
            SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS net
              FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(
                account_id UUID, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID)
             WHERE l.account_id = v_account AND l.fund_id = v_line.fund_id
          ) AS asked
          CROSS JOIN (
            SELECT pg_catalog.sum(COALESCE(o.debit_amount, -o.credit_amount)) AS net
              FROM private.accounting_entry_lines AS o
             WHERE o.tenant_id = p_tenant_id
               AND o.account_id = v_account
               AND o.fund_id = v_line.fund_id
          ) AS held;
      END IF;
    END IF;

    v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
      ELSE private.native_entry_role_problem(v_role, p_origin) END;

    IF v_problem IS NULL THEN
      SELECT * INTO v_taken
        FROM private.native_posting_admission(
          p_tenant_id, p_legal_entity_id, v_role, v_account, v_settles, ARRAY[]::TEXT[]);

      IF v_taken.status = 'admitted' THEN
        v_account := v_taken.account_id;
        entry.policy_version := v_taken.policy_version;
        entry.policy_sha256 := v_taken.content_sha256;
      ELSE
        v_problem := v_taken.status;
      END IF;
    END IF;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_problem IN ('policy_not_confirmed', 'policy_choice_not_decided')
        THEN pg_catalog.jsonb_build_object('reason', v_problem)
      ELSE pg_catalog.jsonb_build_object('reason', v_problem, 'line', v_line.ordinal)
    END);

    SELECT r.donor_restrictions INTO v_restrictions
      FROM private.accounting_account_roles() AS r
     WHERE r.account_role = v_role;

    IF v_restriction IS NULL AND pg_catalog.cardinality(v_restrictions) = 1 THEN
      v_restriction := v_restrictions[1];
    ELSIF (v_restriction = ANY (v_restrictions)) IS NOT TRUE AND v_restrictions IS NOT NULL THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'restriction_needed', 'line', v_line.ordinal));
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = p_legal_entity_id
         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
         AND (p_origin <> 'by_hand' OR f.fund_kind <> 'system')
    ) THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'fund_unknown', 'line', v_line.ordinal));
    END IF;

    lines := lines || pg_catalog.jsonb_build_object(
      'ordinal', v_line.ordinal,
      'account_id', v_account,
      'account_role', v_role,
      'debit_amount', v_line.debit_amount,
      'credit_amount', v_line.credit_amount,
      'fund_id', v_line.fund_id,
      'donor_restriction', v_restriction);
  END LOOP;

  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "lines_missing"}'::JSONB);
  END IF;

  v_found := v_found || ARRAY(
    SELECT pg_catalog.jsonb_build_object('reason', 'fund_unbalanced', 'fund_id', l.fund_id)
      FROM pg_catalog.jsonb_to_recordset(lines)
        AS l(ordinal INTEGER, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID)
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
     ORDER BY pg_catalog.min(l.ordinal)
  );

  SELECT GREATEST(pg_catalog.sum(l.debit_amount), pg_catalog.sum(l.credit_amount))
    INTO entry.amount
    FROM pg_catalog.jsonb_to_recordset(lines) AS l(debit_amount BIGINT, credit_amount BIGINT);

  IF p_origin = 'by_hand' AND EXISTS (
    SELECT 1 FROM public.contribution_approval_policies AS a
     WHERE a.tenant_id = p_tenant_id
       AND (a.ownership_mode = 'separation_of_duties'
            OR entry.amount > a.second_approver_amount_cents)
  ) THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "second_person_needed"}'::JSONB);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(d.refusal ORDER BY d.place), '[]'::JSONB)
    INTO refusals
    FROM (
      SELECT f.refusal, pg_catalog.min(f.place) AS place
        FROM pg_catalog.unnest(v_found) WITH ORDINALITY AS f(refusal, place)
       WHERE f.refusal ->> 'reason' IS NOT NULL
       GROUP BY f.refusal
    ) AS d;

  basis_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'content', private.native_entry_content(entry, lines),
      'period_state', v_gate.period_state,
      'period_change', (
        SELECT pg_catalog.max(c.sequence)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.legal_entity_id = p_legal_entity_id
           AND c.native_preparation = v_gate.native_preparation
           AND c.period_start = v_gate.period_start
      ),
      'accounts', (
        SELECT pg_catalog.jsonb_object_agg(a.account_id, a.revision)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.legal_entity_id = p_legal_entity_id
           AND a.account_id IN (
             SELECT l.account_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(account_id UUID))
      ),
      'funds', (
        SELECT pg_catalog.jsonb_object_agg(f.id, pg_catalog.jsonb_build_array(
                 f.name, f.restriction_class, f.is_active))
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.legal_entity_id = p_legal_entity_id
           AND f.id IN (
             SELECT l.fund_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(fund_id UUID))
      )
    )::TEXT, 'UTF8')), 'hex');
END;
$$;

ALTER FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) IS
  'Everything that would refuse an entry, the entry and lines as they would post, and a digest of the facts that rests on: the lines, the period, the policy, the accounts and the Funds. p_request is an answer of private.native_entry_request (AL-3702).';

CREATE OR REPLACE FUNCTION private.post_native_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_entry JSONB,
  p_basis_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request JSONB := private.native_entry_request(p_entry);
  v_check RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_entry.legal_entity_id <> p_legal_entity_id
       OR v_entry.origin <> p_origin
       OR v_entry.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_entry.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_entry.id
    );
  END IF;

  SELECT * INTO v_check
    FROM private.native_entry_check(
      p_tenant_id, p_legal_entity_id, p_origin, p_person, v_request);

  IF v_check.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_check.refusals #>> '{0,reason}',
      'refusals', v_check.refusals
    );
  ELSIF v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_entry := v_check.entry;
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, donor_restriction
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.donor_restriction
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, donor_restriction TEXT);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    p_tenant_id, v_entry.posted_by, 'accounting_entry_posted', 'accounting_entry',
    v_entry.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_entry.posted_by_assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', v_entry.native_preparation,
      'origin', v_entry.origin,
      'entry_kind', v_entry.entry_kind,
      'entry_date', v_entry.entry_date,
      'amount', v_entry.amount,
      'correction', v_entry.correction,
      'corrects_entry_id', v_entry.corrects_entry_id,
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;

ALTER FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  TO tenant_guard;

COMMENT ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) IS
  'The one way an entry reaches Native books. The caller has already checked the person''s right and resolved the Legal Entity. p_basis_sha256 is the digest of the preview; a source that has none passes NULL. The caller takes accounting_books:<tenant> exclusively before it takes the approval policy lock, the accounting policy lock or a lock on the mapping of Funds, or it posts in a transaction of its own. A caller that already holds accounting_books shared can deadlock with a policy confirmation or a preview (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_entry_shown(p_entry private.accounting_entries, p_lines JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS (
    SELECT l.*, a.number AS account_number, a.name AS account_name, f.name AS fund_name
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
        ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
        credit_amount BIGINT, fund_id UUID, donor_restriction TEXT)
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = (p_entry).tenant_id
       AND a.legal_entity_id = (p_entry).legal_entity_id
       AND a.native_preparation = (p_entry).native_preparation
       AND a.account_id = l.account_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = (p_entry).tenant_id
       AND f.legal_entity_id = (p_entry).legal_entity_id
       AND f.id = l.fund_id
       AND f.fund_kind <> 'missionary'
  )
  SELECT pg_catalog.jsonb_build_object(
    'lines', (
      SELECT COALESCE(
               pg_catalog.jsonb_agg(pg_catalog.to_jsonb(line) ORDER BY line.ordinal),
               '[]'::JSONB)
        FROM line
    ),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(t.total ORDER BY t.place), '[]'::JSONB)
        FROM (
          SELECT pg_catalog.min(line.ordinal) AS place,
                 pg_catalog.jsonb_build_object(
                   'fund_id', line.fund_id,
                   'fund_name', pg_catalog.min(line.fund_name),
                   'debit_amount', COALESCE(pg_catalog.sum(line.debit_amount), 0),
                   'credit_amount', COALESCE(pg_catalog.sum(line.credit_amount), 0)
                 ) AS total
            FROM line
           GROUP BY line.fund_id
        ) AS t
    )
  );
$$;

ALTER FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) IS
  'Lines of an entry with the present number and name of each account and the name of each Fund, and the totals of each Fund. An account or a Fund that is not of the books of the entry has no number and no name (AL-3702).';

DROP FUNCTION private.native_shared_cost_left(UUID, UUID, BIGINT, DATE);
ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_expense_check,
  DROP COLUMN expense_function,
  DROP COLUMN activity_region;
DROP FUNCTION private.native_expense_problems(TEXT, TEXT, TEXT);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
