-- Rollback of 20270357351000_al1063_accounting_release.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration (with the file
-- that validates its check) is the newest applied, and after the application that
-- calls these functions is rolled back. It refuses while any release or admitted gift
-- exists. It restores the bodies that 20270356910000, 20270357110000 and
-- 20270357348000 gave the functions it replaced, and the return type of
-- private.accounting_gift_line_terms.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_releases, private.accounting_posting_intents
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_releases)
     OR EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'the releases hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_accounting_release(UUID, UUID, UUID);
DROP FUNCTION public.read_accounting_releases(UUID, UUID, BIGINT);
DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_release_review(UUID, UUID, DATE, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT);
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID);
RESET ROLE;

CREATE OR REPLACE FUNCTION tenant_guard.admit_posted_gift_to_accounting(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_id UUID,
  p_expected_revision INTEGER,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stored private.accounting_posting_intents;
  v_outcome TEXT := 'applied';
  v_present JSONB := '{}';
  v_gift RECORD;
  v_gift_now RECORD;
  v_policy RECORD;
  v_rule JSONB;
  v_source_status TEXT;
  v_evidence RECORD;
  v_content RECORD;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  ELSIF (p_tenant_id = tenant_guard.current_tenant_id()) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  ELSIF pg_catalog.num_nulls(p_legal_entity_id, p_posted_gift_id, p_expected_revision, p_command_id) > 0 THEN
    RAISE EXCEPTION 'accounting_admission_arguments_required'
      USING ERRCODE = '22004';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_stored
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.command_id = p_command_id;

  IF FOUND THEN
    IF (v_stored.legal_entity_id, v_stored.posted_gift_id, v_stored.source_revision)
       IS DISTINCT FROM (p_legal_entity_id, p_posted_gift_id, p_expected_revision) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    v_outcome := 'exact_replay';
  ELSE
    SELECT k.kind, k.revision, k.facts, k.lines
      INTO v_gift
      FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

    IF v_gift.kind IS NULL OR v_gift.facts ->> 'legal_entity_id' <> p_legal_entity_id::TEXT THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.accounting_roots AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.legal_entity_id = p_legal_entity_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
    ELSIF v_gift.revision <> p_expected_revision THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_gift.revision);
    END IF;

    SELECT * INTO v_stored
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = p_posted_gift_id
       AND i.source_event = 'gift_posted';

    IF FOUND THEN
      v_outcome := 'already_admitted';
      v_present := pg_catalog.jsonb_build_object('revision', v_gift.revision);
    END IF;
  END IF;

  IF v_outcome = 'applied' THEN
    v_source_status := private.accounting_source_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

    IF v_source_status <> 'ready' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'source_not_ready', 'reason', v_source_status);
    END IF;

    SELECT a.status, a.policy_version, a.content_sha256, a.content
      INTO v_policy
      FROM private.accounting_policy_admission(
        p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, v_gift.kind) AS a;

    SELECT k.kind, k.revision, k.facts, k.lines
      INTO v_gift_now
      FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

    IF v_gift_now IS DISTINCT FROM v_gift THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_gift_now.revision);
    END IF;

    IF v_policy.status = 'event_excluded' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'excluded', 'reason', v_gift.kind, 'policy_status', v_policy.status);
    ELSIF v_gift.kind <> 'gift_posted' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waits', 'reason', v_gift.kind, 'policy_status', v_policy.status);
    ELSIF v_policy.status <> 'confirmed' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'policy_not_ready', 'reason', v_policy.status);
    END IF;

    SELECT e.revision, e.evidence_sha256
      INTO v_evidence
      FROM private.accounting_source_evidence(p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

    v_rule := v_policy.content -> 'events' -> 'gift_posted';

    IF ((v_policy.content ->> 'rules_version') = '1'
        AND v_rule ->> 'source_date' = 'gift_date_as_giving_decides'
        AND v_rule ->> 'accounting_date' = 'source_date') IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'policy_not_ready', 'reason', 'rules_unsupported');
    END IF;

    SELECT c.intent, c.effect, c.coverage
      INTO v_content
      FROM private.accounting_gift_content(
        v_gift.facts || pg_catalog.jsonb_build_object(
          'source_family', 'posted_contributions',
          'contract_version', 1,
          'occurrence_type', 'posted_contribution',
          'event', 'gift_posted',
          'source_date_basis', v_rule -> 'source_date',
          'accounting_date_basis', v_rule -> 'accounting_date',
          'policy_version', v_policy.policy_version,
          'policy_sha256', v_policy.content_sha256,
          'rules_version', v_policy.content -> 'rules_version',
          'debit_role', v_rule -> 'debit',
          'credit_role', v_rule -> 'credit',
          'readiness_revision', v_evidence.revision,
          'readiness_sha256', v_evidence.evidence_sha256),
        v_gift.lines) AS c;

    INSERT INTO private.accounting_posting_intents (
      tenant_id, legal_entity_id, source_family, contract_version, source_event, posted_gift_id,
      source_revision, currency, amount, accounting_date, policy_version, policy_sha256,
      intent_content, intent_sha256, effect_content, effect_sha256, coverage_content,
      coverage_sha256, command_id
    )
    VALUES (
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted', p_posted_gift_id,
      v_gift.revision, v_gift.facts ->> 'currency', (v_gift.facts ->> 'amount')::BIGINT,
      (v_gift.facts ->> 'accounting_date')::DATE, v_policy.policy_version, v_policy.content_sha256,
      v_content.intent,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.intent, 'UTF8')), 'hex'),
      v_content.effect,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.effect, 'UTF8')), 'hex'),
      v_content.coverage,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.coverage, 'UTF8')), 'hex'),
      p_command_id
    )
    RETURNING * INTO v_stored;

    INSERT INTO private.accounting_effect_lines (
      tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount,
      credit_amount, activity, purpose, fund_id, donor_restriction, support_condition
    )
    SELECT p_tenant_id, v_stored.id, l.ordinal, l.line_key, v_stored.currency, l.account_role,
           CASE WHEN l.side = 'debit' THEN l.amount END,
           CASE WHEN l.side = 'credit' THEN l.amount END,
           l.activity, l.purpose, l.fund_id, l.donor_restriction, l.support_condition
      FROM pg_catalog.jsonb_to_recordset(v_content.effect::JSONB -> 'lines') AS l(
        ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT, activity TEXT,
        purpose TEXT, fund_id UUID, donor_restriction TEXT, support_condition TEXT);

    INSERT INTO private.accounting_coverage_units (
      tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
      posted_gift_line_id, amount, disposition, exclusion_reason, covered_by_ordinal
    )
    SELECT p_tenant_id, v_stored.id, p_posted_gift_id, p_legal_entity_id, v_stored.currency,
           u.posted_gift_line_id, u.amount, u.disposition, u.exclusion_reason, u.covered_by_ordinal
      FROM pg_catalog.jsonb_to_recordset(v_content.coverage::JSONB -> 'units') AS u(
        posted_gift_line_id UUID, amount BIGINT, disposition TEXT, exclusion_reason TEXT,
        covered_by_ordinal INTEGER);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'posting_intent_id', v_stored.id,
    'posted_gift_id', v_stored.posted_gift_id,
    'source_revision', v_stored.source_revision,
    'policy_version', v_stored.policy_version,
    'intent_sha256', v_stored.intent_sha256,
    'effect_sha256', v_stored.effect_sha256,
    'coverage_sha256', v_stored.coverage_sha256
  ) || v_present;
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_before DATE := COALESCE(p_dated_before, 'infinity'::DATE);
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', EXISTS (
           SELECT 1 FROM public.posted_gifts AS g
            WHERE g.tenant_id = p_tenant_id
              AND g.legal_entity_id = p_legal_entity_id
              AND g.gift_date < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.staged_gifts AS s
            WHERE s.tenant_id = p_tenant_id
              AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND s.status <> 'failed'
              AND COALESCE(s.gift_date,
                    (COALESCE(s.paid_at, s.created_at) AT TIME ZONE v_zone)::DATE) < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.donations AS d
            WHERE d.tenant_id = p_tenant_id
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND COALESCE(d.status, '') NOT IN ('pending', 'failed', 'abandoned')
              AND d.gift_date < v_before
         ) OR EXISTS (
           -- A case found by the comparison with the provider reports money
           -- received, except the one that says the provider has no payment.
           SELECT 1
             FROM public.payment_event_cases AS c
             LEFT JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(c.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE c.provenance
                    WHEN 'event' THEN e.event_type = 'payment_intent.succeeded'
                    ELSE c.kind <> 'effect_missing_at_provider'
                  END
              AND (COALESCE(
                    e.event_created_at,
                    CASE
                      WHEN pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
                       AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
                      THEN pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION)
                    END,
                    c.created_at) AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.recurring_invoice_cases AS c
             JOIN public.recurring_invoices AS i
               ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
             JOIN public.recurring_groups AS r
               ON r.tenant_id = i.tenant_id AND r.id = i.group_id
             JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND c.paid_cents > 0
              AND r.legal_entity_id = p_legal_entity_id
              AND (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
                    AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.stripe_connect_events AS e
             LEFT JOIN public.donations AS d
               ON d.tenant_id = e.tenant_id
              AND d.id = CASE
                    WHEN pg_catalog.pg_input_is_valid(e.processing_outcome ->> 'donation_id', 'uuid')
                    THEN (e.processing_outcome ->> 'donation_id')::UUID
                  END
            WHERE e.tenant_id = p_tenant_id
              AND e.event_type = 'payment_intent.succeeded'
              AND e.processing_status = 'processed'
              AND e.processing_outcome ->> 'effect' = 'succeeded'
              AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied'
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (e.event_created_at AT TIME ZONE v_zone)::DATE < v_before
         )),
        (2, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

DROP TRIGGER accounting_posting_intents_released ON private.accounting_posting_intents;
DROP TABLE private.accounting_evidence_artifacts;
DROP TABLE private.accounting_release_gifts;
DROP TABLE private.accounting_releases;
DROP FUNCTION private.accounting_intent_released();
DROP FUNCTION private.accounting_release_complete();
DROP FUNCTION private.accounting_release_closed();
DROP FUNCTION private.accounting_release_lines(UUID, UUID);
DROP FUNCTION private.accounting_release_evidence(UUID, UUID);
DROP FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[]);
DROP FUNCTION private.accounting_release_limit();
DROP FUNCTION private.accounting_gift_admission(UUID, UUID, UUID);

DROP FUNCTION private.accounting_gift_line_terms(UUID, UUID);
CREATE FUNCTION private.accounting_gift_line_terms(
  p_tenant_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  donor_restriction TEXT,
  support_condition TEXT,
  held_as TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT l.id,
         CASE WHEN l.is_fee_cover
                   AND l.purpose_snapshot #>> '{donor_terms,state}' = 'not_applicable'
              THEN 'not_applicable' END,
         NULL::TEXT,
         NULL::TEXT
    FROM public.posted_gift_lines AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;
$$;

ALTER FUNCTION private.accounting_gift_line_terms(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_line_terms(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_gift_line_terms(UUID, UUID) TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_gift_kind(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  OUT kind TEXT,
  OUT revision INTEGER,
  OUT facts JSONB,
  OUT lines JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift RECORD;
  v_dating RECORD;
  v_books RECORD;
  v_receipt RECORD;
  v_test_payment BOOLEAN;
  v_answers TEXT[];
  v_answered BOOLEAN;
  v_other_change BOOLEAN;
  v_imported_void BOOLEAN;
  v_entry_kinds TEXT[];
  v_toward_missionary BOOLEAN;
  v_terms_known BOOLEAN;
  v_conditional BOOLEAN;
  v_agent BOOLEAN;
  v_scale INTEGER;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.legal_entity_id, g.posting_kind, g.recorded_outside_asym, g.amount, g.currency,
         g.staged_gift_id, g.donation_id, e.currency AS entity_currency, s.revision,
         b.livemode
    INTO v_gift
    FROM public.posted_gifts AS g
    JOIN public.legal_entities AS e
      ON e.tenant_id = g.tenant_id AND e.id = g.legal_entity_id
    JOIN private.posted_gift_revision_state AS s
      ON s.tenant_id = g.tenant_id AND s.posted_gift_id = g.id
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_posted_gift_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  revision := v_gift.revision;

  v_test_payment := v_gift.livemode IS FALSE
    AND (private.accounting_environment() IN ('disposable', 'shared')) IS NOT TRUE;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT e.entry_kind), ARRAY[]::TEXT[])
    INTO v_entry_kinds
    FROM public.posted_gift_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posted_gift_id = p_posted_gift_id;

  SELECT COALESCE(pg_catalog.bool_or(c.action = 'imported_void'), false),
         COALESCE(pg_catalog.bool_or(c.action NOT IN ('imported_void', 'anonymity_correction')), false)
    INTO v_imported_void, v_other_change
    FROM public.posted_gift_successors AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.posted_gift_id = p_posted_gift_id;

  SELECT f.id, f.revision, f.gift_method, f.delivery_basis, f.gift_date, f.source_digest
    INTO v_dating
    FROM public.contribution_dating_facts AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_posted_gift_id
   ORDER BY f.revision DESC
   LIMIT 1;

  SELECT r.facts_version, r.lines_snapshot
    INTO v_receipt
    FROM public.gift_receipt_facts AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.posted_gift_id = p_posted_gift_id
     AND r.fact_reason <> 'void'
   ORDER BY r.facts_version DESC
   LIMIT 1;

  WITH staff AS MATERIALIZED (
    SELECT a.line_number, a.answer ->> 'deductibility_policy' AS policy, a.is_confirmed
      FROM private.gift_line_answers(p_tenant_id, v_gift.staged_gift_id, v_gift.donation_id) AS a
  ), found AS (
    SELECT l.id, l.is_fee_cover,
           s.policy IS NOT NULL OR s.is_confirmed IS FALSE AS by_staff,
           CASE WHEN s.is_confirmed THEN s.policy END AS staff_policy,
           CASE WHEN f.answer -> 'is_confirmed' = 'true'::JSONB
                THEN f.answer #>> '{answer,deductibility_policy}' END AS frozen_policy,
           CASE WHEN n.answer -> 'is_confirmed' = 'true'::JSONB
                THEN n.answer #>> '{answer,deductibility_policy}' END AS current_policy,
           n.answer ->> 'source' AS current_source
      FROM public.posted_gift_lines AS l
      LEFT JOIN staff AS s
        ON s.line_number = l.line_number
      LEFT JOIN LATERAL (
        SELECT r.line -> 'deductibility' AS answer
          FROM pg_catalog.jsonb_array_elements(v_receipt.lines_snapshot) AS r(line)
         WHERE r.line ->> 'line_number' = l.line_number::TEXT
      ) AS f ON true
     CROSS JOIN LATERAL (
        SELECT private.deductibility_in_force(p_tenant_id, v_gift.legal_entity_id, l.fund_id) AS answer
      ) AS n
     WHERE l.tenant_id = p_tenant_id
       AND l.posted_gift_id = p_posted_gift_id
  ), decided AS (
    SELECT d.id,
           CASE
             WHEN d.is_fee_cover THEN 'not_applicable'
             WHEN d.by_staff THEN d.staff_policy
             WHEN 'in_kind' IN (d.frozen_policy, d.current_policy) THEN 'in_kind'
             WHEN 'has_goods_services' IN (d.frozen_policy, d.current_policy) THEN 'has_goods_services'
             WHEN d.frozen_policy <> d.current_policy THEN NULL
             ELSE d.current_policy
           END AS policy,
           CASE
             WHEN d.is_fee_cover THEN 'fee_cover'
             WHEN d.by_staff THEN 'line'
             WHEN d.current_policy IS NOT NULL THEN d.current_source
           END AS source
      FROM found AS d
  )
  SELECT pg_catalog.array_agg(DISTINCT d.policy) FILTER (WHERE d.policy IS NOT NULL),
         pg_catalog.bool_and((d.policy IN ('fully_deductible', 'not_applicable')) IS TRUE)
           AND NOT EXISTS (SELECT 1 FROM staff AS s WHERE s.line_number IS NULL),
         pg_catalog.bool_or(
           l.missionary_id IS NOT NULL
           OR COALESCE(f.missionary_id IS NOT NULL OR f.fund_kind = 'missionary', false)
           OR COALESCE(l.purpose_snapshot #>> '{identity,kind}' = 'ministry_assignment', false)
           OR COALESCE(l.purpose_snapshot #>> '{identity,fund_kind}' = 'missionary', false)
           OR l.purpose_snapshot #>> '{identity,missionary_id}' IS NOT NULL),
         pg_catalog.bool_and(
           CASE WHEN l.is_fee_cover
                THEN t.donor_restriction = 'not_applicable'
                ELSE l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
                     AND t.donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
                     AND t.support_condition IN ('conditional', 'unconditional')
                     AND t.held_as IN ('own', 'agent')
           END IS TRUE),
         COALESCE(pg_catalog.bool_or(t.support_condition = 'conditional'), false),
         COALESCE(pg_catalog.bool_or(t.held_as = 'agent'), false),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', l.id,
             'line_number', l.line_number,
             'amount', l.amount,
             'is_fee_cover', l.is_fee_cover,
             'fund_id', l.fund_id,
             'donor_restriction', t.donor_restriction,
             'deductibility_policy', d.policy,
             'deductibility_source', d.source)
           ORDER BY l.line_number)
    INTO v_answers, v_answered, v_toward_missionary, v_terms_known, v_conditional, v_agent, lines
    FROM public.posted_gift_lines AS l
    JOIN decided AS d
      ON d.id = l.id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
    LEFT JOIN private.accounting_gift_line_terms(p_tenant_id, p_posted_gift_id) AS t
      ON t.posted_gift_line_id = l.id
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;

  SELECT p.books_state, p.accounting_period, p.posting_owner, p.owned_from, p.owned_until
    INTO v_books
    FROM private.accounting_books_position(
      p_tenant_id, v_gift.legal_entity_id, 'posted_contributions', v_dating.gift_date
    ) AS p;

  v_scale := CASE v_gift.currency WHEN 'usd' THEN 2 END;

  kind := CASE
    WHEN v_gift.recorded_outside_asym THEN 'gift_recorded_outside_asym'
    WHEN v_test_payment THEN 'test_payment'
    WHEN v_imported_void OR 'void' = ANY (v_entry_kinds) THEN 'gift_void'
    WHEN 'write_off' = ANY (v_entry_kinds) THEN 'gift_write_off'
    WHEN v_other_change OR 'correction_delta' = ANY (v_entry_kinds) OR v_dating.revision > 1
      THEN 'gift_correction'
    WHEN v_dating.gift_method IN ('in_kind', 'securities') OR 'in_kind' = ANY (v_answers)
      THEN 'gift_in_kind'
    WHEN 'has_goods_services' = ANY (v_answers) THEN 'exchange_payment'
    WHEN v_toward_missionary THEN 'gift_toward_missionary'
    WHEN v_gift.posting_kind <> 'online_intake' THEN 'gift_outside_online_processor'
    WHEN v_gift.currency <> v_gift.entity_currency OR v_scale IS NULL THEN 'gift_in_other_currency'
    WHEN v_answered IS NOT TRUE THEN 'contribution_not_confirmed'
    WHEN v_dating.delivery_basis IS DISTINCT FROM 'settlement' THEN 'gift_date_basis_not_recorded'
    WHEN v_terms_known IS NOT TRUE THEN 'gift_with_undecided_terms'
    WHEN v_conditional THEN 'conditional_gift'
    WHEN v_agent THEN 'gift_held_as_agent'
    WHEN v_books.books_state = 'before_books' THEN 'gift_dated_before_the_books'
    WHEN v_books.books_state = 'closed' THEN 'gift_dated_in_a_closed_period'
    WHEN (v_books.books_state = 'open'
          AND v_books.accounting_period IS NOT NULL
          AND v_books.posting_owner IS NOT NULL
          AND v_books.owned_from <= v_dating.gift_date
          AND (v_books.owned_until IS NULL OR v_dating.gift_date < v_books.owned_until)) IS NOT TRUE
      THEN 'books_or_owner_not_recorded'
    WHEN v_books.posting_owner <> 'asym' THEN 'posted_by_another_owner'
    ELSE 'gift_posted'
  END;

  facts := pg_catalog.jsonb_build_object(
    'tenant_id', p_tenant_id,
    'legal_entity_id', v_gift.legal_entity_id,
    'posted_gift_id', p_posted_gift_id,
    'source_revision', v_gift.revision,
    'currency', v_gift.currency,
    'amount_scale', v_scale,
    'amount', v_gift.amount,
    'delivery_basis', v_dating.delivery_basis,
    'economic_event_date', v_dating.gift_date,
    'accounting_date', v_dating.gift_date,
    'accounting_period', v_books.accounting_period,
    'posting_owner', v_books.posting_owner,
    'owned_from', v_books.owned_from,
    'owned_until', v_books.owned_until,
    'dating_fact_id', v_dating.id,
    'dating_fact_revision', v_dating.revision,
    'dating_fact_sha256', pg_catalog.encode(v_dating.source_digest, 'hex'),
    'receipt_facts_version', v_receipt.facts_version
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_gift_content(
  p_facts JSONB,
  p_lines JSONB,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_facts_known BOOLEAN;
  v_lines_known BOOLEAN;
  v_adds_up BOOLEAN;
  v_source JSONB;
  v_answers JSONB;
  v_credits JSONB;
  v_units JSONB;
BEGIN
  SELECT pg_catalog.array_agg(f.name ORDER BY f.name COLLATE "C") = ARRAY[
           'accounting_date', 'accounting_date_basis', 'accounting_period', 'amount', 'amount_scale',
           'contract_version', 'credit_role', 'currency', 'dating_fact_id', 'dating_fact_revision',
           'dating_fact_sha256', 'debit_role', 'delivery_basis', 'economic_event_date', 'event',
           'legal_entity_id', 'occurrence_type', 'owned_from', 'owned_until', 'policy_sha256',
           'policy_version', 'posted_gift_id', 'posting_owner', 'readiness_revision',
           'readiness_sha256', 'receipt_facts_version', 'rules_version', 'source_date_basis',
           'source_family', 'source_revision', 'tenant_id'
         ]
         AND pg_catalog.bool_and(
           f.value <> 'null'::JSONB OR f.name IN ('owned_until', 'receipt_facts_version'))
    INTO v_facts_known
    FROM pg_catalog.jsonb_each(p_facts) AS f(name, value);

  IF (v_facts_known
      AND p_facts ->> 'source_family' = 'posted_contributions'
      AND p_facts ->> 'occurrence_type' = 'posted_contribution'
      AND p_facts ->> 'event' = 'gift_posted'
      AND p_facts ->> 'debit_role' = 'processor_clearing'
      AND p_facts ->> 'credit_role' = 'contribution_income'
      AND pg_catalog.jsonb_typeof(p_facts -> 'amount') = 'number'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.bool_and((
           (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
              FROM pg_catalog.jsonb_object_keys(l.line) AS k(name)) = ARRAY[
             'amount', 'deductibility_policy', 'deductibility_source', 'donor_restriction', 'fund_id',
             'is_fee_cover', 'line_number', 'posted_gift_line_id']
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND pg_catalog.jsonb_typeof(l.line -> 'line_number') = 'number'
           AND CASE l.line -> 'is_fee_cover'
                 WHEN 'true'::JSONB THEN
                   l.line ->> 'donor_restriction' = 'not_applicable'
                   AND l.line ->> 'deductibility_policy' = 'not_applicable'
                   AND l.line ->> 'deductibility_source' = 'fee_cover'
                 WHEN 'false'::JSONB THEN
                   l.line ->> 'donor_restriction' IN ('with_donor_restrictions', 'without_donor_restrictions')
                   AND l.line ->> 'deductibility_policy' = 'fully_deductible'
                   AND l.line ->> 'deductibility_source' IN ('line', 'fund', 'legal_entity', 'tenant')
               END
           AND CASE WHEN pg_catalog.jsonb_typeof(l.line -> 'amount') = 'number'
                    THEN (l.line ->> 'amount')::NUMERIC > 0
                         AND (l.line ->> 'amount')::NUMERIC % 1 = 0
               END
         ) IS TRUE)
    INTO v_lines_known
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_lines_known IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.sum((l.line ->> 'amount')::NUMERIC) = (p_facts ->> 'amount')::NUMERIC
         AND pg_catalog.count(DISTINCT l.line ->> 'posted_gift_line_id') = pg_catalog.count(*)
         AND pg_catalog.count(DISTINCT (l.line ->> 'line_number')::NUMERIC) = pg_catalog.count(*)
    INTO v_adds_up
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_adds_up IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(o.line ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'deductibility_policy', o.line -> 'deductibility_policy',
             'deductibility_source', o.line -> 'deductibility_source')
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', o.ordinal,
             'line_key', 'credit:' || (o.line ->> 'posted_gift_line_id'),
             'side', 'credit',
             'amount', o.line -> 'amount',
             'account_role', 'contribution_income',
             'activity', 'contribution',
             'purpose', CASE WHEN o.is_fee THEN 'fee_cover' ELSE 'gift' END,
             'fund_id', o.line -> 'fund_id',
             'donor_restriction', o.line -> 'donor_restriction',
             'support_condition', CASE WHEN o.is_fee THEN 'not_applicable' ELSE 'unconditional' END)
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'amount', o.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', o.ordinal)
           ORDER BY o.ordinal)
    INTO v_source, v_answers, v_credits, v_units
    FROM (
      SELECT l.line,
             (l.line ->> 'is_fee_cover')::BOOLEAN AS is_fee,
             1 + pg_catalog.row_number() OVER (ORDER BY (l.line ->> 'line_number')::NUMERIC) AS ordinal
        FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
    ) AS o;

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 1,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'source', pg_catalog.jsonb_build_object(
      'family', p_facts -> 'source_family',
      'contract_version', p_facts -> 'contract_version',
      'occurrence_type', p_facts -> 'occurrence_type',
      'event', p_facts -> 'event',
      'posted_gift_id', p_facts -> 'posted_gift_id',
      'revision', p_facts -> 'source_revision',
      'lines_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_source::TEXT, 'UTF8')), 'hex'),
      'input_order', 'gift_line_number'
    ),
    'eligibility', pg_catalog.jsonb_build_object(
      'source', pg_catalog.jsonb_build_object(
        'status', 'ready',
        'readiness_revision', p_facts -> 'readiness_revision',
        'evidence_sha256', p_facts -> 'readiness_sha256'
      ),
      'dating_fact', pg_catalog.jsonb_build_object(
        'id', p_facts -> 'dating_fact_id',
        'revision', p_facts -> 'dating_fact_revision',
        'sha256', p_facts -> 'dating_fact_sha256'
      ),
      'receipt_facts_version', p_facts -> 'receipt_facts_version',
      'lines', v_answers
    ),
    'economic_purpose', 'contribution',
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'amount', p_facts -> 'amount',
    'dates', pg_catalog.jsonb_build_object(
      'source_basis', p_facts -> 'source_date_basis',
      'delivery_basis', p_facts -> 'delivery_basis',
      'economic_event_date', p_facts -> 'economic_event_date',
      'accounting_basis', p_facts -> 'accounting_date_basis',
      'accounting_date', p_facts -> 'accounting_date',
      'accounting_period', p_facts -> 'accounting_period'
    ),
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version',
      'sha256', p_facts -> 'policy_sha256',
      'rules_version', p_facts -> 'rules_version'
    ),
    'posting_owner', pg_catalog.jsonb_build_object(
      'owner', p_facts -> 'posting_owner',
      'from', p_facts -> 'owned_from',
      'until', p_facts -> 'owned_until'
    ),
    'corrects', NULL
  )::TEXT;

  effect := pg_catalog.jsonb_build_object(
    'builder_version', 1,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'lines', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'ordinal', 1,
        'line_key', 'debit:' || (p_facts ->> 'posted_gift_id'),
        'side', 'debit',
        'amount', p_facts -> 'amount',
        'account_role', 'processor_clearing',
        'activity', NULL,
        'purpose', NULL,
        'fund_id', NULL,
        'donor_restriction', NULL,
        'support_condition', NULL)
    ) || v_credits
  )::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 1,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount', p_facts -> 'amount',
    'units', v_units
  )::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_posting_intent_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_balanced BOOLEAN;
  v_lines JSONB;
  v_units JSONB;
  v_intent JSONB := NEW.intent_content::JSONB;
  v_effect JSONB := NEW.effect_content::JSONB;
  v_coverage JSONB := NEW.coverage_content::JSONB;
