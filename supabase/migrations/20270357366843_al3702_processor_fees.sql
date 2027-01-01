-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. create_accounting_release is dropped and created again in the same transaction with one more argument that has a default, so the running release calls it with the arguments it knows and gets the same answer. Four checks are replaced in the same transaction by wider ones: every row that was allowed still is. posted_gift_id may be NULL only for a cost of the payment processor, and mapping_version only for a release of such costs. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The columns, checks and keys go on private.accounting_posting_intents, private.accounting_effect_lines, private.accounting_releases and private.accounting_release_gifts while all of them are empty: the same transaction refuses to go on when it finds an admitted gift or an entry, so nothing is scanned. The new foreign key takes SHARE ROW EXCLUSIVE on private.settlement_components for a moment, so a read of the processor waits that long and then goes on. No entity can have books in Asym yet, so nobody waits for the other locks.
-- AL-3702 for books in Asym (native fund accounting): what the payment processor charges is a
-- cost of the organization and reaches the books through a release of its own. The entry of a
-- gift never changes, and its income stays the whole gift. #1099 gave the evidence
-- (private.settlement_processor_costs); this file books it.
--
-- 1. One fact is one component of the processor's balance at one revision of its evidence:
--    the fee of a charge, a fee of the processor's own, a tax, the fee of a dispute.
--    private.accounting_cost_fact_id(...) names it. The intent points at that exact row of
--    private.settlement_components, which never changes, and a component is booked once per
--    revision (accounting_posting_intents_component_key). A cost has no gift, so
--    posted_gift_id is empty, and a check says for which events. source_family stays
--    posted_contributions: it is the family whose rules hold.
-- 2. The entry: debit processor_fee, or dispute_fee for a dispute, credit processor_clearing,
--    both in one Fund, without donor restrictions, with a function and a region like any
--    other expense. When the processor gives a cost back, the sides turn.
-- 3. The Fund, the function and the region are the accountant's answer in the confirmed rules
--    (native_books.processor_costs). The answer is optional. Without it the text of the rules
--    is version 4 to the byte, nobody has to confirm anything again, and only the costs wait
--    (cost_fund_missing); gifts and refunds go on. With it the text is version 5 and names
--    two more events. The Fund has to be the entity's own, open, in dollars, without a donor
--    purpose and not a missionary's; Giving's reserved Fund for what donors add for fees
--    is one of them. A Fund that closed later stops the costs until another is named.
--    The reading of the rules lists the Funds that fit, so the page offers no other.
--    Where the organization chose that the Fund of each gift bears its fee, nothing is booked
--    here: that needs the split of a gift, a later slice (fees_by_gift_not_ready).
-- 4. The rules in force at the release decide, as for gifts.
-- 5. The processor may change a component. The next release books the difference between
--    the newest evidence and what the books already hold for the component, in the Fund,
--    account, function and region of its first entry, whatever the rules name by then.
-- 6. The day of a cost is the day the processor made it, in the entity's time zone. A review
--    holds the costs of one month, up to 100. An open month takes each on its own day and asks
--    no correction rules, so costs don't wait for rules they don't need. A closed month asks
--    private.correction_policy_evaluation(...) once, as a late first booking, for all of them.
-- 7. What happened before the opening day is in the opening balance of the money at the
--    processor, whenever Core read it. Those costs are counted and never booked, and so are
--    costs in another currency. Payments in the processor's test mode are left out in
--    production, as they are for gifts.
--    One kind is dated twice: a bank debit enters the processor's balance on the day it is
--    asked for, and succeeds or fails days later. The gift counts from the day it succeeded.
--    When the books opened in between, the gift is not in the opening, so its fee isn't
--    either: it is booked on the opening day. private.accounting_payments_decided_later(...)
--    names these payments, and those that nobody can place yet. The list of the sets of books
--    asks it too (private.accounting_books_occurrences, AL-1051), so such a fee stands with the
--    books in Asym there, and not with the ones before them. That list runs without the compiler
--    of plans (jit), which took 4 s of a read that needs 0.5 s with 10,000 gifts.
-- 8. A cost that the evidence can't settle (not read from the balance, an unknown kind, parts
--    that don't add up) waits alone, with its reason. No cost is ever guessed.
-- 9. private.settlement_costs_at(...) is the body of private.settlement_processor_costs(...)
--    for revisions the caller names; the older function asks it for the newest ones. So the
--    review, the check at commit and the payouts read one classification.
-- 10. The texts: an intent of a cost is intent_version 4, its effect builder_version 4, its
--    coverage builder_version 3, the review of a release of costs review_version 3. No text
--    of a gift or a refund changes, nor does the entry's.
-- 11. What a report says it may be missing now counts the costs up to its last month that
--    no release holds yet, as it does for gifts.
--
-- Not here: payouts, what of a payout is still on its way, disputes themselves, the
-- Fund of the gift as the one that bears its fee. private.native_books_can_start still
-- answers no, so no organization reaches this.
--
-- Locks. The order is the agreed one: the tenant, the assignment, accounting_intent
-- exclusive, accounting_source shared, accounting_books exclusive, accounting_policy shared. A
-- review takes the last two shared. The evidence of the processor is read without a lock:
-- its rows never change, and a release books the revision that was reviewed.
--
-- Until the application of this change is live, the page of the application before it can't
-- read version 5 of the rules, and shows a release of costs as one of gifts.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN settlement_account_id with SQLSTATE 42701 (duplicate_column), or earlier with
-- 23514 when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_cost_fact_id(uuid,text,integer)') IS NOT NULL;
-- Down: rollback_20270357366843_al3702_processor_fees.sql, which refuses while an admitted
-- gift or an entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts or entries already; widen their tables in steps instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_posting_intents
  ALTER COLUMN posted_gift_id DROP NOT NULL,
  ADD COLUMN settlement_account_id UUID,
  ADD COLUMN component_id TEXT,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check CHECK (
    source_event IN ('gift_posted', 'refund', 'refund_returned', 'processor_cost',
                     'processor_cost_returned')),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    CASE WHEN source_event IN ('processor_cost', 'processor_cost_returned') THEN
      pg_catalog.num_nulls(source_fact_id, settlement_account_id, component_id) = 0
      AND pg_catalog.num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0
    ELSE
      posted_gift_id IS NOT NULL
      AND pg_catalog.num_nonnulls(settlement_account_id, component_id) = 0
      AND CASE source_event
        WHEN 'gift_posted' THEN pg_catalog.num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0
        WHEN 'refund' THEN source_fact_id IS NOT NULL AND returns_intent_id IS NULL
        ELSE pg_catalog.num_nulls(source_fact_id, returns_intent_id) = 0
      END
    END),
  ADD CONSTRAINT accounting_posting_intents_component_key
    UNIQUE (tenant_id, settlement_account_id, component_id, source_revision),
  ADD CONSTRAINT accounting_posting_intents_component_fk
    FOREIGN KEY (settlement_account_id, component_id, source_revision, tenant_id)
    REFERENCES private.settlement_components (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_posting_intents.settlement_account_id IS
  'The account at the payment processor whose balance held a cost. NULL for a gift and a refund (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.component_id IS
  'The component of that balance that the cost is, at the revision source_revision. NULL for a gift and a refund (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, return of a refund or cost this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving, or private.accounting_cost_fact_id of the processor''s component and its revision. NULL for a gift, which its posted_gift_id names (AL-1091, AL-3702).';

ALTER TABLE private.accounting_effect_lines
  ADD COLUMN expense_function TEXT,
  ADD COLUMN activity_region TEXT,
  ADD CONSTRAINT accounting_effect_lines_expense_check CHECK (
    pg_catalog.cardinality(private.native_expense_problems(
      account_role, expense_function, activity_region)) = 0),
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check CHECK ((
    pg_catalog.num_nonnulls(debit_amount, credit_amount) = 1
    AND COALESCE(debit_amount, credit_amount) > 0
    AND CASE WHEN account_role IN ('processor_fee', 'dispute_fee') THEN
      pg_catalog.num_nonnulls(activity, purpose, support_condition) = 0
      AND fund_id IS NOT NULL AND donor_restriction = 'without_donor_restrictions'
    ELSE CASE account_role
      WHEN 'processor_clearing' THEN
        pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
      WHEN 'conditional_gift_liability' THEN
        activity = 'contribution' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'conditional'
      WHEN 'agent_gift_liability' THEN
        activity = 'held_for_others' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'not_applicable'
      WHEN 'promise_receivable' THEN
        activity = 'contribution' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'not_applicable'
      ELSE
        account_role IN ('contribution_income', 'refund')
        AND activity = 'contribution' AND fund_id IS NOT NULL
        AND CASE purpose
          WHEN 'gift' THEN
            donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
            AND support_condition = 'unconditional'
          WHEN 'fee_cover' THEN
            donor_restriction = 'without_donor_restrictions'
            AND support_condition = 'not_applicable'
        END
    END END) IS TRUE);

COMMENT ON COLUMN private.accounting_effect_lines.expense_function IS
  'What a cost served: program, management or fundraising. NULL on a line that is no expense (AL-3702).';
COMMENT ON COLUMN private.accounting_effect_lines.activity_region IS
  'Where the activity of a cost took place, by the regions of the IRS. NULL on a line that is no expense (AL-3702).';

ALTER TABLE private.accounting_releases
  ALTER COLUMN mapping_version DROP NOT NULL,
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check CHECK (
    holds IN ('gifts', 'refunds', 'costs')
    AND (mapping_version IS NULL) = (holds = 'costs')
    AND pg_catalog.num_nonnulls(mapping_coverage_content, mapping_coverage_sha256)
        = CASE holds WHEN 'gifts' THEN 2 ELSE 0 END);

COMMENT ON COLUMN private.accounting_releases.holds IS
  'What the release holds: gifts, refunds and their returns, or costs of the payment processor. Never two of them (AL-1091, AL-3702).';
COMMENT ON COLUMN private.accounting_releases.mapping_version IS
  'The mapping of missionaries to Funds that the release went by. NULL for costs, which use none (AL-3702).';

ALTER TABLE private.accounting_release_gifts
  ALTER COLUMN posted_gift_id DROP NOT NULL,
  ADD CONSTRAINT accounting_release_gifts_currency_fk
    FOREIGN KEY (tenant_id, posting_intent_id, currency)
    REFERENCES private.accounting_posting_intents (tenant_id, id, currency)
    ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_release_gifts.posted_gift_id IS
  'The gift that was released, or whose refund was. NULL for a cost of the payment processor (AL-3702).';

CREATE FUNCTION private.accounting_cost_fact_id(
  p_settlement_account_id UUID, p_component_id TEXT, p_revision INTEGER)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5(
    p_settlement_account_id::TEXT || '/' || p_component_id || '/' || p_revision::TEXT)::UUID;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_fact_id(UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_fact_id(UUID, TEXT, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_fact_id(UUID, TEXT, INTEGER) IS
  'The ID of one cost of the payment processor: a component of its balance at one revision. private.accounting_costs_open works out the same value for every component at once (AL-3702).';


CREATE FUNCTION private.settlement_costs_at(
  p_tenant_id UUID, p_account_id UUID, p_component_ids TEXT[], p_revisions INTEGER[])
RETURNS TABLE (
  legal_entity_id UUID,
  provider_account_id TEXT,
  livemode BOOLEAN,
  component_id TEXT,
  revision INTEGER,
  evidence_sha256 TEXT,
  provider_created_at TIMESTAMPTZ,
  balance_type TEXT,
  currency TEXT,
  source_id TEXT,
  source_kind TEXT,
  payment_intent_id TEXT,
  amount BIGINT,
  fee BIGINT,
  net BIGINT,
  fee_parts JSONB,
  class TEXT,
  state TEXT,
  cost_role TEXT,
  cost_minor BIGINT,
  ordinary_fee_minor BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH account AS MATERIALIZED (
    SELECT a.id, a.legal_entity_id, a.provider_account_id, a.livemode,
           private.settlement_debit_ids(a.id) AS transfers
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id
  ), facts AS (
    SELECT a.legal_entity_id, a.provider_account_id, a.livemode, b.*,
           private.settlement_component_class(b.type, b.reporting_category) AS class,
           a.transfers ->> b.component_id AS transfer_claim
      FROM account AS a
      CROSS JOIN ROWS FROM (
        pg_catalog.unnest(p_component_ids), pg_catalog.unnest(p_revisions)) AS wanted(id, revision)
      JOIN private.settlement_components AS b
        ON b.settlement_account_id = a.id
       AND b.component_id = wanted.id
       AND b.revision = wanted.revision
  ), checked AS (
    SELECT f.*, parts.ordinary,
           CASE
             WHEN f.from_balance IS NOT TRUE THEN 'not_read'
             WHEN f.class IS NULL THEN 'unknown_kind'
             WHEN f.transfer_claim = 'pending' THEN 'transfer_conflict'
             WHEN f.class IN ('payout', 'payout_reversal') THEN
               CASE WHEN f.fee = 0 AND f.fee_parts = '[]'::JSONB THEN 'transfer'
                    ELSE 'transfer_conflict' END
             WHEN f.transfer_claim IS NOT NULL OR f.source_kind = 'payout' THEN 'transfer_conflict'
             WHEN f.class IN ('provider_fee', 'tax') AND f.fee <> 0 THEN 'two_costs'
             WHEN parts.unknown THEN 'unknown_part'
             WHEN parts.mixed THEN 'other_currency'
             WHEN parts.repeated THEN 'repeated_part'
             WHEN parts.mixed_signs THEN 'mixed_signs'
             WHEN parts.total <> f.fee THEN 'fee_differs'
             WHEN f.class IN ('provider_fee', 'tax') AND f.amount <> 0 THEN 'cost'
             WHEN f.fee = 0 THEN 'no_cost'
             ELSE 'cost'
           END AS state
      FROM facts AS f
      CROSS JOIN LATERAL (
        SELECT COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT), 0) AS total,
               pg_catalog.bool_or(p.item ->> 'currency' <> f.currency) AS mixed,
               pg_catalog.bool_or(p.item ->> 'type' NOT IN
                 ('stripe_fee', 'tax', 'application_fee', 'payment_method_passthrough_fee', 'withheld_tax')) AS unknown,
               pg_catalog.count(*) <> pg_catalog.count(DISTINCT p.item) AS repeated,
               pg_catalog.bool_or((p.item ->> 'amount')::BIGINT < 0)
                 AND pg_catalog.bool_or((p.item ->> 'amount')::BIGINT > 0) AS mixed_signs,
               COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT)
                 FILTER (WHERE p.item ->> 'type' = 'stripe_fee'), 0) AS ordinary
          FROM pg_catalog.jsonb_array_elements(f.fee_parts) AS p(item)
      ) AS parts
  )
  SELECT e.legal_entity_id, e.provider_account_id, e.livemode,
         e.component_id, e.revision, e.evidence_sha256, e.provider_created_at,
         e.balance_type, e.currency, e.source_id, e.source_kind, e.payment_intent_id,
         e.amount, e.fee, e.net, e.fee_parts, e.class, e.state,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('dispute', 'dispute_reversal') THEN 'dispute_fee' ELSE 'processor_fee' END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('provider_fee', 'tax') THEN -e.amount ELSE e.fee END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class = 'charge' AND e.type IN ('charge', 'payment')
                 AND e.source_kind = 'charge' AND e.source_id IS NOT NULL
                 AND e.ordinary BETWEEN 1 AND e.fee
                THEN e.ordinary::BIGINT ELSE 0 END END
    FROM checked AS e
