-- Rollback of 20270357366805_al3702_restrictions.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and
-- after the application that shows donor restrictions is rolled back. It refuses while an
-- entry, a review of a release or a decision on how a restriction ends exists, and while
-- 20270357366806 is still applied, because that migration changed functions this file
-- restores. It restores the bodies that the functions had before 20270357366805 replaced them.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.database_identity()') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366840 first' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.pg_get_function_result('private.native_package_lines(jsonb)'::REGPROCEDURE) LIKE '%date_alone%' THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366806 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

LOCK TABLE private.accounting_entries, private.accounting_release_reviews,
  private.accounting_terms_decisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entries)
     OR EXISTS (SELECT 1 FROM private.accounting_release_reviews)
     OR EXISTS (SELECT 1 FROM private.accounting_terms_decisions AS d WHERE d.ends_by IS NOT NULL) THEN
    RAISE EXCEPTION 'the books hold entries, reviews of releases or decisions on how a restriction ends; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER);
DROP FUNCTION public.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER);
DROP FUNCTION public.preview_restriction_release(UUID, UUID, JSONB);
DROP FUNCTION public.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION public.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID);

DROP FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER);
DROP FUNCTION tenant_guard.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER);
DROP FUNCTION tenant_guard.preview_restriction_release(UUID, UUID, JSONB);
DROP FUNCTION tenant_guard.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE);
RESET ROLE;

DROP TRIGGER accounting_entries_restrictions ON private.accounting_entries;
DROP FUNCTION private.accounting_entry_restrictions_complete();

CREATE OR REPLACE FUNCTION private.native_entry_role_problem(p_account_role TEXT, p_origin TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_account_role IN ('net_assets_without_donor_restrictions',
                                   'net_assets_with_donor_restrictions') THEN
             CASE WHEN p_origin <> 'opening' THEN 'net_assets_account' END
           WHEN p_origin = 'opening' THEN
             CASE WHEN p_account_role IN ('payable', 'organization_card') THEN 'control_account'
                  WHEN p_account_role NOT IN (
                    'bank', 'undeposited_funds', 'processor_clearing', 'payout_in_transit',
                    'processor_dispute_receivable', 'promise_receivable', 'due_from_other_funds',
                    'other_asset', 'property_and_equipment', 'accumulated_depreciation',
                    'accrued_expense', 'conditional_gift_liability', 'agent_gift_liability',
                    'due_to_other_funds', 'other_liability') THEN 'account_starts_at_zero' END
           WHEN p_origin <> 'by_hand' THEN NULL
           WHEN p_account_role IN ('bank', 'other_asset', 'property_and_equipment',
                                   'accumulated_depreciation', 'accrued_expense',
                                   'other_liability', 'other_income', 'expense') THEN NULL
           WHEN p_account_role IN ('payable', 'organization_card') THEN 'control_account'
           WHEN p_account_role IN ('contribution_income', 'refund', 'dispute',
                                   'gift_in_kind_income', 'promise_receivable',
                                   'conditional_gift_liability', 'agent_gift_liability')
             THEN 'gift_account'
           WHEN p_account_role IN ('due_from_other_funds', 'due_to_other_funds')
             THEN 'fund_loan_account'
           WHEN p_account_role = 'release_from_restriction' THEN 'restriction_release_account'
           ELSE 'processor_account'
         END;
$$;

REVOKE ALL ON FUNCTION private.native_entry_role_problem(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_role_problem(TEXT, TEXT) TO tenant_guard;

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
    'format', 'native_entry.v4',
    'content_seal', (p_entry).content_seal,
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
    'posting_intent_id', (p_entry).posting_intent_id,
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
                 'missionary_id', l.missionary_id,
                 'donor_restriction', l.donor_restriction,
                 'expense_function', l.expense_function,
                 'activity_region', l.activity_region)
               ORDER BY l.ordinal)
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
          credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
          expense_function TEXT, activity_region TEXT)
    )
  )::TEXT;
$$;

REVOKE ALL ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB) TO tenant_guard;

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
             'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction,
             'expense_function', l.expense_function,
             'activity_region', l.activity_region)
           ORDER BY l.ordinal)
    FROM private.accounting_entry_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.entry_id = p_entry_id;
$$;

REVOKE ALL ON FUNCTION private.native_entry_reversed_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_reversed_lines(UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_request_within(
  p_entry JSONB,
  p_line_limit INTEGER
)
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
                               'correction', 'corrects_entry_id', 'posting_intent_id',
                               'lines'] = '{}'::JSONB
      AND p_entry ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND p_entry ->> 'entry_kind' IN ('ordinary', 'adjusting', 'reconciling', 'release')
      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE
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
    v_valid := pg_catalog.jsonb_array_length(p_entry -> 'lines') <= p_line_limit
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines') AS l(line)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
                  l.line - ARRAY['account_id', 'account_role', 'debit_amount', 'credit_amount',
                                 'fund_id', 'missionary_id', 'donor_restriction',
                                 'expense_function', 'activity_region'] = '{}'::JSONB
                  AND (l.line ->> 'account_id' ~ c_uuid) IS NOT FALSE
                  AND COALESCE(l.line ->> 'account_id', l.line ->> 'account_role') IS NOT NULL
                  AND l.line ->> 'fund_id' ~ c_uuid
                  AND (l.line ->> 'missionary_id' ~ c_uuid) IS NOT FALSE
                  AND (l.line ->> 'debit_amount' ~ c_cents) IS NOT FALSE
                  AND (l.line ->> 'credit_amount' ~ c_cents) IS NOT FALSE
                  AND pg_catalog.num_nonnulls(
                        l.line ->> 'debit_amount', l.line ->> 'credit_amount') = 1
                  AND (l.line ->> 'donor_restriction' IN (
                        'with_donor_restrictions', 'without_donor_restrictions',
                        'not_applicable')) IS NOT FALSE
                  AND (pg_catalog.num_nonnulls(
                         l.line ->> 'expense_function', l.line ->> 'activity_region') = 0
                       OR private.native_expense_problems(
                         'expense',
                         COALESCE(l.line ->> 'expense_function', 'program'),
                         COALESCE(l.line ->> 'activity_region', 'united_states')) = '{}')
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
    'posting_intent_id', p_entry ->> 'posting_intent_id',
    'lines', CASE WHEN p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.line ->> 'account_id',
                 'account_role', l.line ->> 'account_role',
                 'debit_amount', (l.line ->> 'debit_amount')::BIGINT,
                 'credit_amount', (l.line ->> 'credit_amount')::BIGINT,
                 'fund_id', l.line ->> 'fund_id',
                 'missionary_id', l.line ->> 'missionary_id',
                 'donor_restriction', l.line ->> 'donor_restriction',
                 'expense_function', l.line ->> 'expense_function',
                 'activity_region', l.line ->> 'activity_region')
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  );
END;
$$;

