-- EXPAND-EXCEPTION: The function and table REVOKEs clear default grants on objects this migration creates or restate the exclusions of functions it replaces, whose grantees are granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1063
-- AL-1062 and AL-1063 (Phase 20), for the books Core keeps itself: what can be
-- released to the books, what a person reviewed, and the release.
--
-- 1. private.accounting_books_position(...) answers from the start of Native
--    books and their periods. #1053 left it empty. Books kept elsewhere still
--    have no row: moving the right to post between owners is #1094's work.
--    A soft-closed period still counts as open here, because whether it takes a
--    release depends on the person. private.native_period_admission decides that.
-- 2. The builder of #1053 puts a Fund on every line of an effect for Native
--    books: one debit for each Fund of the gift. Such an effect names its
--    destination and is builder version 2. Without a destination the effect keeps
--    the shape it had, and the check at commit holds each shape to its own rules.
--    In version 2 debits equal credits within each Fund.
--    The intent is version 2 now: each of its lines names the donor terms it
--    belongs to, by their key, and the version of the decision on them that was
--    used. A fee-cover line has neither. private.accounting_gift_line_terms(...)
--    returns both, so it is dropped and created here. It still decides nothing.
--    An intent of version 1 stays as it is; no caller could store one yet.
--    private.accounting_gift_kind(...) keeps every rule. An OFFSET 0 makes it ask
--    private.deductibility_in_force once for each line; PostgreSQL asked it again
--    at each mention, more than twenty times, which made up most of a review.
-- 3. private.accounting_gift_admission(...): the decision about one gift, taken
--    out of tenant_guard.admit_posted_gift_to_accounting so that the review and
--    the release ask the same function.
-- 4. private.accounting_release_candidate(...): what would be released from a set
--    of gifts, what is left out and why, what holds the whole entity back, both
--    sides by account and Fund, and the text whose digest the person reviewed.
--    A gift whose money went back, by a refund or a dispute, is released at the
--    amount it was posted with. The text says how much went back.
--    The text also names, for each line, the terms and the version of the decision
--    on them. So a decision changed there and back makes an open review stale.
--    The key of the terms is a digest of the words. It stays in the private rows
--    and texts, and no answer to a person, audit row or log has it.
--    It stores nothing.
-- 5. private.accounting_releases, accounting_release_gifts and
--    accounting_evidence_artifacts: a release, its gifts, and the evidence of it.
--    Nothing changes or removes a row. At commit the database proves, for every
--    role, that a release has its gifts, totals, mapping coverage and evidence,
--    that the reviewed lines and accounts are those of the stored effects, that
--    the review and the intents name the decisions on donor terms in force, and
--    that no admitted gift stands outside a release. A name of a Fund is not in
--    the text: a later decision to hide a name could not reach it there. A reader
--    looks the name up and leaves out that of a missionary's Fund.
-- 6. Four human commands with their public wrappers. Three read and need
--    accounting.view. create_accounting_release needs accounting.release, which
--    authz.assignment_capabilities(uuid) gives to finance staff and tenant
--    administrators. The body is that of 20270357348000 with this added.
-- 7. private.accounting_earlier_activity(...) counts releases.
--
-- A release makes no journal entry, sends nothing and writes no file.
-- private.native_books_can_start still answers no, so no organization reaches it.
--
-- A gift toward a missionary still waits (gift_toward_missionary). The policy an
-- organization confirms lists it as not covered yet, and posting it is group 5
-- of add-native-fund-accounting-ledger.
--
-- The mapping in force can name an older policy version, because a mapping changes
-- only when an assignment does. A release takes it and records both versions: a
-- mapping says which Fund a gift belongs to and rests on no choice of the policy.
--
-- Locks. A release takes: tenant row FOR SHARE, assignment FOR SHARE,
-- accounting_intent:<tenant> (exclusive), accounting_source of the family,
-- accounting_books, accounting_policy and accounting_mapping (all shared), then
-- the key-share locks of its foreign keys. A review takes the four shared ones in
-- the same order. Everything a decision rests on is read after the last of them.
-- Giving takes none of them. This file takes ACCESS EXCLUSIVE on
-- private.accounting_effect_lines for a check that is added NOT VALID, and SHARE
-- ROW EXCLUSIVE on the tables the new foreign keys name while the new tables are
-- empty. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run
-- stops at CREATE TABLE private.accounting_releases with SQLSTATE 42P07
-- (duplicate_table) and changes nothing. Whether the file has committed:
-- SELECT to_regclass('private.accounting_releases') IS NOT NULL;
-- Down: rollback_20270357352570_al1063_accounting_release.sql, which refuses while
-- any release exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_releases (
  id UUID NOT NULL,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  sequence BIGINT NOT NULL
    CONSTRAINT accounting_releases_sequence_check CHECK (sequence >= 1),
  destination TEXT NOT NULL
    CONSTRAINT accounting_releases_destination_check CHECK (destination IN ('core_ledger')),
  native_preparation BIGINT NOT NULL,
  source_family TEXT NOT NULL
    CONSTRAINT accounting_releases_family_check CHECK (source_family IN ('posted_contributions')),
  period_start DATE NOT NULL
    CONSTRAINT accounting_releases_period_check
      CHECK (EXTRACT(DAY FROM period_start) = 1),
  currency TEXT NOT NULL,
  gift_count INTEGER NOT NULL
    CONSTRAINT accounting_releases_gift_count_check CHECK (gift_count >= 1),
  amount BIGINT NOT NULL
    CONSTRAINT accounting_releases_amount_check CHECK (amount > 0),
  policy_version BIGINT NOT NULL,
  mapping_version BIGINT NOT NULL,
  review_content TEXT NOT NULL,
  review_sha256 TEXT NOT NULL,
  mapping_coverage_content TEXT NOT NULL,
  mapping_coverage_sha256 TEXT NOT NULL,
  reason TEXT NOT NULL
    CONSTRAINT accounting_releases_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  released_at TIMESTAMPTZ NOT NULL DEFAULT transaction_timestamp(),
  released_by UUID NOT NULL,
  released_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_releases_sequence_key UNIQUE (tenant_id, legal_entity_id, sequence),
  CONSTRAINT accounting_releases_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_releases_scope_key UNIQUE (tenant_id, id, legal_entity_id, currency),
  CONSTRAINT accounting_releases_digest_check CHECK (
    review_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(review_content, 'UTF8')), 'hex')
    AND mapping_coverage_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(mapping_coverage_content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_releases_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT,
  CONSTRAINT accounting_releases_policy_fk
    FOREIGN KEY (tenant_id, legal_entity_id, source_family, policy_version)
    REFERENCES private.accounting_policy_versions
      (tenant_id, legal_entity_id, source_family, version) ON DELETE RESTRICT,
  CONSTRAINT accounting_releases_mapping_fk
    FOREIGN KEY (tenant_id, legal_entity_id, destination, source_family, mapping_version)
    REFERENCES private.accounting_mapping_versions
      (tenant_id, legal_entity_id, destination, source_family, version) ON DELETE RESTRICT
);

