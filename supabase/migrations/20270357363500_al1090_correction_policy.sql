-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. The check on private.accounting_policy_versions.source_family is replaced by a wider one in the same transaction, so every row that was allowed still is. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1090
-- AL-1090 (Phase 20, P20-50, D11): the Correction Posting Policy, for the books that
-- Asym keeps. The organization confirms once on which date a late event or a correction
-- goes into its books, and the next slices ask one function.
--
-- 1. No second policy. The rules are one more family, corrections, in
--    private.accounting_policy_versions (#1052): the same appended versions, half-open
--    intervals, digest of the shown text, reason, right (accounting.confirm_policy with a
--    fresh identity proof) and lock.
-- 2. private.accounting_policy_versions.books_kind. A version of corrections names the
--    kind of books it was confirmed for, as its text does, and counts for no other. The
--    rules for gifts name none and count as they did. Only core_ledger can be confirmed
--    today: a provider's books need answers that no slice has yet (books_not_covered).
-- 3. private.correction_causes(): the six causes of D11, a closed list. An unknown cause
--    is refused. A gift that is booked late for the first time is no seventh cause: the
--    caller says late_first_booking and names no cause.
-- 4. What an accepted text settles is a fixed part of the policy's text and no choice:
--    - a month that is open takes the event on its own date;
--    - a soft-closed month waits for a person with accounting.adjust_closed_periods. That
--      text takes "reconciling and adjusting entries, each with a reason" and "the releases
--      of source facts dated in it". A correction of the organization's own rules or mapping
--      is no source fact, so it is asked as adjusting and needs a reason. A corrected source
--      fact is still a source fact, so it is asked as a release and needs none;
--    - a potential prior-period error is always the accountant's (D11);
--    - nothing goes into a later fiscal year than its own without a person who decides it
--      each time and says why (Late Facts Are Booked Openly). The way that the confirmed
--      text recommends stays named;
--    - Asym never judges whether an error is material.
-- 5. Two choices are left, and neither has a starting answer, because no text recommends
--    one: what happens when the event's own month is hard closed, and when it lies before
--    the opening. The answers and the text that allows each:
--    - first_open_month: "Immaterial Errors Are Booked In The Current Period" and "A Fact
--      From Before The Opening Never Posts Silently". It is the first month after the last
--      one that isn't open, so a month that somebody reopened before a closed one takes no
--      event of another month. The date is its first day, and the true date stays.
--    - reopen_own_month: "Reopening Is A Person's Decision". A month before the opening is
--      no period of these books, so this answer isn't offered there.
--    - either_first_open_month_suggested: D11, "authorized staff MUST choose only among
--      them and MUST record a concise reason when departing from the recommendation".
--    - accountant_decides: D11, "When none is permitted, delivery MUST remain blocked".
-- 6. private.correction_policy_evaluation(...): the one evaluator. It answers recommended,
--    choose, chosen, waits_for_person, accountant, not_confirmed, does_not_apply,
--    not_covered_yet or refused, with the four dates of D11 apart. Only recommended and
--    chosen carry an accounting date. About months it asks private.native_period_admission
--    and nothing else. It writes nothing.
-- 7. private.correction_answer(...) holds the rules for one text, so that the page can
--    show what an answer would do before anybody confirms it. private.correction_preview
--    asks it about a few examples in the real months of the books.
-- 8. tenant_guard.read_accounting_policy and confirm_accounting_policy keep their
--    signatures. For corrections, a read proposes nothing until both questions have an
--    answer, and adds the preview. private.accounting_policy_content gives the same bytes
--    as before for every choice of the rules for gifts.
--
-- Expand only: no existing row changes, and nothing is booked. No refund, correction or
-- late gift is posted yet. private.native_books_can_start still answers no.
--
-- Locks. The evaluator takes accounting_books:<tenant> and then accounting_policy:<tenant>,
-- both shared, at their places in the agreed order. A caller that holds them already waits
-- for nothing. A read of corrections takes accounting_books:<tenant> shared for its preview.
-- This file takes ACCESS EXCLUSIVE on private.accounting_policy_versions, which has a few
-- rows for each Legal Entity. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind
-- and can run again as it is. After a run that committed, a second run stops at its first
-- statement, CREATE FUNCTION private.correction_causes(), with SQLSTATE 42723
-- (duplicate_function) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.correction_causes()') IS NOT NULL;
-- Down: rollback_20270357363500_al1090_correction_policy.sql, which refuses while a
-- version of corrections exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.correction_causes()
RETURNS TABLE (
  place INTEGER,
  cause TEXT,
  settled_by TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    (1, 'subsequent_economic_event', 'policy'),
    (2, 'source_fact_correction', 'policy'),
    (3, 'accounting_policy_or_mapping_correction', 'policy'),
    (4, 'delivery_duplicate_or_omission', 'provider'),
    (5, 'provider_record_drift', 'provider'),
    (6, 'potential_prior_period_error', 'accountant');
$$;

REVOKE ALL ON FUNCTION private.correction_causes()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correction_causes()
  TO tenant_guard;

COMMENT ON FUNCTION private.correction_causes() IS
  'The closed list of Correction Causes (D11) and who settles each: the confirmed policy, a provider''s books, or always the accountant (AL-1090).';

ALTER TABLE private.accounting_policy_versions
  ADD COLUMN books_kind TEXT,
  DROP CONSTRAINT accounting_policy_versions_family_check,
  ADD CONSTRAINT accounting_policy_versions_family_check
    CHECK (source_family IN ('posted_contributions', 'corrections')),
  ADD CONSTRAINT accounting_policy_versions_books_check CHECK (
    (CASE source_family
       WHEN 'corrections' THEN books_kind = content::JSONB ->> 'books'
       ELSE books_kind IS NULL
     END) IS TRUE
  );

COMMENT ON COLUMN private.accounting_policy_versions.books_kind IS
  'The kind of books this version was confirmed for, as its text says. It counts for no other kind. NULL for the rules for gifts, which count whatever the books are (AL-1090).';

CREATE OR REPLACE FUNCTION private.accounting_policy_choices()
RETURNS TABLE (
  source_family TEXT,
  choice TEXT,
  answers TEXT[],
  starting_answer TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    ('posted_contributions', 'refunds',
     ARRAY['within_contribution_income', 'separate_reduction_line'],
     'within_contribution_income'),
    ('posted_contributions', 'lost_disputes',
     ARRAY['within_contribution_income', 'separate_reduction_line'],
     'within_contribution_income'),
    ('corrections', 'hard_closed_month',
     ARRAY['first_open_month', 'reopen_own_month', 'either_first_open_month_suggested',
           'accountant_decides'],
     NULL),
    ('corrections', 'before_opening',
     ARRAY['first_open_month', 'accountant_decides'],
     NULL);
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_choices()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_choices()
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_policy_content(
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  OUT content TEXT,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_refund_role TEXT;
  v_dispute_role TEXT;
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM (
      SELECT s.source_family, s.contract_version FROM private.accounting_source_contracts() AS s
      UNION ALL
      SELECT 'corrections', 1
    ) AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    problem := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    problem := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    problem := 'contract_unsupported';
    RETURN;
  ELSIF (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN
    problem := 'choices_malformed';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
     WHERE (given.choice <> 'native_books' OR p_source_family = 'corrections') AND NOT EXISTS (
       SELECT 1 FROM private.accounting_policy_choices() AS k
        WHERE k.source_family = p_source_family AND k.choice = given.choice
     )
  ) THEN
    problem := 'choice_unknown';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND NOT pg_catalog.jsonb_exists(p_choices, k.choice)
  ) THEN
    problem := 'choice_missing';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND (pg_catalog.jsonb_typeof(p_choices -> k.choice) = 'string'
            AND (p_choices ->> k.choice) = ANY (k.answers)) IS NOT TRUE
  ) THEN
    problem := 'choice_answer_unknown';
    RETURN;
  END IF;

  IF p_source_family = 'corrections' THEN
    content := pg_catalog.jsonb_build_object(
      'rules_version', 1,
      'source_family', p_source_family,
      'contract_version', v_contract,
      'books', 'core_ledger',
      'choices', p_choices,
      'causes', (
        SELECT pg_catalog.jsonb_object_agg(k.cause, k.settled_by)
          FROM private.correction_causes() AS k
      ),
      'also_for', pg_catalog.jsonb_build_array('late_first_booking'),
      'months', pg_catalog.jsonb_build_object(
        'open', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'recommended', 'own_date'
        ),
        'soft_closed', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'waits_for', 'accounting.adjust_closed_periods',
          'needs_a_reason', pg_catalog.jsonb_build_array(
            'accounting_policy_or_mapping_correction')
        ),
        'hard_closed', CASE p_choices ->> 'hard_closed_month'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          WHEN 'reopen_own_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('reopen_own_month'),
            'recommended', 'reopen_own_month')
          WHEN 'either_first_open_month_suggested' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month', 'reopen_own_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END,
        'before_opening', CASE p_choices ->> 'before_opening'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END
      ),
      'no_treatment', 'accountant_decides',
      'first_open_month', 'first_after_the_last_closed_month',
      'date_in_first_open_month', 'first_day',
      'into_a_later_fiscal_year', 'person_decides_each_time_with_a_reason',
      'not_the_suggested_way', 'person_gives_a_reason',
      'dates_kept', pg_catalog.jsonb_build_array(
        'source_effective', 'discovery', 'accounting_effective', 'provider_posting'),
      'provider_posting_date', 'none_these_books_have_no_provider',
      'never', pg_catalog.jsonb_build_array(
        'judges_whether_an_error_is_material', 'opens_or_closes_a_month',
        'changes_what_is_released'),
      'acceptance', 'Our organization and its accountant decide how late events and corrections '
        'reach our books in Asym. We confirm these rules. Asym applies them, does not certify '
        'them, and never decides whether an error is material.'
    )::TEXT;
    RETURN;
  END IF;

  IF pg_catalog.jsonb_exists(p_choices, 'native_books') THEN
    problem := private.accounting_native_choices_problem(p_choices -> 'native_books');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := (pg_catalog.jsonb_build_object(
    'rules_version', CASE WHEN v_native THEN 3 ELSE 2 END,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'conditional_gift_liability', 'liability',
      'agent_gift_liability', 'liability',
      'refund', 'reduction_of_contributions',
      'dispute', 'reduction_of_contributions'
    ),
    'events', pg_catalog.jsonb_build_object(
      'gift_posted', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'contribution_income'
      ),
      'conditional_gift', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'conditional_gift_liability'
      ),
      'gift_held_as_agent', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'agent_gift_liability'
      ),
      'refund', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'refund'
      ),
      'dispute_lost', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
      'dispute_won_after_loss', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
      )
    ),
    'fee_cover', 'contribution_income_on_its_own_line_without_donor_restrictions',
    'reductions', pg_catalog.jsonb_build_object(
      'order', pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable'),
      'covered', pg_catalog.jsonb_build_array('revenue')
    ),
    'currency', 'legal_entity_currency_only',
    'kept_apart', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array('contribution', 'exchange'),
      pg_catalog.jsonb_build_array('conditional', 'unconditional'),
      pg_catalog.jsonb_build_array('donor_restriction', 'internal_designation'),
      pg_catalog.jsonb_build_array('natural_expense', 'functional_expense')
    ),
    'donor_restriction_comes_from', 'terms_the_donor_accepted',
    'gift_with_undecided_terms', 'waits',
    'excluded', pg_catalog.jsonb_build_array('gift_recorded_outside_asym'),
    'not_covered_yet', pg_catalog.jsonb_build_array(
      'open_dispute', 'gift_correction', 'gift_void', 'gift_write_off',
      'gift_toward_missionary', 'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ) OPERATOR(pg_catalog.-) CASE WHEN v_native THEN 'gift_toward_missionary' ELSE '' END,
    'acceptance', CASE WHEN v_native
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object(
           'gift_toward_missionary', pg_catalog.jsonb_build_object(
             'fund', 'program_fund_of_the_mapping_version',
             'line_names', 'support_assignment',
             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  TO tenant_guard;

CREATE FUNCTION private.accounting_policy_books_problem(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_choices JSONB
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_source_family <> 'corrections'
      THEN private.native_policy_problem(p_tenant_id, p_legal_entity_id, p_choices)
    WHEN NOT private.native_policy_asked(p_tenant_id, p_legal_entity_id)
      THEN 'books_not_covered'
  END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_books_problem(UUID, UUID, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_books_problem(UUID, UUID, TEXT, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_policy_books_problem(UUID, UUID, TEXT, JSONB) IS
  'Why a policy can''t be confirmed for the books this Legal Entity has or prepares, or NULL (AL-1090).';

CREATE FUNCTION private.correction_answer(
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

COMMENT ON FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context
) IS
  'What one text of the correction policy answers for one late event or correction. The preview gives it a text that nobody has confirmed. Everything that books asks private.correction_policy_evaluation instead, which finds the confirmed text (AL-1090).';

CREATE FUNCTION private.correction_policy_evaluation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_booking TEXT,
  p_cause TEXT,
  p_source_effective_date DATE,
  p_discovered_on DATE,
  p_provider_posting_date DATE,
  p_policy_version BIGINT,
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
  v_policy private.accounting_policy_versions;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT v.* INTO v_policy
    FROM private.accounting_policy_versions AS v
    JOIN private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
      ON b.kind = v.books_kind
   WHERE v.tenant_id = p_tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND v.source_family = 'corrections'
     AND v.version = COALESCE(p_policy_version, (
       SELECT f.version
         FROM private.accounting_policy_in_force(
           p_tenant_id, p_legal_entity_id, 'corrections') AS f
     ));

  RETURN private.correction_answer(
    p_tenant_id, p_legal_entity_id, v_policy.content::JSONB, p_booking, p_cause,
    p_source_effective_date, p_discovered_on, p_provider_posting_date, p_treatment, p_reason,
    p_person
  ) || pg_catalog.jsonb_build_object(
    'policy_version', v_policy.version,
    'content_sha256', v_policy.content_sha256
  );
END;
$$;

REVOKE ALL ON FUNCTION private.correction_policy_evaluation(
  UUID, UUID, TEXT, TEXT, DATE, DATE, DATE, BIGINT, TEXT, TEXT, tenant_guard.command_context
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correction_policy_evaluation(
  UUID, UUID, TEXT, TEXT, DATE, DATE, DATE, BIGINT, TEXT, TEXT, tenant_guard.command_context
) TO tenant_guard;

COMMENT ON FUNCTION private.correction_policy_evaluation(
  UUID, UUID, TEXT, TEXT, DATE, DATE, DATE, BIGINT, TEXT, TEXT, tenant_guard.command_context
) IS
  'The one question every late event and correction asks: on which date does it go into the books? p_booking is correction, with one of the six causes, or late_first_booking, with none. p_policy_version names a version that was pinned earlier, NULL the one in force. Only the status recommended or chosen carries an accounting date; every other status books nothing. A caller that admits work holds accounting_books:<tenant> and accounting_policy:<tenant> already, in that order; asked without them, this takes both shared until the transaction ends. For an event dated before the opening, the caller first leaves out what the opening already covers and what was recorded as history: neither ever posts again, and this function can''t know it. It writes nothing (AL-1090).';

CREATE FUNCTION private.correction_preview(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_active JSONB,
  p_proposed JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH book AS (
    SELECT b.native_preparation, p.opening_date, (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) AS today
      FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = b.native_preparation
     WHERE b.state = 'native'
  ),
  closed AS (
    SELECT pg_catalog.max(m.period_end) FILTER (WHERE m.state = 'soft_closed') AS soft,
           pg_catalog.max(m.period_end) FILTER (WHERE m.state = 'hard_closed') AS hard
      FROM book AS b
     CROSS JOIN LATERAL private.native_periods(
       p_tenant_id, p_legal_entity_id, b.native_preparation, b.today) AS m
  ),
  example AS (
    SELECT e.*, b.today
      FROM book AS b
     CROSS JOIN closed AS c
     CROSS JOIN LATERAL (
       VALUES
         (1, 'refund_now', 'correction', 'subsequent_economic_event', b.today),
         (2, 'refund_soft_closed', 'correction', 'subsequent_economic_event', c.soft),
         (3, 'refund_hard_closed', 'correction', 'subsequent_economic_event', c.hard),
         (4, 'refund_before_opening', 'correction', 'subsequent_economic_event',
          b.opening_date - 1),
         (5, 'late_gift', 'late_first_booking', NULL,
          COALESCE(c.hard, c.soft, b.opening_date - 1)),
         (6, 'possible_error_last_year', 'correction', 'potential_prior_period_error',
          (b.today - INTERVAL '1 year')::DATE)
     ) AS e(place, example, booking, cause, happened_on)
     WHERE e.happened_on IS NOT NULL
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'example', e.example,
             'happened_on', e.happened_on,
             'active', CASE WHEN p_active IS NOT NULL THEN private.correction_answer(
               p_tenant_id, p_legal_entity_id, p_active, e.booking, e.cause,
               e.happened_on, e.today, NULL, NULL, NULL, NULL) END,
             'proposed', CASE WHEN p_proposed IS NOT NULL THEN private.correction_answer(
               p_tenant_id, p_legal_entity_id, p_proposed, e.booking, e.cause,
               e.happened_on, e.today, NULL, NULL, NULL, NULL) END
           ) ORDER BY e.place), '[]'::JSONB)
    FROM example AS e;
$$;

REVOKE ALL ON FUNCTION private.correction_preview(UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correction_preview(UUID, UUID, JSONB, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.correction_preview(UUID, UUID, JSONB, JSONB) IS
  'What the confirmed and the proposed correction policy answer for a few examples dated in the real months of these books. Empty until the books have started. No example is a real gift (AL-1090).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB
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
  v_policy private.accounting_policy_versions;
  v_choices JSONB;
  v_content TEXT;
  v_unanswered BOOLEAN;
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

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);

  v_choices := COALESCE(
    p_choices,
    (SELECT pg_catalog.jsonb_object_agg(
              k.choice,
              CASE WHEN v_policy.content::JSONB #>> ARRAY['choices', k.choice] = ANY (k.answers)
                THEN v_policy.content::JSONB #>> ARRAY['choices', k.choice]
                ELSE k.starting_answer
              END)
       FROM private.accounting_policy_choices() AS k
      WHERE k.source_family = p_source_family)
    || CASE WHEN p_source_family <> 'corrections'
                 AND private.native_policy_asked(v_ctx.tenant_id, v_entity) THEN
         pg_catalog.jsonb_build_object('native_books', (
           SELECT pg_catalog.jsonb_object_agg(
                    k.choice,
                    COALESCE(
                      v_policy.content::JSONB #> ARRAY['choices', 'native_books', k.choice],
                      pg_catalog.to_jsonb(k.starting_answer)))
             FROM private.accounting_native_policy_choices() AS k))
         ELSE '{}'::JSONB END,
    '{}'::JSONB
  );
  v_unanswered := p_choices IS NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_each(v_choices) AS given(choice, answer)
     WHERE given.answer = 'null'::JSONB
  );

  IF NOT v_unanswered THEN
    SELECT c.content, c.problem
      INTO v_content, v_problem
      FROM private.accounting_policy_content(p_source_family, p_contract_version, v_choices) AS c;
  END IF;

  v_problem := COALESCE(
    v_problem,
    private.accounting_policy_books_problem(v_ctx.tenant_id, v_entity, p_source_family, v_choices));

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', COALESCE(v_policy.version, 0),
    'proposed', CASE WHEN NOT v_unanswered THEN pg_catalog.jsonb_build_object(
      'content', v_content::JSONB,
      'content_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
    ) END,
    'versions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'version', v.version,
                 'content', v.content::JSONB,
                 'content_sha256', v.content_sha256,
                 'reason', v.reason,
                 'effective_from', v.effective_from,
                 'confirmed_at', v.confirmed_at,
                 'confirmed_by_name', NULLIF(
                   private.profile_display_name(v.confirmed_by), v.confirmed_by::TEXT)
               ) ORDER BY v.version DESC
             ), '[]'::JSONB)
        FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = v_ctx.tenant_id
         AND v.legal_entity_id = v_entity
         AND v.source_family = p_source_family
         AND v.version <= COALESCE(v_policy.version, 0)
    )
  ) || CASE WHEN p_source_family = 'corrections' THEN
         pg_catalog.jsonb_build_object('preview', private.correction_preview(
           v_ctx.tenant_id, v_entity, v_policy.content::JSONB, v_content::JSONB))
       ELSE '{}'::JSONB END;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  p_expected_version BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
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
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_entity UUID;
  v_problem TEXT;
  v_policy private.accounting_policy_versions;
  v_version BIGINT;
  v_content TEXT;
  v_digest TEXT;
  v_reason TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_version IS NULL
     OR p_expected_version < 0
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_policy_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('accounting.confirm_policy' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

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

  SELECT * INTO v_policy
    FROM private.accounting_policy_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF FOUND THEN
    IF (v_policy.confirmed_by = v_ctx.actor_id
        AND v_policy.legal_entity_id = v_entity
        AND v_policy.source_family = p_source_family
        AND v_policy.contract_version = p_contract_version
        AND v_policy.content::JSONB -> 'choices' = p_choices
        AND v_policy.content_sha256 = p_content_sha256
        AND v_policy.replaces_version = p_expected_version
        AND v_policy.reason IS NOT DISTINCT FROM v_reason
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'version', v_policy.version,
      'content_sha256', v_policy.content_sha256,
      'effective_from', v_policy.effective_from
    );
  END IF;

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, p_choices) AS c;
  v_problem := COALESCE(
    v_problem,
    private.accounting_policy_books_problem(v_ctx.tenant_id, v_entity, p_source_family, p_choices));

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);
  v_version := COALESCE(v_policy.version, 0);

  IF p_expected_version <> v_version OR p_content_sha256 <> v_digest THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_version > 0 AND v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF v_version = 0 AND v_reason IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_not_expected');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_policy.effective_from + INTERVAL '1 microsecond'
  );

  INSERT INTO private.accounting_policy_versions (
    tenant_id, legal_entity_id, source_family, version, replaces_version,
    contract_version, rules_version, content, content_sha256, reason,
    effective_from, confirmed_at, confirmed_by, confirmed_by_assignment_id, command_id, books_kind
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_source_family, v_version + 1, v_version,
    p_contract_version, (v_content::JSONB ->> 'rules_version')::INTEGER, v_content, v_digest,
    v_reason, v_now, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id,
    v_content::JSONB ->> 'books'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_policy_confirmed',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'source_family', p_source_family,
      'version', v_version + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', v_version + 1,
    'content_sha256', v_digest,
    'effective_from', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