$$;
REVOKE ALL ON FUNCTION private.settlement_costs_at(UUID, UUID, TEXT[], INTEGER[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_costs_at(UUID, UUID, TEXT[], INTEGER[])
  TO tenant_guard;
COMMENT ON FUNCTION private.settlement_costs_at(UUID, UUID, TEXT[], INTEGER[]) IS
  'What components of a processor account cost at the named revisions of their evidence, or why Core can''t say. The two arrays go together, place by place (AL-1099, AL-3702).';

CREATE OR REPLACE FUNCTION private.settlement_processor_costs(p_account_id UUID, p_component_ids TEXT[])
RETURNS TABLE (
  legal_entity_id UUID,
  provider_account_id TEXT,
  livemode BOOLEAN,
  component_id TEXT,
  revision INTEGER,
  evidence_sha256 TEXT,
  provider_created_at TIMESTAMPTZ,
  balance_type TEXT,
  currency TEXT,
  source_id TEXT,
  source_kind TEXT,
  payment_intent_id TEXT,
  amount BIGINT,
  fee BIGINT,
  net BIGINT,
  fee_parts JSONB,
  class TEXT,
  state TEXT,
  cost_role TEXT,
  cost_minor BIGINT,
  ordinary_fee_minor BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.*
    FROM (
      SELECT pg_catalog.array_agg(b.component_id) AS component_ids,
             pg_catalog.array_agg(b.revision) AS revisions
        FROM (SELECT DISTINCT i.id FROM pg_catalog.unnest(p_component_ids) AS i(id)) AS wanted
        CROSS JOIN LATERAL (
          SELECT o.component_id, o.revision
            FROM private.settlement_components AS o
           WHERE o.settlement_account_id = p_account_id AND o.component_id = wanted.id
           ORDER BY (o.from_balance IS TRUE) DESC, o.revision DESC LIMIT 1
        ) AS b
    ) AS newest
    CROSS JOIN LATERAL private.settlement_costs_at(
      tenant_guard.current_tenant_id(), p_account_id, newest.component_ids, newest.revisions) AS c
$$;


-- One row per component of the entity's processor accounts whose cost isn't in the books as the
-- newest evidence has it, or that Core can't judge. Cheap for all of them at once: what it
-- lets through is a little more than what has a cost, and private.settlement_costs_at decides.
CREATE FUNCTION private.accounting_payments_decided_later(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE, p_opening_zone TEXT,
  p_component_ids TEXT[])
RETURNS TABLE (settlement_account_id UUID, component_id TEXT, decided BOOLEAN)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
  WITH charge AS MATERIALIZED (
    SELECT c.settlement_account_id AS account_id, c.component_id AS id,
           a.provider_account_id, a.livemode,
           pg_catalog.max(c.source_id) AS source_id,
           pg_catalog.max(c.payment_intent_id) AS payment_intent_id
      FROM private.settlement_accounts AS a
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND c.reporting_category = 'charge'
       AND (c.provider_created_at AT TIME ZONE p_opening_zone)::DATE < p_opening_date
       AND (p_component_ids IS NULL OR c.component_id = ANY (p_component_ids))
     GROUP BY c.settlement_account_id, c.component_id, a.provider_account_id, a.livemode
  ), failure AS MATERIALIZED (
    SELECT c.settlement_account_id AS account_id, c.source_id,
           pg_catalog.bool_or((c.provider_created_at AT TIME ZONE p_opening_zone)::DATE
             < p_opening_date) AS in_time
      FROM private.settlement_accounts AS a
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND c.reporting_category = 'charge_failure'
       AND c.source_id IN (SELECT h.source_id FROM charge AS h)
     GROUP BY 1, 2
  ), known AS (
    SELECT h.account_id, h.id, f.in_time AS failed_in_time, d.status,
           COALESCE(g.gift_date, s.gift_date) >= p_opening_date AS came_later
      FROM charge AS h
      LEFT JOIN failure AS f ON f.account_id = h.account_id AND f.source_id = h.source_id
      LEFT JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.intake_format = 'line_based'
       AND d.provider_account_ref = h.provider_account_id
       AND d.livemode = h.livemode
       AND d.stripe_payment_intent_id = h.payment_intent_id
      LEFT JOIN public.staged_gifts AS s ON s.tenant_id = d.tenant_id AND s.donation_id = d.id
      LEFT JOIN public.posted_gifts AS g ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
  )
  SELECT k.account_id, k.id, k.came_later IS TRUE OR k.failed_in_time IS NOT NULL
    FROM known AS k
   WHERE k.failed_in_time IS NOT TRUE
     AND (k.came_later
       OR k.failed_in_time IS FALSE
       OR k.came_later IS NULL AND k.status IN ('pending', 'processing'));
$$;
REVOKE ALL ON FUNCTION private.accounting_payments_decided_later(UUID, UUID, DATE, TEXT, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payments_decided_later(UUID, UUID, DATE, TEXT, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payments_decided_later(UUID, UUID, DATE, TEXT, TEXT[]) IS
  'Payments that were in the processor''s balance before the opening day and were still on their way then: decided says whether they have succeeded or failed since. The opening balances hold neither them nor their fees (AL-3702).';

CREATE FUNCTION private.accounting_costs_open(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE, p_cost_ids UUID[],
  p_after_cost_id UUID)
RETURNS TABLE (
  cost_id UUID,
  settlement_account_id UUID,
  component_id TEXT,
  revision INTEGER,
  happened_at TIMESTAMPTZ,
  happened_on DATE,
  recorded_on DATE,
  booked BIGINT,
  kept_out TEXT,
  follows BOOLEAN)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
DECLARE
  v_zone TEXT;
  v_opening_zone TEXT := private.accounting_opening_zone(
    p_tenant_id, p_legal_entity_id, p_opening_date);
  v_test_counts BOOLEAN := (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE;
BEGIN
  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  RETURN QUERY
  WITH newest AS MATERIALIZED (
    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           pg_catalog.md5(c.settlement_account_id::TEXT || '/' || c.component_id || '/'
             || c.revision::TEXT)::UUID AS id,
           c.settlement_account_id AS account_id, c.component_id AS component, c.revision AS version,
           c.amount, c.fee, c.currency, c.type,
           -- Parts of nothing cost nothing. Any other part contradicts a fee of nothing.
           c.fee = 0 AND c.fee_parts OPERATOR(pg_catalog.@?)
             '$[*] ? (@.amount != 0)'::pg_catalog.JSONPATH AS parts_without_fee,
           c.reporting_category, c.provider_created_at, c.recorded_at,
           a.livemode OR v_test_counts AS counts
      FROM private.settlement_accounts AS a
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
  ), kinds AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (SELECT DISTINCT n.type, n.reporting_category FROM newest AS n) AS k
  ), held AS MATERIALIZED (
    SELECT i.settlement_account_id AS account_id, i.component_id AS component,
           pg_catalog.sum(CASE i.source_event WHEN 'processor_cost' THEN i.amount
             ELSE -i.amount END)::BIGINT AS amount
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.component_id IS NOT NULL
     GROUP BY 1, 2
  ), later AS MATERIALIZED (
    SELECT p.settlement_account_id AS account_id, p.component_id AS component
      FROM private.accounting_payments_decided_later(
        p_tenant_id, p_legal_entity_id, p_opening_date, v_opening_zone, NULL) AS p
     WHERE p.decided
  ), waiting AS (
    SELECT n.*, COALESCE(h.amount, 0) AS booked,
           (n.provider_created_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
             AND NOT EXISTS (SELECT 1 FROM later AS l
                              WHERE l.account_id = n.account_id AND l.component = n.component)
             AS before
      FROM newest AS n
      JOIN kinds AS k
        ON k.type = n.type AND k.reporting_category = n.reporting_category
      LEFT JOIN held AS h
        ON h.account_id = n.account_id AND h.component = n.component
     WHERE CASE
             WHEN k.class IS NULL THEN TRUE
             WHEN k.class IN ('provider_fee', 'tax')
               THEN n.fee <> 0 OR -n.amount <> COALESCE(h.amount, 0)
             ELSE n.fee <> COALESCE(h.amount, 0) OR n.parts_without_fee
           END
       AND (p_cost_ids IS NULL OR n.id = ANY (p_cost_ids))
  ), after AS MATERIALIZED (
    SELECT n.provider_created_at, n.component, n.account_id
      FROM newest AS n
     WHERE n.id = p_after_cost_id
  )
  SELECT w.id, w.account_id, w.component, w.version, w.provider_created_at,
         -- On the side of the opening where the zone of the opening sees it.
         CASE WHEN w.before
           THEN LEAST((w.provider_created_at AT TIME ZONE v_zone)::DATE, p_opening_date - 1)
           ELSE GREATEST((w.provider_created_at AT TIME ZONE v_zone)::DATE, p_opening_date) END,
         (w.recorded_at AT TIME ZONE v_zone)::DATE,
         w.booked,
         CASE WHEN w.counts IS NOT TRUE THEN 'test_payment'
              WHEN w.before THEN 'cost_in_the_opening'
              WHEN w.currency <> 'usd' THEN 'cost_in_other_currency' END,
         COALESCE((w.provider_created_at, w.component COLLATE "C", w.account_id)
           > (a.provider_created_at, a.component COLLATE "C", a.account_id), TRUE)
    FROM waiting AS w
    LEFT JOIN after AS a ON TRUE;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_costs_open(UUID, UUID, DATE, UUID[], UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_costs_open(UUID, UUID, DATE, UUID[], UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_costs_open(UUID, UUID, DATE, UUID[], UUID) IS
  'Which components of the processor''s balance have a cost that the books don''t hold yet as the newest evidence has it, or that Core can''t judge; what the books hold of each; and why one is never booked. follows says whether it comes after p_after_cost_id (AL-3702).';

CREATE FUNCTION private.accounting_cost_rule_ok(p_rule JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_rule) = 'object' THEN (
           p_rule - ARRAY['fund_id', 'expense_function', 'activity_region'] = '{}'::JSONB
           AND pg_catalog.jsonb_typeof(p_rule -> 'fund_id') = 'string'
           AND p_rule ->> 'fund_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           AND pg_catalog.jsonb_typeof(p_rule -> 'expense_function') = 'string'
           AND pg_catalog.jsonb_typeof(p_rule -> 'activity_region') = 'string'
           AND pg_catalog.cardinality(private.native_expense_problems(
             'processor_fee', p_rule ->> 'expense_function', p_rule ->> 'activity_region')) = 0
         ) IS TRUE ELSE FALSE END;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_rule_ok(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_rule_ok(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_rule_ok(JSONB) IS
  'Whether an answer names a Fund, a function and a region for the costs of the payment processor, and nothing else (AL-3702).';

CREATE FUNCTION private.accounting_cost_fund_usable(
  p_tenant_id UUID, p_legal_entity_id UUID, p_rule JSONB)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.id::TEXT = p_rule ->> 'fund_id'
       AND f.is_active
       AND f.currency = 'usd'
       AND f.fund_kind <> 'missionary'
       AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover)
       AND f.restriction_class = 'unrestricted');
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB) IS
  'Whether the Fund that the rules name can bear the costs of the payment processor now: the entity''s own, open, in dollars, without a donor purpose and not a missionary''s (AL-3702).';

CREATE FUNCTION private.accounting_cost_rule_carried(
  p_tenant_id UUID, p_legal_entity_id UUID, p_content JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN private.accounting_cost_fund_usable(p_tenant_id, p_legal_entity_id, r.rule)
           THEN pg_catalog.jsonb_build_object('processor_costs', r.rule)
           ELSE '{}'::JSONB END
    FROM (SELECT p_content #> '{choices,native_books,processor_costs}' AS rule) AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB) IS
  'The answer about the costs of the payment processor that the next version of the rules starts from: the one in force, while its Fund can bear them (AL-3702).';

CREATE FUNCTION private.accounting_cost_funds(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', f.id, 'name', f.name, 'usable', u.usable)
           ORDER BY f.name COLLATE "C", f.id), '[]'::JSONB)
    FROM public.funds AS f
   CROSS JOIN LATERAL (
     SELECT private.accounting_cost_fund_usable(
              p_tenant_id, p_legal_entity_id,
              pg_catalog.jsonb_build_object('fund_id', f.id)) AS usable) AS u
   WHERE f.tenant_id = p_tenant_id
     AND f.legal_entity_id = p_legal_entity_id
     AND private.native_policy_asked(p_tenant_id, p_legal_entity_id)
     AND (u.usable OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.source_family <> 'corrections'
          AND v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}' = f.id::TEXT));
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_funds(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_funds(UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_funds(UUID, UUID) IS
  'The Funds of an entity that can bear the costs of the payment processor now, and those that a version of its rules named. Empty while nobody asks for rules of books in Asym (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_native_choices_problem(p_choices JSONB)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN 'choices_malformed'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
       WHERE given.choice <> 'processor_costs'
         AND NOT EXISTS (
         SELECT 1 FROM private.accounting_native_policy_choices() AS k
          WHERE k.choice = given.choice)
    ) THEN 'choice_unknown'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE NOT pg_catalog.jsonb_exists(p_choices, k.choice)
    ) THEN 'choice_missing'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE (CASE pg_catalog.jsonb_typeof(p_choices -> k.choice)
                WHEN 'string' THEN p_choices ->> k.choice = ANY (k.answers)
                WHEN 'number' THEN CASE k.takes
                  WHEN 'amount' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,13})$'
                  WHEN 'rate' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,3})$'
                END
              END) IS NOT TRUE
    ) THEN 'choice_answer_unknown'
    WHEN pg_catalog.jsonb_exists(p_choices, 'processor_costs')
         AND NOT private.accounting_cost_rule_ok(p_choices -> 'processor_costs')
      THEN 'choice_answer_unknown'
  END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_policy_books_problem(
  p_tenant_id UUID, p_legal_entity_id UUID, p_source_family TEXT, p_choices JSONB)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_source_family <> 'corrections' THEN COALESCE(
      private.native_policy_problem(p_tenant_id, p_legal_entity_id, p_choices),
      CASE WHEN p_choices #> '{native_books,processor_costs}' IS NOT NULL
                AND NOT private.accounting_cost_fund_usable(
                  p_tenant_id, p_legal_entity_id, p_choices #> '{native_books,processor_costs}')
        THEN 'cost_fund_not_usable' END)
    WHEN NOT private.native_policy_asked(p_tenant_id, p_legal_entity_id)
      THEN 'books_not_covered'
  END;
$$;

CREATE FUNCTION private.accounting_cost_ids(p_costs JSONB)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_costs) = 'object'
                   AND p_costs - ARRAY['cost_ids', 'treatment'] = '{}'::JSONB
                   AND pg_catalog.jsonb_typeof(p_costs -> 'cost_ids') = 'array'
                   AND COALESCE(p_costs ->> 'treatment', 'own_date')
                     IN ('own_date', 'first_open_month', 'reopen_own_month') THEN (
    SELECT CASE WHEN pg_catalog.bool_and((
                       pg_catalog.jsonb_typeof(c.cost) = 'string'
                       AND pg_catalog.pg_input_is_valid(c.cost #>> '{}', 'uuid')) IS TRUE)
                     AND pg_catalog.count(DISTINCT pg_catalog.lower(c.cost #>> '{}'))
                       = pg_catalog.count(*)
             THEN pg_catalog.array_agg(CASE
               WHEN pg_catalog.pg_input_is_valid(c.cost #>> '{}', 'uuid')
               THEN (c.cost #>> '{}')::UUID END) END
      FROM pg_catalog.jsonb_array_elements(p_costs -> 'cost_ids') AS c(cost)) END;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_ids(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_ids(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_ids(JSONB) IS
  'The costs that a request names, or NULL when it isn''t {cost_ids, treatment} with each ID once (AL-3702).';

CREATE FUNCTION private.accounting_cost_content(
  p_facts JSONB, OUT intent TEXT, OUT effect TEXT, OUT coverage TEXT)
RETURNS RECORD
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intent_sha256 TEXT;
  v_charged BOOLEAN := p_facts ->> 'event' = 'processor_cost';
BEGIN
  intent := pg_catalog.jsonb_build_object(
    'intent_version', 4,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'currency', 'usd',
    'amount', p_facts -> 'amount',
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'event', p_facts -> 'event',
      'cost_id', p_facts -> 'cost_id',
      'settlement_account_id', p_facts -> 'settlement_account_id',
      'component_id', p_facts -> 'component_id',
      'revision', p_facts -> 'revision',
      'evidence_sha256', p_facts -> 'evidence_sha256',
      'class', p_facts -> 'class'),
    'cost', pg_catalog.jsonb_build_object(
      'whole', p_facts -> 'whole',
      'booked_before', p_facts -> 'booked_before'),
    'dates', pg_catalog.jsonb_build_object(
      'source_effective_date', p_facts -> 'happened_on',
      'discovery_date', p_facts -> 'recorded_on',
      'accounting_date', p_facts -> 'accounting_date',
      'provider_posting_date', NULL,
      'month_state', p_facts -> 'month_state'),
    'treatment', p_facts -> 'treatment',
    'correction_rules', p_facts -> 'correction_rules',
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version',
      'sha256', p_facts -> 'policy_sha256',
      'rules_version', p_facts -> 'rules_version')
  )::TEXT;
  v_intent_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex');

  effect := pg_catalog.jsonb_build_object(
    'builder_version', 4,
    'destination', 'core_ledger',
    'intent_sha256', v_intent_sha256,
    'currency', 'usd',
    'lines', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'line_key', l.line_key,
                 'side', CASE WHEN v_charged = (l.ordinal = 1) THEN 'debit' ELSE 'credit' END,
                 'amount', p_facts -> 'amount',
                 'account_role', l.account_role,
                 'activity', NULL,
                 'purpose', NULL,
                 'fund_id', p_facts -> 'fund_id',
                 'missionary_id', NULL,
                 'donor_restriction', l.donor_restriction,
                 'support_condition', NULL,
                 'expense_function', CASE WHEN l.ordinal = 1 THEN p_facts -> 'expense_function' END,
                 'activity_region', CASE WHEN l.ordinal = 1 THEN p_facts -> 'activity_region' END)
               ORDER BY l.ordinal)
        FROM (VALUES
          (1, 'cost', p_facts ->> 'role', 'without_donor_restrictions'),
          (2, 'processor', 'processor_clearing', NULL)
        ) AS l(ordinal, line_key, account_role, donor_restriction))
  )::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 3,
    'intent_sha256', v_intent_sha256,
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', 'usd',
    'amount', p_facts -> 'amount',
    'units', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'cost_id', p_facts -> 'cost_id',
      'amount', p_facts -> 'amount',
      'disposition', 'included',
      'exclusion_reason', NULL,
      'covered_by_ordinal', 1))
  )::TEXT;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_content(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_content(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_content(JSONB) IS
  'The one compiler for a cost of the payment processor: the texts of its intent, its two lines and their coverage (AL-3702).';


CREATE FUNCTION private.accounting_cost_first(
  p_tenant_id UUID, p_settlement_account_id UUID, p_component_id TEXT, p_before_revision INTEGER)
RETURNS TABLE (
  booked BIGINT,
  account_role TEXT,
  fund_id UUID,
  expense_function TEXT,
  activity_region TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (pg_catalog.sum(CASE i.source_event WHEN 'processor_cost' THEN i.amount ELSE -i.amount END)
            OVER ())::BIGINT,
         l.account_role, l.fund_id, l.expense_function, l.activity_region
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id AND l.ordinal = 1
   WHERE i.tenant_id = p_tenant_id
     AND i.settlement_account_id = p_settlement_account_id
     AND i.component_id = p_component_id
     AND i.source_revision < p_before_revision
   ORDER BY i.source_revision
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_first(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_first(UUID, UUID, TEXT, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_first(UUID, UUID, TEXT, INTEGER) IS
  'What the books hold of a component of the processor''s balance before a revision, and the account, Fund, function and region of its first entry, which every later difference keeps (AL-3702).';


CREATE FUNCTION private.accounting_month_decision(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_native_preparation BIGINT,
  p_from DATE,
  p_last_recorded_on DATE,
  p_fact TEXT,
  p_treatment TEXT,
  p_reason TEXT,
  OUT decision JSONB,
  OUT corrections JSONB,
  OUT correction_version BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT,
  OUT shared_date DATE
)
RETURNS RECORD
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month DATE := pg_catalog.date_trunc('month', p_from::TIMESTAMP)::DATE;
  v_treatment TEXT;
  v_answer JSONB;
BEGIN
  IF private.native_period_state(
       p_tenant_id, p_legal_entity_id, p_native_preparation, v_month) = 'open' THEN
    decision := pg_catalog.jsonb_build_object(
      'state', 'ready', 'reason', NULL, 'treatment', 'own_date',
      'treatments', pg_catalog.jsonb_build_array('own_date'), 'first_open_month', NULL);
    period_start := v_month;
  ELSE
    -- What the reviewer chose may have stopped being a choice: then it is asked anew.
    FOR v_treatment IN
      SELECT t.treatment
        FROM (VALUES (1, p_treatment), (2, NULL)) AS t(place, treatment)
       ORDER BY t.place
    LOOP
      v_answer := private.correction_policy_evaluation(
        p_tenant_id, p_legal_entity_id, 'late_first_booking', NULL, p_from,
        GREATEST(p_from, p_last_recorded_on),
        NULL, NULL, v_treatment, COALESCE(p_reason, 'asked in a review'), p_person);
      EXIT WHEN v_answer ->> 'because' IS DISTINCT FROM 'treatment_not_permitted';
    END LOOP;

    correction_version := (v_answer ->> 'policy_version')::BIGINT;
    corrections := CASE WHEN correction_version IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'version', v_answer -> 'policy_version', 'sha256', v_answer -> 'content_sha256') END;
    decision := pg_catalog.jsonb_build_object(
      'state', CASE v_answer ->> 'status'
        WHEN 'recommended' THEN 'ready' WHEN 'chosen' THEN 'ready' WHEN 'choose' THEN 'choose'
        ELSE 'waits' END,
      'reason', CASE v_answer ->> 'status'
        WHEN 'recommended' THEN NULL
        WHEN 'chosen' THEN NULL
        WHEN 'not_confirmed' THEN 'correction_rules_not_confirmed'
        WHEN 'refused' THEN CASE v_answer ->> 'because'
          WHEN 'permission_needed' THEN 'choice_needs_permission'
          WHEN 'person_needed' THEN 'choice_needs_permission'
          ELSE p_fact || '_date_not_usable' END
        ELSE v_answer ->> 'because' END,
      'treatment', v_answer -> 'treatment',
      'treatments', COALESCE(v_answer -> 'treatments', '[]'::JSONB),
      'first_open_month', v_answer -> 'first_open_month');

    IF decision ->> 'state' = 'ready' THEN
      period_start := pg_catalog.date_trunc(
        'month', (v_answer ->> 'accounting_effective_date')::TIMESTAMP)::DATE;
      -- In its own month each fact keeps its own day; in a later one they share the first.
      shared_date := CASE WHEN v_answer ->> 'treatment' <> 'own_date'
        THEN (v_answer ->> 'accounting_effective_date')::DATE END;
    END IF;
  END IF;

  period_state := CASE WHEN period_start IS NOT NULL THEN private.native_period_state(
    p_tenant_id, p_legal_entity_id, p_native_preparation, period_start) END;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_month_decision(UUID, UUID, tenant_guard.command_context, BIGINT, DATE, DATE, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_month_decision(UUID, UUID, tenant_guard.command_context, BIGINT, DATE, DATE, TEXT, TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_month_decision(UUID, UUID, tenant_guard.command_context, BIGINT, DATE, DATE, TEXT, TEXT, TEXT) IS
  'Where the facts of one month go in the books: each on its own day while the month is open, otherwise what the confirmed correction rules answer once for all of them (AL-3702).';

CREATE FUNCTION private.accounting_review_accounts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_intents JSONB,
  OUT accounts JSONB, OUT blocks JSONB)
RETURNS RECORD
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
BEGIN
  accounts := '[]';
  blocks := '[]';

  FOR v_account IN
    SELECT r.account_role, a.account_id, c.number, c.name,
           CASE WHEN a.waits_for = ARRAY['foreign_activity_location']
             THEN 'activity_rule_not_decided' ELSE a.status END AS status
      FROM (
        SELECT l.account_role, pg_catalog.bool_or(l.activity_region <> 'united_states') AS abroad
          FROM pg_catalog.jsonb_array_elements(p_intents) AS i(intent),
               LATERAL pg_catalog.jsonb_to_recordset(
                 (i.intent ->> 'effect')::JSONB -> 'lines') AS l(
                   account_role TEXT, activity_region TEXT)
         GROUP BY l.account_role
      ) AS r
     CROSS JOIN LATERAL private.native_posting_admission(
             p_tenant_id, p_legal_entity_id, r.account_role, NULL, FALSE,
             CASE WHEN r.abroad THEN ARRAY['foreign_activity_location']
               ELSE ARRAY[]::TEXT[] END) AS a
      LEFT JOIN private.accounting_accounts AS c
        ON c.tenant_id = p_tenant_id AND c.account_id = a.account_id
     ORDER BY r.account_role COLLATE "C"
  LOOP
    IF v_account.status = 'admitted' THEN
      accounts := accounts || pg_catalog.jsonb_build_object(
        'role', v_account.account_role, 'account_id', v_account.account_id,
        'number', v_account.number, 'name', v_account.name);
    ELSIF v_account.status IN ('policy_choice_not_decided', 'activity_rule_not_decided') THEN
      IF NOT blocks @> pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('reason', v_account.status)) THEN
        blocks := blocks || pg_catalog.jsonb_build_object(
          'cause', 'policy_choice', 'reason', v_account.status);
      END IF;
    ELSE
      blocks := blocks || pg_catalog.jsonb_build_object(
        'cause', 'account', 'reason', v_account.status, 'role', v_account.account_role);
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_review_accounts(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_review_accounts(UUID, UUID, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_review_accounts(UUID, UUID, JSONB) IS
  'The accounts that the entries of a review use, and why one can''t take them now (AL-3702).';

CREATE FUNCTION private.accounting_review_lines(p_intents JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', NULL,
             'amount', s.amount)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id), '[]'::JSONB)
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction,
             pg_catalog.sum(l.amount)::BIGINT AS amount
        FROM pg_catalog.jsonb_array_elements(p_intents) AS i(intent),
             LATERAL pg_catalog.jsonb_to_recordset(
               (i.intent ->> 'effect')::JSONB -> 'lines') AS l(
                 side TEXT, amount BIGINT, account_role TEXT, fund_id UUID, donor_restriction TEXT)
       GROUP BY 1, 2, 3, 4
    ) AS s;
$$;
REVOKE ALL ON FUNCTION private.accounting_review_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_review_lines(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_review_lines(JSONB) IS
  'What the entries of a review add up to, by side, account and Fund, in the order of private.accounting_release_lines (AL-3702).';

CREATE FUNCTION private.accounting_review_recorded(
  p_tenant_id UUID, p_lines JSONB, p_accounts JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           s.line || pg_catalog.jsonb_build_object(
             'account', (
               SELECT a.account OPERATOR(pg_catalog.-) 'role'
                 FROM pg_catalog.jsonb_array_elements(p_accounts) AS a(account)
                WHERE a.account ->> 'role' = s.line ->> 'role'),
             'fund_name', f.name)
           ORDER BY s.place), '[]'::JSONB)
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS s(line, place)
    LEFT JOIN public.funds AS f
      ON f.tenant_id = p_tenant_id AND f.id = (s.line ->> 'fund_id')::UUID;
$$;
REVOKE ALL ON FUNCTION private.accounting_review_recorded(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_review_recorded(UUID, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_review_recorded(UUID, JSONB, JSONB) IS
  'The lines of a review as a person reads them, each with its account and the name of its Fund (AL-3702).';

CREATE FUNCTION private.accounting_cost_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_month_start DATE,
  p_after_cost_id UUID,
  p_cost_ids UUID[],
  p_treatment TEXT,
  p_reason TEXT,
  OUT blocks JSONB,
  OUT costs JSONB,
  OUT recorded JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT correction_version BIGINT,
  OUT mapping_version BIGINT,
  OUT native_preparation BIGINT,
  OUT opening_date DATE,
  OUT in_the_opening BIGINT,
  OUT in_other_currency BIGINT,
  OUT month_start DATE,
  OUT months JSONB,
  OUT period_start DATE,
  OUT period_state TEXT,
  OUT decision JSONB,
  OUT intents JSONB,
  OUT stopped_by TEXT,
  OUT next_after UUID
)
RETURNS RECORD
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_policy RECORD;
  v_rule JSONB;
  v_rules_problem TEXT;
  v_reason TEXT;
  v_page JSONB;
  v_month RECORD;
  v_cost RECORD;
  v_whole BIGINT;
  v_amount BIGINT;
  v_event TEXT;
  v_role TEXT;
  v_state TEXT;
  v_facts JSONB;
  v_text RECORD;
  v_accounts RECORD;
  v_lines JSONB;
BEGIN
  blocks := '[]';
  costs := '[]';
  intents := '[]';
  recorded := '[]';
  months := '[]';

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted');

  SELECT p.preparation, p.opening_date
    INTO native_preparation, opening_date
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = b.native_preparation
   WHERE b.state = 'native';

  IF native_preparation IS NULL THEN
    blocks := '[{"cause": "period", "reason": "books_not_native"}]';
    RETURN;
  END IF;

  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
  v_rule := v_policy.content #> '{choices,native_books,processor_costs}';
  v_rules_problem := CASE
    WHEN v_policy.status <> 'confirmed' THEN v_policy.status
    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5')) IS NOT TRUE THEN 'rules_unsupported'
    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_rule IS NULL THEN 'cost_fund_missing'
    WHEN (v_policy.content #>> '{events,processor_cost,accounting_date}'
            = 'own_day_or_correction_rules'
          AND v_policy.content #>> '{events,processor_cost_returned,undoes}'
            = 'processor_cost') IS NOT TRUE THEN 'rules_unsupported'
    WHEN NOT private.accounting_cost_fund_usable(p_tenant_id, p_legal_entity_id, v_rule)
      THEN 'cost_fund_not_usable'
  END;
  v_reason := private.native_books_hold(p_tenant_id, p_legal_entity_id, native_preparation);

  IF v_reason IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object('cause', 'period', 'reason', v_reason);
  END IF;

  IF v_rules_problem IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'policy', 'reason', v_rules_problem);
  END IF;

  WITH waiting AS MATERIALIZED (
    SELECT o.*, pg_catalog.date_trunc('month', o.happened_on::TIMESTAMP)::DATE AS month
      FROM private.accounting_costs_open(
        p_tenant_id, p_legal_entity_id, opening_date, p_cost_ids, p_after_cost_id) AS o
  ), counted AS MATERIALIZED (
    SELECT w.month, pg_catalog.count(*) AS costs
      FROM waiting AS w
     WHERE w.kept_out IS NULL
     GROUP BY w.month
  ), chosen AS MATERIALIZED (
    SELECT COALESCE(pg_catalog.min(c.month) FILTER (WHERE c.month = p_month_start),
                    pg_catalog.min(c.month)) AS month
      FROM counted AS c
  )
  SELECT (SELECT pg_catalog.count(*) FROM waiting AS w WHERE w.kept_out = 'cost_in_the_opening'),
         (SELECT pg_catalog.count(*) FROM waiting AS w WHERE w.kept_out = 'cost_in_other_currency'),
         (SELECT c.month FROM chosen AS c),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'month_start', c.month,
                     'state', private.native_period_state(
                       p_tenant_id, p_legal_entity_id, native_preparation, c.month),
                     'costs', c.costs)
                   ORDER BY c.month), '[]'::JSONB)
            FROM counted AS c),
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.place), '[]'::JSONB)
            FROM (
              SELECT w.cost_id, w.settlement_account_id, w.component_id, w.revision, w.happened_on,
                     w.recorded_on, w.booked, pg_catalog.row_number() OVER (
                       ORDER BY w.happened_at, w.component_id COLLATE "C",
                                w.settlement_account_id) AS place
                FROM waiting AS w
                JOIN chosen AS c ON c.month = w.month
               WHERE w.kept_out IS NULL
                 AND (w.follows OR p_month_start IS DISTINCT FROM c.month)
               ORDER BY place
               LIMIT private.accounting_release_limit() + 1
            ) AS p)
    INTO in_the_opening, in_other_currency, month_start, months, v_page;

  IF month_start IS NULL THEN
    RETURN;
  END IF;

  IF pg_catalog.jsonb_array_length(v_page) > private.accounting_release_limit() THEN
    stopped_by := 'costs';
    v_page := v_page - private.accounting_release_limit();
    next_after := (v_page -> -1 ->> 'cost_id')::UUID;
  END IF;

  -- What the reviewer chose holds for the month they saw.
  SELECT * INTO v_month
    FROM private.accounting_month_decision(
      p_tenant_id, p_legal_entity_id, p_person, native_preparation,
      GREATEST(month_start, opening_date), (
        SELECT pg_catalog.max((g.cost ->> 'recorded_on')::DATE)
          FROM pg_catalog.jsonb_array_elements(v_page) AS g(cost)),
      'cost', CASE WHEN p_cost_ids IS NOT NULL OR p_month_start = month_start
        THEN p_treatment END, p_reason);
  decision := v_month.decision;
  correction_version := v_month.correction_version;
  period_start := v_month.period_start;
  period_state := v_month.period_state;

  FOR v_cost IN
    WITH page AS MATERIALIZED (
      SELECT g.*
        FROM pg_catalog.jsonb_to_recordset(v_page) AS g(
               cost_id UUID, settlement_account_id UUID, component_id TEXT, revision INTEGER,
               happened_on DATE, recorded_on DATE, booked BIGINT, place BIGINT)
    ), asked AS MATERIALIZED (
      SELECT g.settlement_account_id,
             pg_catalog.array_agg(g.component_id ORDER BY g.place) AS component_ids,
             pg_catalog.array_agg(g.revision ORDER BY g.place) AS revisions
        FROM page AS g
       GROUP BY g.settlement_account_id
    )
    SELECT g.*, e.class, e.state, e.cost_role, e.cost_minor, e.evidence_sha256, e.source_id,
           e.source_kind, f.account_role AS first_role, f.fund_id AS first_fund_id,
           f.expense_function AS first_function, f.activity_region AS first_region
      FROM asked AS a
     CROSS JOIN LATERAL private.settlement_costs_at(
             p_tenant_id, a.settlement_account_id, a.component_ids, a.revisions) AS e
      JOIN page AS g
        ON g.settlement_account_id = a.settlement_account_id AND g.component_id = e.component_id
      LEFT JOIN LATERAL private.accounting_cost_first(
             p_tenant_id, g.settlement_account_id, g.component_id, g.revision) AS f ON TRUE
     ORDER BY g.place
  LOOP
    v_whole := CASE WHEN v_cost.state = 'cost' THEN v_cost.cost_minor
                    WHEN v_cost.state IN ('no_cost', 'transfer') THEN 0 END;
    v_amount := v_whole - v_cost.booked;
    CONTINUE WHEN v_amount = 0;

    v_event := CASE WHEN v_amount > 0 THEN 'processor_cost'
                    WHEN v_amount < 0 THEN 'processor_cost_returned' END;
    v_role := COALESCE(v_cost.first_role, v_cost.cost_role);
    v_reason := NULL;

    IF v_whole IS NULL THEN
      v_state := 'waits';
      v_reason := 'cost_' || v_cost.state;
    ELSIF decision ->> 'state' <> 'ready' THEN
      v_state := decision ->> 'state';
      v_reason := decision ->> 'reason';
    ELSIF v_rules_problem IS NOT NULL THEN
      v_state := 'held';
    ELSE
      v_state := 'in';
    END IF;

    v_facts := pg_catalog.jsonb_build_object(
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'cost_id', v_cost.cost_id,
      'settlement_account_id', v_cost.settlement_account_id,
      'component_id', v_cost.component_id,
      'revision', v_cost.revision,
      'evidence_sha256', v_cost.evidence_sha256,
      'class', v_cost.class,
      'event', v_event,
      'amount', pg_catalog.abs(v_amount),
      'whole', v_whole,
      'booked_before', v_cost.booked,
      'happened_on', v_cost.happened_on,
      'recorded_on', v_cost.recorded_on,
      'accounting_date', CASE WHEN v_state IN ('in', 'held')
        THEN COALESCE(v_month.shared_date, v_cost.happened_on) END,
      'month_state', period_state,
      'treatment', decision -> 'treatment',
      'correction_rules', v_month.corrections,
      'policy_version', v_policy.policy_version,
      'policy_sha256', v_policy.content_sha256,
      'rules_version', v_policy.content -> 'rules_version',
      'role', v_role,
      'fund_id', COALESCE(v_cost.first_fund_id::TEXT, v_rule ->> 'fund_id'),
      'expense_function', COALESCE(v_cost.first_function, v_rule ->> 'expense_function'),
      'activity_region', COALESCE(v_cost.first_region, v_rule ->> 'activity_region'));

    costs := costs || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'cost_id', v_cost.cost_id,
      'component_id', v_cost.component_id,
      'source_id', v_cost.source_id,
      'source_kind', v_cost.source_kind,
      'class', v_cost.class,
      'event', v_event,
      'role', v_role,
      'amount', pg_catalog.abs(v_amount),
      'whole', v_whole,
      'booked_before', v_cost.booked,
      'state', v_state,
      'reason', v_reason,
      'happened_on', v_cost.happened_on,
      'recorded_on', v_cost.recorded_on,
      'accounting_date', v_facts -> 'accounting_date'));

    IF v_state = 'in' THEN
      SELECT * INTO v_text FROM private.accounting_cost_content(v_facts);

      intents := intents || pg_catalog.jsonb_build_object(
        'cost_id', v_cost.cost_id,
        'settlement_account_id', v_cost.settlement_account_id,
        'component_id', v_cost.component_id,
        'revision', v_cost.revision,
        'event', v_event,
        'amount', pg_catalog.abs(v_amount),
        'accounting_date', v_facts -> 'accounting_date',
        'intent', v_text.intent,
        'effect', v_text.effect,
        'coverage', v_text.coverage);
    END IF;
  END LOOP;

  SELECT * INTO v_accounts
    FROM private.accounting_review_accounts(p_tenant_id, p_legal_entity_id, intents);
  blocks := blocks || v_accounts.blocks;
  v_lines := private.accounting_review_lines(intents);
  recorded := private.accounting_review_recorded(p_tenant_id, v_lines, v_accounts.accounts);

  IF intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'review_version', 3,
           'holds', 'costs',
           'tenant_id', p_tenant_id,
           'legal_entity_id', p_legal_entity_id,
           'destination', pg_catalog.jsonb_build_object(
             'kind', 'core_ledger', 'native_preparation', native_preparation),
           'policy', pg_catalog.jsonb_build_object(
             'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
           'correction_rules', v_month.corrections,
           'source_month', month_start,
           'treatment', decision -> 'treatment',
           'period', pg_catalog.jsonb_build_object('start', period_start, 'state', period_state),
           'currency', 'usd',
           'accounts', v_accounts.accounts,
           'costs', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'cost_id', i.intent -> 'cost_id',
               'settlement_account_id', i.intent -> 'settlement_account_id',
               'component_id', i.intent -> 'component_id',
               'revision', i.intent -> 'revision',
               'event', i.intent -> 'event',
               'amount', i.intent -> 'amount',
               'accounting_date', i.intent -> 'accounting_date',
               'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
               'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
             ORDER BY i.place),
           'lines', v_lines,
           'totals', pg_catalog.jsonb_build_object(
             'costs', pg_catalog.count(*),
             'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT),
             'charged', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'processor_cost'), 0),
             'returned', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'processor_cost_returned'), 0)))::TEXT
    INTO content
    FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place);
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT) IS
  'The next costs of the payment processor of one month, or the ones named, with what a release would record and its text. The review and the command read the same function. A cost that can''t be booked says why (AL-3702).';