REVOKE ALL ON FUNCTION private.native_entry_request_within(JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request_within(JSONB, INTEGER) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_shown(p_entry private.accounting_entries, p_lines JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS (
    SELECT l.ordinal, l.account_id, l.account_role, l.debit_amount, l.credit_amount, l.fund_id,
           l.donor_restriction, l.expense_function, l.activity_region,
           l.missionary_id IS NOT NULL AS toward_missionary,
           a.number AS account_number, a.name AS account_name, f.name AS fund_name
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
        ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
        credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
        expense_function TEXT, activity_region TEXT)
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

REVOKE ALL ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_terms_line(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  OUT line_id UUID,
  OUT can_be_read BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_missionaries UUID[];
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.starts_with(p_terms_key, 'missionary:') THEN
    v_missionaries := ARRAY(
      SELECT a.missionary_id
        FROM private.accounting_mapping_in_force(
               p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v
        JOIN private.accounting_mapping_assignments AS a
          ON a.tenant_id = v.tenant_id
         AND a.legal_entity_id = v.legal_entity_id
         AND a.destination = v.destination
         AND a.source_family = v.source_family
         AND a.version = v.version
       WHERE a.fund_id = p_fund_id);
  END IF;

  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM (
      SELECT o.* FROM public.posted_gift_lines AS o
       WHERE v_missionaries IS NULL
         AND o.tenant_id = p_tenant_id
         AND o.fund_id = p_fund_id
      UNION ALL
      SELECT o.* FROM public.posted_gift_lines AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.missionary_id = ANY (v_missionaries)
      UNION ALL
      SELECT o.* FROM public.funds AS f
        JOIN public.posted_gift_lines AS o
          ON o.tenant_id = f.tenant_id AND o.fund_id = f.id
       WHERE f.tenant_id = p_tenant_id
         AND f.missionary_id = ANY (v_missionaries)
    ) AS l
   CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
   WHERE l.legal_entity_id = p_legal_entity_id
     AND NOT l.is_fee_cover
     AND t.terms_key = p_terms_key
   LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT) TO tenant_guard;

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
  v_key TEXT;
  v_rule JSONB;
  v_rules JSONB := '{}'::JSONB;
BEGIN
  refusals := '[]'::JSONB;
  lines := '[]'::JSONB;

  IF (p_origin = 'by_hand' AND p_request ->> 'entry_kind' = 'release')
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL)
     OR (p_origin <> 'source_fact'
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)')) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  IF p_origin = 'by_hand' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended(p_tenant_id::TEXT, 2896)
    );
  END IF;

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
  entry.posting_intent_id := (p_request ->> 'posting_intent_id')::UUID;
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
    SELECT e.id, e.origin, e.entry_date
      INTO v_original.id, v_original.origin, v_original.entry_date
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
      WHEN v_original.origin = 'opening' THEN '{"reason": "entry_is_opening"}'::JSONB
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
             credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
             expense_function TEXT, activity_region TEXT)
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
        SELECT entry.correction IS NOT DISTINCT FROM 'reversal'
               OR COALESCE((
                 SELECT (pg_catalog.sum(m.net) <= 0
                         AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net < 0))
                        OR (pg_catalog.sum(m.net) >= 0
                            AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net > 0))
                   FROM (
                     SELECT asked.net,
                            COALESCE(asked.net * held.net < 0
                              AND pg_catalog.abs(asked.net) <= pg_catalog.abs(held.net),
                              FALSE) AS settles
                       FROM (
                         SELECT l.expense_function,
                                pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS net
                           FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(
                             account_id UUID, debit_amount BIGINT, credit_amount BIGINT,
                             fund_id UUID, expense_function TEXT, activity_region TEXT)
                          WHERE l.account_id = v_account
                            AND l.fund_id = v_line.fund_id
                            AND l.activity_region IS NOT DISTINCT FROM v_line.activity_region
                          GROUP BY l.expense_function
                       ) AS asked
                       CROSS JOIN LATERAL (
                         SELECT pg_catalog.sum(COALESCE(o.debit_amount, -o.credit_amount)) AS net
                           FROM private.accounting_entry_lines AS o
                          WHERE o.tenant_id = p_tenant_id
                            AND o.account_id = v_account
                            AND o.fund_id = v_line.fund_id
                            AND o.activity_region IS NOT DISTINCT FROM v_line.activity_region
                            AND o.expense_function IS NOT DISTINCT FROM asked.expense_function
                       ) AS held
                   ) AS m
               ), FALSE)
          INTO v_settles;
      END IF;
    END IF;

    v_key := pg_catalog.jsonb_build_array(
      v_role, v_account, v_settles, v_line.expense_function, v_line.activity_region)::TEXT;
    v_rule := v_rules -> v_key;

    IF v_rule IS NULL THEN
      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        ELSE private.native_entry_role_problem(v_role, p_origin) END;
      v_rule := pg_catalog.jsonb_build_object(
        'restrictions', (
          SELECT pg_catalog.to_jsonb(r.donor_restrictions)
            FROM private.accounting_account_roles() AS r
           WHERE r.account_role = v_role
        ),
        'expense_problems', CASE WHEN v_problem IS NULL
          THEN pg_catalog.to_jsonb(private.native_expense_problems(
            v_role, v_line.expense_function, v_line.activity_region))
          ELSE '[]'::JSONB END);

      IF v_problem IS NULL THEN
        SELECT * INTO v_taken
          FROM private.native_posting_admission(
            p_tenant_id, p_legal_entity_id, v_role, v_account, v_settles,
            CASE WHEN v_line.activity_region <> 'united_states'
                      AND entry.correction IS DISTINCT FROM 'reversal'
              THEN ARRAY['foreign_activity_location'] ELSE ARRAY[]::TEXT[] END);

        IF v_taken.status = 'admitted' THEN
          v_account := v_taken.account_id;
          entry.policy_version := v_taken.policy_version;
          entry.policy_sha256 := v_taken.content_sha256;
        ELSE
          v_problem := CASE
            WHEN v_taken.waits_for = ARRAY['foreign_activity_location']
              THEN 'activity_rule_not_decided'
            ELSE v_taken.status
          END;
        END IF;
      END IF;

      v_rule := v_rule || pg_catalog.jsonb_build_object(
        'problem', v_problem, 'account_id', v_account);
      v_rules := v_rules || pg_catalog.jsonb_build_object(v_key, v_rule);
    END IF;

    v_problem := v_rule ->> 'problem';
    v_account := (v_rule ->> 'account_id')::UUID;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_problem IN ('policy_not_confirmed', 'policy_choice_not_decided')
        THEN pg_catalog.jsonb_build_object('reason', v_problem)
      ELSE pg_catalog.jsonb_build_object('reason', v_problem, 'line', v_line.ordinal)
    END);

    v_restrictions := CASE WHEN v_rule ->> 'restrictions' IS NOT NULL THEN ARRAY(
      SELECT pg_catalog.jsonb_array_elements_text(v_rule -> 'restrictions')) END;

    IF v_restriction IS NULL AND pg_catalog.cardinality(v_restrictions) = 1 THEN
      v_restriction := v_restrictions[1];
    ELSIF (v_restriction = ANY (v_restrictions)) IS NOT TRUE AND v_restrictions IS NOT NULL THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'restriction_needed', 'line', v_line.ordinal));
    END IF;

    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_build_object('reason', e.reason, 'line', v_line.ordinal)
        FROM pg_catalog.jsonb_array_elements_text(v_rule -> 'expense_problems')
          WITH ORDINALITY AS e(reason, place)
       ORDER BY e.place
    );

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
      'missionary_id', v_line.missionary_id,
      'donor_restriction', v_restriction,
      'expense_function', v_line.expense_function,
      'activity_region', v_line.activity_region);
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

  IF p_origin = 'source_fact' THEN
    RETURN;
  END IF;

  basis_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'content', private.native_entry_content(entry, (
        SELECT pg_catalog.jsonb_agg(l.line OPERATOR(pg_catalog.-) 'missionary_id' ORDER BY l.place)
          FROM pg_catalog.jsonb_array_elements(lines) WITH ORDINALITY AS l(line, place))),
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

REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) TO tenant_guard;

CREATE FUNCTION private.accounting_restricted_balances(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_fund_ids UUID[]
)
RETURNS TABLE (fund_id UUID, balance BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT f.id, COALESCE((
           SELECT pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))
             FROM private.accounting_entry_lines AS l
             JOIN private.accounting_entries AS e
               ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
            WHERE l.tenant_id = p_tenant_id
              AND l.fund_id = f.id
              AND l.donor_restriction = 'with_donor_restrictions'
              AND e.legal_entity_id = p_legal_entity_id
              AND e.native_preparation = p_native_preparation), 0)::BIGINT
    FROM pg_catalog.unnest(p_fund_ids) AS f(id);
$$;
REVOKE ALL ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[])
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[]) IS
  'What each Fund holds with donor restrictions in these books, from every posted entry. Below zero the Fund released more than it still has, after a refund of restricted money that was already used: a shortfall that a close has to ask for (AL-1091).';

CREATE OR REPLACE FUNCTION private.accounting_refund_release_complete(p_release private.accounting_releases)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH review AS (
    SELECT (p_release).review_content::JSONB AS content,
           private.accounting_release_lines((p_release).tenant_id, (p_release).id) AS lines
  ), booked AS (
    SELECT g.ordinal, g.posted_gift_id AS gift, i.*, i.intent_content::JSONB AS text
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
     WHERE g.tenant_id = (p_release).tenant_id
       AND g.release_id = (p_release).id
  ), taken AS (
    SELECT l.fund_id, pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS change
      FROM booked AS b
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = b.tenant_id AND l.posting_intent_id = b.id
     WHERE l.donor_restriction = 'with_donor_restrictions'
     GROUP BY 1
    HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) < 0
  )
  SELECT (
    (SELECT pg_catalog.count(*) = (p_release).gift_count
            AND pg_catalog.max(b.ordinal) = (p_release).gift_count
            AND pg_catalog.sum(b.amount) = (p_release).amount
            AND pg_catalog.bool_and((
              b.source_event <> 'gift_posted'
              AND (b.legal_entity_id, b.currency, b.posted_gift_id, b.admitted_at,
                   b.source_family, b.policy_version)
                = ((p_release).legal_entity_id, (p_release).currency, b.gift,
                   (p_release).released_at, (p_release).source_family, (p_release).policy_version)
              AND pg_catalog.date_trunc('month', b.accounting_date::TIMESTAMP)::DATE
                = (p_release).period_start
              AND b.text -> 'correction_rules' = r.content -> 'correction_rules'
              AND b.text #> '{dates,month_state}' = r.content #> '{period,state}') IS TRUE)
            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'refund_id', b.source_fact_id,
                'event', b.source_event,
                'posted_gift_id', b.posted_gift_id,
                'revision', b.source_revision,
                'amount', b.amount,
                'accounting_date', b.accounting_date,
                'intent_sha256', b.intent_sha256,
                'effect_sha256', b.effect_sha256)
              ORDER BY b.ordinal) = r.content -> 'refunds'
       FROM booked AS b)
    AND r.content -> 'lines' = (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(r.lines) WITH ORDINALITY AS s(line, place))
    AND r.content -> 'accounts' = (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'role', a.account_role, 'account_id', a.account_id,
                 'number', a.number, 'name', a.name)
               ORDER BY a.account_role COLLATE "C")
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = (p_release).tenant_id
         AND a.legal_entity_id = (p_release).legal_entity_id
         AND a.native_preparation = (p_release).native_preparation
         AND a.retired_at IS NULL
         AND r.lines @> pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('role', a.account_role)))
    AND r.content @> pg_catalog.jsonb_build_object(
      'review_version', 2,
      'holds', 'refunds',
      'tenant_id', (p_release).tenant_id,
      'legal_entity_id', (p_release).legal_entity_id,
      'destination', pg_catalog.jsonb_build_object(
        'kind', (p_release).destination, 'native_preparation', (p_release).native_preparation),
      'policy', pg_catalog.jsonb_build_object('version', (p_release).policy_version),
      'mapping', pg_catalog.jsonb_build_object('version', (p_release).mapping_version),
      'period', pg_catalog.jsonb_build_object('start', (p_release).period_start),
      'currency', (p_release).currency,
      'totals', pg_catalog.jsonb_build_object(
        'refunds', (p_release).gift_count,
        'amount', (p_release).amount,
        'refunded', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund'),
        'returned', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund_returned')))
    AND r.content -> 'shortfalls' = COALESCE((
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('fund_id', b.fund_id, 'amount', -b.balance)
               ORDER BY b.fund_id)
        FROM private.accounting_restricted_balances(
               (p_release).tenant_id, (p_release).legal_entity_id,
               (p_release).native_preparation, ARRAY(SELECT t.fund_id FROM taken AS t)) AS b
       WHERE b.balance < 0), '[]'::JSONB)
    -- A gift from before the opening is booked under the donor terms in force.
    AND NOT EXISTS (
      SELECT 1
        FROM booked AS b
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
               NULLIF(b.text -> 'terms', 'null'::JSONB)) AS a(answer)
        LEFT JOIN private.accounting_gift_line_terms(b.tenant_id, b.posted_gift_id) AS t
          ON t.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
       WHERE a.answer ->> 'terms_key' IS DISTINCT FROM t.terms_key
          OR a.answer ->> 'terms_version' IS DISTINCT FROM t.terms_version::TEXT)
    AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
          WHERE a.tenant_id = (p_release).tenant_id AND a.release_id = (p_release).id)
        = private.accounting_release_evidence((p_release).tenant_id, (p_release).id)
  ) IS TRUE
    FROM review AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  TO postgres;