CREATE TABLE private.accounting_release_gifts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  release_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  ordinal INTEGER NOT NULL
    CONSTRAINT accounting_release_gifts_ordinal_check CHECK (ordinal >= 1),
  posting_intent_id UUID NOT NULL,
  posted_gift_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, release_id, ordinal),
  CONSTRAINT accounting_release_gifts_intent_key UNIQUE (tenant_id, posting_intent_id),
  CONSTRAINT accounting_release_gifts_release_fk
    FOREIGN KEY (tenant_id, release_id, legal_entity_id, currency)
    REFERENCES private.accounting_releases
      (tenant_id, id, legal_entity_id, currency) ON DELETE RESTRICT,
  CONSTRAINT accounting_release_gifts_intent_fk
    FOREIGN KEY (tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES private.accounting_posting_intents
      (tenant_id, id, posted_gift_id, legal_entity_id, currency) ON DELETE RESTRICT
);

CREATE TABLE private.accounting_evidence_artifacts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  release_id UUID NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  PRIMARY KEY (tenant_id, release_id),
  CONSTRAINT accounting_evidence_artifacts_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_evidence_artifacts_release_fk
    FOREIGN KEY (tenant_id, release_id)
    REFERENCES private.accounting_releases (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_releases OWNER TO postgres;
ALTER TABLE private.accounting_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_releases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_releases
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_releases TO tenant_guard;

ALTER TABLE private.accounting_release_gifts OWNER TO postgres;
ALTER TABLE private.accounting_release_gifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_release_gifts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_release_gifts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_release_gifts TO tenant_guard;

ALTER TABLE private.accounting_evidence_artifacts OWNER TO postgres;
ALTER TABLE private.accounting_evidence_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_evidence_artifacts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_evidence_artifacts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_evidence_artifacts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_releases
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON private.accounting_release_gifts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON private.accounting_evidence_artifacts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_releases IS
  'One set of posted gifts released to Native books at once, with the text a person reviewed and the mapping coverage, each with its digest. It is not a journal entry. The reason is the person''s own words (AL-1063).';
COMMENT ON TABLE private.accounting_release_gifts IS
  'The admitted gifts of a release, in the order they were reviewed. A gift is released once (AL-1063).';
COMMENT ON TABLE private.accounting_evidence_artifacts IS
  'What proves a release: its digests, versions, gifts and control totals as one text with its digest. Identifiers, amounts, dates and closed words only; no person''s name (AL-1063).';

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check CHECK ((
    CASE account_role
      WHEN 'processor_clearing' THEN
        debit_amount > 0
        AND credit_amount IS NULL
        AND pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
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
    END) IS TRUE) NOT VALID;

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
  SELECT CASE
           WHEN p_accounting_date < k.opening_date THEN 'before_books'
           WHEN private.native_period_state(
                  p_tenant_id, p_legal_entity_id, b.native_preparation,
                  pg_catalog.date_trunc('month', p_accounting_date::TIMESTAMP)::DATE
                ) = 'hard_closed' THEN 'closed'
           ELSE 'open'
         END,
         pg_catalog.to_char(p_accounting_date::TIMESTAMP, 'YYYY-MM'),
         'asym',
         k.opening_date,
         NULL::DATE
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS k
      ON k.tenant_id = p_tenant_id
     AND k.legal_entity_id = p_legal_entity_id
     AND k.preparation = b.native_preparation
   WHERE b.state = 'native'
     AND p_accounting_date IS NOT NULL;
$$;

DROP FUNCTION private.accounting_gift_line_terms(UUID, UUID);
CREATE FUNCTION private.accounting_gift_line_terms(
  p_tenant_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  donor_restriction TEXT,
  support_condition TEXT,
  held_as TEXT,
  terms_key TEXT,
  terms_version BIGINT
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
         NULL::TEXT,
         NULL::TEXT,
         NULL::BIGINT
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
        OFFSET 0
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
                     AND t.terms_key IS NOT NULL
                     AND t.terms_version IS NOT NULL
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
             'deductibility_source', d.source,
             'terms_key', t.terms_key,
             'terms_version', t.terms_version)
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
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_facts, 'destination');
  v_first_credit INTEGER := 1;
  v_source JSONB;
  v_answers JSONB;
  v_debits JSONB;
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
    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'destination') AS f(name, value);

  IF (v_facts_known
      AND (NOT v_native OR p_facts ->> 'destination' = 'core_ledger')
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
             'is_fee_cover', 'line_number', 'posted_gift_line_id', 'terms_key', 'terms_version']
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND pg_catalog.jsonb_typeof(l.line -> 'line_number') = 'number'
           AND CASE l.line -> 'is_fee_cover'
                 WHEN 'true'::JSONB THEN
                   l.line ->> 'donor_restriction' = 'not_applicable'
                   AND l.line ->> 'deductibility_policy' = 'not_applicable'
                   AND l.line ->> 'deductibility_source' = 'fee_cover'
                   AND l.line ->> 'terms_key' IS NULL
                   AND l.line ->> 'terms_version' IS NULL
                 WHEN 'false'::JSONB THEN
                   l.line ->> 'donor_restriction' IN ('with_donor_restrictions', 'without_donor_restrictions')
                   AND l.line ->> 'deductibility_policy' = 'fully_deductible'
                   AND l.line ->> 'deductibility_source' IN ('line', 'fund', 'legal_entity', 'tenant')
                   AND l.line ->> 'terms_key' ~ '^(no_words_saved|[0-9a-f]{64})$'
                   AND l.line ->> 'terms_version' ~ '^[1-9][0-9]*$'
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

  v_debits := pg_catalog.jsonb_build_array(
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
  );

  IF v_native THEN
    SELECT pg_catalog.count(*),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'ordinal', f.ordinal,
               'line_key', 'debit:' || (p_facts ->> 'posted_gift_id') || ':' || f.fund_id,
               'side', 'debit',
               'amount', f.amount,
               'account_role', 'processor_clearing',
               'activity', NULL,
               'purpose', NULL,
               'fund_id', f.fund_id,
               'donor_restriction', NULL,
               'support_condition', NULL)
             ORDER BY f.ordinal)
      INTO v_first_credit, v_debits
      FROM (
        SELECT l.line ->> 'fund_id' AS fund_id,
               pg_catalog.sum((l.line ->> 'amount')::BIGINT) AS amount,
               pg_catalog.row_number() OVER (
                 ORDER BY pg_catalog.min((l.line ->> 'line_number')::NUMERIC)) AS ordinal
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
         GROUP BY 1
      ) AS f;
  END IF;

  SELECT pg_catalog.jsonb_agg(o.line ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'deductibility_policy', o.line -> 'deductibility_policy',
             'deductibility_source', o.line -> 'deductibility_source',
             'terms_key', o.line -> 'terms_key',
             'terms_version', o.line -> 'terms_version')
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
             v_first_credit + pg_catalog.row_number() OVER (ORDER BY (l.line ->> 'line_number')::NUMERIC) AS ordinal
        FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
    ) AS o;

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 2,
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

  effect := (pg_catalog.jsonb_build_object(
    'builder_version', CASE WHEN v_native THEN 2 ELSE 1 END,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'lines', v_debits || v_credits
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object('destination', p_facts -> 'destination')
         ELSE '{}'::JSONB END)::TEXT;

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
      AND CASE
            WHEN pg_catalog.jsonb_exists(v_effect, 'destination') THEN
              v_effect ->> 'destination' = 'core_ledger'
              AND v_effect -> 'builder_version' = '2'::JSONB
              AND (SELECT pg_catalog.bool_and(f.fund_id IS NOT NULL AND f.debited = f.credited)
                     FROM (
                       SELECT l.fund_id, pg_catalog.sum(l.debit_amount) AS debited,
                              pg_catalog.sum(l.credit_amount) AS credited
                         FROM private.accounting_effect_lines AS l
                        WHERE l.tenant_id = NEW.tenant_id
                          AND l.posting_intent_id = NEW.id
                        GROUP BY l.fund_id
                     ) AS f)
            ELSE
              v_effect -> 'builder_version' = '1'::JSONB
              AND NOT EXISTS (
                SELECT 1 FROM private.accounting_effect_lines AS l
                 WHERE l.tenant_id = NEW.tenant_id
                   AND l.posting_intent_id = NEW.id
                   AND l.debit_amount IS NOT NULL
                   AND l.fund_id IS NOT NULL)
          END
      AND v_intent -> 'intent_version' = '2'::JSONB
      AND pg_catalog.jsonb_array_length(v_intent #> '{eligibility,lines}')
        = pg_catalog.jsonb_array_length(v_units)
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN pg_catalog.jsonb_array_elements(v_intent #> '{eligibility,lines}') AS a(answer)
            ON a.answer ->> 'posted_gift_line_id' = g.id::TEXT
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (a.answer IS NOT NULL
                AND CASE WHEN g.is_fee_cover
                      THEN a.answer ->> 'terms_key' IS NULL
                        AND a.answer ->> 'terms_version' IS NULL
                      ELSE a.answer ->> 'terms_key' ~ '^(no_words_saved|[0-9a-f]{64})$'
                        AND a.answer ->> 'terms_version' ~ '^[1-9][0-9]*$'
                    END) IS NOT TRUE
      )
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

CREATE FUNCTION private.accounting_gift_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_id UUID,
  OUT outcome TEXT,
  OUT reason TEXT,
  OUT policy_status TEXT,
  OUT kind TEXT,
  OUT revision INTEGER,
  OUT facts JSONB,
  OUT lines JSONB,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_policy RECORD;
  v_evidence RECORD;
  v_rule JSONB;
  v_books_state TEXT;
BEGIN
  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT k.kind, k.revision, k.facts, k.lines
    INTO kind, revision, facts, lines
    FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

  IF kind IS NULL OR facts ->> 'legal_entity_id' <> p_legal_entity_id::TEXT THEN
    outcome := 'not_found';
    kind := NULL;
    revision := NULL;
    facts := NULL;
    lines := NULL;
    RETURN;
  END IF;

  SELECT a.status, a.policy_version, a.content_sha256, a.content
    INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, kind) AS a;

  policy_status := v_policy.status;

  IF v_source_status <> 'ready' THEN
    outcome := 'source_not_ready';
    reason := v_source_status;
    RETURN;
  ELSIF v_policy.status = 'event_excluded' THEN
    outcome := 'excluded';
    reason := kind;
    RETURN;
  ELSIF kind <> 'gift_posted' THEN
    outcome := 'waits';
    reason := kind;
    RETURN;
  ELSIF v_policy.status <> 'confirmed' THEN
    outcome := 'policy_not_ready';
    reason := v_policy.status;
    RETURN;
  END IF;

  v_rule := v_policy.content -> 'events' -> 'gift_posted';

  IF ((v_policy.content ->> 'rules_version') = '1'
      AND v_rule ->> 'source_date' = 'gift_date_as_giving_decides'
      AND v_rule ->> 'accounting_date' = 'source_date') IS NOT TRUE THEN
    outcome := 'policy_not_ready';
    reason := 'rules_unsupported';
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  SELECT b.state INTO v_books_state
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;

  SELECT c.intent, c.effect, c.coverage
    INTO intent, effect, coverage
    FROM private.accounting_gift_content(
      facts || pg_catalog.jsonb_build_object(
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
        'readiness_sha256', v_evidence.evidence_sha256
      ) || CASE WHEN v_books_state = 'native'
             THEN pg_catalog.jsonb_build_object('destination', 'core_ledger')
             ELSE '{}'::JSONB END,
      lines) AS c;

  outcome := 'ready';
  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
END;
$$;

ALTER FUNCTION private.accounting_gift_admission(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID) IS
  'Whether one posted gift may go to the books now and, if it may, its intent, effect and coverage as text. Reads the gift after the shared locks of source, books and policy, which hold until the transaction ends. Stores nothing (AL-1063).';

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
    SELECT * INTO v_content
      FROM private.accounting_gift_admission(p_tenant_id, p_legal_entity_id, p_posted_gift_id);

    IF v_content.outcome = 'source_not_ready' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', v_content.outcome, 'reason', v_content.reason);
    ELSIF (v_content.kind, v_content.revision, v_content.facts, v_content.lines)
          IS DISTINCT FROM (v_gift.kind, v_gift.revision, v_gift.facts, v_gift.lines) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_content.revision);
    ELSIF v_content.outcome IN ('excluded', 'waits') THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', v_content.outcome, 'reason', v_content.reason,
        'policy_status', v_content.policy_status);
    ELSIF v_content.outcome <> 'ready' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', v_content.outcome, 'reason', v_content.reason);
    END IF;

    INSERT INTO private.accounting_posting_intents (
      tenant_id, legal_entity_id, source_family, contract_version, source_event, posted_gift_id,
      source_revision, currency, amount, accounting_date, policy_version, policy_sha256,
      intent_content, intent_sha256, effect_content, effect_sha256, coverage_content,
      coverage_sha256, command_id
    )
    VALUES (
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted', p_posted_gift_id,
      v_gift.revision, v_gift.facts ->> 'currency', (v_gift.facts ->> 'amount')::BIGINT,
      (v_gift.facts ->> 'accounting_date')::DATE, v_content.policy_version, v_content.policy_sha256,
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

CREATE FUNCTION private.accounting_release_limit()
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 100;
$$;

ALTER FUNCTION private.accounting_release_limit() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_limit()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_limit() TO tenant_guard;

COMMENT ON FUNCTION private.accounting_release_limit() IS
  'The most gifts one review shows and one release takes, so that the release stays short (AL-1063).';

CREATE FUNCTION private.accounting_release_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_period_start DATE,
  p_posted_gift_ids UUID[],
  OUT blocks JSONB,
  OUT gifts JSONB,
  OUT recorded JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT,
  OUT policy_version BIGINT,
  OUT mapping_version BIGINT,
  OUT native_preparation BIGINT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_evidence RECORD;
  v_period RECORD;
  v_policy RECORD;
  v_mapping private.accounting_mapping_versions;
  v_role TEXT;
  v_account RECORD;
  v_accounts JSONB := '[]';
  v_blocks JSONB := '[]';
  v_gifts JSONB := '[]';
  v_effects JSONB := '{}';
  v_asked UUID;
  v_gift RECORD;
  v_state TEXT;
  v_reason TEXT;
  v_lines UUID[];
  v_mapping_problem TEXT;
  v_wrong_fund BOOLEAN;
  v_in_order JSONB;
  v_sides JSONB;
  v_currency TEXT;
  v_count BIGINT;
  v_amount BIGINT;
  v_returned JSONB;
  v_terms JSONB := '[]';
BEGIN
  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  SELECT * INTO v_period
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, p_period_start, 'release', p_person, NULL);

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions');

  policy_version := v_policy.policy_version;
  mapping_version := v_mapping.version;
  native_preparation := v_period.native_preparation;

  IF v_source_status <> 'ready' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'source', 'reason', v_source_status);
  END IF;

  IF v_period.status <> 'admitted' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', v_period.status);
  END IF;

  IF v_policy.status <> 'confirmed' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'policy', 'reason', v_policy.status);
  END IF;

  IF v_mapping.version IS NULL THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'mapping', 'reason', 'mapping_missing');
  END IF;

  FOREACH v_role IN ARRAY ARRAY['processor_clearing', 'contribution_income'] LOOP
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
      IF NOT v_blocks @> '[{"cause": "policy_choice"}]' THEN
        v_blocks := v_blocks || pg_catalog.jsonb_build_object(
          'cause', 'policy_choice', 'reason', v_account.status);
      END IF;
    ELSIF v_account.status NOT IN ('books_not_native', 'policy_not_confirmed') THEN
      v_blocks := v_blocks || pg_catalog.jsonb_build_object(
        'cause', 'account', 'reason', v_account.status, 'role', v_role);
    END IF;
  END LOOP;

  FOR v_asked IN
    SELECT g.id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.id = ANY (p_posted_gift_ids)
     ORDER BY g.gift_date, g.id
  LOOP
    SELECT * INTO v_gift
      FROM private.accounting_gift_admission(p_tenant_id, p_legal_entity_id, v_asked);

    v_state := CASE v_gift.outcome
      WHEN 'ready' THEN 'in'
      WHEN 'excluded' THEN 'excluded'
      WHEN 'waits' THEN 'waits'
      ELSE CASE WHEN v_gift.kind = 'gift_posted' THEN 'held'
                WHEN v_gift.policy_status = 'event_excluded' THEN 'excluded'
                ELSE 'waits' END
    END;
    v_reason := CASE WHEN v_gift.kind <> 'gift_posted' THEN v_gift.kind END;

    IF v_gift.outcome = 'policy_not_ready'
       AND NOT v_blocks @> '[{"cause": "policy"}]' THEN
      v_blocks := v_blocks || pg_catalog.jsonb_build_object(
        'cause', 'policy', 'reason', v_gift.reason);
    END IF;

    IF EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = v_asked
         AND i.source_event = 'gift_posted'
    ) THEN
      v_state := 'released';
      v_reason := NULL;
    ELSIF v_state = 'in'
          AND pg_catalog.date_trunc(
                'month', (v_gift.facts ->> 'accounting_date')::TIMESTAMP)::DATE
              IS DISTINCT FROM v_period.period_start THEN
      v_state := 'waits';
      v_reason := 'gift_in_another_period';
    ELSIF v_state = 'in' AND v_mapping.version IS NULL THEN
      v_state := 'held';
    ELSIF v_state = 'in' THEN
      SELECT pg_catalog.array_agg((l.line ->> 'posted_gift_line_id')::UUID)
        INTO v_lines
        FROM pg_catalog.jsonb_array_elements(v_gift.lines) AS l(line);

      SELECT pg_catalog.min(r.reason),
             pg_catalog.bool_or(r.fund_id::TEXT IS DISTINCT FROM l.line ->> 'fund_id')
        INTO v_mapping_problem, v_wrong_fund
        FROM private.accounting_mapping_resolution(
               p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions',
               v_mapping.version, v_lines) AS r
        JOIN pg_catalog.jsonb_array_elements(v_gift.lines) AS l(line)
          ON l.line ->> 'posted_gift_line_id' = r.posted_gift_line_id::TEXT;

      IF v_mapping_problem IS NOT NULL OR v_wrong_fund THEN
        v_state := 'waits';
        v_reason := 'fund_not_settled';
      END IF;
    END IF;

    v_gifts := v_gifts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'posted_gift_id', v_asked,
        'state', v_state,
        'reason', v_reason,
        'date', v_gift.facts -> 'accounting_date',
        'amount', v_gift.facts -> 'amount',
        'currency', v_gift.facts -> 'currency',
        'returned', (
          SELECT GREATEST(COALESCE(-pg_catalog.sum(e.amount_delta_cents), 0), 0)
            FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = p_tenant_id
             AND e.posted_gift_id = v_asked
             AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement',
                                  'dispute_reversal', 'dispute_reinstatement'))
      ) || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
             'revision', v_gift.revision,
             'intent_sha256', pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(v_gift.intent, 'UTF8')), 'hex'),
             'effect_sha256', pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(v_gift.effect, 'UTF8')), 'hex'))
           ELSE '{}'::JSONB END);

    IF v_state = 'in' THEN
      v_effects := v_effects || pg_catalog.jsonb_build_object(
        v_asked::TEXT, v_gift.effect::JSONB -> 'lines');

      SELECT v_terms || pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', l.line -> 'posted_gift_line_id',
                 'terms_key', l.line -> 'terms_key',
                 'terms_version', l.line -> 'terms_version')
               ORDER BY (l.line ->> 'line_number')::INTEGER)
        INTO v_terms
        FROM pg_catalog.jsonb_array_elements(v_gift.lines) AS l(line);
    END IF;
  END LOOP;

  blocks := v_blocks;
  gifts := v_gifts;

  SELECT pg_catalog.count(*),
         pg_catalog.sum((g.gift ->> 'amount')::BIGINT),
         pg_catalog.min(g.gift ->> 'currency'),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', g.gift -> 'posted_gift_id',
             'revision', g.gift -> 'revision',
             'amount', g.gift -> 'amount',
             'intent_sha256', g.gift -> 'intent_sha256',
             'effect_sha256', g.gift -> 'effect_sha256')
           ORDER BY g.place),
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', g.gift -> 'posted_gift_id',
             'amount', g.gift -> 'returned')
           ORDER BY g.place) FILTER (WHERE (g.gift ->> 'returned')::BIGINT > 0), '[]'::JSONB)
    INTO v_count, v_amount, v_currency, v_in_order, v_returned
    FROM pg_catalog.jsonb_array_elements(v_gifts) WITH ORDINALITY AS g(gift, place)
   WHERE g.gift ->> 'state' = 'in';

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C"), '[]'::JSONB)
    INTO v_sides
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(l.amount)::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT e.gift) AS gifts
        FROM pg_catalog.jsonb_each(v_effects) AS e(gift, lines),
             LATERAL pg_catalog.jsonb_to_recordset(e.lines) AS l(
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

  IF v_count = 0 OR v_blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  content := pg_catalog.jsonb_build_object(
    'review_version', 1,
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', pg_catalog.jsonb_build_object(
      'kind', 'core_ledger', 'native_preparation', v_period.native_preparation),
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'readiness_revision', v_evidence.revision,
      'evidence_sha256', v_evidence.evidence_sha256),
    'policy', pg_catalog.jsonb_build_object(
      'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
    'mapping', pg_catalog.jsonb_build_object(
      'version', v_mapping.version, 'sha256', v_mapping.content_sha256),
    'period', pg_catalog.jsonb_build_object(
      'start', v_period.period_start, 'state', v_period.period_state),
    'currency', v_currency,
    'accounts', v_accounts,
    'gifts', v_in_order,
    'returned', v_returned,
    'terms', v_terms,
    'lines', (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place)),
    'totals', pg_catalog.jsonb_build_object('gifts', v_count, 'amount', v_amount)
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;