BEGIN
  SELECT pg_catalog.sum(l.debit_amount) = NEW.amount
         AND pg_catalog.sum(l.credit_amount) = NEW.amount
         AND pg_catalog.max(l.ordinal) = pg_catalog.count(*),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'line_key', l.line_key,
             'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
             'amount', COALESCE(l.debit_amount, l.credit_amount),
             'account_role', l.account_role,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition)
           ORDER BY l.ordinal)
    INTO v_balanced, v_lines
    FROM private.accounting_effect_lines AS l
   WHERE l.tenant_id = NEW.tenant_id
     AND l.posting_intent_id = NEW.id;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', g.id,
             'amount', u.amount,
             'disposition', u.disposition,
             'exclusion_reason', u.exclusion_reason,
             'covered_by_ordinal', u.covered_by_ordinal)
           ORDER BY g.line_number)
    INTO v_units
    FROM public.posted_gift_lines AS g
    LEFT JOIN private.accounting_coverage_units AS u
      ON u.tenant_id = g.tenant_id
     AND u.posting_intent_id = NEW.id
     AND u.posted_gift_line_id = g.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.posted_gift_id = NEW.posted_gift_id;

  IF (v_balanced
      AND NEW.amount = (
        SELECT g.amount
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = NEW.tenant_id
           AND g.id = NEW.posted_gift_id)
      AND v_lines = v_effect -> 'lines'
      AND v_units = v_coverage -> 'units'
      AND v_effect ->> 'intent_sha256' = NEW.intent_sha256
      AND v_effect ->> 'currency' = NEW.currency
      AND v_coverage ->> 'intent_sha256' = NEW.intent_sha256
      AND v_coverage ->> 'effect_sha256' = NEW.effect_sha256
      AND v_coverage ->> 'currency' = NEW.currency
      AND v_coverage -> 'amount' = pg_catalog.to_jsonb(NEW.amount)
      AND v_intent @> pg_catalog.jsonb_build_object(
        'tenant_id', NEW.tenant_id,
        'legal_entity_id', NEW.legal_entity_id,
        'currency', NEW.currency,
        'amount', NEW.amount,
        'source', pg_catalog.jsonb_build_object(
          'family', NEW.source_family,
          'contract_version', NEW.contract_version,
          'event', NEW.source_event,
          'posted_gift_id', NEW.posted_gift_id,
          'revision', NEW.source_revision),
        'dates', pg_catalog.jsonb_build_object('accounting_date', NEW.accounting_date),
        'policy', pg_catalog.jsonb_build_object(
          'version', NEW.policy_version, 'sha256', NEW.policy_sha256))
      AND NOT EXISTS (
        SELECT 1
          FROM private.accounting_effect_lines AS l
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = l.tenant_id
           AND u.posting_intent_id = l.posting_intent_id
           AND u.covered_by_ordinal = l.ordinal
          LEFT JOIN public.posted_gift_lines AS g
            ON g.tenant_id = u.tenant_id
           AND g.id = u.posted_gift_line_id
         WHERE l.tenant_id = NEW.tenant_id
           AND l.posting_intent_id = NEW.id
           AND l.credit_amount IS NOT NULL
           AND (l.credit_amount = g.amount
                AND l.fund_id = g.fund_id
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = g.tenant_id
           AND u.posting_intent_id = NEW.id
           AND u.posted_gift_line_id = g.id
          LEFT JOIN private.accounting_effect_lines AS l
            ON l.tenant_id = u.tenant_id
           AND l.posting_intent_id = u.posting_intent_id
           AND l.ordinal = u.covered_by_ordinal
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (u.disposition = 'included'
                AND u.amount = g.amount
                AND l.credit_amount = g.amount
                AND l.fund_id = g.fund_id
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_effect_incomplete'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_books_position(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_accounting_date DATE
)
RETURNS TABLE (
  books_state TEXT,
  accounting_period TEXT,
  posting_owner TEXT,
  owned_from DATE,
  owned_until DATE
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::DATE, NULL::DATE
   WHERE false;
$$;

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check CHECK ((
    CASE account_role
      WHEN 'processor_clearing' THEN
        debit_amount > 0
        AND credit_amount IS NULL
        AND pg_catalog.num_nonnulls(activity, purpose, fund_id, donor_restriction, support_condition) = 0
      WHEN 'contribution_income' THEN
        credit_amount > 0
        AND debit_amount IS NULL
        AND activity = 'contribution'
        AND fund_id IS NOT NULL
        AND CASE purpose
              WHEN 'gift' THEN
                donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
                AND support_condition = 'unconditional'
              WHEN 'fee_cover' THEN
                donor_restriction = 'not_applicable'
                AND support_condition = 'not_applicable'
            END
    END) IS TRUE);

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'and AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