COMMENT ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases) IS
  'Whether a stored release of refunds holds exactly the refunds, lines, accounts, rules and shortfalls of the review a person confirmed. Asked at commit by private.accounting_release_complete() (AL-1091).';

CREATE OR REPLACE FUNCTION private.accounting_refund_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_period_start DATE,
  p_after_refund_id UUID,
  p_refunds JSONB,
  p_only_these BOOLEAN,
  p_reason TEXT,
  OUT blocks JSONB,
  OUT refunds JSONB,
  OUT recorded JSONB,
  OUT shortfalls JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT correction_version BIGINT,
  OUT mapping_version BIGINT,
  OUT native_preparation BIGINT,
  OUT opening_date DATE,
  OUT approved_at TIMESTAMPTZ,
  OUT in_the_opening BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT,
  OUT months JSONB,
  OUT intents JSONB,
  OUT stopped_by TEXT,
  OUT next_after UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_evidence RECORD;
  v_policy RECORD;
  v_rules_problem TEXT;
  v_mapping private.accounting_mapping_versions;
  v_refund_role TEXT;
  v_undecided TEXT[];
  v_fact RECORD;
  v_place INTEGER := 0;
  v_line_total INTEGER := 0;
  v_state TEXT;
  v_reason TEXT;
  v_gift RECORD;
  v_refund RECORD;
  v_kind TEXT;
  v_gift_lines JSONB;
  v_not_before DATE;
  v_answer JSONB;
  v_corrections JSONB;
  v_gifts JSONB := '{}';
  v_known JSONB;
  v_turn JSONB;
  v_first UUID;
  v_first_month DATE;
  v_items JSONB := '[]';
  v_item JSONB;
  v_parts JSONB;
  v_compiled RECORD;
  v_unposted JSONB := '[]';
  v_role TEXT;
  v_account RECORD;
  v_accounts JSONB := '[]';
  v_sides JSONB;
  v_totals JSONB;