CREATE FUNCTION private.accounting_store_cost(
  p_tenant_id UUID, p_legal_entity_id UUID, p_policy_version BIGINT, p_policy_sha256 TEXT,
  p_cost JSONB, p_command_id UUID)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stored private.accounting_posting_intents;
BEGIN
  INSERT INTO private.accounting_posting_intents (
    tenant_id, legal_entity_id, source_family, contract_version, source_event, source_fact_id,
    settlement_account_id, component_id, source_revision, currency, amount, accounting_date,
    policy_version, policy_sha256, intent_content, intent_sha256, effect_content, effect_sha256,
    coverage_content, coverage_sha256, command_id
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, p_cost ->> 'event',
    (p_cost ->> 'cost_id')::UUID, (p_cost ->> 'settlement_account_id')::UUID,
    p_cost ->> 'component_id', (p_cost ->> 'revision')::INTEGER, 'usd',
    (p_cost ->> 'amount')::BIGINT, (p_cost ->> 'accounting_date')::DATE,
    p_policy_version, p_policy_sha256,
    p_cost ->> 'intent',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_cost ->> 'intent', 'UTF8')), 'hex'),
    p_cost ->> 'effect',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_cost ->> 'effect', 'UTF8')), 'hex'),
    p_cost ->> 'coverage',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_cost ->> 'coverage', 'UTF8')), 'hex'),
    p_command_id
  )
  RETURNING * INTO v_stored;

  INSERT INTO private.accounting_effect_lines (
    tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount,
    credit_amount, fund_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_stored.id, l.ordinal, l.line_key, v_stored.currency, l.account_role,
         CASE WHEN l.side = 'debit' THEN l.amount END,
         CASE WHEN l.side = 'credit' THEN l.amount END,
         l.fund_id, l.donor_restriction, l.expense_function, l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_stored.effect_content::JSONB -> 'lines') AS l(
      ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT, fund_id UUID,
      donor_restriction TEXT, expense_function TEXT, activity_region TEXT);

  RETURN v_stored.id;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_store_cost(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_cost(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_cost(UUID, UUID, BIGINT, TEXT, JSONB, UUID) IS
  'Stores the intent and the two lines of one cost of the payment processor. The deferred checks prove it against the evidence when the transaction commits (AL-3702).';


CREATE FUNCTION private.accounting_effect_lines_shown(p_tenant_id UUID, p_posting_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'line_key', l.line_key,
             'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
             'amount', COALESCE(l.debit_amount, l.credit_amount),
             'account_role', l.account_role,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition,
             'expense_function', l.expense_function,
             'activity_region', l.activity_region)
           ORDER BY l.ordinal)
    FROM private.accounting_effect_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.posting_intent_id = p_posting_intent_id;
$$;
REVOKE ALL ON FUNCTION private.accounting_effect_lines_shown(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_effect_lines_shown(UUID, UUID) IS
  'The stored lines of an intent in the form that the text of its effect has (AL-3702).';

CREATE FUNCTION private.accounting_cost_complete(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intent JSONB := (p_intent).intent_content::JSONB;
  v_effect JSONB := (p_intent).effect_content::JSONB;
  v_coverage JSONB := (p_intent).coverage_content::JSONB;
  v_opening DATE;
  v_opening_zone TEXT;
  v_cost RECORD;
  v_first RECORD;
  v_rule JSONB;
  v_whole BIGINT;
  v_change BIGINT;
  v_day DATE;
BEGIN
  SELECT p.opening_date,
         private.accounting_opening_zone(
           (p_intent).tenant_id, (p_intent).legal_entity_id, p.opening_date)
    INTO v_opening, v_opening_zone
    FROM private.accounting_books_state((p_intent).tenant_id, (p_intent).legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = (p_intent).tenant_id
     AND p.legal_entity_id = (p_intent).legal_entity_id
     AND p.preparation = b.native_preparation;

  SELECT e.*, COALESCE(le.tax_time_zone, 'UTC') AS zone, c.recorded_at
    INTO v_cost
    FROM private.settlement_costs_at(
           (p_intent).tenant_id, (p_intent).settlement_account_id,
           ARRAY[(p_intent).component_id], ARRAY[(p_intent).source_revision]) AS e
    JOIN private.settlement_components AS c
      ON c.settlement_account_id = (p_intent).settlement_account_id
     AND c.component_id = e.component_id
     AND c.revision = e.revision
    JOIN public.legal_entities AS le
      ON le.tenant_id = (p_intent).tenant_id AND le.id = (p_intent).legal_entity_id;

  SELECT * INTO v_first
    FROM private.accounting_cost_first(
      (p_intent).tenant_id, (p_intent).settlement_account_id, (p_intent).component_id,
      (p_intent).source_revision);

  SELECT v.content::JSONB #> '{choices,native_books,processor_costs}' INTO v_rule
    FROM private.accounting_policy_versions AS v
   WHERE v.tenant_id = (p_intent).tenant_id
     AND v.legal_entity_id = (p_intent).legal_entity_id
     AND v.source_family = (p_intent).source_family
     AND v.version = (p_intent).policy_version
     AND v.content_sha256 = (p_intent).policy_sha256;

  v_whole := CASE WHEN v_cost.state = 'cost' THEN v_cost.cost_minor
                  WHEN v_cost.state IN ('no_cost', 'transfer') THEN 0 END;
  v_change := v_whole - COALESCE(v_first.booked, 0);
  v_day := GREATEST((v_cost.provider_created_at AT TIME ZONE v_cost.zone)::DATE, v_opening);

  RETURN (
    v_cost.legal_entity_id = (p_intent).legal_entity_id
    AND v_cost.currency = (p_intent).currency
    AND (p_intent).source_fact_id = private.accounting_cost_fact_id(
      (p_intent).settlement_account_id, (p_intent).component_id, (p_intent).source_revision)
    AND v_change <> 0
    AND (p_intent).amount = pg_catalog.abs(v_change)
    AND (p_intent).source_event
      = CASE WHEN v_change > 0 THEN 'processor_cost' ELSE 'processor_cost_returned' END
    -- An older revision never comes after a newer one: it would undo it.
    AND NOT EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = (p_intent).tenant_id
         AND i.settlement_account_id = (p_intent).settlement_account_id
         AND i.component_id = (p_intent).component_id
         AND i.source_revision >= (p_intent).source_revision
         AND i.id <> (p_intent).id)
    AND ((v_cost.provider_created_at AT TIME ZONE v_opening_zone)::DATE >= v_opening
         OR EXISTS (
           SELECT 1 FROM private.accounting_payments_decided_later(
             (p_intent).tenant_id, (p_intent).legal_entity_id, v_opening, v_opening_zone,
             ARRAY[(p_intent).component_id]) AS l
            WHERE l.settlement_account_id = (p_intent).settlement_account_id AND l.decided))
    AND v_rule IS NOT NULL
    AND CASE v_intent ->> 'treatment'
          WHEN 'own_date' THEN (p_intent).accounting_date = v_day
          WHEN 'first_open_month' THEN (p_intent).accounting_date > v_day
            AND EXTRACT(DAY FROM (p_intent).accounting_date) = 1
        END
    -- Only a cost in an open month, on its own day, goes without correction rules.
    AND CASE WHEN v_intent -> 'correction_rules' = 'null'::JSONB
          THEN v_intent ->> 'treatment' = 'own_date'
            AND v_intent #>> '{dates,month_state}' = 'open'
          ELSE EXISTS (
            SELECT 1 FROM private.accounting_policy_versions AS v
             WHERE v.tenant_id = (p_intent).tenant_id
               AND v.legal_entity_id = (p_intent).legal_entity_id
               AND v.source_family = 'corrections'
               AND v.version = (v_intent #>> '{correction_rules,version}')::BIGINT
               AND v.content_sha256 = v_intent #>> '{correction_rules,sha256}') END
    AND v_intent @> pg_catalog.jsonb_build_object(
      'intent_version', 4,
      'tenant_id', (p_intent).tenant_id,
      'legal_entity_id', (p_intent).legal_entity_id,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'source', pg_catalog.jsonb_build_object(
        'family', (p_intent).source_family,
        'contract_version', (p_intent).contract_version,
        'event', (p_intent).source_event,
        'cost_id', (p_intent).source_fact_id,
        'settlement_account_id', (p_intent).settlement_account_id,
        'component_id', (p_intent).component_id,
        'revision', (p_intent).source_revision,
        'evidence_sha256', v_cost.evidence_sha256,
        'class', v_cost.class),
      'cost', pg_catalog.jsonb_build_object(
        'whole', v_whole, 'booked_before', COALESCE(v_first.booked, 0)),
      'dates', pg_catalog.jsonb_build_object(
        'source_effective_date', v_day,
        'discovery_date', (v_cost.recorded_at AT TIME ZONE v_cost.zone)::DATE,
        'accounting_date', (p_intent).accounting_date,
        'provider_posting_date', NULL),
      'policy', pg_catalog.jsonb_build_object(
        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND v_effect @> pg_catalog.jsonb_build_object(
      'builder_version', 4,
      'destination', 'core_ledger',
      'intent_sha256', (p_intent).intent_sha256,
      'currency', (p_intent).currency)
    AND v_coverage = pg_catalog.jsonb_build_object(
      'builder_version', 3,
      'intent_sha256', (p_intent).intent_sha256,
      'effect_sha256', (p_intent).effect_sha256,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'units', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'cost_id', (p_intent).source_fact_id,
        'amount', (p_intent).amount,
        'disposition', 'included',
        'exclusion_reason', NULL,
        'covered_by_ordinal', 1)))
    AND v_effect -> 'lines'
      = private.accounting_effect_lines_shown((p_intent).tenant_id, (p_intent).id)
    -- Two lines: the expense where the rules or the first entry put it, and the processor's
    -- money in the same Fund on the other side.
    AND (
      SELECT pg_catalog.array_agg(l.ordinal ORDER BY l.ordinal) = ARRAY[1, 2]
             AND pg_catalog.bool_and((
               l.fund_id::TEXT = COALESCE(v_first.fund_id::TEXT, v_rule ->> 'fund_id')
               AND COALESCE(l.debit_amount, l.credit_amount) = (p_intent).amount
               AND (l.debit_amount IS NOT NULL) = ((v_change > 0) = (l.ordinal = 1))
               AND CASE l.ordinal
                 WHEN 1 THEN
                   (l.account_role, l.expense_function, l.activity_region)
                     = (COALESCE(v_first.account_role, v_cost.cost_role),
                        COALESCE(v_first.expense_function, v_rule ->> 'expense_function'),
                        COALESCE(v_first.activity_region, v_rule ->> 'activity_region'))
                 ELSE l.account_role = 'processor_clearing' END) IS TRUE)
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    AND NOT EXISTS (
      SELECT 1 FROM private.accounting_coverage_units AS u
       WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id)
  ) IS TRUE;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_complete(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_complete(private.accounting_posting_intents) IS
  'Whether the stored intent of a cost says what the processor''s evidence, the entries before it and the confirmed rules say, in its columns, its texts and its lines. Asked at commit (AL-3702).';

CREATE FUNCTION private.accounting_cost_release_complete(p_release private.accounting_releases)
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
  )
  SELECT (
    (SELECT pg_catalog.count(*) = (p_release).gift_count
            AND pg_catalog.max(b.ordinal) = (p_release).gift_count
            AND pg_catalog.sum(b.amount) = (p_release).amount
            AND pg_catalog.bool_and((
              b.component_id IS NOT NULL
              AND b.gift IS NULL
              AND (b.legal_entity_id, b.currency, b.admitted_at, b.source_family, b.policy_version)
                = ((p_release).legal_entity_id, (p_release).currency, (p_release).released_at,
                   (p_release).source_family, (p_release).policy_version)
              AND pg_catalog.date_trunc('month', b.accounting_date::TIMESTAMP)::DATE
                = (p_release).period_start
              AND pg_catalog.date_trunc(
                    'month', (b.text #>> '{dates,source_effective_date}')::TIMESTAMP)::DATE::TEXT
                = r.content ->> 'source_month'
              AND b.text -> 'treatment' = r.content -> 'treatment'
              AND b.text -> 'correction_rules' = r.content -> 'correction_rules'
              AND b.text #> '{dates,month_state}' = r.content #> '{period,state}') IS TRUE)
            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'cost_id', b.source_fact_id,
                'settlement_account_id', b.settlement_account_id,
                'component_id', b.component_id,
                'revision', b.source_revision,
                'event', b.source_event,
                'amount', b.amount,
                'accounting_date', b.accounting_date,
                'intent_sha256', b.intent_sha256,
                'effect_sha256', b.effect_sha256)
              ORDER BY b.ordinal) = r.content -> 'costs'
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
      'review_version', 3,
      'holds', 'costs',
      'tenant_id', (p_release).tenant_id,
      'legal_entity_id', (p_release).legal_entity_id,
      'destination', pg_catalog.jsonb_build_object(
        'kind', (p_release).destination, 'native_preparation', (p_release).native_preparation),
      'policy', pg_catalog.jsonb_build_object('version', (p_release).policy_version),
      'period', pg_catalog.jsonb_build_object('start', (p_release).period_start),
      'currency', (p_release).currency,
      'totals', pg_catalog.jsonb_build_object(
        'costs', (p_release).gift_count,
        'amount', (p_release).amount,
        'charged', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'processor_cost'),
        'returned', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'processor_cost_returned')))
    AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
          WHERE a.tenant_id = (p_release).tenant_id AND a.release_id = (p_release).id)
        = private.accounting_release_evidence((p_release).tenant_id, (p_release).id)
  ) IS TRUE
    FROM review AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_release_complete(private.accounting_releases) IS
  'Whether a stored release of costs holds what its reviewed text says. Asked at commit (AL-3702).';

CREATE FUNCTION private.native_cost_intent_holds(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT (p_intent).source_fact_id = private.accounting_cost_fact_id(
             (p_intent).settlement_account_id, (p_intent).component_id,
             (p_intent).source_revision)
           AND c.currency = (p_intent).currency
           AND a.legal_entity_id = (p_intent).legal_entity_id
           AND CASE (p_intent).source_event WHEN 'processor_cost' THEN (p_intent).amount
                 ELSE -(p_intent).amount END
             = CASE WHEN private.settlement_component_class(c.type, c.reporting_category)
                         IN ('provider_fee', 'tax') THEN -c.amount ELSE c.fee END
               - COALESCE(f.booked, 0)
           AND CASE WHEN (p_intent).intent_content IS JSON OBJECT
                 THEN (p_intent).intent_content::JSONB #>> '{source,evidence_sha256}'
                        = c.evidence_sha256 END
           AND CASE WHEN (p_intent).coverage_content IS JSON OBJECT
                 THEN (p_intent).coverage_content::JSONB -> 'units'
                        = pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                          'cost_id', (p_intent).source_fact_id,
                          'amount', (p_intent).amount,
                          'disposition', 'included',
                          'exclusion_reason', NULL,
                          'covered_by_ordinal', 1)) END
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_coverage_units AS u
              WHERE u.tenant_id = (p_intent).tenant_id
                AND u.posting_intent_id = (p_intent).id)
      FROM private.settlement_components AS c
      JOIN private.settlement_accounts AS a
        ON a.id = c.settlement_account_id
      LEFT JOIN LATERAL private.accounting_cost_first(
             (p_intent).tenant_id, c.settlement_account_id, c.component_id, c.revision) AS f ON TRUE
     WHERE c.tenant_id = (p_intent).tenant_id
       AND c.settlement_account_id = (p_intent).settlement_account_id
       AND c.component_id = (p_intent).component_id
       AND c.revision = (p_intent).source_revision), FALSE);
$$;
REVOKE ALL ON FUNCTION private.native_cost_intent_holds(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.native_cost_intent_holds(private.accounting_posting_intents) IS
  'Whether a booked cost still is what the processor''s evidence holds, for the check of the books after a restore. It goes by the kept row itself and not by the catalog''s judgment of it (AL-3702).';

CREATE FUNCTION private.accounting_cost_totals(p_review JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'charged', pg_catalog.jsonb_build_object(
             'costs', pg_catalog.count(*) FILTER (WHERE c.cost ->> 'event' = 'processor_cost'),
             'amount', p_review #> '{totals,charged}'),
           'returned', pg_catalog.jsonb_build_object(
             'costs', pg_catalog.count(*) FILTER (WHERE c.cost ->> 'event' = 'processor_cost_returned'),
             'amount', p_review #> '{totals,returned}'))
    FROM pg_catalog.jsonb_array_elements(p_review -> 'costs') AS c(cost)
  HAVING p_review ->> 'holds' = 'costs';
$$;
REVOKE ALL ON FUNCTION private.accounting_cost_totals(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_cost_totals(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_cost_totals(JSONB) IS
  'What a release of costs charged and gave back, from its reviewed text. NULL for a release of gifts or refunds (AL-3702).';


GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_cost_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_month_start DATE,
  p_after_cost_id UUID,
  p_treatment TEXT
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
  v_candidate RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF COALESCE(p_treatment, 'own_date')
       NOT IN ('own_date', 'first_open_month', 'reopen_own_month') THEN
    RAISE EXCEPTION 'accounting_release_invalid'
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

  SELECT * INTO v_candidate
    FROM private.accounting_cost_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, p_month_start, p_after_cost_id, NULL, p_treatment, NULL);

  IF ('accounting.view' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  ELSIF v_candidate.native_preparation IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'opening_date', v_candidate.opening_date,
    'in_the_opening', v_candidate.in_the_opening,
    'in_other_currency', v_candidate.in_other_currency,
    'evidence', (
      SELECT pg_catalog.jsonb_build_object(
               'accounts', pg_catalog.count(*),
               'known_until', CASE WHEN pg_catalog.count(*) = pg_catalog.count(a.complete_until)
                 THEN pg_catalog.min(a.complete_until) END)
        FROM private.settlement_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND (a.livemode
              OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
    ),
    'limit', private.accounting_release_limit(),
    'stopped_by', v_candidate.stopped_by,
    'next_after', v_candidate.next_after,
    'may_release', COALESCE(
      'accounting.release' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'may_choose', COALESCE(
      'accounting.adjust_closed_periods'
        = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'months', v_candidate.months,
    'month_start', v_candidate.month_start,
    'period_start', v_candidate.period_start,
    'period_state', v_candidate.period_state,
    'decision', v_candidate.decision,
    'policy_version', v_candidate.policy_version,
    'correction_version', v_candidate.correction_version,
    'blocks', v_candidate.blocks,
    'costs', v_candidate.costs,
    'recorded', v_candidate.recorded,
    'review_sha256', v_candidate.content_sha256
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT)
  TO authenticated;
RESET ROLE;

-- Each function below changes in the named places only, so whatever else its text says stays.
-- Only its owner may replace a function, and tenant_guard owns the commands.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('private.accounting_policy_content(text,integer,jsonb)', 1,
       $old$  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
$old$,
       $new$  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
  v_costs BOOLEAN := pg_catalog.jsonb_exists(p_choices -> 'native_books', 'processor_costs');
  v_rules JSONB;
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 2,
       $old$'rules_version', CASE WHEN v_native THEN 4 ELSE 2 END,$old$,
       $new$'rules_version', CASE WHEN v_costs THEN 5 WHEN v_native THEN 4 ELSE 2 END,$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 3,
       $old$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
$old$,
       $new$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;

  IF v_costs AND p_choices #>> '{native_books,processor_fee_fund}' <> 'fund_of_the_gift' THEN
    v_rules := content::JSONB;
    content := (v_rules || pg_catalog.jsonb_build_object(
      'account_roles', v_rules -> 'account_roles' || pg_catalog.jsonb_build_object(
        'processor_fee', 'expense',
        'dispute_fee', 'expense'),
      'events', v_rules -> 'events' || pg_catalog.jsonb_build_object(
        'processor_cost', pg_catalog.jsonb_build_object(
          'recorded_as', 'component_of_the_processor_balance',
          'source_date', 'day_the_processor_made_it',
          'accounting_date', 'own_day_or_correction_rules',
          'debit', 'processor_fee',
          'debit_for_a_dispute', 'dispute_fee',
          'credit', 'processor_clearing'),
        'processor_cost_returned', pg_catalog.jsonb_build_object(
          'recorded_as', 'component_of_the_processor_balance',
          'source_date', 'day_the_processor_made_it',
          'accounting_date', 'own_day_or_correction_rules',
          'undoes', 'processor_cost')),
      'not_covered_yet', v_rules -> 'not_covered_yet'
        OPERATOR(pg_catalog.-) ARRAY['processor_fee', 'dispute_fee']))::TEXT;
  END IF;
$new$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 1,
       $old$             FROM private.accounting_native_policy_choices() AS k))
$old$,
       $new$             FROM private.accounting_native_policy_choices() AS k)
           || private.accounting_cost_rule_carried(
             v_ctx.tenant_id, v_entity, v_policy.content::JSONB))
$new$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 2,
       $old$       ELSE '{}'::JSONB END;
END;
$old$,
       $new$       ELSE pg_catalog.jsonb_build_object(
         'cost_funds', private.accounting_cost_funds(v_ctx.tenant_id, v_entity)) END;
END;
$new$),
      ('private.accounting_gift_admission(uuid,uuid,uuid)', 1,
       $old$IN ('1', '2', '3', '4')$old$,
       $new$IN ('1', '2', '3', '4', '5')$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$(v_policy.content -> 'rules_version' = '4'::JSONB
$old$,
       $new$(v_policy.content ->> 'rules_version' IN ('4', '5')
$new$),
      ('private.accounting_posting_intent_complete()', 1,
       $old$    IF NOT private.accounting_refund_complete(NEW) THEN
$old$,
       $new$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
          ELSE private.accounting_refund_complete(NEW) END) IS NOT TRUE THEN
$new$),
      ('private.accounting_release_complete()', 1,
       $old$  IF NEW.holds = 'refunds' THEN
    IF NOT private.accounting_refund_release_complete(NEW) THEN
$old$,
       $new$  IF NEW.holds <> 'gifts' THEN
    IF (CASE NEW.holds WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
          ELSE private.accounting_refund_release_complete(NEW) END) IS NOT TRUE THEN
$new$),
      ('private.accounting_release_complete()', 2,
       $old$             (i.legal_entity_id, i.currency, i.posted_gift_id)
               = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
$old$,
       $new$             ((i.legal_entity_id, i.currency, i.posted_gift_id)
               = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)) IS TRUE
$new$),
      ('private.accounting_release_complete()', 3,
       $old$                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction
$old$,
       $new$                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction,
                  l.expense_function, l.activity_region
$new$),
      ('private.accounting_release_complete()', 4,
       $old$                  n.donor_restriction
$old$,
       $new$                  n.donor_restriction, n.expense_function, n.activity_region
$new$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $old$               || CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
$old$,
       $new$               || CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
                    WHEN i.component_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'cost_id', i.source_fact_id,
                      'settlement_account_id', i.settlement_account_id,
                      'component_id', i.component_id)
$new$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.component_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'cost', pg_catalog.jsonb_build_object(
                  'component_id', i.component_id,
                  'class', i.intent_content::JSONB #> '{source,class}',
                  'booked_before', i.intent_content::JSONB #> '{cost,booked_before}',
                  'whole', i.intent_content::JSONB #> '{cost,whole}'),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$),
      ('private.native_entry_source(uuid,uuid)', 2,
       $old$    JOIN public.posted_gifts AS p
$old$,
       $new$    LEFT JOIN public.posted_gifts AS p
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$                             'event', i.source_event, 'refund_id', i.source_fact_id,
$old$,
       $new$                             'event', i.source_event,
                             'refund_id', CASE WHEN i.component_id IS NULL THEN i.source_fact_id END,
                             'cost_id', CASE WHEN i.component_id IS NOT NULL THEN i.source_fact_id END,
                             'settlement_account_id', i.settlement_account_id,
                             'component_id', i.component_id,
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$                     AND (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(w.unit)
$old$,
       $new$                     AND (i.component_id IS NOT NULL OR (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(w.unit)
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$                        WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
                     )
$old$,
       $new$                        WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
                     ))
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 4,
       $old$                    ELSE private.native_refund_intent_holds(i) END
              AND g.posted_gift_id = i.posted_gift_id) IS TRUE AS holds
$old$,
       $new$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
                    ELSE private.native_refund_intent_holds(i) END
              AND g.release_id IS NOT NULL
              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 5,
       $old$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'expense_function',
                              'activity_region', 'restriction_key'])
$old$,
       $new$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'restriction_key'])
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $old$               AND (i.source_event = 'gift_posted') = (r.holds = 'gifts'))) IS NOT TRUE;
$old$,
       $new$               AND r.holds = CASE WHEN i.component_id IS NOT NULL THEN 'costs'
                                  WHEN i.source_event = 'gift_posted' THEN 'gifts'
                                  ELSE 'refunds' END)) IS NOT TRUE;