ALTER FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[]) IS
  'What a set of gifts of one month would release to Native books now: each gift with its state and reason, what holds the entity back, both sides, and the reviewed text with its digest, which is empty while anything holds it back. Stores nothing (AL-1062).';

CREATE FUNCTION private.accounting_release_evidence(p_tenant_id UUID, p_release_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'release_id', r.id,
    'tenant_id', r.tenant_id,
    'legal_entity_id', r.legal_entity_id,
    'sequence', r.sequence,
    'destination', pg_catalog.jsonb_build_object(
      'kind', r.destination, 'native_preparation', r.native_preparation),
    'source_family', r.source_family,
    'period_start', r.period_start,
    'policy_version', r.policy_version,
    'mapping_version', r.mapping_version,
    'review_sha256', r.review_sha256,
    'mapping_coverage_sha256', r.mapping_coverage_sha256,
    'released_at', pg_catalog.to_char(
      r.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'released_by', r.released_by,
    'released_by_assignment_id', r.released_by_assignment_id,
    'command_id', r.command_id,
    'gifts', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posting_intent_id', i.id,
                 'posted_gift_id', i.posted_gift_id,
                 'revision', i.source_revision,
                 'amount', i.amount,
                 'intent_sha256', i.intent_sha256,
                 'effect_sha256', i.effect_sha256,
                 'coverage_sha256', i.coverage_sha256)
               ORDER BY g.ordinal)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id),
    'control_totals', pg_catalog.jsonb_build_object(
      'currency', r.currency,
      'gifts', r.gift_count,
      'amount', r.amount,
      'funds', (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'fund_id', f.fund_id, 'debits', f.debits, 'credits', f.credits)
                 ORDER BY f.fund_id)
          FROM (
            SELECT l.fund_id,
                   pg_catalog.sum(l.debit_amount) AS debits,
                   pg_catalog.sum(l.credit_amount) AS credits
              FROM private.accounting_release_gifts AS g
              JOIN private.accounting_effect_lines AS l
                ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
             WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id
             GROUP BY l.fund_id
          ) AS f))
  )::TEXT
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_release_id;
$$;