BEGIN
  blocks := '[]';
  refunds := '[]';
  intents := '[]';
  recorded := '[]';
  shortfalls := '[]';
  months := '[]';

  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'refund');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions');

  SELECT p.preparation, p.opening_date, d.decided_at
    INTO native_preparation, opening_date, approved_at
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE b.state = 'native';

  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
  mapping_version := v_mapping.version;
  v_refund_role := v_policy.content #>> '{events,refund,debit}';
  v_undecided := private.native_policy_undecided(v_policy.content);
  v_rules_problem := CASE
    WHEN v_policy.status <> 'confirmed' THEN v_policy.status
    WHEN (v_policy.content -> 'rules_version' = '4'::JSONB
          AND v_policy.content #>> '{events,refund,accounting_date}' = 'correction_rules'
          AND v_policy.content #>> '{events,refund_returned,accounting_date}' = 'correction_rules'
          AND v_refund_role IN ('contribution_income', 'refund')) IS NOT TRUE THEN 'rules_unsupported'
  END;

  IF v_source_status <> 'ready' THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'source', 'reason', v_source_status);
  END IF;

  IF native_preparation IS NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;

  IF v_rules_problem IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'policy', 'reason', v_rules_problem);
  END IF;

  IF v_mapping.version IS NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'mapping', 'reason', 'mapping_missing');
  END IF;

  FOR v_fact IN
    SELECT f.*, c.treatment
      FROM private.accounting_refund_facts(
             p_tenant_id, p_legal_entity_id, opening_date, approved_at,
             CASE WHEN p_only_these THEN ARRAY(
               SELECT n.refund_id
                 FROM pg_catalog.jsonb_to_recordset(p_refunds) AS n(refund_id UUID)) END,
             p_after_refund_id, NULL) AS f
      LEFT JOIN pg_catalog.jsonb_to_recordset(p_refunds) AS c(refund_id UUID, treatment TEXT)
        ON c.refund_id = f.refund_id
     ORDER BY f.place
  LOOP
    in_the_opening := v_fact.opening_holds;
    CONTINUE WHEN v_fact.refund_id IS NULL;

    v_place := v_place + 1;
    v_line_total := v_line_total + pg_catalog.jsonb_array_length(v_fact.lines);
    stopped_by := CASE
      WHEN v_place > private.accounting_release_limit() THEN 'refunds'
      WHEN v_place > 1 AND v_line_total > 200 THEN 'lines' END;
    EXIT WHEN stopped_by IS NOT NULL;

    next_after := v_fact.refund_id;
    v_state := NULL;
    v_reason := NULL;
    v_answer := '{}';
    v_known := NULL;
    v_turn := NULL;
    v_first := NULL;
    v_first_month := NULL;

    SELECT i.id, i.intent_sha256, e.id AS entry_id, e.entry_date
      INTO v_gift
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = v_fact.posted_gift_id
       AND i.source_event = 'gift_posted';

    SELECT i.id, i.intent_sha256, e.entry_date
      INTO v_refund
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = v_fact.posted_gift_id
       AND i.source_event = 'refund'
       AND i.source_fact_id = v_fact.returns_refund_id;

    IF EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = v_fact.posted_gift_id
         AND i.source_fact_id = v_fact.refund_id
    ) THEN
      v_state := 'released';
    ELSIF v_fact.gift_left_out IS NOT NULL THEN
      v_state := 'excluded';
      v_reason := v_fact.gift_left_out;
    ELSIF v_fact.in_the_opening THEN
      v_state := 'excluded';
      v_reason := 'refund_in_the_opening';
    ELSIF v_fact.happened_on IS NULL THEN
      v_reason := 'refund_day_not_known';
    ELSIF v_fact.lines_known IS NOT TRUE THEN
      v_reason := 'refund_lines_not_known';
    ELSIF v_gift.id IS NULL AND v_fact.gift_date >= opening_date THEN
      v_reason := 'gift_not_released';
    ELSIF v_gift.id IS NULL AND NOT private.accounting_opening_covers_gift(
            p_tenant_id, v_fact.posted_gift_id, opening_date, approved_at) THEN
      v_reason := 'gift_not_in_the_books';
    ELSE
      v_known := v_gifts -> v_fact.posted_gift_id::TEXT;
    END IF;

    -- The order of a gift's changes is one for all of them, so it is worked out once.
    IF v_state IS NULL AND v_reason IS NULL AND v_known IS NULL THEN
      v_kind := NULL;
      v_gift_lines := NULL;

      IF v_gift.id IS NULL THEN
        SELECT k.kind, k.lines INTO v_kind, v_gift_lines
          FROM private.accounting_gift_kind(p_tenant_id, v_fact.posted_gift_id) AS k;

        v_kind := CASE
          WHEN v_kind <> 'gift_dated_before_the_books' THEN v_kind
          WHEN 'gifts_held_as_agent' = ANY (v_undecided)
               AND v_gift_lines @> '[{"held_as": "agent"}]' THEN 'agent_choice_not_decided'
          WHEN 'donor_preference' = ANY (v_undecided) AND EXISTS (
            SELECT 1 FROM pg_catalog.jsonb_array_elements(v_gift_lines) AS l(line)
             WHERE l.line ->> 'missionary_id' IS NOT NULL) THEN 'preference_choice_not_decided'
        END;
      END IF;

      SELECT pg_catalog.jsonb_build_object(
               'waits_for', v_kind,
               'lines', v_gift_lines,
               'turns', COALESCE(
                 pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.turn), '[]'::JSONB))
        INTO v_known
        FROM private.accounting_refund_turns(
               p_tenant_id, p_legal_entity_id, opening_date, approved_at, v_fact.posted_gift_id,
               v_refund_role, v_gift_lines, v_kind IS NOT NULL) AS t;

      v_gifts := v_gifts || pg_catalog.jsonb_build_object(v_fact.posted_gift_id, v_known);
    END IF;

    -- What of the gift still stands, and what goes before, is asked before any month is: a
    -- refund that fits nowhere counts in no month and asks nobody for one.
    IF v_state IS NULL AND v_reason IS NULL THEN
      SELECT t.turn INTO v_turn
        FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
       WHERE t.turn ->> 'refund_id' = v_fact.refund_id::TEXT;

      SELECT (t.turn ->> 'refund_id')::UUID INTO v_first
        FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
       WHERE (t.turn ->> 'turn')::INTEGER = (v_turn ->> 'turn')::INTEGER - 1;

      -- One that is ready has all before it in its own month, so the one before is enough.
      SELECT pg_catalog.date_trunc(
               'month', (i.item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE
        INTO v_first_month
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item #>> '{shown,refund_id}' = v_first::TEXT
         AND i.item #>> '{shown,state}' = 'ready';

      IF v_fact.event = 'refund_returned' AND v_refund.id IS NULL THEN
        SELECT CASE WHEN r.in_the_opening THEN 'returned_after_the_opening'
                    WHEN r.happened_on IS NOT NULL AND r.lines_known AND v_turn IS NULL
                      THEN 'refund_not_in_the_books'
                    ELSE 'refund_not_released' END
          INTO v_reason
          FROM private.accounting_refund_facts(
            p_tenant_id, p_legal_entity_id, opening_date, approved_at,
            ARRAY[v_fact.returns_refund_id], NULL, v_fact.posted_gift_id) AS r;
        v_reason := COALESCE(v_reason, 'refund_not_released');
      ELSIF v_fact.event = 'refund' AND v_known ->> 'waits_for' IS NOT NULL THEN
        v_reason := v_known ->> 'waits_for';
      ELSIF v_turn IS NULL THEN
        v_reason := 'nothing_left';
      ELSIF v_first IS NOT NULL AND v_first_month IS NULL THEN
        v_reason := 'another_refund_first';
      END IF;
    END IF;

    IF v_state IS NULL AND v_reason IS NULL THEN
      v_not_before := GREATEST(v_fact.happened_on, v_gift.entry_date, v_refund.entry_date);

      -- What the reviewer chose may have stopped being a choice: then it is asked anew.
      FOR v_role IN
        SELECT t.treatment
          FROM (VALUES (1, v_fact.treatment), (2, NULL)) AS t(place, treatment)
         ORDER BY t.place
      LOOP
        v_answer := private.correction_policy_evaluation(
          p_tenant_id, p_legal_entity_id, 'correction', 'subsequent_economic_event',
          v_not_before, GREATEST(v_fact.recorded_on, v_not_before), NULL, NULL, v_role,
          COALESCE(p_reason, 'asked in a review'), p_person);
        EXIT WHEN v_answer ->> 'because' IS DISTINCT FROM 'treatment_not_permitted';
      END LOOP;

      IF v_answer -> 'policy_version' <> 'null'::JSONB THEN
        v_corrections := pg_catalog.jsonb_build_object(
          'version', v_answer -> 'policy_version', 'sha256', v_answer -> 'content_sha256');
      END IF;

      v_state := CASE WHEN v_answer ->> 'status' = 'choose' THEN 'choose' END;
      v_reason := CASE v_answer ->> 'status'
        WHEN 'recommended' THEN NULL
        WHEN 'chosen' THEN NULL
        WHEN 'not_confirmed' THEN 'correction_rules_not_confirmed'
        WHEN 'refused' THEN CASE v_answer ->> 'because'
          WHEN 'permission_needed' THEN 'choice_needs_permission'
          WHEN 'person_needed' THEN 'choice_needs_permission'
          ELSE 'refund_date_not_usable' END
        ELSE v_answer ->> 'because' END;
    END IF;

    IF v_state IS NULL AND v_reason IS NULL AND v_first IS NOT NULL
       AND pg_catalog.date_trunc(
             'month', (v_answer ->> 'accounting_effective_date')::TIMESTAMP)::DATE
           <> v_first_month THEN
      v_reason := 'another_refund_first';
    END IF;

    v_state := COALESCE(v_state, CASE WHEN v_reason IS NULL THEN 'ready' ELSE 'waits' END);

    v_items := v_items || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'shown', pg_catalog.jsonb_build_object(
        'refund_id', v_fact.refund_id,
        'event', v_fact.event,
        'posted_gift_id', v_fact.posted_gift_id,
        'contribution_id', v_fact.contribution_id,
        'gift_date', v_fact.gift_date,
        'gift_entry_id', v_gift.entry_id,
        'amount', v_fact.amount,
        'currency', v_fact.currency,
        'state', v_state,
        'reason', v_reason,
        'happened_on', v_fact.happened_on,
        'recorded_on', v_fact.recorded_on,
        'booked_from', v_not_before,
        'accounting_date', CASE WHEN v_state = 'ready'
          THEN v_answer -> 'accounting_effective_date' END,
        'treatment', CASE WHEN v_state = 'ready' THEN v_answer -> 'treatment' END,
        'treatments', COALESCE(v_answer -> 'treatments', '[]'::JSONB),
        'first_open_month', v_answer -> 'first_open_month',
        'month_state', v_answer -> 'period_state'),
      'revision', v_fact.revision,
      'gift_lines', CASE WHEN v_fact.event = 'refund' THEN v_known -> 'lines' END,
      'parts', v_turn -> 'parts',
      'gift_intent_id', v_gift.id,
      'gift_intent_sha256', v_gift.intent_sha256,
      'gift_dating_fact_id', v_fact.gift_dating_fact_id,
      'returns_intent_id', v_refund.id,
      'returns_intent_sha256', v_refund.intent_sha256));
    v_not_before := NULL;
  END LOOP;

  IF stopped_by IS NULL THEN
    next_after := NULL;
  END IF;

  correction_version := (v_corrections ->> 'version')::BIGINT;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', m.month,
             'state', private.native_period_state(
               p_tenant_id, p_legal_entity_id, native_preparation, m.month),
             'refunds', m.refunds)
           ORDER BY m.month), '[]'::JSONB),
         COALESCE(
           pg_catalog.min(m.month) FILTER (WHERE m.month = p_period_start),
           pg_catalog.min(m.month))
    INTO months, period_start
    FROM (
      SELECT pg_catalog.date_trunc(
               'month', (i.item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE AS month,
             pg_catalog.count(*) AS refunds
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item #>> '{shown,state}' = 'ready'
       GROUP BY 1
    ) AS m;

  period_state := CASE WHEN period_start IS NOT NULL THEN private.native_period_state(
    p_tenant_id, p_legal_entity_id, native_preparation, period_start) END;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  FOR v_item IN
    SELECT i.item
      FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, place)
     ORDER BY i.place
  LOOP
    v_state := v_item #>> '{shown,state}';
    v_reason := v_item #>> '{shown,reason}';
    v_parts := NULL;

    IF v_state = 'ready' AND pg_catalog.date_trunc(
         'month', (v_item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE <> period_start THEN
      v_state := 'waits';
      v_reason := 'refund_in_another_month';
    ELSIF v_state = 'ready' AND (v_rules_problem IS NOT NULL OR v_mapping.version IS NULL
                                 OR v_source_status <> 'ready') THEN
      v_state := 'held';
    ELSIF v_state = 'ready' THEN
      v_state := 'in';
      v_parts := v_item -> 'parts';

      SELECT * INTO v_compiled
        FROM private.accounting_gift_content(
          pg_catalog.jsonb_build_object(
            'tenant_id', p_tenant_id,
            'legal_entity_id', p_legal_entity_id,
            'destination', 'core_ledger',
            'source_family', 'posted_contributions',
            'contract_version', 1,
            'occurrence_type', 'posted_contribution',
            'event', v_item #> '{shown,event}',
            'refund_id', v_item #> '{shown,refund_id}',
            'posted_gift_id', v_item #> '{shown,posted_gift_id}',
            'source_revision', v_item -> 'revision',
            'currency', v_item #> '{shown,currency}',
            'amount_scale', 2,
            'amount', v_item #> '{shown,amount}',
            'gift_intent_sha256', v_item -> 'gift_intent_sha256',
            'gift_dating_fact_id', v_item -> 'gift_dating_fact_id',
            'returns_intent_sha256', v_item -> 'returns_intent_sha256',
            'source_effective_date', v_item #> '{shown,happened_on}',
            'discovery_date', v_item #> '{shown,recorded_on}',
            'not_before_date', v_item #> '{shown,booked_from}',
            'accounting_date', v_item #> '{shown,accounting_date}',
            'treatment', v_item #> '{shown,treatment}',
            'month_state', period_state,
            'correction_rules', v_corrections,
            'terms', (
              SELECT pg_catalog.jsonb_agg(
                       pg_catalog.jsonb_build_object(
                         'posted_gift_line_id', l.line -> 'posted_gift_line_id',
                         'terms_key', l.line -> 'terms_key',
                         'terms_version', l.line -> 'terms_version')
                       ORDER BY l.place)
                FROM pg_catalog.jsonb_array_elements(NULLIF(v_item -> 'gift_lines', 'null'::JSONB))
                       WITH ORDINALITY AS l(line, place)),
            'policy_version', v_policy.policy_version,
            'policy_sha256', v_policy.content_sha256,
            'rules_version', v_policy.content -> 'rules_version',
            'readiness_revision', v_evidence.revision,
            'readiness_sha256', v_evidence.evidence_sha256),
          v_parts);

      intents := intents || pg_catalog.jsonb_build_object(
        'refund_id', v_item #> '{shown,refund_id}',
        'event', v_item #> '{shown,event}',
        'posted_gift_id', v_item #> '{shown,posted_gift_id}',
        'revision', v_item -> 'revision',
        'currency', v_item #> '{shown,currency}',
        'amount', v_item #> '{shown,amount}',
        'accounting_date', v_item #> '{shown,accounting_date}',
        'gift_intent_id', v_item -> 'gift_intent_id',
        'returns_intent_id', v_item -> 'returns_intent_id',
        'intent', v_compiled.intent,
        'effect', v_compiled.effect,
        'coverage', v_compiled.coverage);

      SELECT v_unposted || pg_catalog.jsonb_agg(
               p.part || pg_catalog.jsonb_build_object(
                 'posted_gift_id', v_item #> '{shown,posted_gift_id}',
                 'net', CASE WHEN v_item #>> '{shown,event}' = 'refund' THEN -1 ELSE 1 END
                          * (p.part ->> 'amount')::BIGINT))
        INTO v_unposted
        FROM pg_catalog.jsonb_array_elements(v_parts) AS p(part);
    END IF;

    refunds := refunds || pg_catalog.jsonb_build_array(
      (v_item -> 'shown') || pg_catalog.jsonb_build_object(
        'state', v_state,
        'reason', v_reason,
        'recorded', COALESCE((
          SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'role', s.account_role, 'fund_id', s.fund_id, 'amount', s.amount)
                   ORDER BY s.place)
            FROM (
              SELECT p.part ->> 'account_role' AS account_role,
                     p.part ->> 'fund_id' AS fund_id,
                     pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount,
                     pg_catalog.min(p.place) AS place
                FROM pg_catalog.jsonb_array_elements(v_parts) WITH ORDINALITY AS p(part, place)
               GROUP BY 1, 2
            ) AS s), '[]'::JSONB)));
  END LOOP;

  FOR v_role IN
    SELECT DISTINCT l.account_role COLLATE "C"
      FROM pg_catalog.jsonb_array_elements(intents) AS i(intent),
           LATERAL pg_catalog.jsonb_to_recordset(
             (i.intent ->> 'effect')::JSONB -> 'lines') AS l(account_role TEXT)
     ORDER BY 1
  LOOP
    SELECT * INTO v_account
      FROM private.native_posting_admission(
        p_tenant_id, p_legal_entity_id, v_role, NULL, FALSE, ARRAY[]::TEXT[]);

    IF v_account.status = 'admitted' THEN
      SELECT v_accounts || pg_catalog.jsonb_build_object(
               'role', v_role, 'account_id', a.account_id, 'number', a.number, 'name', a.name)
        INTO v_accounts
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.account_id = v_account.account_id;
    ELSIF v_account.status = 'policy_choice_not_decided' THEN
      IF NOT blocks @> '[{"cause": "policy_choice"}]' THEN
        blocks := blocks || pg_catalog.jsonb_build_object(
          'cause', 'policy_choice', 'reason', v_account.status);
      END IF;
    ELSE
      blocks := blocks || pg_catalog.jsonb_build_object(
        'cause', 'account', 'reason', v_account.status, 'role', v_role);
    END IF;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.refunds)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C"), '[]'::JSONB)
    INTO v_sides
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(l.amount)::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT i.intent -> 'refund_id') AS refunds
        FROM pg_catalog.jsonb_array_elements(intents) AS i(intent),
             LATERAL pg_catalog.jsonb_to_recordset(
               (i.intent ->> 'effect')::JSONB -> 'lines') AS l(
                 side TEXT, amount BIGINT, account_role TEXT, fund_id UUID,
                 donor_restriction TEXT, purpose TEXT)
       GROUP BY 1, 2, 3, 4, 5
    ) AS s;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           s.line || pg_catalog.jsonb_build_object(
             'account', (
               SELECT a.account OPERATOR(pg_catalog.-) 'role'
                 FROM pg_catalog.jsonb_array_elements(v_accounts) AS a(account)
                WHERE a.account ->> 'role' = s.line ->> 'role'),
             'fund_name', (
               SELECT f.name FROM public.funds AS f
                WHERE f.tenant_id = p_tenant_id
                  AND f.id = (s.line ->> 'fund_id')::UUID
                  AND f.missionary_id IS NULL
                  AND f.fund_kind <> 'missionary'))
           ORDER BY s.place), '[]'::JSONB)
    INTO recorded
    FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place);

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', c.fund_id, 'amount', -(b.balance + c.change))
           ORDER BY c.fund_id), '[]'::JSONB)
    INTO shortfalls
    FROM (
      SELECT u.fund_id, pg_catalog.sum(u.net)::BIGINT AS change
        FROM pg_catalog.jsonb_to_recordset(v_unposted) AS u(
               fund_id UUID, donor_restriction TEXT, net BIGINT)
       WHERE u.donor_restriction = 'with_donor_restrictions'
       GROUP BY 1
      HAVING pg_catalog.sum(u.net) < 0
    ) AS c
    JOIN private.accounting_restricted_balances(
           p_tenant_id, p_legal_entity_id, native_preparation, ARRAY(
             SELECT DISTINCT n.fund_id
               FROM pg_catalog.jsonb_to_recordset(v_unposted) AS n(fund_id UUID))) AS b
      ON b.fund_id = c.fund_id
   WHERE b.balance + c.change < 0;

  IF intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'refunds', pg_catalog.count(*),
           'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT),
           'refunded', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
             FILTER (WHERE i.intent ->> 'event' = 'refund'), 0),
           'returned', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
             FILTER (WHERE i.intent ->> 'event' = 'refund_returned'), 0))
    INTO v_totals
    FROM pg_catalog.jsonb_array_elements(intents) AS i(intent);

  content := pg_catalog.jsonb_build_object(
    'review_version', 2,
    'holds', 'refunds',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', pg_catalog.jsonb_build_object(
      'kind', 'core_ledger', 'native_preparation', native_preparation),
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'readiness_revision', v_evidence.revision,
      'evidence_sha256', v_evidence.evidence_sha256),
    'policy', pg_catalog.jsonb_build_object(
      'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
    'correction_rules', v_corrections,
    'mapping', pg_catalog.jsonb_build_object(
      'version', v_mapping.version, 'sha256', v_mapping.content_sha256),
    'period', pg_catalog.jsonb_build_object('start', period_start, 'state', period_state),
    'currency', intents #> '{0,currency}',
    'accounts', v_accounts,
    'refunds', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'refund_id', i.intent -> 'refund_id',
                 'event', i.intent -> 'event',
                 'posted_gift_id', i.intent -> 'posted_gift_id',
                 'revision', i.intent -> 'revision',
                 'amount', i.intent -> 'amount',
                 'accounting_date', i.intent -> 'accounting_date',
                 'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
                 'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
               ORDER BY i.place)
        FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place)),
    'lines', (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place)),
    'shortfalls', shortfalls,
    'totals', v_totals
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;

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
  v_request JSONB := private.native_entry_request_within(
    p_entry, CASE WHEN p_origin = 'opening' THEN 500 ELSE 200 END);
  v_check RECORD;
  v_held RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT e.id, e.legal_entity_id, e.origin, e.posted_by, e.request_sha256
    INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_held.legal_entity_id <> p_legal_entity_id
       OR v_held.origin <> p_origin
       OR v_held.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_held.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_held.id
    );
  END IF;

  SELECT e.id INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_held.id);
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
  v_entry.content_seal := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  -- The lines hold their Funds by a foreign key, one after the other. Giving closes a Fund
  -- together with the pinned ones in the order of their IDs, so the books take that order.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = p_tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(fund_id UUID))
    ORDER BY f.id
      FOR KEY SHARE;

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, missionary_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      expense_function TEXT, activity_region TEXT);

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

REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.preview_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry JSONB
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
  v_check RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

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

  SELECT * INTO v_check
    FROM private.native_entry_check(
      v_ctx.tenant_id, v_entity, 'by_hand', v_ctx, private.native_entry_request(p_entry));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preview_sha256', v_check.basis_sha256,
    'amount', (v_check.entry).amount,
    'refusals', v_check.refusals
  ) || private.native_entry_shown(v_check.entry, v_check.lines);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.preview_accounting_entry(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_accounting_entry(UUID, UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.post_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry JSONB,
  p_preview_sha256 TEXT,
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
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
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  RETURN private.post_native_entry(
    v_ctx.tenant_id, v_entity, 'by_hand', v_ctx, p_entry, p_preview_sha256, p_command_id,
    p_correlation_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_fund_id UUID,
  p_chart_entry_id UUID,
  p_after_entry_id UUID,
  p_origin TEXT DEFAULT NULL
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

  IF (p_origin IN ('by_hand', 'opening', 'source_fact')) IS FALSE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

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
    SELECT e.entry_date, e.posted_at, e.id
      INTO v_after.entry_date, v_after.posted_at, v_after.id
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
             'expenses', (
               SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                        'expense_function', l.expense_function,
                        'activity_region', l.activity_region)), '[]'::JSONB)
                 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = s.tenant_id AND l.entry_id = s.id
                  AND l.expense_function IS NOT NULL
             ),
             'source', private.native_entry_source(s.tenant_id, s.posting_intent_id),
             'posted_at', s.posted_at,
             'posted_by_name', NULLIF(
               private.profile_display_name(s.posted_by), s.posted_by::TEXT)
           ) ORDER BY s.entry_date DESC, s.posted_at DESC, s.id DESC), '[]'::JSONB)
    INTO v_entries
    FROM (
      SELECT e.tenant_id, e.id, e.entry_date, e.entry_kind, e.origin, e.amount, e.reason,
             e.reference, e.correction, e.corrects_entry_id, e.posting_intent_id, e.posted_at,
             e.posted_by
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND (p_origin IS NULL OR e.origin = p_origin)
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
    'activity_location', COALESCE((
      SELECT v.content::JSONB #>> '{choices,native_books,foreign_activity_location}'
        FROM private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS v
    ), 'not_decided'),
    'entries', CASE WHEN pg_catalog.jsonb_array_length(v_entries) > 50
      THEN v_entries - 50 ELSE v_entries END,
    'more', pg_catalog.jsonb_array_length(v_entries) > 50
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT) TO authenticated;