$new$),
      ('private.native_book_guards()', 1,
       $old$    ('accounting_entries', 'unique_index', 'accounting_entries_one_opening_idx', NULL);
$old$,
       $new$    ('accounting_entries', 'unique_index', 'accounting_entries_one_opening_idx', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_component_fk', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_component_key', NULL),
    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL);
$new$),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', 1,
       $old$             'refund_totals', private.accounting_refund_totals(r.review_content::JSONB),
$old$,
       $new$             'refund_totals', private.accounting_refund_totals(r.review_content::JSONB),
             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $old$    'refund_totals', private.accounting_refund_totals(v_release.review_content::JSONB),
$old$,
       $new$    'refund_totals', private.accounting_refund_totals(v_release.review_content::JSONB),
    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
    'costs', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'cost_id', i.source_fact_id,
                 'component_id', i.component_id,
                 'event', i.source_event,
                 'class', i.intent_content::JSONB #> '{source,class}',
                 'role', l.account_role,
                 'amount', i.amount,
                 'date', i.accounting_date,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates'
                   || pg_catalog.jsonb_build_object(
                     'treatment', i.intent_content::JSONB -> 'treatment'))
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id AND l.ordinal = 1
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.component_id IS NOT NULL
    ),
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 1,
       $old$p_refunds jsonb DEFAULT NULL::jsonb)
