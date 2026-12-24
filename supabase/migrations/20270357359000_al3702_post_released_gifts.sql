-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. read_accounting_entries is dropped and created again with one more argument that has a default, so a client that names the six old arguments still reaches it. The check on private.accounting_effect_lines is replaced by a wider one while the table is empty. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The column, its constraints and the wider check go on private.accounting_entries and private.accounting_effect_lines while both are empty: the same transaction refuses to go on when it finds a release, an admitted gift or an entry, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the locks.
-- AL-3702 (native fund accounting, task 5.1, first part): a release of gifts posts to
-- the books Core keeps itself.
--
-- 1. tenant_guard.create_accounting_release(...) posts one entry for each gift, in its
--    own transaction. A release that isn't posted can't exist, so there is no state in
--    between and nothing to send again. private.post_native_entry stays the only way
--    an entry is stored. When it refuses one, the whole release is undone (stale).
-- 2. private.accounting_entries.posting_intent_id names the admitted gift. It is
--    unique, so a gift is booked once. It is in the canonical text, which is now
--    native_entry.v3. No entry can exist yet, so this file refuses to run when it
--    finds one, and there is one version of the text and not two.
-- 3. What the database proves at commit for every role, a replica session included.
--    private.accounting_release_complete(): each gift of a release has its one entry,
--    with the date, amount, policy, person and reason of the release and exactly the
--    accounts, Funds, sides, amounts and classes of the stored effect.
--    private.accounting_entry_released(): an entry from a source fact belongs to a
--    gift of a release. Rows of a release and lines of an entry can't be added later,
--    so what was proven once stays true.
-- 4. private.accounting_gift_line_credit(...): the one place that says where a gift
--    line stands: income, conditional_gift_liability or agent_gift_liability. The
--    compiler of #1053 and the check at commit both ask it. Money held as an agent
--    stays that, whatever its condition: the organization never has revenue from it.
--    What a donor added for fees is income without donor restrictions, because the
--    donor accepted no terms for it. This holds for every destination: the posting
--    step copies the lines of the effect and decides nothing.
-- 5. Rules version 2 of the policy: conditional_gift and gift_held_as_agent become
--    events with their own account role and leave not_covered_yet. A policy confirmed
--    as version 1 stays valid and readable. Under it such a gift waits, as it did, and
--    every other gift of the month can be released. For Native books, money held as an
--    agent also waits while gifts_held_as_agent is not decided
--    (agent_choice_not_decided). Other books aren't asked that choice; there the
--    decision on the donor's terms counts alone.
-- 6. A reason is kept as one line, because an entry takes no line breaks and the
--    entry has the reason of its release.
-- 7. read_accounting_entries takes one more filter, p_origin. It, read_accounting_entry
--    and read_accounting_release say which contribution, release and entry belong
--    together, by identifier. No donor's name and no name of a missionary's Fund is in
--    an answer, a text, an audit row or an error.
-- 8. private.accounting_release_part(...): one release takes up to 100 gifts and up to
--    200 lines, so that it stays well inside the time a statement gets, and a gift
--    with more lines goes alone. The review shows that part of the month and says
--    which limit stopped it.
--
-- private.accounting_account_is_used(uuid, uuid) needs no change: an account that a
-- release names has a line in the same transaction, so its role is fixed at once.
--
-- A gift toward a missionary still waits (gift_toward_missionary). A refund or a
-- correction of a released gift is not booked yet; the review says how much went back.
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. A release takes: tenant row FOR SHARE, assignment FOR SHARE,
-- accounting_intent:<tenant> exclusive, accounting_source of the family shared,
-- accounting_books:<tenant> exclusive, accounting_policy:<tenant> shared,
-- accounting_mapping:<tenant> shared, then the Funds of its lines FOR KEY SHARE. It
-- took accounting_books shared before; posting needs it exclusive, and to raise it
-- later could deadlock with a policy confirmation. The approval policy (key 2896) is
-- read for entries by hand only, so only they take that lock, and a release never
-- waits for it. Nothing in giving takes these locks. This file takes ACCESS EXCLUSIVE
-- on three empty tables. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Until the application of this change is live, the page of the application before it
-- can't read version 2 of the rules, which this file proposes at once: its section
-- "How your books record gifts" doesn't load. Nothing is lost, and it loads again with
-- the new application. If somebody confirmed version 2 and the application is rolled
-- back after that, it needs the reader of this change (POLICY_RULES_VERSIONS in
-- packages/api/src/admin/accounting/answer.ts).
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops
-- at ALTER TABLE private.accounting_entries ADD COLUMN posting_intent_id with SQLSTATE
-- 42701 (duplicate_column), or earlier with 23514 when a release exists, and changes
-- nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_gift_line_credit(boolean,text,text,text)') IS NOT NULL;
-- Down: rollback_20270357359000_al3702_post_released_gifts.sql, which refuses while
-- any release, admitted gift or entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_releases, private.accounting_posting_intents,
  private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_releases)
     OR EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold releases or entries without this link; add a second version of the text instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_entries
  ADD COLUMN posting_intent_id UUID,
  ADD CONSTRAINT accounting_entries_intent_key UNIQUE (tenant_id, posting_intent_id),
  ADD CONSTRAINT accounting_entries_intent_check
    CHECK (posting_intent_id IS NULL OR origin = 'source_fact'),
  ADD CONSTRAINT accounting_entries_intent_fk
    FOREIGN KEY (tenant_id, posting_intent_id)
    REFERENCES private.accounting_posting_intents (tenant_id, id) ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_entries.posting_intent_id IS
  'The admitted gift that this entry books. A gift has one entry. NULL on an entry that comes from no gift (AL-3702).';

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
                donor_restriction = 'without_donor_restrictions'
                AND support_condition = 'not_applicable'
            END
      WHEN 'conditional_gift_liability' THEN
        credit_amount > 0
        AND debit_amount IS NULL
        AND activity = 'contribution'
        AND purpose = 'gift'
        AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable'
        AND support_condition = 'conditional'
      WHEN 'agent_gift_liability' THEN
        credit_amount > 0
        AND debit_amount IS NULL
        AND activity = 'held_for_others'
        AND purpose = 'gift'
        AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable'
        AND support_condition = 'not_applicable'
    END) IS TRUE);