ALTER FUNCTION private.accounting_release_evidence(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_evidence(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_evidence(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_release_evidence(UUID, UUID) IS
  'The evidence text of a stored release, worked out from its rows. The release writes it and the check at commit works it out again (AL-1063).';

CREATE FUNCTION private.accounting_release_lines(p_tenant_id UUID, p_release_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C")
    FROM (
      SELECT CASE WHEN l.debit_amount IS NULL THEN 'credit' ELSE 'debit' END AS side,
             l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(COALESCE(l.debit_amount, l.credit_amount))::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT g.posted_gift_id) AS gifts
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
       WHERE g.tenant_id = p_tenant_id
         AND g.release_id = p_release_id
       GROUP BY 1, 2, 3, 4, 5
    ) AS s;
$$;

ALTER FUNCTION private.accounting_release_lines(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_lines(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_release_lines(UUID, UUID) IS
  'Both sides of a stored release, summed from the stored effect lines of its gifts. The check at commit compares the reviewed text with them, and a release is shown from them (AL-1063).';

CREATE FUNCTION private.accounting_release_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift_count INTEGER;
BEGIN
  SELECT r.gift_count INTO v_gift_count
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = NEW.tenant_id
     AND r.id = NEW.release_id
     AND r.released_at = pg_catalog.transaction_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'accounting_release_closed'
      USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'accounting_release_gifts' THEN
    IF (NEW.ordinal <= v_gift_count) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_release_closed'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.accounting_release_closed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_closed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_release_closed() TO postgres;

CREATE FUNCTION private.accounting_release_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_review JSONB := NEW.review_content::JSONB;
  v_mapping JSONB := NEW.mapping_coverage_content::JSONB;
  v_gifts_agree BOOLEAN;
  v_gifts JSONB;
  v_sources JSONB;
  v_funds_agree BOOLEAN;
  v_terms_in_force BOOLEAN;
  v_terms JSONB;
  v_lines JSONB := private.accounting_release_lines(NEW.tenant_id, NEW.id);
BEGIN
  SELECT pg_catalog.count(*) = NEW.gift_count
         AND pg_catalog.max(g.ordinal) = NEW.gift_count
         AND pg_catalog.sum(i.amount) = NEW.amount
         AND pg_catalog.bool_and(
           (i.legal_entity_id, i.currency, i.posted_gift_id)
             = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
           AND i.admitted_at = NEW.released_at
           AND i.source_family = NEW.source_family
           AND i.policy_version = NEW.policy_version
           AND pg_catalog.date_trunc('month', i.accounting_date::TIMESTAMP)::DATE = NEW.period_start
           AND (i.effect_content::JSONB ->> 'destination' = NEW.destination) IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', i.posted_gift_id,
             'revision', i.source_revision,
             'amount', i.amount,
             'intent_sha256', i.intent_sha256,
             'effect_sha256', i.effect_sha256)
           ORDER BY g.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posting_intent_id', i.id,
             'currency', i.currency,
             'source_coverage', i.amount,
             'canonical_effect', i.amount,
             'effect_sha256', i.effect_sha256,
             'coverage_sha256', i.coverage_sha256)
           ORDER BY i.id)
    INTO v_gifts_agree, v_gifts, v_sources
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(v_mapping -> 'units')
         AND pg_catalog.bool_and(
           (m.fund_id = l.fund_id AND m.amount = c.amount) IS TRUE)
    INTO v_funds_agree
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = g.tenant_id AND c.posting_intent_id = g.posting_intent_id
    JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = c.tenant_id
     AND l.posting_intent_id = c.posting_intent_id
     AND l.ordinal = c.covered_by_ordinal
    LEFT JOIN pg_catalog.jsonb_to_recordset(v_mapping -> 'units') AS m(
           posting_intent_id UUID, posted_gift_line_id UUID, fund_id UUID, amount BIGINT)
      ON m.posting_intent_id = c.posting_intent_id
     AND m.posted_gift_line_id = c.posted_gift_line_id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  SELECT pg_catalog.bool_and(
           (l.credit_amount IS NOT NULL
            AND t.donor_restriction = l.donor_restriction
            AND a.answer ->> 'terms_key' IS NOT DISTINCT FROM t.terms_key
            AND a.answer ->> 'terms_version' IS NOT DISTINCT FROM t.terms_version::TEXT) IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', a.answer -> 'posted_gift_line_id',
             'terms_key', a.answer -> 'terms_key',
             'terms_version', a.answer -> 'terms_version')
           ORDER BY g.ordinal, a.place)
    INTO v_terms_in_force, v_terms
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
           i.intent_content::JSONB #> '{eligibility,lines}') WITH ORDINALITY AS a(answer, place)
    LEFT JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = i.tenant_id
     AND c.posting_intent_id = i.id
     AND c.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
    LEFT JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = c.tenant_id
     AND l.posting_intent_id = c.posting_intent_id
     AND l.ordinal = c.covered_by_ordinal
    LEFT JOIN LATERAL private.accounting_gift_line_terms(i.tenant_id, i.posted_gift_id) AS t
      ON t.posted_gift_line_id = c.posted_gift_line_id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  IF (v_gifts_agree
      AND v_terms_in_force
      AND v_terms = v_review -> 'terms'
      AND v_gifts = v_review -> 'gifts'
      AND v_review -> 'lines' = (
        SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
          FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS s(line, place))
      AND v_review -> 'accounts' = (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'role', a.account_role, 'account_id', a.account_id,
                   'number', a.number, 'name', a.name)
                 ORDER BY a.account_role COLLATE "C" DESC)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = NEW.tenant_id
           AND a.legal_entity_id = NEW.legal_entity_id
           AND a.native_preparation = NEW.native_preparation
           AND a.retired_at IS NULL
           AND v_lines @> pg_catalog.jsonb_build_array(
             pg_catalog.jsonb_build_object('role', a.account_role)))
      AND v_review @> pg_catalog.jsonb_build_object(
        'tenant_id', NEW.tenant_id,
        'legal_entity_id', NEW.legal_entity_id,
        'destination', pg_catalog.jsonb_build_object(
          'kind', NEW.destination, 'native_preparation', NEW.native_preparation),
        'policy', pg_catalog.jsonb_build_object('version', NEW.policy_version),
        'mapping', pg_catalog.jsonb_build_object('version', NEW.mapping_version),
        'period', pg_catalog.jsonb_build_object('start', NEW.period_start),
        'currency', NEW.currency,
        'totals', pg_catalog.jsonb_build_object(
          'gifts', NEW.gift_count, 'amount', NEW.amount))
      AND v_mapping ->> 'outcome' = 'covered'
      AND v_mapping ->> 'destination' = NEW.destination
      AND v_mapping #> '{mapping,version}' = pg_catalog.to_jsonb(NEW.mapping_version)
      AND v_mapping #> '{mapping,sha256}' = v_review #> '{mapping,sha256}'
      AND v_mapping -> 'sources' = v_sources
      AND v_funds_agree
      AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
            WHERE a.tenant_id = NEW.tenant_id AND a.release_id = NEW.id)
          = private.accounting_release_evidence(NEW.tenant_id, NEW.id)) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_release_incomplete'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_release_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_complete()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_release_complete() TO postgres;