-- Change just the decision fields. The rule that withholds words naming a
-- protected missionary can land independently and must survive either direction.
DO $terms$
DECLARE
  v_source TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.read_accounting_donor_terms(uuid,uuid)'::REGPROCEDURE
  );
  v_before CONSTANT TEXT := $before$                         'held_as', d.held_as,
                         'ends_by', d.ends_by,
                         'ends_on', d.ends_on,
                         'reason', CASE WHEN f.missionary_id IS NULL THEN d.reason END,$before$;
  v_after CONSTANT TEXT := $after$                         'held_as', d.held_as,
                         'reason', CASE WHEN f.missionary_id IS NULL THEN d.reason END,$after$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_source, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected text of tenant_guard.read_accounting_donor_terms(uuid,uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_source, v_before, v_after);
END;
$terms$;

CREATE FUNCTION tenant_guard.decide_accounting_donor_terms(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  p_expected_version BIGINT,
  p_donor_restriction TEXT,
  p_support_condition TEXT,
  p_held_as TEXT,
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
  v_fund RECORD;
  v_line RECORD;
  v_held private.accounting_terms_decisions;
  v_version BIGINT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF (p_fund_id IS NOT NULL
      AND p_terms_key ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
      AND p_expected_version >= 0
      AND p_donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
      AND p_support_condition IN ('conditional', 'unconditional')
      AND p_held_as IN ('own', 'agent')
      AND p_command_id IS NOT NULL
      AND p_correlation_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_donor_terms_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.confirm_policy');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_held
    FROM private.accounting_terms_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_held.decided_by = v_ctx.actor_id
        AND v_held.legal_entity_id = v_entity
        AND v_held.fund_id = p_fund_id
        AND v_held.terms_key = p_terms_key
        AND v_held.replaces_version = p_expected_version
        AND v_held.donor_restriction = p_donor_restriction
        AND v_held.support_condition = p_support_condition
        AND v_held.held_as = p_held_as
        AND v_held.reason IS NOT DISTINCT FROM v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'fund_id', v_held.fund_id,
      'terms_key', v_held.terms_key,
      'version', v_held.version,
      'decided_at', v_held.decided_at
    );
  END IF;

  SELECT f.id, f.missionary_id
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.legal_entity_id = v_entity
     AND f.id = p_fund_id
     FOR KEY SHARE;

  SELECT t.line_id, t.can_be_read
    INTO v_line
    FROM private.accounting_terms_line(
      v_ctx.tenant_id, v_entity, v_fund.id, p_terms_key) AS t;

  SELECT * INTO v_held
    FROM private.accounting_terms_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.fund_id = p_fund_id
     AND d.terms_key = p_terms_key
   ORDER BY d.version DESC
   LIMIT 1;
  v_version := COALESCE(v_held.version, 0);

  v_problem := CASE
    WHEN v_line.line_id IS NULL THEN 'terms_not_found'
    WHEN v_fund.missionary_id IS NOT NULL THEN 'fund_is_a_missionarys'
    WHEN v_line.can_be_read IS NOT TRUE THEN 'words_not_shown'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF p_expected_version <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  END IF;

  v_problem := CASE
    WHEN v_held.donor_restriction = p_donor_restriction
     AND v_held.support_condition = p_support_condition
     AND v_held.held_as = p_held_as THEN 'nothing_changed'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN v_reason ~ '[[:cntrl:]]' THEN 'reason_not_plain'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_held.decided_at + INTERVAL '1 microsecond'
  );

  INSERT INTO private.accounting_terms_decisions (
    tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
    read_from_line_id, donor_restriction, support_condition, held_as, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_fund_id, p_terms_key, v_version + 1, v_version,
    v_line.line_id, p_donor_restriction, p_support_condition, p_held_as, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_donor_terms_decided',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'terms_key', p_terms_key,
      'version', v_version + 1,
      'donor_restriction', p_donor_restriction,
      'support_condition', p_support_condition,
      'held_as', p_held_as,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'fund_id', p_fund_id,
    'terms_key', p_terms_key,
    'version', v_version + 1,
    'decided_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.decide_accounting_donor_terms(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  p_expected_version BIGINT,
  p_donor_restriction TEXT,
  p_support_condition TEXT,
  p_held_as TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.decide_accounting_donor_terms(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_terms_key, p_expected_version,
    p_donor_restriction, p_support_condition, p_held_as, p_reason,
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID) TO authenticated;

DROP FUNCTION private.accounting_restriction_shortfalls(UUID, UUID, BIGINT, JSONB, BOOLEAN);
DROP FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB);
DROP FUNCTION private.native_release_entry(JSONB);
DROP FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN);
DROP FUNCTION private.native_releases_due(UUID, UUID, BIGINT, DATE, UUID);
DROP FUNCTION private.native_earlier_expense(UUID, UUID);
DROP FUNCTION private.native_release_reviews(UUID, UUID, BIGINT);
DROP FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE);
DROP FUNCTION private.native_restriction_balances(UUID, UUID, BIGINT, UUID, TEXT, JSONB);
DROP FUNCTION private.native_restriction_is_known(UUID, UUID, BIGINT, UUID, TEXT, UUID);
DROP FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT);
DROP FUNCTION private.native_line_restrictions(UUID, UUID, BIGINT, TEXT, UUID);

DROP TABLE private.accounting_release_reviews;

ALTER TABLE private.accounting_terms_decisions
  DROP CONSTRAINT accounting_terms_decisions_ends_check,
  DROP COLUMN ends_by,
  DROP COLUMN ends_on;

DROP INDEX private.accounting_entry_lines_restriction_idx;
DROP INDEX private.accounting_entry_lines_evidence_idx;
ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_restriction_check,
  DROP CONSTRAINT accounting_entry_lines_evidence_check,
  DROP CONSTRAINT accounting_entry_lines_evidence_fk,
  DROP COLUMN restriction_key,
  DROP COLUMN evidence_entry_id,
  DROP COLUMN evidence_ordinal,
  DROP COLUMN evidence_on;

ALTER TABLE private.accounting_entries
  DROP CONSTRAINT accounting_entries_origin_check,
  ADD CONSTRAINT accounting_entries_origin_check
    CHECK (origin IN ('by_hand', 'opening', 'source_fact'));

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