CREATE FUNCTION private.accounting_gift_line_credit(
  p_is_fee_cover BOOLEAN,
  p_donor_restriction TEXT,
  p_support_condition TEXT,
  p_held_as TEXT
)
RETURNS TABLE (
  event TEXT,
  account_role TEXT,
  activity TEXT,
  donor_restriction TEXT,
  support_condition TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.*
    FROM (VALUES
      ('gift_posted', 'contribution_income', 'contribution',
       CASE WHEN p_is_fee_cover THEN 'without_donor_restrictions' ELSE p_donor_restriction END,
       CASE WHEN p_is_fee_cover THEN 'not_applicable' ELSE 'unconditional' END),
      ('conditional_gift', 'conditional_gift_liability', 'contribution',
       'not_applicable', 'conditional'),
      ('gift_held_as_agent', 'agent_gift_liability', 'held_for_others',
       'not_applicable', 'not_applicable')
    ) AS c(event, account_role, activity, donor_restriction, support_condition)
   WHERE c.event = CASE
           WHEN p_is_fee_cover THEN 'gift_posted'
           WHEN p_held_as = 'agent' THEN 'gift_held_as_agent'
           WHEN p_support_condition = 'conditional' THEN 'conditional_gift'
           ELSE 'gift_posted'
         END;
$$;

ALTER FUNCTION private.accounting_gift_line_credit(BOOLEAN, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_line_credit(BOOLEAN, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_line_credit(BOOLEAN, TEXT, TEXT, TEXT)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_line_credit(BOOLEAN, TEXT, TEXT, TEXT) IS
  'Where one line of a gift stands in the books, from the decision on its donor terms: income, a liability until its condition is met, or a liability for money held only as an agent. A line held as an agent stays one whatever its condition. What a donor added for fees is income without donor restrictions (AL-3702).';

CREATE FUNCTION private.accounting_release_part(
  p_tenant_id UUID,
  p_posted_gift_ids UUID[],
  OUT gift_count INTEGER,
  OUT stopped_by TEXT,
  OUT gift_limit INTEGER,
  OUT line_limit INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  gift_limit := private.accounting_release_limit();
  line_limit := 200;

  SELECT pg_catalog.count(*) FILTER (WHERE c.place = 1 OR (c.place <= gift_limit AND c.lines <= line_limit)),
         CASE
           WHEN pg_catalog.bool_or(c.place > 1 AND c.place <= gift_limit AND c.lines > line_limit) THEN 'lines'
           WHEN pg_catalog.count(*) > gift_limit THEN 'gifts'
         END
    INTO gift_count, stopped_by
    FROM (
      SELECT u.place, pg_catalog.sum(n.lines) OVER (ORDER BY u.place) AS lines
        FROM pg_catalog.unnest(p_posted_gift_ids) WITH ORDINALITY AS u(id, place)
       CROSS JOIN LATERAL (
         SELECT pg_catalog.count(*) AS lines
           FROM public.posted_gift_lines AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.posted_gift_id = u.id
       ) AS n
    ) AS c;
END;
$$;

ALTER FUNCTION private.accounting_release_part(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_release_part(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_part(UUID, UUID[])
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_release_part(UUID, UUID[]) IS
  'How many of these gifts, from the first one on, one release takes: up to accounting_release_limit() gifts and 200 lines, so that the release stays short. A gift with more lines goes alone. stopped_by says which limit left gifts out, or NULL when all fit. The review and the release both ask it (AL-3702).';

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
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM private.accounting_source_contracts() AS c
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
     WHERE given.choice <> 'native_books' AND NOT EXISTS (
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

  content := pg_catalog.jsonb_build_object(
    'rules_version', 2,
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
    ),
    'acceptance', CASE WHEN pg_catalog.jsonb_exists(p_choices, 'native_books')
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  )::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  TO tenant_guard;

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
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', l.id,
             'line_number', l.line_number,
             'amount', l.amount,
             'is_fee_cover', l.is_fee_cover,
             'fund_id', l.fund_id,
             'donor_restriction', t.donor_restriction,
             'support_condition', t.support_condition,
             'held_as', t.held_as,
             'deductibility_policy', d.policy,
             'deductibility_source', d.source,
             'terms_key', t.terms_key,
             'terms_version', t.terms_version)
           ORDER BY l.line_number)
    INTO v_answers, v_answered, v_toward_missionary, v_terms_known, lines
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

REVOKE ALL ON FUNCTION private.accounting_gift_kind(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_kind(UUID, UUID)
  TO tenant_guard;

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
  v_rules_agree BOOLEAN;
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
           'contract_version', 'credit_roles', 'currency', 'dating_fact_id', 'dating_fact_revision',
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
      AND pg_catalog.jsonb_typeof(p_facts -> 'credit_roles') = 'object'
      AND pg_catalog.jsonb_typeof(p_facts -> 'amount') = 'number'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.bool_and((
           (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
              FROM pg_catalog.jsonb_object_keys(l.line) AS k(name)) = ARRAY[
             'amount', 'deductibility_policy', 'deductibility_source', 'donor_restriction', 'fund_id',
             'held_as', 'is_fee_cover', 'line_number', 'posted_gift_line_id', 'support_condition',
             'terms_key', 'terms_version']
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND pg_catalog.jsonb_typeof(l.line -> 'line_number') = 'number'
           AND CASE l.line -> 'is_fee_cover'
                 WHEN 'true'::JSONB THEN
                   l.line ->> 'donor_restriction' = 'not_applicable'
                   AND l.line ->> 'support_condition' IS NULL
                   AND l.line ->> 'held_as' IS NULL
                   AND l.line ->> 'deductibility_policy' = 'not_applicable'
                   AND l.line ->> 'deductibility_source' = 'fee_cover'
                   AND l.line ->> 'terms_key' IS NULL
                   AND l.line ->> 'terms_version' IS NULL
                 WHEN 'false'::JSONB THEN
                   l.line ->> 'donor_restriction' IN ('with_donor_restrictions', 'without_donor_restrictions')
                   AND l.line ->> 'support_condition' IN ('conditional', 'unconditional')
                   AND l.line ->> 'held_as' IN ('own', 'agent')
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
             'account_role', o.account_role,
             'activity', o.activity,
             'purpose', CASE WHEN o.is_fee THEN 'fee_cover' ELSE 'gift' END,
             'fund_id', o.line -> 'fund_id',
             'donor_restriction', o.donor_restriction,
             'support_condition', o.support_condition)
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'amount', o.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', o.ordinal)
           ORDER BY o.ordinal),
         pg_catalog.bool_and((p_facts -> 'credit_roles' ->> o.event = o.account_role) IS TRUE)
    INTO v_source, v_answers, v_credits, v_units, v_rules_agree
    FROM (
      SELECT l.line,
             (l.line ->> 'is_fee_cover')::BOOLEAN AS is_fee,
             c.event, c.account_role, c.activity, c.donor_restriction, c.support_condition,
             v_first_credit + pg_catalog.row_number() OVER (ORDER BY (l.line ->> 'line_number')::NUMERIC) AS ordinal
        FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line),
             LATERAL private.accounting_gift_line_credit(
               (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
               l.line ->> 'support_condition', l.line ->> 'held_as') AS c
    ) AS o;

  IF v_rules_agree IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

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

REVOKE ALL ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_gift_admission(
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
  v_not_covered TEXT;
  v_agent BOOLEAN;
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

  IF ((v_policy.content ->> 'rules_version') IN ('1', '2')
      AND v_rule ->> 'source_date' = 'gift_date_as_giving_decides'
      AND v_rule ->> 'accounting_date' = 'source_date') IS NOT TRUE THEN
    outcome := 'policy_not_ready';
    reason := 'rules_unsupported';
    RETURN;
  END IF;

  SELECT b.state INTO v_books_state
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;

  SELECT pg_catalog.min(c.event) FILTER (
           WHERE NOT pg_catalog.jsonb_exists(v_policy.content -> 'events', c.event)),
         pg_catalog.bool_or(c.event = 'gift_held_as_agent')
    INTO v_not_covered, v_agent
    FROM pg_catalog.jsonb_array_elements(lines) AS l(line),
         LATERAL private.accounting_gift_line_credit(
           (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
           l.line ->> 'support_condition', l.line ->> 'held_as') AS c;

  IF v_not_covered IS NOT NULL THEN
    policy_status := 'event_not_covered';
  ELSIF v_agent AND v_books_state = 'native'
     AND 'gifts_held_as_agent' = ANY (private.native_policy_undecided(v_policy.content)) THEN
    v_not_covered := 'agent_choice_not_decided';
  END IF;

  IF v_not_covered IS NOT NULL THEN
    outcome := 'waits';
    reason := v_not_covered;
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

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
        'credit_roles', (
          SELECT pg_catalog.jsonb_object_agg(r.event, r.rule -> 'credit')
            FROM pg_catalog.jsonb_each(v_policy.content -> 'events') AS r(event, rule)
           WHERE r.event IN ('gift_posted', 'conditional_gift', 'gift_held_as_agent')),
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

REVOKE ALL ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_release_candidate(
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

  FOREACH v_role IN ARRAY ARRAY[
    'processor_clearing', 'contribution_income', 'conditional_gift_liability', 'agent_gift_liability'
  ] LOOP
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
    v_reason := CASE
      WHEN v_gift.kind <> 'gift_posted' THEN v_gift.kind
      WHEN v_gift.outcome = 'waits' THEN v_gift.reason
    END;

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
    'accounts', (
      SELECT pg_catalog.jsonb_agg(a.account ORDER BY a.place)
        FROM pg_catalog.jsonb_array_elements(v_accounts) WITH ORDINALITY AS a(account, place)
       WHERE v_sides @> pg_catalog.jsonb_build_array(
         pg_catalog.jsonb_build_object('role', a.account -> 'role'))),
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

REVOKE ALL ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  TO tenant_guard;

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
    'format', 'native_entry.v3',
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
                 'donor_restriction', l.donor_restriction,
                 'expense_function', l.expense_function,
                 'activity_region', l.activity_region)
               ORDER BY l.ordinal)
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
          credit_amount BIGINT, fund_id UUID, donor_restriction TEXT,
          expense_function TEXT, activity_region TEXT)
    )
  )::TEXT;
$$;

REVOKE ALL ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  TO tenant_guard;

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
    v_valid := pg_catalog.jsonb_array_length(p_entry -> 'lines') <= 200
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines') AS l(line)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
                  l.line - ARRAY['account_id', 'account_role', 'debit_amount', 'credit_amount',
                                 'fund_id', 'donor_restriction', 'expense_function',
                                 'activity_region'] = '{}'::JSONB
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

REVOKE ALL ON FUNCTION private.native_entry_request(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request(JSONB)
  TO tenant_guard;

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
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL) THEN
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
             credit_amount BIGINT, fund_id UUID, donor_restriction TEXT,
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

REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  TO tenant_guard;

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
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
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

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_entry.id);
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
    credit_amount, fund_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, donor_restriction TEXT, expense_function TEXT,
      activity_region TEXT);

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
      'posting_intent_id', v_entry.posting_intent_id,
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
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_release_complete()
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
  v_accounts JSONB;
  v_posted BIGINT;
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

  WITH agreed AS MATERIALIZED (
    SELECT g.posting_intent_id, t.*
      FROM private.accounting_release_gifts AS g
     CROSS JOIN LATERAL private.accounting_gift_line_terms(g.tenant_id, g.posted_gift_id) AS t
     WHERE g.tenant_id = NEW.tenant_id
       AND g.release_id = NEW.id
  )
  SELECT pg_catalog.bool_and(
           (l.credit_amount IS NOT NULL
            AND (l.account_role, l.activity, l.donor_restriction, l.support_condition)
              = (x.account_role, x.activity, x.donor_restriction, x.support_condition)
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
    LEFT JOIN agreed AS t
      ON t.posting_intent_id = c.posting_intent_id
     AND t.posted_gift_line_id = c.posted_gift_line_id
    LEFT JOIN LATERAL private.accounting_gift_line_credit(
           l.purpose = 'fee_cover', t.donor_restriction, t.support_condition, t.held_as) AS x
      ON true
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

  SELECT pg_catalog.jsonb_object_agg(a.account ->> 'role', a.account ->> 'account_id')
    INTO v_accounts
    FROM pg_catalog.jsonb_array_elements(v_review -> 'accounts') AS a(account);

  SELECT pg_catalog.count(*) INTO v_posted
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id
     AND (e.legal_entity_id, e.native_preparation, e.origin, e.entry_kind, e.entry_date,
          e.currency, e.amount, e.reason, e.policy_version, e.policy_sha256,
          e.posted_by, e.posted_by_assignment_id)
       = (NEW.legal_entity_id, NEW.native_preparation, 'source_fact', 'release', i.accounting_date,
          i.currency, i.amount, NEW.reason, i.policy_version, i.policy_sha256,
          NEW.released_by, NEW.released_by_assignment_id)
     AND pg_catalog.num_nonnulls(e.reference, e.correction, e.corrects_entry_id) = 0
     AND NOT EXISTS (
       SELECT 1
         FROM (
           SELECT l.ordinal, v_accounts ->> l.account_role AS account_id, l.account_role,
                  l.debit_amount, l.credit_amount, l.fund_id,
                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction
             FROM private.accounting_effect_lines AS l
            WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
         ) AS asked
         FULL JOIN (
           SELECT n.ordinal, n.account_id::TEXT AS account_id, n.account_role,
                  n.debit_amount, n.credit_amount, n.fund_id, n.donor_restriction
             FROM private.accounting_entry_lines AS n
            WHERE n.tenant_id = e.tenant_id AND n.entry_id = e.id
         ) AS booked
           ON booked.ordinal = asked.ordinal
        WHERE (asked.*) IS DISTINCT FROM (booked.*)
     );

  IF v_posted <> NEW.gift_count THEN
    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_complete()
  TO postgres;

CREATE FUNCTION private.accounting_entry_released()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_releases AS r
        ON r.tenant_id = g.tenant_id AND r.id = g.release_id
     WHERE g.tenant_id = NEW.tenant_id
       AND g.posting_intent_id = NEW.posting_intent_id
       AND r.destination = 'core_ledger'
  ) THEN
    RAISE EXCEPTION 'accounting_entry_without_release'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_entry_released() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_entry_released()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_released() TO postgres;

CREATE CONSTRAINT TRIGGER accounting_entries_released
  AFTER INSERT ON private.accounting_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.origin = 'source_fact')
  EXECUTE FUNCTION private.accounting_entry_released();
ALTER TABLE private.accounting_entries
  ENABLE ALWAYS TRIGGER accounting_entries_released;

CREATE FUNCTION private.native_entry_source(p_tenant_id UUID, p_posting_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'contribution_id', p.donation_id,
           'release_id', r.id,
           'release_sequence', r.sequence)
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_releases AS r
      ON r.tenant_id = g.tenant_id AND r.id = g.release_id
    JOIN public.posted_gifts AS p
      ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
   WHERE g.tenant_id = p_tenant_id
     AND g.posting_intent_id = p_posting_intent_id;
$$;

ALTER FUNCTION private.native_entry_source(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_source(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_source(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_source(UUID, UUID) IS
  'Where an entry of a release comes from: the contribution and the release. NULL for an entry without a posting intent. Identifiers only (AL-3702).';

DROP FUNCTION public.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release_review(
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
  v_part RECORD;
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

  SELECT * INTO v_part
    FROM private.accounting_release_part(v_ctx.tenant_id, v_ids);

  v_ids := v_ids[1:v_part.gift_count];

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
    'limit', v_part.gift_limit,
    'line_limit', v_part.line_limit,
    'stopped_by', v_part.stopped_by,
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
    'next_after', CASE WHEN v_part.stopped_by IS NOT NULL THEN v_ids[pg_catalog.cardinality(v_ids)] END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.create_accounting_release(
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
  v_posting RECORD;
  v_posted JSONB;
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
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN (SELECT p.stopped_by FROM private.accounting_release_part(v_ctx.tenant_id, v_ids) AS p)
         IS NOT NULL THEN 'too_many_gifts'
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

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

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

    FOR v_posting IN
      SELECT i.id, i.posted_gift_id, i.accounting_date, (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_role', l.account_role,
                          'debit_amount', l.debit_amount,
                          'credit_amount', l.credit_amount,
                          'fund_id', l.fund_id,
                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
                 FROM private.accounting_effect_lines AS l
                WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id) AS lines
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release_id
       ORDER BY g.ordinal
    LOOP
      v_posted := private.post_native_entry(
        v_ctx.tenant_id, v_entity, 'source_fact', v_ctx,
        pg_catalog.jsonb_build_object(
          'entry_date', v_posting.accounting_date,
          'entry_kind', 'release',
          'reason', v_reason,
          'posting_intent_id', v_posting.id,
          'lines', v_posting.lines),
        NULL,
        pg_catalog.md5(
          p_command_id::TEXT || ':entry:' || v_posting.posted_gift_id::TEXT)::UUID,
        p_correlation_id);

      IF v_posted ->> 'outcome' <> 'applied' THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;
    END LOOP;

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

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release(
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
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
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

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry_id UUID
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
  v_entry private.accounting_entries;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.legal_entity_id = v_entity
     AND e.id = p_entry_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'entry_id', v_entry.id,
    'entry_date', v_entry.entry_date,
    'entry_kind', v_entry.entry_kind,
    'origin', v_entry.origin,
    'amount', v_entry.amount,
    'reason', v_entry.reason,
    'reference', v_entry.reference,
    'correction', v_entry.correction,
    'corrects_entry_id', v_entry.corrects_entry_id,
    'corrected_by', (
      SELECT pg_catalog.jsonb_build_object('entry_id', n.id, 'correction', n.correction)
        FROM private.accounting_entries AS n
       WHERE n.tenant_id = v_ctx.tenant_id AND n.corrects_entry_id = v_entry.id
    ),
    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),
    'content_sha256', v_entry.content_sha256,
    'posted_at', v_entry.posted_at,
    'posted_by_name', NULLIF(
      private.profile_display_name(v_entry.posted_by), v_entry.posted_by::TEXT)
  ) || private.native_entry_shown(v_entry, (
    SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))
      FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = v_ctx.tenant_id AND l.entry_id = v_entry.id
  ));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_entry(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entry(UUID, UUID, UUID)
  TO authenticated;

DROP FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID);

CREATE FUNCTION tenant_guard.read_accounting_entries(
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
      SELECT e.*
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
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_fund_id UUID,
  p_chart_entry_id UUID,
  p_after_entry_id UUID,
  p_origin TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_entries(
    p_tenant_id, p_legal_entity_id, p_period_start, p_fund_id, p_chart_entry_id, p_after_entry_id,
    p_origin
  );
$$;

ALTER FUNCTION public.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