CREATE FUNCTION private.accounting_intent_released()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_release_gifts AS g
     WHERE g.tenant_id = NEW.tenant_id
       AND g.posting_intent_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'accounting_intent_without_release'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_intent_released() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_intent_released()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_intent_released() TO postgres;

CREATE TRIGGER accounting_releases_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_releases
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_releases_no_truncate
  BEFORE TRUNCATE ON private.accounting_releases
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE CONSTRAINT TRIGGER accounting_releases_complete
  AFTER INSERT ON private.accounting_releases
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.accounting_release_complete();
CREATE TRIGGER accounting_release_gifts_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_release_gifts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_release_gifts_no_truncate
  BEFORE TRUNCATE ON private.accounting_release_gifts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_release_gifts_closed
  BEFORE INSERT ON private.accounting_release_gifts
  FOR EACH ROW EXECUTE FUNCTION private.accounting_release_closed();
CREATE TRIGGER accounting_evidence_artifacts_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_evidence_artifacts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_evidence_artifacts_no_truncate
  BEFORE TRUNCATE ON private.accounting_evidence_artifacts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_evidence_artifacts_closed
  BEFORE INSERT ON private.accounting_evidence_artifacts
  FOR EACH ROW EXECUTE FUNCTION private.accounting_release_closed();