$old$,
       $new$p_refunds jsonb DEFAULT NULL::jsonb, p_costs jsonb DEFAULT NULL::jsonb)
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 2,
       $old$  v_refunds BOOLEAN;
$old$,
       $new$  v_holds TEXT;
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 3,
       $old$  v_intents := ARRAY[]::UUID[];
  v_refunds := p_refunds IS NOT NULL;
$old$,
       $new$  v_intents := ARRAY[]::UUID[];
  v_holds := CASE WHEN p_costs IS NOT NULL THEN 'costs'
                  WHEN p_refunds IS NOT NULL THEN 'refunds' ELSE 'gifts' END;
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 4,
       $old$           WHEN NOT v_refunds THEN p_posted_gift_ids
$old$,
       $new$           WHEN v_holds = 'gifts' THEN p_posted_gift_ids
           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 5,
       $old$     OR (v_refunds AND p_posted_gift_ids IS NOT NULL)
$old$,
       $new$     OR pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs) <> 1
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 6,
       $old$     OR (NOT v_refunds
$old$,
       $new$     OR (v_holds = 'gifts'
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 7,
       $old$    WHEN v_refunds THEN
      CASE WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit()
        THEN 'too_many_refunds' END
$old$,
       $new$    WHEN v_holds <> 'gifts' THEN
      CASE WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit()
        THEN 'too_many_' || v_holds END
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 8,
       $old$        AND v_release.holds = CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END
$old$,
       $new$        AND v_release.holds = v_holds
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 9,
       $old$  IF NOT v_refunds THEN
    SELECT pg_catalog.array_agg(DISTINCT
$old$,
       $new$  IF v_holds = 'gifts' THEN
    SELECT pg_catalog.array_agg(DISTINCT
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 10,
       $old$  IF v_refunds THEN
    SELECT * INTO v_candidate
$old$,
       $new$  IF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
      FROM private.accounting_cost_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, v_ids, p_costs ->> 'treatment', v_reason);

    IF pg_catalog.jsonb_array_length(v_candidate.months) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    ELSIF v_candidate.native_preparation IS NOT NULL
          AND v_candidate.costs = '[]'::JSONB THEN
      -- A cost that someone else released, or that changed, was one of the entity's.
      RETURN pg_catalog.jsonb_build_object('outcome', CASE WHEN EXISTS (
        SELECT 1
          FROM private.settlement_accounts AS a
          JOIN private.settlement_components AS c ON c.settlement_account_id = a.id
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND private.accounting_cost_fact_id(a.id, c.component_id, c.revision) = ANY (v_ids)
      ) THEN 'stale' ELSE 'not_found' END);
    END IF;

    v_periods := ARRAY[v_candidate.period_start];
    v_items := v_candidate.costs;
  ELSIF v_holds = 'refunds' THEN
    SELECT * INTO v_candidate
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 11,
       $old$    IF v_refunds THEN
      SELECT pg_catalog.array_agg(
$old$,
       $new$    IF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
               private.accounting_store_cost(
                 v_ctx.tenant_id, v_entity, v_candidate.policy_version, v_candidate.policy_sha256,
                 i.intent, pg_catalog.md5(
                   p_command_id::TEXT || ':' || (i.intent ->> 'cost_id'))::UUID)
               ORDER BY i.place)
        INTO v_intents
        FROM pg_catalog.jsonb_array_elements(v_candidate.intents) WITH ORDINALITY AS i(intent, place);

      SELECT NULL::TEXT AS content, NULL::TEXT AS content_sha256 INTO v_mapped;
    ELSIF v_holds = 'refunds' THEN
      SELECT pg_catalog.array_agg(
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 12,
       $old$           CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END, v_periods[1],
$old$,
       $new$           v_holds, v_periods[1],
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 13,
       $old$    -- Each gift or refund is an entry of its own.$old$,
       $new$    -- Each gift, refund or cost is an entry of its own.$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 14,
       $old$                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
$old$,
       $new$                          'donor_restriction', l.donor_restriction)
                        || CASE WHEN l.expense_function IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object(
                               'expense_function', l.expense_function,
                               'activity_region', l.activity_region) END
                        ORDER BY l.ordinal)
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb)', 15,
       $old$      CASE WHEN v_refunds THEN 'refund_count' ELSE 'gift_count' END, v_release.gift_count,
$old$,
       $new$      CASE v_holds WHEN 'costs' THEN 'cost_count' WHEN 'refunds' THEN 'refund_count'
        ELSE 'gift_count' END, v_release.gift_count,
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 1,
       $old$    'activity_location', COALESCE((
$old$,
       $new$    'fees_not_released', (
      SELECT pg_catalog.count(*)
        FROM private.accounting_costs_open(
          p_ctx.tenant_id, v_entity, v_opening, NULL, NULL) AS o
       WHERE o.kept_out IS NULL
         AND o.happened_on < v_before
    ),
    'activity_location', COALESCE((
$new$),
      ('private.accounting_books_occurrences(uuid,uuid)', 1,
       $old$  ), occurrence AS (
$old$,
       $new$  ), later AS MATERIALIZED (
    -- What the processor kept of these before the opening is a cost of the books in Asym, or
    -- waits for them: the opening has neither the payment nor its fee.
    SELECT p.settlement_account_id::TEXT || '/' || p.component_id AS id
      FROM line AS l
     CROSS JOIN LATERAL private.accounting_payments_decided_later(
       p_tenant_id, p_legal_entity_id, l.first_day, l.time_zone, NULL) AS p
     WHERE l.kind = 'core_ledger'
  ), occurrence AS (
$new$),
      ('private.accounting_books_occurrences(uuid,uuid)', 2,
       $old$          OR (l.kind = 'core_ledger' AND o.follows_the_approval AND o.recorded_at >= l.starts_at)
$old$,
       $new$          OR (l.kind = 'core_ledger' AND CASE o.family
                WHEN 'processing_fee' THEN o.id IN (SELECT p.id FROM later AS p)
                ELSE o.follows_the_approval AND o.recorded_at >= l.starts_at END)
$new$),
      ('private.accounting_books_occurrences(uuid,uuid)', 3,
       $old$ SET plan_cache_mode TO 'force_custom_plan'
$old$,
       $new$ SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB);
REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_refunds JSONB DEFAULT NULL,
  p_costs JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id,
    p_correlation_id, p_refunds, p_costs
  );
$$;
REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  TO authenticated;
COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB) IS
  'Releases up to 100 gifts of one month, up to 100 refunds and returns of one month, or up to 100 costs of the payment processor of one month, exactly as reviewed, and posts their entries. Exactly one of p_posted_gift_ids, p_refunds and p_costs (AL-1063, AL-1091, AL-3702).';

CREATE FUNCTION public.read_accounting_cost_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_month_start DATE,
  p_after_cost_id UUID,
  p_treatment TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_cost_review(
    p_tenant_id, p_legal_entity_id, p_month_start, p_after_cost_id, p_treatment
  );
$$;
REVOKE ALL ON FUNCTION public.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT)
  TO authenticated;
COMMENT ON FUNCTION public.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT) IS
  'What the next release of the payment processor''s costs would record: the costs of one month that the books don''t hold yet, why one waits, the choice a person has when the month is closed, and the lines and digest (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