CREATE CONSTRAINT TRIGGER accounting_posting_intents_released
  AFTER INSERT ON private.accounting_posting_intents
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.accounting_intent_released();

ALTER TABLE private.accounting_releases
  ENABLE ALWAYS TRIGGER accounting_releases_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_releases_no_truncate,
  ENABLE ALWAYS TRIGGER accounting_releases_complete;
ALTER TABLE private.accounting_release_gifts
  ENABLE ALWAYS TRIGGER accounting_release_gifts_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_release_gifts_no_truncate,
  ENABLE ALWAYS TRIGGER accounting_release_gifts_closed;
ALTER TABLE private.accounting_evidence_artifacts
  ENABLE ALWAYS TRIGGER accounting_evidence_artifacts_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_evidence_artifacts_no_truncate,
  ENABLE ALWAYS TRIGGER accounting_evidence_artifacts_closed;
ALTER TABLE private.accounting_posting_intents
  ENABLE ALWAYS TRIGGER accounting_posting_intents_released;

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
        (2, 'releases', EXISTS (
           SELECT 1 FROM private.accounting_releases AS r
            WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id
         )),
        (3, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_release_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_posted_gift_id UUID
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
  v_months JSONB;
  v_period DATE;
  v_ids UUID[];
  v_after DATE;
  v_more BOOLEAN;
  v_candidate RECORD;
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

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', m.period_start,
             'state', private.native_period_state(
               v_ctx.tenant_id, v_entity, v_books.native_preparation, m.period_start),
             'posted', m.posted,
             'released', m.released)
           ORDER BY m.period_start), '[]'::JSONB)
    INTO v_months
    FROM (
      SELECT p.period_start, p.posted,
             COALESCE((
               SELECT pg_catalog.sum(r.gift_count)
                 FROM private.accounting_releases AS r
                WHERE r.tenant_id = v_ctx.tenant_id
                  AND r.legal_entity_id = v_entity
                  AND r.period_start = p.period_start), 0) AS released
        FROM (
          SELECT pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE AS period_start,
                 pg_catalog.count(*) AS posted
            FROM public.posted_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_opening
           GROUP BY 1
        ) AS p
    ) AS m;

  SELECT (m.month ->> 'period_start')::DATE
    INTO v_period
    FROM pg_catalog.jsonb_array_elements(v_months) AS m(month)
   ORDER BY (m.month ->> 'period_start')::DATE = p_period_start DESC NULLS LAST,
            m.month -> 'posted' = m.month -> 'released',
            m.month ->> 'state' <> 'open',
            m.month ->> 'period_start'
   LIMIT 1;

  IF v_period IS NULL
     OR (p_period_start IS NOT NULL AND v_period <> p_period_start) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_period IS NULL THEN 'nothing_posted' ELSE 'month_not_found' END,
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'opening_date', v_opening
    );
  END IF;

  SELECT g.gift_date INTO v_after
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = p_after_posted_gift_id;

  IF p_after_posted_gift_id IS NOT NULL AND v_after IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(n.id ORDER BY n.gift_date, n.id), ARRAY[]::UUID[])
    INTO v_ids
    FROM (
      SELECT g.id, g.gift_date
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date >= v_period
         AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
         AND (v_after IS NULL OR (g.gift_date, g.id) > (v_after, p_after_posted_gift_id))
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = g.tenant_id
              AND i.posted_gift_id = g.id
              AND i.source_event = 'gift_posted')
       ORDER BY g.gift_date, g.id
       LIMIT private.accounting_release_limit() + 1
    ) AS n;

  v_more := pg_catalog.cardinality(v_ids) > private.accounting_release_limit();
  v_ids := v_ids[1:private.accounting_release_limit()];

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_period, v_ids);

  IF ('accounting.view' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'opening_date', v_opening,
    'limit', private.accounting_release_limit(),
    'may_release', COALESCE(
      'accounting.release' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'months', v_months,
    'before_opening', (
      SELECT pg_catalog.count(*)
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date < v_opening
         AND NOT g.recorded_outside_asym
    ),
    'period_start', v_period,
    'period_state', private.native_period_state(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_period),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'status', s.status,
               'proved_at', h.proved_at,
               'valid_until', h.valid_until)
        FROM private.accounting_source_readiness(v_ctx.tenant_id, v_entity) AS s
        LEFT JOIN private.accounting_source_readiness_changes AS h
          ON h.tenant_id = v_ctx.tenant_id
         AND h.legal_entity_id = v_entity
         AND h.source_family = s.source_family
         AND h.revision = (
           SELECT e.revision FROM private.accounting_source_evidence(
             v_ctx.tenant_id, v_entity, s.source_family) AS e)
       WHERE s.source_family = 'posted_contributions'
    ),
    'policy_version', v_candidate.policy_version,
    'mapping_version', v_candidate.mapping_version,
    'mapping_policy_version', (
      SELECT v.policy_version
        FROM private.accounting_mapping_in_force(
          v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions') AS v
    ),
    'totals', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'currency', t.currency,
                 'posted', pg_catalog.jsonb_build_object('gifts', t.posted, 'amount', t.posted_amount),
                 'released', pg_catalog.jsonb_build_object('gifts', t.released, 'amount', t.released_amount),
                 'included', pg_catalog.jsonb_build_object('gifts', t.included, 'amount', t.included_amount),
                 'left_out', pg_catalog.jsonb_build_object('gifts', t.left_out, 'amount', t.left_out_amount),
                 'elsewhere', pg_catalog.jsonb_build_object(
                   'gifts', t.posted - t.released - t.included - t.left_out,
                   'amount', t.posted_amount - t.released_amount - t.included_amount - t.left_out_amount))
               ORDER BY t.currency COLLATE "C")
        FROM (
          SELECT g.currency,
                 pg_catalog.count(*) AS posted,
                 pg_catalog.sum(g.amount) AS posted_amount,
                 pg_catalog.max(COALESCE(r.gifts, 0)) AS released,
                 pg_catalog.max(COALESCE(r.amount, 0)) AS released_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' = 'in') AS included,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' = 'in'), 0) AS included_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')) AS left_out,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')), 0) AS left_out_amount
            FROM public.posted_gifts AS g
            LEFT JOIN (
              SELECT a.currency, pg_catalog.sum(a.gift_count) AS gifts,
                     pg_catalog.sum(a.amount) AS amount
                FROM private.accounting_releases AS a
               WHERE a.tenant_id = v_ctx.tenant_id
                 AND a.legal_entity_id = v_entity
                 AND a.period_start = v_period
               GROUP BY a.currency
            ) AS r
              ON r.currency = g.currency
            LEFT JOIN pg_catalog.jsonb_array_elements(v_candidate.gifts) AS c(gift)
              ON c.gift ->> 'posted_gift_id' = g.id::TEXT
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_period
             AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
           GROUP BY g.currency
        ) AS t
    ),
    'blocks', v_candidate.blocks,
    'gifts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', c.gift -> 'posted_gift_id',
                 'contribution_id', g.donation_id,
                 'state', c.gift -> 'state',
                 'reason', c.gift -> 'reason',
                 'date', c.gift -> 'date',
                 'amount', c.gift -> 'amount',
                 'currency', c.gift -> 'currency',
                 'returned', c.gift -> 'returned',
                 'revision', c.gift -> 'revision')
               ORDER BY c.place), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(v_candidate.gifts)
               WITH ORDINALITY AS c(gift, place)
        LEFT JOIN public.posted_gifts AS g
          ON g.tenant_id = v_ctx.tenant_id
         AND g.id = (c.gift ->> 'posted_gift_id')::UUID
    ),
    'recorded', v_candidate.recorded,
    'review_sha256', v_candidate.content_sha256,
    'next_after', CASE WHEN v_more THEN v_ids[pg_catalog.cardinality(v_ids)] END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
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
  v_ids UUID[];
  v_release private.accounting_releases;
  v_release_id UUID;
  v_periods DATE[];
  v_candidate RECORD;
  v_gift RECORD;
  v_admitted JSONB;
  v_intents UUID[];
  v_mapped RECORD;
  v_evidence TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.release');

  v_release_id := pg_catalog.gen_random_uuid();
  v_intents := ARRAY[]::UUID[];

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.id ORDER BY u.id) INTO v_ids
    FROM pg_catalog.unnest(p_posted_gift_ids) AS u(id);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR v_ids IS NULL
     OR pg_catalog.array_position(v_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(v_ids) <> pg_catalog.cardinality(p_posted_gift_ids) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit() THEN 'too_many_gifts'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.release');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_release.released_by = v_ctx.actor_id
        AND v_release.legal_entity_id = v_entity
        AND v_release.review_sha256 = p_review_sha256
        AND v_release.reason = v_reason
        AND v_ids = (
          SELECT pg_catalog.array_agg(g.posted_gift_id ORDER BY g.posted_gift_id)
            FROM private.accounting_release_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.release_id = v_release.id)) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'release_id', v_release.id,
      'sequence', v_release.sequence
    );
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT
           pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE)
    INTO v_periods
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = ANY (v_ids);

  IF v_periods IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF pg_catalog.cardinality(v_periods) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
  END IF;

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_periods[1], v_ids);

  IF v_candidate.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_candidate.blocks -> 0 -> 'reason');
  ELSIF v_candidate.content_sha256 IS DISTINCT FROM p_review_sha256
        OR pg_catalog.jsonb_array_length(v_candidate.gifts) <> pg_catalog.cardinality(v_ids)
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_candidate.gifts) AS g(gift)
           WHERE g.gift ->> 'state' <> 'in') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  BEGIN
    FOR v_gift IN
      SELECT (g.gift ->> 'posted_gift_id')::UUID AS posted_gift_id,
             (g.gift ->> 'revision')::INTEGER AS revision,
             g.gift ->> 'intent_sha256' AS intent_sha256,
             g.gift ->> 'effect_sha256' AS effect_sha256
        FROM pg_catalog.jsonb_array_elements(v_candidate.content::JSONB -> 'gifts')
             WITH ORDINALITY AS g(gift, place)
       ORDER BY g.place
    LOOP
      v_admitted := tenant_guard.admit_posted_gift_to_accounting(
        v_ctx.tenant_id, v_entity, v_gift.posted_gift_id, v_gift.revision,
        pg_catalog.md5(p_command_id::TEXT || ':' || v_gift.posted_gift_id::TEXT)::UUID);

      IF (v_admitted ->> 'outcome' = 'applied'
          AND v_admitted ->> 'intent_sha256' = v_gift.intent_sha256
          AND v_admitted ->> 'effect_sha256' = v_gift.effect_sha256) IS NOT TRUE THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;

      v_intents := v_intents || (v_admitted ->> 'posting_intent_id')::UUID;
    END LOOP;

    SELECT * INTO v_mapped
      FROM private.accounting_mapping_coverage(
        v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions',
        v_candidate.mapping_version, v_intents);

    IF v_mapped.outcome IS DISTINCT FROM 'covered' THEN
      RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
    END IF;

    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions', v_periods[1],
           c.content ->> 'currency', (c.content #>> '{totals,gifts}')::INTEGER,
           (c.content #>> '{totals,amount}')::BIGINT,
           v_candidate.policy_version, v_candidate.mapping_version,
           v_candidate.content, v_candidate.content_sha256, v_mapped.content, v_mapped.content_sha256,
           v_reason, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM (SELECT v_candidate.content::JSONB AS content) AS c
    RETURNING * INTO v_release;

    INSERT INTO private.accounting_release_gifts (
      tenant_id, release_id, legal_entity_id, currency, ordinal, posting_intent_id, posted_gift_id
    )
    SELECT v_ctx.tenant_id, v_release_id, v_entity, v_release.currency, u.place,
           i.id, i.posted_gift_id
      FROM pg_catalog.unnest(v_intents) WITH ORDINALITY AS u(id, place)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = v_ctx.tenant_id AND i.id = u.id;

    v_evidence := private.accounting_release_evidence(v_ctx.tenant_id, v_release_id);

    INSERT INTO private.accounting_evidence_artifacts (
      tenant_id, release_id, content, content_sha256
    )
    VALUES (
      v_ctx.tenant_id, v_release_id, v_evidence,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_evidence, 'UTF8')), 'hex')
    );
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_release_created', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'period_start', v_release.period_start,
      'gift_count', v_release.gift_count,
      'review_sha256', v_release.review_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'release_id', v_release.id,
    'sequence', v_release.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_releases(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before_sequence BIGINT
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
  v_releases JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', r.id,
             'sequence', r.sequence,
             'period_start', r.period_start,
             'currency', r.currency,
             'gift_count', r.gift_count,
             'amount', r.amount,
             'reason', r.reason,
             'released_at', r.released_at,
             'review_sha256', r.review_sha256,
             'released_by_name', NULLIF(
               private.profile_display_name(r.released_by), r.released_by::TEXT))
           ORDER BY r.sequence DESC), '[]'::JSONB)
    INTO v_releases
    FROM (
      SELECT * FROM private.accounting_releases AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND (p_before_sequence IS NULL OR a.sequence < p_before_sequence)
       ORDER BY a.sequence DESC
       LIMIT 20
    ) AS r;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'releases', v_releases,
    'next_before', CASE
      WHEN (v_releases -> -1 ->> 'sequence')::BIGINT > 1 THEN v_releases -> -1 -> 'sequence'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release_id UUID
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
  v_release private.accounting_releases;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_entity
     AND r.id = p_release_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'id', v_release.id,
    'sequence', v_release.sequence,
    'period_start', v_release.period_start,
    'currency', v_release.currency,
    'gift_count', v_release.gift_count,
    'amount', v_release.amount,
    'reason', v_release.reason,
    'released_at', v_release.released_at,
    'released_by_name', NULLIF(
      private.profile_display_name(v_release.released_by), v_release.released_by::TEXT),
    'policy_version', v_release.policy_version,
    'mapping_version', v_release.mapping_version,
    'review_sha256', v_release.review_sha256,
    'evidence_sha256', (
      SELECT a.content_sha256 FROM private.accounting_evidence_artifacts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.release_id = v_release.id
    ),
    'gifts', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', g.posted_gift_id,
                 'contribution_id', p.donation_id,
                 'date', i.accounting_date,
                 'amount', i.amount,
                 'returned', COALESCE((
                   SELECT (b.back ->> 'amount')::BIGINT
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'returned') AS b(back)
                    WHERE b.back ->> 'posted_gift_id' = g.posted_gift_id::TEXT), 0))
               ORDER BY g.ordinal)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
        JOIN public.posted_gifts AS p
          ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release.id
    ),
    'recorded', (
      SELECT pg_catalog.jsonb_agg(
               s.line OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object(
                 'account', (
                   SELECT a.account OPERATOR(pg_catalog.-) 'role'
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'accounts') AS a(account)
                    WHERE a.account ->> 'role' = s.line ->> 'role'),
                 'fund_name', (
                   SELECT f.name FROM public.funds AS f
                    WHERE f.tenant_id = v_ctx.tenant_id
                      AND f.id = (s.line ->> 'fund_id')::UUID
                      AND f.missionary_id IS NULL
                      AND f.fund_kind <> 'missionary'))
               ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(
               private.accounting_release_lines(v_ctx.tenant_id, v_release.id))
               WITH ORDINALITY AS s(line, place)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_release_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_posted_gift_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_release_review(
    p_tenant_id, p_legal_entity_id, p_period_start, p_after_posted_gift_id
  );
$$;

ALTER FUNCTION public.read_accounting_release_review(UUID, UUID, DATE, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_release_review(UUID, UUID, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_release_review(UUID, UUID, DATE, UUID)
  TO authenticated;

CREATE FUNCTION public.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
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
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.read_accounting_releases(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before_sequence BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_releases(
    p_tenant_id, p_legal_entity_id, p_before_sequence
  );
$$;

ALTER FUNCTION public.read_accounting_releases(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_releases(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_releases(UUID, UUID, BIGINT)
  TO authenticated;

CREATE FUNCTION public.read_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_release(
    p_tenant_id, p_legal_entity_id, p_release_id
  );
$$;

ALTER FUNCTION public.read_accounting_release(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_release(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_release(UUID, UUID, UUID)
  TO authenticated;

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
      ('staff_finance', 'accounting.release'),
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
      ('tenant_administration', 'accounting.release'),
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
  'AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators, and AL-1063 adds accounting.release to finance staff and '
  'tenant administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
