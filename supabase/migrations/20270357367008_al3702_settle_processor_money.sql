-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. Checks on private.accounting_posting_intents, accounting_effect_lines and accounting_releases are replaced in the same transaction by wider ones: every row that was allowed still is. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Columns, checks, keys and indexes go on private.accounting_posting_intents and its effect lines and releases while they are empty: the same transaction refuses to go on when it finds an intent, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the lock.
-- AL-3702 for books in Asym (native fund accounting): money at the payment processor that no
-- gift explains. A person says where it belongs. Core never guesses it and never drops it.
--
-- 1. tenant_guard.read_money_to_settle lists it, and private.accounting_money_facts_stored
--    finds it, always from what the provider and Giving wrote:
--      excess     what a dispute took above what was left of its gift, once it is lost, or won
--                 with another amount than it took
--      refund, loss
--                 a refund or a loss of money that the books already passed on
--                 (nothing_left in the list of refunds)
--      unposted   the end of a dispute that the opening holds, of a payment that nobody posted;
--                 and what went back since, by a refund or a lost dispute, of a payment that
--                 the opening holds and that nobody posted or can post any more
--      movement   any other movement of the provider without a gift in Giving: an adjustment, a
--                 kind that Core doesn't know, a charge from outside Core, a top-up
--    A dispute that is still open shows its excess and offers nothing. Every movement is read in
--    its newest revision first, before any other condition. One that names no payment belongs to
--    the payment that Giving knows by its refund or its dispute, or that the same ID stands
--    beside, when that is exactly one (private.accounting_payments_by_source). The list, the
--    pairs, the members of a payout, what was undone before anybody booked it, the end of a
--    month and the check after a restore all ask that. What this person can do now comes first
--    in the list, and the rest follows with its count.
-- 2. tenant_guard.settle_processor_money books one of them. The person chooses the Fund, the
--    account and gives a reason. The amount is the provider's and can't be typed.
--      money that is gone   D expense (with its function and region) or other_asset, which is
--                             owed to the organization
--                           C processor_clearing, the same Fund
--      money that came      D processor_clearing
--                           C other_income or other_liability, never contribution income: a
--                             gift belongs into Contributions first
--      a top-up             may also come from, or go back to, a bank account of the books
--    What the books still have of a refunded gift goes from where it stands, and only the rest
--    goes where the person said.
--    A payment that nobody posted goes from the Funds where the opening has it: the only Fund
--    with money at the provider, or the payment's own when the opening has those there. No Fund
--    gives more than it has left, the others give what is missing, and the last one gives the
--    exact rest, so that no cent stays behind over several refunds. When neither says it, the
--    person names one of the Funds that the opening has there, and the Fund for what it can't
--    cover (private.accounting_opening_payment_funds).
-- 3. One movement stands in the books once. What stands for its newest revision is the sum of
--    all its entries, whoever booked them. At a release and at commit it is never more than the
--    movement, and at the end of a month it is exactly the movement. One function answers how
--    much of it is booked, and by what (private.accounting_movements_booked), and everybody asks
--    it:
--    the decision of a person, the review and the release of gifts, refunds, dispute steps and
--    costs (each names the entry that comes first), the commit of a release
--    (accounting_movement_booked_twice), and the end of a month for every movement by itself,
--    also for one that a finished payout listed and the provider changed after that. Core's part
--    of a dispute and a person's rest above its gift add up to one movement. A cost is told
--    apart from the rest of its movement, so only a cost stands in its way. When a payment went
--    through twice, its gift is the one that a payout took it for, else the first. When a
--    payment had several tries, its gift is the try that didn't fail, with everything that staff
--    corrected (private.accounting_payout_members), and a failure that names no payment is found
--    by its try, as the try is found by it. A payout that a person took back stands for nothing
--    any more.
-- 4. A person can take back what they settled, and what came back of it: the same entry the
--    other way round, with a reason and a day of its own. After that it waits again. This stays
--    possible after a payout counted it. The payout stays as it is, what replaces the entry
--    explains the movement, and each Fund's own total is right. Only the split by Fund at the
--    provider can stay crossed, at zero in total, until a payout without a list evens it out.
--    When the entry that a return answers is wrong by now, the list asks for the return first,
--    and then for that entry.
-- 5. When the provider moves back exactly what was settled, that is the exact reversal, never a
--    choice, also on an account that is retired since. It doesn't matter which half came first:
--    who wants another Fund takes the first entry back, and each half keeps its own day
--    (private.accounting_money_not_before). For the part of a dispute above its gift
--    Core posts it by itself when the gift's own part is released
--    (private.accounting_money_returns), by the same rule when its month is closed. For every
--    other kind no step brings it, so a person confirms it (confirm), and what they booked of
--    one dispute in two entries goes in one confirmation. Another amount is a decision of its
--    own, and names the entry that it may belong to. So is what comes back when the provider
--    changed the first half since it was booked: that entry is wrong by now and has to go. And an
--    entry is answered once: when a payment goes back a second time after its first refund failed,
--    that is a decision of its own, too.
-- 6. What came and went needs no entry when both halves have one account, source ID and currency
--    and opposite amounts, stand on one side of the opening, and no entry stands for either: an
--    outside payment, refund, dispute or top-up, a refund that failed or a dispute that was won
--    before its gift was posted, because Giving writes nothing of these, and a payment that
--    nobody posted and that went back whole. In every other case, and when a payout left with one
--    half of it, each half is asked for, the first one first (private.accounting_money_pairs). A
--    payout that a person divided among the Funds asks for nothing more, and one whose list adds
--    up without either half took neither. What a person booked of a try that failed stays when
--    the gift is posted for another try. The other half is asked for as its opposite, and until
--    then no month that has it is done (private.close_payouts).
--    When a refund failed or a dispute was won before its gift was posted, and a payout left with
--    the payment and with what took all of it, the money that came back is the money of the
--    gift. The gift's entry stands for it, and nobody is asked.
-- 7. The rights are those of an entry by hand (accounting.manage_setup), and so is the rule
--    about a second person: who needs one waits for it, and the row says so
--    (second_person_needed). A missionary’s Fund cannot be chosen. The page also omits system
--    Funds, though the command accepts the card-fee Fund.
-- 8. Such an entry counts as booked, with its share by Fund, wherever Core asks what is known
--    of a movement: the members of a payout, a payout without a list, and the end of a month
--    (private.accounting_payout_members, accounting_payout_window, close_payouts). Once it
--    stands for one half of a refund or a dispute, the other half needs an entry of its own, too,
--    and until then neither the payout nor the month is done with it
--    (private.accounting_movements_undone). When a person takes it back, the comparison with the
--    provider judges its movement again, also after a payout counted it
--    (private.accounting_processor_money). Once a payout has taken one half with its list, both
--    need an entry again after that (private.accounting_money_kept). An excess that came back
--    before anybody settled it needs no entry, when both halves are among the same movements.
--    Only what nobody booked is excused, never more than the movement
--    (private.accounting_excess_came_back). A payout that Core stored before is never refused at
--    commit for an entry that a later message made too much: the end of the month finds it.
-- 9. A reserve and a minimum balance that the provider keeps back stay the organization's money
--    at the provider. They are no cost and get no entry. The list names their amount.
-- 10. The checks at commit (private.accounting_money_complete, accounting_money_release_complete)
--    read the source again and work the entry out from it, and so does the check after a
--    restore (private.native_money_intent_holds), which compares a return with the movement that
--    it returns, and Core's share of a movement with Core's entries. A Fund that the opening says
--    can't be named by hand there, either.
--
-- Not here: a rule that settles such money by itself. None is offered yet. A payout that Core
-- can't book is a command of its own. private.native_books_can_start still answers no, so no
-- organization reaches this.
--
-- Locks. As for an entry by hand, with accounting_intent before it: the assignment,
-- accounting_intent exclusive, accounting_source shared, accounting_books exclusive, the
-- organization's approval policy, accounting_policy and accounting_mapping shared, and for a
-- bank account accounting_bank_evidence shared, where a reconciliation takes it. No row of
-- Giving is locked: a step, a movement and an entry of a gift never change.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ALTER TABLE
-- private.accounting_posting_intents with SQLSTATE 42701 (duplicate_column), or earlier with
-- 23514 when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('public.settle_processor_money(uuid,uuid,jsonb,text,text,uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270357367008_al3702_settle_processor_money.sql, which refuses while an
-- admitted gift or an entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'the books hold gifts already; widen their tables in steps instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_posting_intents
  ADD COLUMN money_id UUID,
  ADD COLUMN money_component_id TEXT,
  ADD COLUMN money_dispute_id UUID,
  ADD COLUMN money_intent_id UUID,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = ANY (ARRAY['gift_posted'::text, 'refund'::text, 'refund_returned'::text, 'processor_cost'::text, 'processor_cost_returned'::text, 'dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text, 'payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text, 'payout_taken_back'::text, 'money_settled'::text, 'money_taken_back'::text, 'money_returned'::text]))),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK (((source_event = ANY (ARRAY['money_settled'::text, 'money_taken_back'::text, 'money_returned'::text])) OR (((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text, 'payout_taken_back'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE
        WHEN (source_event = 'payout_taken_back'::text) THEN ((NOT payout_by_hand) AND (payout_intent_id IS NOT NULL) AND (num_nonnulls(snapshot_revision, opening_amount) = 0))
        WHEN payout_by_hand THEN ((source_event <> 'payout_arrived'::text) AND (num_nonnulls(snapshot_revision, payout_intent_id) = 0) AND ((opening_amount IS NULL) OR (source_event = 'payout_left'::text)))
        WHEN (source_event = 'payout_left'::text) THEN ((num_nonnulls(snapshot_revision, payout_intent_id) <= 1) AND ((opening_amount IS NULL) OR (payout_intent_id IS NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((NOT payout_by_hand) AND (num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
    CASE
        WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
        ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
        CASE
            WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
            WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
            WHEN (source_event = ANY (ARRAY['dispute_won'::text, 'dispute_called_off'::text, 'dispute_won_after_loss'::text])) THEN (source_fact_id IS NOT NULL)
            ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
        END)
    END)
END))),
  -- What a person settled names the movement, the dispute or the gift that it explains, and
  -- none of the columns that Core's own entries use. What takes one back, or gives it back,
  -- names that one.
  ADD CONSTRAINT accounting_posting_intents_money_check CHECK (CASE
    WHEN source_event IN ('money_settled', 'money_taken_back', 'money_returned') THEN
      pg_catalog.num_nulls(money_id, source_fact_id) = 0
      AND pg_catalog.num_nonnulls(gift_intent_id, returns_intent_id, gift_dispute_id,
                                  component_id, payout_id, snapshot_revision, payout_intent_id,
                                  opening_amount) = 0
      AND NOT payout_by_hand
      AND (money_component_id IS NULL) = (settlement_account_id IS NULL)
      AND pg_catalog.num_nonnulls(money_component_id, COALESCE(money_dispute_id, posted_gift_id)) = 1
      AND (money_intent_id IS NULL) = (source_event = 'money_settled')
    ELSE pg_catalog.num_nonnulls(money_id, money_component_id, money_dispute_id, money_intent_id) = 0
  END),
  ADD CONSTRAINT accounting_posting_intents_money_component_fk
    FOREIGN KEY (settlement_account_id, money_component_id, source_revision, tenant_id)
    REFERENCES private.settlement_components (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_posting_intents_money_dispute_fk
    FOREIGN KEY (tenant_id, money_dispute_id, source_revision)
    REFERENCES private.gift_dispute_steps (tenant_id, gift_dispute_id, step)
    ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_posting_intents_money_intent_fk
    FOREIGN KEY (tenant_id, money_intent_id, currency)
    REFERENCES private.accounting_posting_intents (tenant_id, id, currency)
    ON DELETE RESTRICT;

CREATE INDEX accounting_posting_intents_money_intent_idx
  ON private.accounting_posting_intents (tenant_id, money_intent_id)
  WHERE money_intent_id IS NOT NULL;

CREATE INDEX accounting_posting_intents_money_idx
  ON private.accounting_posting_intents (tenant_id, money_id)
  WHERE money_id IS NOT NULL;
CREATE INDEX accounting_posting_intents_money_component_idx
  ON private.accounting_posting_intents (tenant_id, settlement_account_id, money_component_id)
  WHERE money_component_id IS NOT NULL;
CREATE INDEX accounting_posting_intents_money_dispute_idx
  ON private.accounting_posting_intents (tenant_id, money_dispute_id)
  WHERE money_dispute_id IS NOT NULL;

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_account_check,
  -- Of these roles the books can have several accounts, so the line says which.
  ADD CONSTRAINT accounting_effect_lines_account_check
    CHECK ((account_id IS NOT NULL) = (account_role IN (
      'bank', 'expense', 'other_asset', 'other_liability', 'other_income'))),
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check
    CHECK ((((num_nonnulls(debit_amount, credit_amount) = 1) AND (COALESCE(debit_amount, credit_amount) > 0) AND
CASE
    WHEN (account_role = ANY (ARRAY['processor_fee'::text, 'dispute_fee'::text, 'expense'::text, 'other_income'::text])) THEN ((num_nonnulls(activity, purpose, support_condition) = 0) AND (fund_id IS NOT NULL) AND (donor_restriction = 'without_donor_restrictions'::text))
    WHEN (account_role = ANY (ARRAY['payout_in_transit'::text, 'bank'::text, 'other_asset'::text, 'other_liability'::text])) THEN ((num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0) AND (fund_id IS NOT NULL))
    ELSE
    CASE account_role
        WHEN 'processor_clearing'::text THEN (num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0)
        WHEN 'processor_dispute_receivable'::text THEN ((num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0) AND (fund_id IS NOT NULL))
        WHEN 'conditional_gift_liability'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'conditional'::text))
        WHEN 'agent_gift_liability'::text THEN ((activity = 'held_for_others'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
        WHEN 'promise_receivable'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
        ELSE ((account_role = ANY (ARRAY['contribution_income'::text, 'refund'::text, 'dispute'::text])) AND (activity = 'contribution'::text) AND (fund_id IS NOT NULL) AND
        CASE purpose
            WHEN 'gift'::text THEN ((donor_restriction = ANY (ARRAY['with_donor_restrictions'::text, 'without_donor_restrictions'::text])) AND (support_condition = 'unconditional'::text))
            WHEN 'fee_cover'::text THEN ((donor_restriction = 'without_donor_restrictions'::text) AND (support_condition = 'not_applicable'::text))
            ELSE NULL::boolean
        END)
    END
END) IS TRUE));

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check
    CHECK (((holds = ANY (ARRAY['gifts'::text, 'refunds'::text, 'costs'::text, 'payouts'::text, 'money'::text])) AND ((mapping_version IS NULL) = (holds = ANY (ARRAY['costs'::text, 'payouts'::text, 'money'::text]))) AND (num_nonnulls(mapping_coverage_content, mapping_coverage_sha256) =
CASE holds
    WHEN 'gifts'::text THEN 2
    ELSE 0
END)));

COMMENT ON COLUMN private.accounting_posting_intents.money_id IS
  'Money that a person settled: the movement at the processor, what of a dispute was above its gift, or the refund or loss that this entry explains (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.money_component_id IS
  'The movement at the processor that a person settled, of settlement_account_id. component_id is only for its cost (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.money_dispute_id IS
  'The dispute whose step, source_revision, a person settled. gift_dispute_id is only for the gift''s own part (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.money_intent_id IS
  'The settled entry that this one takes back, or that the provider''s money came back for (AL-3702).';

-- What a refund takes, line by line of its gift. A rest without an account is money that the
-- books no longer have.
CREATE FUNCTION private.accounting_refund_parts_found(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_lines JSONB,
  p_refund_role TEXT,
  p_gift_lines JSONB,
  p_unposted JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_standing JSONB;
  v_line RECORD;
  v_part RECORD;
  v_left BIGINT;
  v_taken BIGINT;
  v_parts JSONB := '[]';
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.to_jsonb(s)
           ORDER BY pg_catalog.array_position(
                      ARRAY['liability', 'revenue', 'promise_receivable'], s.stands_as),
                    s.account_role COLLATE "C", s.fund_id, s.donor_restriction COLLATE "C"),
           '[]'::JSONB)
    INTO v_standing
    FROM private.accounting_gift_standing(p_tenant_id, p_posted_gift_id, p_unposted) AS s
   WHERE s.amount > 0;

  FOR v_line IN
    SELECT (n.line ->> 'posted_gift_line_id')::UUID AS posted_gift_line_id,
           (n.line ->> 'amount')::BIGINT AS amount,
           (n.line ->> 'is_fee_cover')::BOOLEAN AS is_fee_cover,
           g.line AS terms
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS g(line)
        ON g.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
     ORDER BY n.place
  LOOP
    v_left := v_line.amount;

    FOR v_part IN
      SELECT s.place - 1 AS at, s.stood ->> 'stands_as' AS stands_as,
             s.stood ->> 'account_role' AS account_role,
             private.accounting_reduction_fund(s.stood, v_line.terms) AS fund_id,
             s.stood ->> 'missionary_id' AS missionary_id,
             s.stood ->> 'donor_restriction' AS donor_restriction,
             (s.stood ->> 'amount')::BIGINT AS amount
        FROM pg_catalog.jsonb_array_elements(v_standing) WITH ORDINALITY AS s(stood, place)
       WHERE CASE WHEN p_gift_lines IS NULL
               THEN s.stood ->> 'posted_gift_line_id' = v_line.posted_gift_line_id::TEXT
               -- A gift toward a missionary may stand in another program Fund than the one
               -- chosen for the missionary today. Fee cover was never a liability.
               ELSE NOT v_line.is_fee_cover
                    AND (s.stood -> 'fund_id' = v_line.terms -> 'fund_id'
                         OR v_line.terms ->> 'missionary_id' IS NOT NULL)
                    -- The opening names the gift and not the line. When the terms and the
                    -- Fund of other lines fit what it holds and those of this one don't,
                    -- it is theirs.
                    AND COALESCE((
                      SELECT pg_catalog.bool_or(o.line = v_line.terms)
                        FROM pg_catalog.jsonb_array_elements(p_gift_lines) AS o(line)
                       CROSS JOIN LATERAL private.accounting_gift_line_credit(
                         (o.line ->> 'is_fee_cover')::BOOLEAN, o.line ->> 'donor_restriction',
                         o.line ->> 'support_condition', o.line ->> 'held_as') AS c
                       WHERE o.line -> 'fund_id' = s.stood -> 'fund_id'
                         AND c.account_role = s.stood ->> 'account_role'), TRUE)
             END
       ORDER BY s.place
    LOOP
      v_taken := LEAST(v_left, v_part.amount);

      IF v_taken > 0 THEN
        v_left := v_left - v_taken;
        v_standing := pg_catalog.jsonb_set(
          v_standing, ARRAY[v_part.at::TEXT, 'amount'],
          pg_catalog.to_jsonb(v_part.amount - v_taken));
        v_parts := v_parts || pg_catalog.jsonb_build_object(
          'posted_gift_line_id', v_line.posted_gift_line_id,
          'amount', v_taken,
          'account_role', CASE v_part.stands_as
            WHEN 'revenue' THEN p_refund_role ELSE v_part.account_role END,
          'activity', CASE v_part.account_role
            WHEN 'agent_gift_liability' THEN 'held_for_others' ELSE 'contribution' END,
          'purpose', CASE WHEN v_line.is_fee_cover THEN 'fee_cover' ELSE 'gift' END,
          'fund_id', v_part.fund_id,
          'missionary_id', COALESCE(v_part.missionary_id, v_line.terms ->> 'missionary_id'),
          'donor_restriction', v_part.donor_restriction,
          'support_condition', CASE
            WHEN v_part.account_role = 'conditional_gift_liability' THEN 'conditional'
            WHEN v_part.stands_as = 'revenue' AND NOT v_line.is_fee_cover THEN 'unconditional'
            ELSE 'not_applicable' END);
      END IF;
    END LOOP;

    IF v_left > 0 AND p_gift_lines IS NOT NULL
       AND v_line.terms ->> 'held_as' IS DISTINCT FROM 'agent' THEN
      v_parts := v_parts || pg_catalog.jsonb_build_object(
        'posted_gift_line_id', v_line.posted_gift_line_id,
        'amount', v_left,
        'account_role', p_refund_role,
        'activity', 'contribution',
        'purpose', CASE WHEN v_line.is_fee_cover THEN 'fee_cover' ELSE 'gift' END,
        'fund_id', private.accounting_reduction_fund(NULL, v_line.terms),
        'missionary_id', v_line.terms -> 'missionary_id',
        'donor_restriction', CASE WHEN v_line.is_fee_cover
          THEN 'without_donor_restrictions' ELSE v_line.terms ->> 'donor_restriction' END,
        'support_condition', CASE WHEN v_line.is_fee_cover
          THEN 'not_applicable' ELSE 'unconditional' END);
      v_left := 0;
    END IF;

    -- The books have nothing left of it: the money was already passed on.
    IF v_left > 0 THEN
      v_parts := v_parts || pg_catalog.jsonb_build_object(
        'posted_gift_line_id', v_line.posted_gift_line_id,
        'amount', v_left,
        'account_role', NULL,
        'fund_id', private.accounting_reduction_fund(NULL, v_line.terms));
    END IF;
  END LOOP;

  RETURN v_parts;
END;
$$;

-- What a loss takes of a dispute that the opening holds, with such a rest.
CREATE FUNCTION private.accounting_opening_dispute_parts_found(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_lines JSONB,
  p_gift_lines JSONB,
  p_held JSONB,
  p_dispute_role TEXT,
  p_unposted JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fund RECORD;
  v_taken JSONB;
  v_parts JSONB := '[]';
BEGIN
  -- A loss is taken where the opening has the gift, so what the provider owed is gone to the
  -- cent. Its liability goes first, then revenue, as for every loss.
  FOR v_fund IN
    SELECT f.fund_id,
           pg_catalog.jsonb_agg(
             n.line || pg_catalog.jsonb_build_object('amount', f.amount) ORDER BY f.place) AS lines
      FROM private.accounting_opening_dispute_funds(
             p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
      JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        ON n.place = f.place
     GROUP BY f.fund_id
     ORDER BY pg_catalog.min(f.place), f.fund_id
  LOOP
    v_taken := private.accounting_refund_parts_found(
      p_tenant_id, p_posted_gift_id, v_fund.lines, p_dispute_role,
      (
        SELECT pg_catalog.jsonb_agg(
                 CASE WHEN v_fund.lines @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object(
                               'posted_gift_line_id', t.line -> 'posted_gift_line_id'))
                   THEN t.line || pg_catalog.jsonb_build_object(
                          'fund_id', v_fund.fund_id, 'missionary_id', NULL)
                   ELSE t.line END
                 ORDER BY t.place)
          FROM pg_catalog.jsonb_array_elements(p_gift_lines) WITH ORDINALITY AS t(line, place)),
      p_unposted || (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 p.part || pg_catalog.jsonb_build_object(
                   'posted_gift_id', p_posted_gift_id,
                   'net', -(p.part ->> 'amount')::BIGINT)), '[]'::JSONB)
          FROM pg_catalog.jsonb_array_elements(v_parts) AS p(part)
         WHERE p.part ->> 'account_role' IS NOT NULL));

    SELECT v_parts || COALESCE(pg_catalog.jsonb_agg(
             CASE WHEN p.part ->> 'purpose' = 'gift' AND t.line ->> 'missionary_id' IS NOT NULL
               THEN p.part || pg_catalog.jsonb_build_object(
                      'missionary_id', t.line -> 'missionary_id')
               ELSE p.part END
             ORDER BY p.place), '[]'::JSONB)
      INTO v_parts
      FROM pg_catalog.jsonb_array_elements(v_taken) WITH ORDINALITY AS p(part, place)
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
        ON t.line -> 'posted_gift_line_id' = p.part -> 'posted_gift_line_id';
  END LOOP;

  RETURN v_parts;
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_refund_parts(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_lines JSONB,
  p_refund_role TEXT,
  p_gift_lines JSONB,
  p_unposted JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Without the rules for a refund no part has an account. Only a rest has no purpose either.
  SELECT CASE WHEN NOT pg_catalog.jsonb_path_exists(f.parts, '$[*] ? (!exists(@.purpose))')
           THEN f.parts END
    FROM private.accounting_refund_parts_found(
      p_tenant_id, p_posted_gift_id, p_lines, p_refund_role, p_gift_lines, p_unposted) AS f(parts);
$$;

CREATE OR REPLACE FUNCTION private.accounting_opening_dispute_parts(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_event TEXT,
  p_lines JSONB,
  p_gift_lines JSONB,
  p_held JSONB,
  p_dispute_role TEXT,
  p_undecided BOOLEAN,
  p_unposted JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_parts JSONB;
BEGIN
  IF p_lines = '[]'::JSONB OR (
       p_undecided AND p_event IN ('dispute_lost', 'dispute_won_after_loss')) THEN
    RETURN '[]';
  END IF;

  -- The opening has no line of a loss that it holds: its net assets are lower. The gift's terms
  -- say where the money that came back belongs.
  IF p_event = 'dispute_won_after_loss' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', n.line -> 'amount',
                 'account_role', CASE c.account_role
                   WHEN 'contribution_income' THEN p_dispute_role ELSE c.account_role END,
                 'activity', c.activity,
                 'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN 'fee_cover' ELSE 'gift' END,
                 'fund_id', t.line -> 'fund_id',
                 'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN t.line ->> 'missionary_id' END,
                 'donor_restriction', c.donor_restriction,
                 'support_condition', c.support_condition)
               ORDER BY n.place)
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
       CROSS JOIN LATERAL private.accounting_gift_line_credit(
         (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
         t.line ->> 'support_condition', t.line ->> 'held_as') AS c);
  END IF;

  -- A win gives back what the receivable holds, Fund by Fund. When the gift stands in another
  -- Fund now, its part goes there.
  IF p_event <> 'dispute_lost' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', f.amount,
                 'account_role', 'processor_dispute_receivable',
                 'activity', NULL,
                 'purpose', NULL,
                 'fund_id', f.fund_id,
                 'missionary_id', NULL,
                 'donor_restriction', NULL,
                 'support_condition', NULL)
               || CASE WHEN NOT f.moves THEN '{}'::JSONB
                    ELSE pg_catalog.jsonb_build_object('moves_to', pg_catalog.jsonb_build_object(
                      'fund_id', f.own_fund_id,
                      'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN t.line ->> 'missionary_id' END,
                      'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN 'fee_cover' ELSE 'gift' END,
                      -- Only money that nobody restricted can go by itself.
                      'free', (
                        NOT EXISTS (
                          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_held) AS h(owed)
                           WHERE (h.owed ->> 'fund_id')::UUID = f.fund_id
                             AND (h.owed ->> 'restricted')::BOOLEAN)
                        AND EXISTS (
                          SELECT 1 FROM private.accounting_gift_line_credit(
                            (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
                            t.line ->> 'support_condition', t.line ->> 'held_as') AS c
                           WHERE c.account_role = 'contribution_income'
                             AND c.donor_restriction = 'without_donor_restrictions')))) END
               ORDER BY f.place, f.moves, f.fund_id)
        FROM private.accounting_opening_dispute_funds(
               p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
        JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
          ON n.place = f.place
        LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id');
  END IF;

  v_parts := private.accounting_opening_dispute_parts_found(
    p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held, p_dispute_role, p_unposted);

  -- A rest without a purpose is money that the books no longer have. A person settles that.
  IF pg_catalog.jsonb_path_exists(v_parts, '$[*] ? (!exists(@.purpose))') THEN
    RETURN NULL;
  END IF;

  RETURN NULLIF(v_parts, '[]'::JSONB);
END;
$$;

CREATE FUNCTION private.accounting_money_movement_id(p_settlement_account_id UUID, p_component_id TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5(
    'money:movement:' || p_settlement_account_id::TEXT || ':' || p_component_id)::UUID;
$$;

CREATE FUNCTION private.accounting_money_excess_id(p_gift_dispute_id UUID, p_step INTEGER)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5('money:excess:' || p_gift_dispute_id::TEXT || ':' || p_step::TEXT)::UUID;
$$;

CREATE FUNCTION private.accounting_money_fact_id(p_event TEXT, p_after_id UUID)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5('money:' || p_event || ':' || p_after_id::TEXT)::UUID;
$$;

CREATE FUNCTION private.accounting_money_booked(p_tenant_id UUID, p_money_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.id
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.money_id = p_money_id
     AND i.source_event <> 'money_taken_back'
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS b
        WHERE b.tenant_id = i.tenant_id
          AND b.money_intent_id = i.id
          AND b.source_event = 'money_taken_back');
$$;

CREATE FUNCTION private.accounting_money_kept(p_tenant_id UUID, p_intent_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- A payout took this entry with its list, and not what took it back.
  SELECT EXISTS (
    SELECT 1
      FROM private.accounting_payout_sources AS s
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = s.tenant_id AND i.id = s.posting_intent_id
     WHERE s.tenant_id = p_tenant_id
       AND s.posting_intent_id = p_intent_id
       AND i.source_event <> 'money_taken_back'
       AND NOT EXISTS (
         SELECT 1
           FROM private.accounting_posting_intents AS b
           JOIN private.accounting_payout_sources AS o
             ON o.tenant_id = b.tenant_id AND o.posting_intent_id = b.id
          WHERE b.tenant_id = i.tenant_id
            AND b.money_intent_id = i.id
            AND b.source_event = 'money_taken_back'));
$$;

CREATE FUNCTION private.accounting_payments_by_source(p_tenant_id UUID, p_account_ids UUID[])
RETURNS TABLE (settlement_account_id UUID, source_id TEXT, payment_intent_id TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- What the provider names without its payment. Giving knows a refund and a dispute by their
  -- ID, and else what the same ID stands beside says which payment it was, when it is only one.
  WITH unnamed AS MATERIALIZED (
    SELECT DISTINCT c.settlement_account_id AS account_id, c.source_id,
           a.provider_account_id AS ref, a.livemode
      FROM private.settlement_components AS c
      JOIN private.settlement_accounts AS a ON a.id = c.settlement_account_id
     WHERE a.tenant_id = p_tenant_id
       AND c.settlement_account_id = ANY (p_account_ids)
       AND c.payment_intent_id IS NULL
       AND c.source_id IS NOT NULL
  ), said AS (
    SELECT u.account_id, u.source_id, d.stripe_payment_intent_id AS payment, TRUE AS by_giving
      FROM unnamed AS u
      JOIN private.gift_refunds AS r
        ON r.tenant_id = p_tenant_id
       AND r.account = u.ref
       AND r.livemode = u.livemode
       AND r.refund_id = u.source_id
      JOIN public.donations AS d ON d.tenant_id = r.tenant_id AND d.id = r.donation_id
     UNION ALL
    SELECT u.account_id, u.source_id, q.payment_intent_id, TRUE
      FROM unnamed AS u
      JOIN public.gift_disputes AS q
        ON q.tenant_id = p_tenant_id
       AND q.provider_account_ref = u.ref
       AND q.livemode = u.livemode
       AND q.dispute_id = u.source_id
     UNION ALL
    SELECT n.settlement_account_id, n.source_id, n.payment_intent_id, FALSE
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id, c.source_id, c.payment_intent_id
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (c.settlement_account_id, c.source_id) IN (
             SELECT u.account_id, u.source_id FROM unnamed AS u)
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS n
  ), ranked AS (
    SELECT s.*, pg_catalog.bool_or(s.by_giving) OVER (
             PARTITION BY s.account_id, s.source_id) AS giving_knows
      FROM said AS s WHERE s.payment IS NOT NULL
  )
  SELECT k.account_id, k.source_id, pg_catalog.max(k.payment)
    FROM ranked AS k
   WHERE k.by_giving = k.giving_knows
   GROUP BY k.account_id, k.source_id
  HAVING pg_catalog.count(DISTINCT k.payment) = 1;
$$;

CREATE FUNCTION private.accounting_movements_booked_stored(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_component_ids TEXT[],
  p_contribution_ids UUID[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  revision INTEGER,
  class TEXT,
  created_at TIMESTAMPTZ,
  amount BIGINT,
  cost BIGINT,
  booked BIGINT,
  booked_cost BIGINT,
  by_core BIGINT,
  by_hand BOOLEAN,
  fact_ids UUID[],
  gone_ids UUID[],
  entries JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = 'off'
AS $$
DECLARE
  -- Without a question about certain ones: every movement that a person booked, that changed,
  -- or of which Giving tells another amount than the provider.
  v_all BOOLEAN := p_component_ids IS NULL AND p_contribution_ids IS NULL;
  v_accounts UUID[];
  v_disputes TEXT[];
BEGIN
  IF v_all AND NOT EXISTS (
    SELECT 1 FROM private.settlement_components AS c
     WHERE c.settlement_account_id IN (
             SELECT a.id FROM private.settlement_accounts AS a
              WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id)
     LIMIT 1) THEN
    RETURN;
  END IF;

  SELECT pg_catalog.array_agg(a.id) INTO v_accounts
    FROM private.settlement_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id;

  -- A movement is what its newest evidence says. An entry belongs to the movement that names its
  -- gift, refund, dispute or cost now, else to the one that named it before.
  RETURN QUERY
  WITH account AS MATERIALIZED (
    SELECT a.id, a.provider_account_id AS ref, a.livemode
      FROM private.settlement_accounts AS a
     WHERE a.id = ANY (v_accounts)
  ), money AS MATERIALIZED (
    SELECT i.settlement_account_id AS account_id, i.money_component_id AS component,
           i.money_id, i.money_dispute_id AS dispute_id, i.posted_gift_id AS gift_id
      FROM private.accounting_posting_intents AS i
     WHERE v_all
       AND i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_id IS NOT NULL
  ), seed AS MATERIALIZED (
    SELECT c.settlement_account_id AS account_id, c.component_id AS id
      FROM private.settlement_components AS c
     WHERE p_component_ids IS NOT NULL
       AND c.settlement_account_id = ANY (v_accounts)
       AND c.component_id = ANY (p_component_ids)
     UNION
    SELECT m.account_id, m.component FROM money AS m WHERE m.component IS NOT NULL
     UNION
    SELECT n.settlement_account_id, n.component_id
      FROM private.settlement_components AS n
      JOIN private.settlement_components AS o
        ON o.settlement_account_id = n.settlement_account_id
       AND o.component_id = n.component_id
       AND o.revision < n.revision
     WHERE v_all
       AND n.settlement_account_id = ANY (v_accounts)
       AND n.revision > 1
       AND (o.type, o.reporting_category, o.source_id, o.payment_intent_id, o.amount, o.fee,
            o.currency)
         IS DISTINCT FROM (n.type, n.reporting_category, n.source_id, n.payment_intent_id,
                           n.amount, n.fee, n.currency)
     UNION
    SELECT a.id, c.component_id
      FROM account AS a
      JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.provider_account_ref = a.ref
       AND d.livemode = a.livemode
      JOIN public.posted_gifts AS g ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
       AND c.payment_intent_id = d.stripe_payment_intent_id
       AND c.reporting_category = 'charge'
     WHERE v_all AND c.amount <> g.amount
     UNION
    SELECT a.id, c.component_id
      FROM account AS a
      JOIN private.gift_refunds AS r
        ON r.tenant_id = p_tenant_id AND r.account = a.ref AND r.livemode = a.livemode
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
       AND c.source_id = r.refund_id
       AND c.reporting_category IN ('refund', 'refund_failure')
     WHERE v_all AND pg_catalog.abs(c.amount) <> r.amount
     UNION
    SELECT a.id, c.component_id
      FROM account AS a
      JOIN public.gift_disputes AS d
        ON d.tenant_id = p_tenant_id
       AND d.provider_account_ref = a.ref
       AND d.livemode = a.livemode
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
       AND c.source_id = d.dispute_id
       AND c.reporting_category IN ('dispute', 'dispute_reversal')
     WHERE v_all AND pg_catalog.abs(c.amount) <> d.amount_cents
  ), named AS MATERIALIZED (
    SELECT DISTINCT s.account_id, c.payment_intent_id, c.source_id
      FROM seed AS s
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = s.account_id AND c.component_id = s.id
  ), paid AS MATERIALIZED (
    SELECT n.account_id, n.payment_intent_id FROM named AS n WHERE n.payment_intent_id IS NOT NULL
     UNION
    -- What names no payment is of the one that another movement of its source names.
    SELECT c.settlement_account_id, c.payment_intent_id
      FROM named AS n
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = n.account_id AND c.source_id = n.source_id
     WHERE n.payment_intent_id IS NULL AND c.payment_intent_id IS NOT NULL
     UNION
    SELECT a.id, d.stripe_payment_intent_id
      FROM public.donations AS d
      JOIN account AS a ON a.ref = d.provider_account_ref AND a.livemode = d.livemode
     WHERE p_contribution_ids IS NOT NULL
       AND d.tenant_id = p_tenant_id
       AND d.id = ANY (p_contribution_ids)
       AND d.stripe_payment_intent_id IS NOT NULL
  ), source AS MATERIALIZED (
    SELECT n.account_id, n.source_id FROM named AS n WHERE n.source_id IS NOT NULL
     UNION
    -- And the failure of a try can come without the payment that it is of.
    SELECT c.settlement_account_id, c.source_id
      FROM paid AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.account_id AND c.payment_intent_id = p.payment_intent_id
     WHERE c.reporting_category = 'charge' AND c.source_id IS NOT NULL
     UNION
    SELECT a.id, r.refund_id
      FROM (
        SELECT g.donation_id AS id
          FROM money AS m
          JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = m.gift_id
         UNION
        SELECT c.id FROM pg_catalog.unnest(p_contribution_ids) AS c(id)
      ) AS k
      JOIN private.gift_refunds AS r ON r.tenant_id = p_tenant_id AND r.donation_id = k.id
      JOIN account AS a ON a.ref = r.account AND a.livemode = r.livemode
     UNION
    SELECT a.id, d.dispute_id
      FROM public.gift_disputes AS d
      JOIN account AS a ON a.ref = d.provider_account_ref AND a.livemode = d.livemode
     WHERE d.tenant_id = p_tenant_id
       AND (d.id IN (SELECT m.dispute_id FROM money AS m)
            OR d.donation_id = ANY (p_contribution_ids))
  ), family AS MATERIALIZED (
    SELECT s.account_id, s.id FROM seed AS s
     UNION
    SELECT c.settlement_account_id, c.component_id
      FROM paid AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.account_id AND c.payment_intent_id = p.payment_intent_id
     UNION
    SELECT c.settlement_account_id, c.component_id
      FROM source AS s
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = s.account_id AND c.source_id = s.source_id
  ), version AS MATERIALIZED (
    SELECT v.*, private.settlement_component_class(v.type, v.reporting_category) AS class
      FROM (
        SELECT c.settlement_account_id AS account_id, c.component_id AS id, c.revision, c.type,
               c.reporting_category, c.currency, c.amount, c.fee, c.net, c.source_id,
               c.payment_intent_id, c.provider_created_at AS created_at,
               pg_catalog.row_number() OVER (
                 PARTITION BY c.settlement_account_id, c.component_id
                 ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC) AS age
          FROM family AS f
          JOIN private.settlement_components AS c
            ON c.settlement_account_id = f.account_id AND c.component_id = f.id
      ) AS v
  ), gift AS MATERIALIZED (
    SELECT p.account_id, p.payment_intent_id, g.id
      FROM (
        SELECT DISTINCT v.account_id, v.payment_intent_id
          FROM version AS v WHERE v.payment_intent_id IS NOT NULL
      ) AS p
      JOIN account AS a ON a.id = p.account_id
      JOIN public.donations AS d
        ON d.provider_account_ref = a.ref
       AND d.livemode = a.livemode
       AND d.stripe_payment_intent_id = p.payment_intent_id
       AND d.tenant_id = p_tenant_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.donation_id = d.id
       AND g.legal_entity_id = p_legal_entity_id
  ), refund AS MATERIALIZED (
    SELECT s.account_id, s.source_id, g.id
      FROM (
        SELECT DISTINCT v.account_id, v.source_id
          FROM version AS v WHERE v.class IN ('refund', 'refund_failure')
      ) AS s
      JOIN account AS a ON a.id = s.account_id
      JOIN private.gift_refunds AS r
        ON r.account = a.ref
       AND r.livemode = a.livemode
       AND r.refund_id = s.source_id
       AND r.tenant_id = p_tenant_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.donation_id = r.donation_id
       AND g.legal_entity_id = p_legal_entity_id
  ), side AS MATERIALIZED (
    SELECT m.*
      FROM private.accounting_dispute_moves(p_tenant_id, v_accounts, ARRAY(
             SELECT DISTINCT v.source_id
               FROM version AS v WHERE v.class IN ('dispute', 'dispute_reversal'))) AS m
     WHERE m.gift_dispute_id IS NOT NULL
  ), disputed AS MATERIALIZED (
    SELECT s.settlement_account_id AS account_id, s.component_id AS id, s.gift_dispute_id,
           s.taken, s.turn, s.posting_intent_ids, TRUE AS now
      FROM side AS s
     WHERE s.component_id IS NOT NULL
     UNION ALL
    -- A withdrawal that the provider calls something else by now, when only one can be meant.
    SELECT o.account_id, o.id, o.gift_dispute_id, o.taken, o.turn, o.posting_intent_ids, FALSE
      FROM (
        SELECT v.account_id, v.id, s.gift_dispute_id, s.taken, s.turn, s.posting_intent_ids,
               pg_catalog.count(*) OVER (PARTITION BY s.gift_dispute_id, s.taken) AS choices
          FROM side AS s
          JOIN public.gift_disputes AS d
            ON d.tenant_id = p_tenant_id AND d.id = s.gift_dispute_id
          JOIN (
            SELECT DISTINCT v.account_id, v.id, v.source_id, v.class = 'dispute' AS taken
              FROM version AS v
             WHERE v.age > 1
               AND v.class IN ('dispute', 'dispute_reversal')
               AND NOT EXISTS (
                 SELECT 1 FROM version AS n
                  WHERE n.account_id = v.account_id
                    AND n.id = v.id
                    AND n.age = 1
                    AND n.class = v.class
                    AND n.source_id = v.source_id)
          ) AS v
            ON v.account_id = s.settlement_account_id
           AND v.source_id = d.dispute_id
           AND v.taken = s.taken
         WHERE s.component_id IS NULL
           AND s.posting_intent_ids <> '{}'::UUID[]
      ) AS o
     WHERE o.choices = 1
  ), step AS (
    SELECT s.gift_dispute_id, s.step, s.kind IN ('opened', 'lost', 'lost_more') AS taken,
           pg_catalog.count(*) FILTER (WHERE s.kind NOT IN ('opened', 'lost', 'lost_more')) OVER (
             PARTITION BY s.gift_dispute_id ORDER BY s.step
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS turn
      FROM private.gift_dispute_steps AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.gift_dispute_id IN (SELECT d.gift_dispute_id FROM disputed AS d)
  ), took AS MATERIALIZED (
    -- The try that a booked payout took the gift for.
    SELECT g.id AS gift_id, k.component_id AS id
      FROM gift AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = g.id
       AND i.source_event = 'gift_posted'
     CROSS JOIN LATERAL (
       SELECT s.component_id FROM private.accounting_payout_sources AS s
        WHERE s.tenant_id = i.tenant_id AND s.posting_intent_id = i.id
       UNION ALL
       SELECT c.component_id FROM private.accounting_payout_counted AS c
        WHERE c.tenant_id = i.tenant_id AND c.posting_intent_id = i.id
     ) AS k
  ), fact AS MATERIALIZED (
    -- Of several tries of one payment, its gift is the one that didn't fail: the one that a
    -- payout took, else the first. Without one it is the last that failed.
    SELECT DISTINCT ON (t.gift_id) t.account_id, t.id, t.gift_id, t.gift_id AS fact_id, t.now
      FROM (
        SELECT v.account_id, v.id, v.created_at, g.id AS gift_id, v.age = 1 AS now,
               EXISTS (
                 SELECT 1 FROM version AS f
                  WHERE f.account_id = v.account_id
                    AND f.source_id = v.source_id
                    AND f.age = 1
                    AND f.class = 'charge_failure') AS failed
          FROM version AS v
          JOIN gift AS g
            ON g.account_id = v.account_id AND g.payment_intent_id = v.payment_intent_id
         WHERE v.class = 'charge'
      ) AS t
     ORDER BY t.gift_id, t.now DESC, t.failed, CASE WHEN t.failed THEN t.created_at END DESC,
              ((t.gift_id, t.id) IN (SELECT k.gift_id, k.id FROM took AS k)) IS TRUE DESC,
              t.created_at, t.id COLLATE "C"
  ), given_back AS MATERIALIZED (
    SELECT DISTINCT ON (k.fact_id) k.account_id, k.id, k.gift_id, k.fact_id, k.age = 1 AS now
      FROM (
        SELECT v.account_id, v.id, v.age, v.created_at, COALESCE(r.id, g.id) AS gift_id,
               private.accounting_refund_fact_id(
                 COALESCE(r.id, g.id), v.source_id, CASE v.class WHEN 'refund'
                   THEN 'refund_reversal' ELSE 'refund_reinstatement' END) AS fact_id
          FROM version AS v
          LEFT JOIN refund AS r
            ON r.account_id = v.account_id AND r.source_id = v.source_id
          LEFT JOIN gift AS g
            ON g.account_id = v.account_id AND g.payment_intent_id = v.payment_intent_id
         WHERE v.class IN ('refund', 'refund_failure')
           AND v.source_id IS NOT NULL
      ) AS k
     WHERE k.gift_id IS NOT NULL
     ORDER BY k.fact_id, k.age = 1 DESC, k.created_at DESC, k.id COLLATE "C"
  ), link AS MATERIALIZED (
    SELECT f.account_id, f.id, i.id AS intent_id, FALSE AS of_the_cost
      FROM fact AS f
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = f.gift_id
       AND i.source_event = 'gift_posted'
     UNION
    SELECT b.account_id, b.id, i.id, FALSE
      FROM given_back AS b
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = b.gift_id
       AND COALESCE(i.money_id, i.source_fact_id) = b.fact_id
     UNION
    SELECT d.account_id, d.id, i.id, FALSE
      FROM disputed AS d
     CROSS JOIN LATERAL pg_catalog.unnest(d.posting_intent_ids) AS i(id)
     UNION
    SELECT f.account_id, f.id, i.id, i.component_id IS NOT NULL
      FROM family AS f
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = f.account_id
       AND i.component_id = f.id
     UNION
    SELECT f.account_id, f.id, i.id, FALSE
      FROM family AS f
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = f.account_id
       AND i.money_component_id = f.id
     UNION
    SELECT f.account_id, f.id, i.id, FALSE
      FROM family AS f
      JOIN private.processor_payouts AS p
        ON p.settlement_account_id = f.account_id
       AND f.id IN (p.balance_transaction_id, p.failure_balance_transaction_id)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = p.settlement_account_id
       AND i.payout_id = p.payout_id
       AND i.source_event = CASE f.id WHEN p.balance_transaction_id THEN 'payout_left'
                              ELSE 'payout_returned' END
       -- One that a person took back stands for nothing any more.
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
  ), part AS (
    SELECT k.account_id, k.id, k.of_the_cost, i.id AS intent_id, i.source_event, i.money_id,
           e.id AS entry_id, e.entry_date,
           i.money_id IS NOT NULL AS by_hand,
           i.source_event <> 'money_taken_back' AND NOT EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS b
              WHERE b.tenant_id = i.tenant_id
                AND b.money_intent_id = i.id
                AND b.source_event = 'money_taken_back') AS stands,
           COALESCE(l.amount, 0) AS amount
      FROM link AS k
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = k.intent_id
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
      LEFT JOIN LATERAL (
        SELECT pg_catalog.sum(COALESCE(n.debit_amount, -n.credit_amount))::BIGINT AS amount
          FROM private.accounting_effect_lines AS n
         WHERE n.tenant_id = i.tenant_id
           AND n.posting_intent_id = i.id
           AND n.account_role = 'processor_clearing'
        OFFSET 0
      ) AS l ON TRUE
  ), stood AS (
    SELECT p.account_id, p.id,
           pg_catalog.sum(p.amount) FILTER (WHERE NOT p.of_the_cost)::BIGINT AS booked,
           pg_catalog.sum(p.amount) FILTER (WHERE p.of_the_cost)::BIGINT AS booked_cost,
           pg_catalog.sum(p.amount) FILTER (WHERE NOT p.by_hand AND NOT p.of_the_cost)::BIGINT
             AS by_core,
           pg_catalog.bool_or(p.by_hand AND p.stands) AS by_hand,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posting_intent_id', p.intent_id,
               'entry_id', p.entry_id,
               'entry_date', p.entry_date,
               'event', p.source_event,
               'money_id', p.money_id,
               'amount', p.amount,
               'cost', p.of_the_cost,
               'by_hand', p.by_hand,
               'stands', p.stands)
             ORDER BY p.entry_date, p.intent_id) AS entries
      FROM part AS p
     GROUP BY p.account_id, p.id
  ), told AS (
    -- Of a fact that the movement only named before, nothing is left there once it names another.
    SELECT k.account_id, k.id, pg_catalog.array_agg(k.fact_id) AS fact_ids,
           CASE WHEN pg_catalog.bool_or(k.now)
             THEN pg_catalog.array_agg(k.fact_id) FILTER (WHERE NOT k.now) END AS gone_ids
      FROM (
        SELECT f.account_id, f.id, f.fact_id, f.now FROM fact AS f
         UNION ALL
        SELECT b.account_id, b.id, b.fact_id, b.now FROM given_back AS b
         UNION ALL
        SELECT d.account_id, d.id, x.fact_id, d.now
          FROM disputed AS d
          JOIN step AS s
            ON s.gift_dispute_id = d.gift_dispute_id AND s.taken = d.taken AND s.turn = d.turn
         CROSS JOIN LATERAL (VALUES
           (private.accounting_dispute_fact_id(s.gift_dispute_id, s.step)),
           (private.accounting_money_excess_id(s.gift_dispute_id, s.step))
         ) AS x(fact_id)
      ) AS k
     GROUP BY k.account_id, k.id
  )
  SELECT v.account_id, v.id, v.revision, v.class, v.created_at,
         -- Of a fee, a tax and a kind that Core doesn't know, the cost and the rest are one.
         CASE WHEN v.currency <> 'usd' OR v.class IN ('reserve', 'minimum_balance', 'advance',
                                                      'conversion') THEN 0
              WHEN v.class IS NULL OR v.class IN ('provider_fee', 'tax') THEN v.net
              ELSE v.amount END,
         CASE WHEN v.currency <> 'usd' THEN 0
              WHEN v.class IS NOT NULL AND v.class NOT IN ('provider_fee', 'tax') THEN -v.fee END,
         COALESCE(s.booked, 0) + CASE WHEN v.class IS NULL OR v.class IN ('provider_fee', 'tax')
           THEN COALESCE(s.booked_cost, 0) ELSE 0 END,
         CASE WHEN v.class IS NOT NULL AND v.class NOT IN ('provider_fee', 'tax')
           THEN COALESCE(s.booked_cost, 0) ELSE 0 END,
         COALESCE(s.by_core, 0) + CASE WHEN v.class IS NULL OR v.class IN ('provider_fee', 'tax')
           THEN COALESCE(s.booked_cost, 0) ELSE 0 END,
         COALESCE(s.by_hand, FALSE), COALESCE(t.fact_ids, '{}'::UUID[]),
         COALESCE(t.gone_ids, '{}'::UUID[]), COALESCE(s.entries, '[]'::JSONB)
    FROM version AS v
    LEFT JOIN stood AS s ON s.account_id = v.account_id AND s.id = v.id
    LEFT JOIN told AS t ON t.account_id = v.account_id AND t.id = v.id
   WHERE v.age = 1;
END;
$$;

CREATE FUNCTION private.accounting_movements_booked(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_component_ids TEXT[],
  p_contribution_ids UUID[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  revision INTEGER,
  class TEXT,
  created_at TIMESTAMPTZ,
  amount BIGINT,
  cost BIGINT,
  booked BIGINT,
  booked_cost BIGINT,
  by_core BIGINT,
  by_hand BOOLEAN,
  fact_ids UUID[],
  gone_ids UUID[],
  entries JSONB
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

  RETURN QUERY
  SELECT b.*
    FROM private.accounting_movements_booked_stored(
      p_tenant_id, p_legal_entity_id, p_component_ids, p_contribution_ids) AS b;
END;
$$;

CREATE FUNCTION private.accounting_movement_exceeded(
  p_amount BIGINT,
  p_booked BIGINT,
  p_adding BIGINT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- An entry that takes from what is booked is never too much, whatever the movement is by now.
  SELECT p_adding > 0 AND p_booked + p_adding > GREATEST(p_amount, 0)
      OR p_adding < 0 AND p_booked + p_adding < LEAST(p_amount, 0);
$$;

CREATE FUNCTION private.accounting_movement_in_the_way(
  p_movement JSONB,
  p_adding BIGINT,
  p_of_the_cost BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The entry that has to go before this one can come: the one by hand, else Core's own.
  SELECT COALESCE((
           SELECT pg_catalog.jsonb_build_object(
                    'reason', CASE WHEN (e.entry -> 'by_hand')::BOOLEAN THEN 'booked_by_hand'
                      ELSE 'booked_by_core' END,
                    'entry_id', e.entry -> 'entry_id',
                    'entry_date', e.entry -> 'entry_date')
             FROM pg_catalog.jsonb_array_elements(p_movement -> 'entries') AS e(entry)
            WHERE (e.entry -> 'stands')::BOOLEAN
              -- A cost that is told apart from the rest is only in the way of a cost.
              AND (p_movement ->> 'cost' IS NULL
                OR (e.entry -> 'cost')::BOOLEAN = p_of_the_cost)
            ORDER BY (e.entry -> 'by_hand')::BOOLEAN DESC, e.entry ->> 'entry_date' DESC,
                     e.entry ->> 'entry_id'
            LIMIT 1), '{"reason": "more_than_moved"}')
   WHERE CASE WHEN p_of_the_cost AND p_movement ->> 'cost' IS NOT NULL
           THEN private.accounting_movement_exceeded(
             (p_movement ->> 'cost')::BIGINT, (p_movement ->> 'booked_cost')::BIGINT, p_adding)
           ELSE private.accounting_movement_exceeded(
             (p_movement ->> 'amount')::BIGINT, (p_movement ->> 'booked')::BIGINT, p_adding) END;
$$;

CREATE FUNCTION private.accounting_movements_to_compare(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Every movement that can have too much, under each fact that Core would book of it and under
  -- its own ID: one that a person booked, that changed, or that Giving tells otherwise.
  SELECT COALESCE(pg_catalog.jsonb_object_agg(k.id, pg_catalog.jsonb_build_object(
           'class', b.class, 'amount', CASE WHEN k.gone THEN 0 ELSE b.amount END, 'cost', b.cost,
           'booked', b.booked, 'booked_cost', b.booked_cost, 'entries', b.entries)), '{}'::JSONB)
    FROM private.accounting_movements_booked(p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
   CROSS JOIN LATERAL (
     SELECT f.id::TEXT AS id, f.id = ANY (b.gone_ids) AS gone
       FROM pg_catalog.unnest(b.fact_ids) AS f(id)
      UNION ALL
     SELECT b.settlement_account_id::TEXT || '/' || b.component_id, FALSE
   ) AS k;
$$;

CREATE FUNCTION private.accounting_release_exceeds(p_release private.accounting_releases)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Whether an entry of this release is more than a movement of the processor still leaves,
  -- whoever booked the rest. A payout names what it takes entry by entry.
  WITH own AS MATERIALIZED (
    SELECT i.id, COALESCE(i.money_component_id, i.component_id) AS component_id,
           COALESCE(g.donation_id, d.donation_id) AS contribution_id
      FROM private.accounting_release_gifts AS r
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = r.tenant_id AND i.id = r.posting_intent_id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = i.tenant_id AND g.id = i.posted_gift_id
      LEFT JOIN public.gift_disputes AS d
        ON d.tenant_id = i.tenant_id AND d.id = i.money_dispute_id
     WHERE r.tenant_id = (p_release).tenant_id
       AND r.release_id = (p_release).id
       AND (p_release).holds <> 'payouts'
  )
  SELECT EXISTS (
    SELECT 1
      FROM (
        SELECT pg_catalog.array_agg(o.component_id) FILTER (WHERE o.component_id IS NOT NULL)
                 AS component_ids,
               pg_catalog.array_agg(DISTINCT o.contribution_id)
                 FILTER (WHERE o.contribution_id IS NOT NULL) AS contribution_ids
          FROM own AS o
      ) AS k
     CROSS JOIN LATERAL private.accounting_movements_booked_stored(
       (p_release).tenant_id, (p_release).legal_entity_id,
       COALESCE(k.component_ids, '{}'::TEXT[]), COALESCE(k.contribution_ids, '{}'::UUID[])) AS b
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.sum((e.entry -> 'amount')::BIGINT) FILTER (
                WHERE b.cost IS NULL OR NOT (e.entry -> 'cost')::BOOLEAN), 0)::BIGINT AS amount,
              COALESCE(pg_catalog.sum((e.entry -> 'amount')::BIGINT) FILTER (
                WHERE b.cost IS NOT NULL AND (e.entry -> 'cost')::BOOLEAN), 0)::BIGINT AS cost
         FROM pg_catalog.jsonb_array_elements(b.entries) AS e(entry)
        WHERE (e.entry ->> 'posting_intent_id')::UUID IN (SELECT o.id FROM own AS o)
     ) AS n
     WHERE private.accounting_movement_exceeded(b.amount, b.booked - n.amount, n.amount)
        OR b.cost IS NOT NULL
          AND private.accounting_movement_exceeded(b.cost, b.booked_cost - n.cost, n.cost));
$$;

CREATE FUNCTION private.accounting_money_pairs_stored(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_component_ids TEXT[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  other_component_id TEXT,
  source_id TEXT,
  turn BIGINT,
  unbooked BOOLEAN,
  crossed BOOLEAN,
  undone BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = 'off'
AS $$
DECLARE
  v_opening_zone TEXT := private.accounting_opening_zone(
    p_tenant_id, p_legal_entity_id, p_opening_date);
  v_entered TEXT := COALESCE(pg_catalog.current_setting('app.current_tenant_id', TRUE), '');
BEGIN
  -- A commit can come after the call that entered the tenant.
  PERFORM pg_catalog.set_config('app.current_tenant_id', p_tenant_id::TEXT, TRUE);

  -- Every movement that gave back what another one brought or took. Money that came and went in
  -- the same amount and currency, on one side of the opening, and before an entry stood for a
  -- part of it, needs none (undone), unless a payout left in between and has only one half
  -- (crossed). A payout that a person divided has given its half to a Fund already.
  RETURN QUERY
  WITH account AS MATERIALIZED (
    SELECT a.id, a.provider_account_id AS ref, a.livemode
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND (a.livemode OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
  ), newest AS MATERIALIZED (
    SELECT o.account_id, o.id, o.version, o.type, o.reporting_category, o.amount, o.currency,
           o.source_id, COALESCE(o.payment_intent_id, h.payment_intent_id) AS payment_intent_id,
           o.created_at, o.there_at
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id AS account_id, c.component_id AS id, c.revision AS version,
               c.type, c.reporting_category, c.amount, c.currency, c.source_id,
               c.payment_intent_id,
               c.provider_created_at AS created_at,
               GREATEST(c.provider_created_at, c.available_on) AS there_at
          FROM account AS a
          JOIN private.settlement_components AS c ON c.settlement_account_id = a.id
         WHERE p_component_ids IS NULL OR c.component_id = ANY (p_component_ids)
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS o
      LEFT JOIN private.accounting_payments_by_source(
             p_tenant_id, ARRAY(SELECT a.id FROM account AS a)) AS h
        ON h.settlement_account_id = o.account_id
       AND h.source_id = o.source_id
       AND o.payment_intent_id IS NULL
  ), later AS MATERIALIZED (
    -- A payment from before that the opening doesn't have stands with what came after it.
    SELECT p.settlement_account_id AS account_id, p.component_id AS id
      FROM private.accounting_payments_decided_later(
        p_tenant_id, p_legal_entity_id, p_opening_date, v_opening_zone, p_component_ids) AS p
  ), sort AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (SELECT DISTINCT n.type, n.reporting_category FROM newest AS n) AS k
  ), payment AS MATERIALIZED (
    SELECT DISTINCT ON (a.id, d.stripe_payment_intent_id)
           a.id AS account_id, d.stripe_payment_intent_id AS payment_intent_id, g.id AS gift_id,
           CASE WHEN g.id IS NULL THEN d.status IN ('failed', 'abandoned')
             OR private.returned_staged_gift_closed(p_tenant_id, d.id) END AS closed
      FROM account AS a
      JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.provider_account_ref = a.ref
       AND d.livemode = a.livemode
      LEFT JOIN public.posted_gifts AS g ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
     WHERE d.stripe_payment_intent_id IN (SELECT n.payment_intent_id FROM newest AS n)
     ORDER BY a.id, d.stripe_payment_intent_id, g.id IS NOT NULL DESC, d.id
  ), known AS MATERIALIZED (
    SELECT n.*, (SELECT k.class FROM sort AS k
                  WHERE k.type = n.type AND k.reporting_category = n.reporting_category) AS class,
           (n.created_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
             AND (n.account_id, n.id) NOT IN (SELECT l.account_id, l.id FROM later AS l) AS early,
           p.gift_id, p.closed IS TRUE AS closed
      FROM newest AS n
      LEFT JOIN payment AS p
        ON p.account_id = n.account_id AND p.payment_intent_id = n.payment_intent_id
  ), half AS MATERIALIZED (
    -- What went one way and what came back of it, each in its turn.
    SELECT k.*, pg_catalog.row_number() OVER (
             PARTITION BY k.account_id, k.source_id, k.family, k.back
             ORDER BY k.created_at, k.id COLLATE "C") AS turn
      FROM (
        SELECT n.*, n.class IN ('refund_failure', 'dispute_reversal', 'charge_failure',
                                'topup_reversal') AS back,
               CASE WHEN n.class IN ('refund', 'refund_failure') THEN 'refund'
                    WHEN n.class IN ('dispute', 'dispute_reversal') THEN 'dispute'
                    WHEN n.class IN ('charge', 'charge_failure') THEN 'charge'
                    WHEN n.class IN ('topup', 'topup_reversal') THEN 'topup' END AS family
          FROM known AS n
         WHERE n.source_id IS NOT NULL
      ) AS k
     WHERE k.family IS NOT NULL
  ), turned AS MATERIALIZED (
    SELECT h.*, pg_catalog.lag(h.id) OVER halves AS other_id,
           pg_catalog.lag(h.amount) OVER halves AS other_amount,
           pg_catalog.lag(h.early) OVER halves AS other_early,
           pg_catalog.lag(h.created_at) OVER halves AS other_created_at,
           pg_catalog.lag(h.there_at) OVER halves AS other_there_at
      FROM half AS h
    WINDOW halves AS (
      PARTITION BY h.account_id, h.source_id, h.family, h.turn, h.currency ORDER BY h.back)
  ), same AS MATERIALIZED (
    SELECT b.account_id, b.id, b.other_id, b.source_id, b.turn, b.payment_intent_id,
           b.amount = -b.other_amount AS exact,
           -- What the opening has already of money that comes back later stays there.
           b.other_early <> b.early AS carried,
           LEAST(b.other_created_at, b.created_at) AS since,
           GREATEST(b.other_there_at, b.there_at) AS until, b.gift_id,
           -- Giving never books it: neither of a gift that nobody posted, nor what had failed or
           -- ended by the time somebody did.
           CASE b.family
             WHEN 'topup' THEN TRUE
             WHEN 'refund' THEN NOT EXISTS (
               SELECT 1 FROM private.gift_refunds AS r
                WHERE r.tenant_id = p_tenant_id
                  AND r.account = a.ref
                  AND r.livemode = a.livemode
                  AND r.refund_id = b.source_id
                  AND (r.posted OR r.state <> 'failed' AND b.gift_id IS NOT NULL))
             WHEN 'dispute' THEN b.gift_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM public.gift_disputes AS d
                WHERE d.tenant_id = p_tenant_id
                  AND d.provider_account_ref = a.ref
                  AND d.livemode = a.livemode
                  AND d.dispute_id = b.source_id
                  AND (d.loss_posted OR EXISTS (
                    SELECT 1 FROM private.gift_dispute_steps AS s
                     WHERE s.tenant_id = d.tenant_id
                       AND s.gift_dispute_id = d.id
                       AND s.line_shares IS NOT NULL)))
             -- What a person said of a try that failed stays: a gift posted since is another try.
             ELSE b.gift_id IS NULL OR EXISTS (
               SELECT 1 FROM private.accounting_posting_intents AS i
                WHERE i.tenant_id = p_tenant_id
                  AND i.settlement_account_id = b.account_id
                  AND i.money_component_id IN (b.id, b.other_id)
                  AND (i.id = private.accounting_money_booked(p_tenant_id, i.money_id)
                       OR private.accounting_money_kept(p_tenant_id, i.id))) END AS unbooked
      FROM turned AS b
      JOIN account AS a ON a.id = b.account_id
     WHERE b.back AND b.other_id IS NOT NULL
  ), brought AS MATERIALIZED (
    -- What came back can be the money of a gift that was posted since. Then the entry of the gift
    -- stands for it.
    SELECT u.settlement_account_id AS account_id, u.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(s.id) AS ids
          FROM same AS s
         WHERE s.exact AND NOT s.carried AND s.gift_id IS NOT NULL
      ) AS o
     CROSS JOIN LATERAL private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, p_opening_date,
             ARRAY(SELECT a.id FROM account AS a), o.ids) AS u
     WHERE o.ids IS NOT NULL AND u.takes_the_gift
  ), taken AS MATERIALIZED (
    -- And what went back before that took the payment itself. No payout without a list can have
    -- one of the two alone, or nothing would have brought the gift's money (takes_the_gift).
    SELECT p.*
      FROM (
        SELECT n.account_id, n.payment_intent_id, n.id,
               pg_catalog.array_agg(n.id) FILTER (WHERE n.class = 'charge') OVER (
                 PARTITION BY n.account_id, n.payment_intent_id, n.currency, n.early,
                              pg_catalog.abs(n.amount)) AS charges
          FROM known AS n
         WHERE ((n.account_id, n.payment_intent_id) IN (
           SELECT s.account_id, s.payment_intent_id
             FROM same AS s
            WHERE ((s.account_id, s.id) IN (
              SELECT b.account_id, b.id FROM brought AS b)) IS TRUE)) IS TRUE
      ) AS p
     WHERE ((p.account_id, p.id) IN (
       SELECT s.account_id, s.other_id
         FROM same AS s
        WHERE ((s.account_id, s.id) IN (
          SELECT b.account_id, b.id FROM brought AS b)) IS TRUE)) IS TRUE
  ), never AS MATERIALIZED (
    -- A payment that nobody ever posted, with everything that went back of it. A join of the one
    -- with the other would take a time that grows with the square of their number.
    SELECT n.account_id, n.payment_intent_id, pg_catalog.array_agg(n.id) AS ids,
           pg_catalog.min(n.created_at) AS since, pg_catalog.max(n.there_at) AS until,
           pg_catalog.sum(n.amount) = 0 AND pg_catalog.count(DISTINCT n.currency) = 1
             AND NOT pg_catalog.bool_or(n.early) AS whole,
           pg_catalog.array_agg(n.id) FILTER (
             WHERE n.class = 'charge' AND NOT n.early AND NOT n.came_back) AS charges,
           pg_catalog.array_agg(n.id) FILTER (
             WHERE n.class IN ('refund', 'dispute') AND NOT n.came_back) AS takings
      FROM (
        SELECT k.*, (k.account_id, k.id) IN (
                 SELECT s.account_id, s.other_id FROM same AS s WHERE s.exact) AS came_back
          FROM known AS k
         WHERE k.closed
           AND k.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                           'dispute_reversal')
      ) AS n
     GROUP BY n.account_id, n.payment_intent_id
  ), span AS MATERIALIZED (
    SELECT pg_catalog.row_number() OVER () AS n, u.*
      FROM (
        SELECT s.account_id, s.payment_intent_id, ARRAY[s.id, s.other_id] AS ids, s.id,
               s.other_id, s.source_id, s.turn, s.unbooked, s.since, s.until,
               s.exact AND s.unbooked AND NOT s.carried AS free, FALSE AS whole
          FROM same AS s
         UNION ALL
        SELECT w.account_id, w.payment_intent_id, w.ids, NULL, NULL, NULL, NULL, TRUE, w.since,
               w.until, w.whole, TRUE
          FROM never AS w
         UNION ALL
        SELECT t.account_id, t.payment_intent_id, ARRAY[c.id, t.id], NULL, t.id, NULL, NULL, FALSE,
               NULL, NULL, FALSE, NULL
          FROM taken AS t
         CROSS JOIN LATERAL pg_catalog.unnest(t.charges) AS c(id)
      ) AS u
  ), hand AS MATERIALIZED (
    SELECT i.settlement_account_id AS account_id, i.money_component_id AS id
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_component_id IS NOT NULL
       AND i.source_event <> 'money_taken_back'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = i.tenant_id
            AND b.money_intent_id = i.id
            AND b.source_event = 'money_taken_back')
     UNION
    -- Core can have booked one while the provider still called it something else.
    SELECT b.settlement_account_id, b.component_id
      FROM (
        SELECT pg_catalog.array_agg(n.id) AS ids
          FROM newest AS n
         WHERE n.version > 1
           AND (n.account_id, n.id) IN (
             SELECT s.account_id, i.id
               FROM span AS s
              CROSS JOIN LATERAL pg_catalog.unnest(s.ids) AS i(id)
              WHERE s.free)
      ) AS k
     CROSS JOIN LATERAL private.accounting_movements_booked_stored(
       p_tenant_id, p_legal_entity_id, k.ids, '{}') AS b
     WHERE k.ids IS NOT NULL
       AND b.entries @> '[{"by_hand": false, "cost": false}]'
  ), part AS MATERIALIZED (
    SELECT s.n, s.account_id, i.id,
           (s.account_id, i.id) IN (SELECT h.account_id, h.id FROM hand AS h) AS booked
      FROM span AS s
     CROSS JOIN LATERAL pg_catalog.unnest(s.ids) AS i(id)
  ), divided AS MATERIALIZED (
    -- A person said whose money these payouts took.
    SELECT i.settlement_account_id AS account_id, i.payout_id
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.source_event = 'payout_left'
       AND i.payout_by_hand
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = i.tenant_id
            AND b.payout_intent_id = i.id
            AND b.source_event = 'payout_taken_back')
  ), list AS MATERIALIZED (
    SELECT DISTINCT ON (o.settlement_account_id, o.payout_id)
           o.settlement_account_id AS account_id, o.payout_id, o.revision,
           pg_catalog.cardinality(o.problems) = 0 AS adds_up
      FROM private.settlement_snapshots AS o
     WHERE o.settlement_account_id IN (SELECT a.id FROM account AS a)
     ORDER BY o.settlement_account_id, o.payout_id, o.revision DESC
  ), listed AS MATERIALIZED (
    -- How much of it the newest list of a payout has at most, and whether one that nobody
    -- divided has any of it.
    SELECT k.n, pg_catalog.bool_or(k.booked) AS booked, pg_catalog.max(k.has) AS has,
           pg_catalog.bool_or(k.has IS NOT NULL
             AND ((k.account_id, k.payout_id) IN (
               SELECT d.account_id, d.payout_id FROM divided AS d)) IS NOT TRUE) AS waits
      FROM (
        SELECT p.n, p.account_id, m.payout_id, pg_catalog.bool_or(p.booked) AS booked,
               CASE WHEN m.payout_id IS NOT NULL THEN pg_catalog.count(*) END AS has
          FROM part AS p
          LEFT JOIN (
            SELECT o.settlement_account_id AS account_id, o.payout_id, o.component_id
              FROM private.settlement_snapshot_members AS o
              JOIN list AS l
                ON l.account_id = o.settlement_account_id
               AND l.payout_id = o.payout_id
               AND l.revision = o.snapshot_revision
          ) AS m ON m.account_id = p.account_id AND m.component_id = p.id
         GROUP BY p.n, p.account_id, m.payout_id
      ) AS k
     GROUP BY k.n
  ), went AS MATERIALIZED (
    -- What may have taken a part of it without a word: a payout that nobody divided, and whose
    -- list isn't there or doesn't add up.
    SELECT p.settlement_account_id AS account_id, p.payout_id,
           pg_catalog.min(p.provider_created_at) AS left_at
      FROM private.processor_payouts AS p
     WHERE p.settlement_account_id IN (SELECT a.id FROM account AS a)
       AND ((p.settlement_account_id, p.payout_id) IN (
         SELECT l.account_id, l.payout_id FROM list AS l WHERE l.adds_up
          UNION ALL
         SELECT d.account_id, d.payout_id FROM divided AS d)) IS NOT TRUE
     GROUP BY p.settlement_account_id, p.payout_id
  ), judged AS (
    -- Money that a gift brought at last leaves none of it open where the payment and what took
    -- it stand together.
    SELECT o.*, o.apart AND NOT pg_catalog.bool_or(
             o.whole IS NULL AND NOT o.apart AND NOT o.booked) OVER (
               PARTITION BY o.account_id, o.other_id) AS crossed
      FROM (
        SELECT s.*, l.booked,
               CASE WHEN l.has = pg_catalog.cardinality(s.ids) THEN FALSE
                 WHEN l.waits THEN TRUE
                 ELSE EXISTS (
                   SELECT 1 FROM went AS w
                    WHERE w.account_id = s.account_id AND w.left_at BETWEEN s.since AND s.until)
                 END AS apart
          FROM span AS s
          JOIN listed AS l ON l.n = s.n
      ) AS o
  ), said AS MATERIALIZED (
    SELECT j.*, j.free AND NOT j.crossed AND NOT j.booked AS undone,
           pg_catalog.bool_or(j.whole AND j.free AND NOT j.crossed AND NOT j.booked) OVER (
             PARTITION BY j.account_id, j.payment_intent_id) AS all_undone
      FROM judged AS j
  )
  SELECT s.account_id, s.id, s.other_id, s.source_id, s.turn, s.unbooked, s.crossed,
         s.undone OR s.all_undone
    FROM said AS s
   WHERE NOT s.whole
   UNION ALL
  SELECT s.account_id, b.id, c.id, NULL, NULL, TRUE, s.crossed, s.undone
    FROM said AS s
    JOIN never AS w ON w.account_id = s.account_id AND w.payment_intent_id = s.payment_intent_id
   CROSS JOIN LATERAL pg_catalog.unnest(w.charges) AS c(id)
   CROSS JOIN LATERAL pg_catalog.unnest(w.takings) AS b(id)
   WHERE s.whole;

  PERFORM pg_catalog.set_config('app.current_tenant_id', v_entered, TRUE);
END;
$$;

CREATE FUNCTION private.accounting_money_pairs(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_component_ids TEXT[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  other_component_id TEXT,
  source_id TEXT,
  turn BIGINT,
  unbooked BOOLEAN,
  crossed BOOLEAN,
  undone BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID)
    IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT p.*
    FROM private.accounting_money_pairs_stored(
      p_tenant_id, p_legal_entity_id, p_opening_date, p_component_ids) AS p;
END;
$$;

CREATE FUNCTION private.accounting_money_roles(p_kind TEXT, p_class TEXT, p_amount BIGINT)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_kind = 'unposted' AND p_amount > 0 THEN ARRAY[]::TEXT[]
    WHEN p_amount < 0 THEN ARRAY['expense', 'other_asset']
      || CASE WHEN p_class = 'topup_reversal' THEN ARRAY['bank'] ELSE ARRAY[]::TEXT[] END
    WHEN p_kind = 'excess' THEN ARRAY['other_asset', 'other_income', 'other_liability']
    ELSE ARRAY['other_income', 'other_liability']
      || CASE WHEN p_class = 'topup' THEN ARRAY['bank'] ELSE ARRAY[]::TEXT[] END
  END;
$$;

CREATE FUNCTION private.accounting_opening_payment_funds(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_donation_id UUID,
  p_amount BIGINT,
  p_but_money_id UUID,
  p_before_sequence BIGINT,
  p_mapped_at TIMESTAMPTZ,
  OUT parts JSONB,
  OUT funds JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_place INTEGER;
  v_left BIGINT := p_amount;
  v_ids UUID[];
  v_rest BIGINT[];
  v_weights BIGINT[];
  v_all_there BOOLEAN;
  v_there BIGINT;
  v_shares BIGINT[];
  v_given JSONB := '[]';
  v_open JSONB;
  v_own JSONB;
BEGIN
  -- What the opening has at the provider, and what the provider had paid out before: on its way
  -- or at the bank. Payments that went back before took from it, and from what is at the
  -- provider first. A payout moves a Fund's money and takes none of it.
  WITH held AS (
    SELECT r.place, l.fund_id,
           pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT AS amount
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      JOIN (VALUES ('processor_clearing', 1), ('payout_in_transit', 2), ('bank', 2)) AS r(role, place)
        ON r.role = l.account_role
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.origin = 'opening'
     GROUP BY r.place, l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) > 0
  ), taker AS MATERIALIZED (
    SELECT l.fund_id, COALESCE(l.credit_amount, -l.debit_amount) AS amount,
           (SELECT d.id
              FROM private.settlement_components AS c
              JOIN private.settlement_accounts AS a ON a.id = c.settlement_account_id
              JOIN public.donations AS d
                ON d.tenant_id = p_tenant_id
               AND d.provider_account_ref = a.provider_account_id
               AND d.livemode = a.livemode
               AND d.stripe_payment_intent_id = COALESCE(c.payment_intent_id, (
                 SELECT h.payment_intent_id
                   FROM private.accounting_payments_by_source(
                          p_tenant_id, ARRAY[c.settlement_account_id]) AS h
                  WHERE h.source_id = c.source_id))
             WHERE c.settlement_account_id = i.settlement_account_id
               AND c.component_id = i.money_component_id
               AND c.revision = i.source_revision
             LIMIT 1) = p_donation_id AS of_this
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = i.tenant_id
       AND l.posting_intent_id = i.id
       AND l.account_role = 'processor_clearing'
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_component_id IS NOT NULL
       AND i.intent_content::JSONB #>> '{money,kind}' = 'unposted'
       AND i.money_id IS DISTINCT FROM p_but_money_id
       AND (p_before_sequence IS NULL OR EXISTS (
         SELECT 1
           FROM private.accounting_release_gifts AS g
           JOIN private.accounting_releases AS r
             ON r.tenant_id = g.tenant_id AND r.id = g.release_id
          WHERE g.tenant_id = i.tenant_id
            AND g.posting_intent_id = i.id
            AND r.sequence < p_before_sequence))
  ), taken AS (
    SELECT t.fund_id, pg_catalog.sum(t.amount)::BIGINT AS amount,
           COALESCE(pg_catalog.sum(t.amount) FILTER (WHERE t.of_this), 0)::BIGINT AS of_this
      FROM taker AS t GROUP BY t.fund_id
  ), given AS (
    SELECT COALESCE((
             SELECT m.fund_id
               FROM private.accounting_mapping_assignments AS m
              WHERE m.tenant_id = p_tenant_id
                AND m.legal_entity_id = p_legal_entity_id
                AND m.destination = 'core_ledger'
                AND m.source_family = 'posted_contributions'
                AND m.version = (
                  SELECT pg_catalog.max(v.version) FROM private.accounting_mapping_versions AS v
                   WHERE v.tenant_id = p_tenant_id
                     AND v.legal_entity_id = p_legal_entity_id
                     AND v.destination = 'core_ledger'
                     AND v.source_family = 'posted_contributions'
                     AND (p_mapped_at IS NULL OR v.activated_at <= p_mapped_at))
                AND m.missionary_id = COALESCE(a.missionary_id, (
                  SELECT f.missionary_id FROM public.funds AS f
                   WHERE f.tenant_id = p_tenant_id AND f.id = a.fund_id))), a.fund_id) AS fund_id,
           pg_catalog.sum(a.amount)::BIGINT AS amount,
           pg_catalog.bool_and(a.is_fee_cover) AS of_the_fee
      FROM public.staged_gifts AS s
      JOIN public.staged_gift_allocations AS a
        ON a.tenant_id = s.tenant_id AND a.staged_gift_id = s.id
     WHERE s.tenant_id = p_tenant_id AND s.donation_id = p_donation_id
     GROUP BY 1
  )
  SELECT (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'place', h.place, 'fund_id', h.fund_id, 'left', GREATEST(
                     h.amount - CASE h.place WHEN 1 THEN COALESCE(t.amount, 0)
                       ELSE GREATEST(COALESCE(t.amount, 0) - COALESCE(o.amount, 0), 0) END, 0)))
            FROM held AS h
            LEFT JOIN taken AS t ON t.fund_id = h.fund_id
            LEFT JOIN held AS o ON o.fund_id = h.fund_id AND o.place = 1),
         (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fund_id', g.fund_id, 'of_the_fee', g.of_the_fee,
                   'rest', GREATEST(g.amount - COALESCE(t.of_this, 0), 0)))
            FROM given AS g
            LEFT JOIN taken AS t ON t.fund_id = g.fund_id)
    INTO v_open, v_own;

  FOR v_place IN 1 .. 2 LOOP
    CONTINUE WHEN v_left = 0;

    SELECT pg_catalog.array_agg(h.fund_id ORDER BY h.fund_id) FILTER (WHERE h.rest > 0),
           pg_catalog.array_agg(h.rest ORDER BY h.fund_id) FILTER (WHERE h.rest > 0),
           pg_catalog.array_agg(COALESCE(w.rest, 0) ORDER BY h.fund_id) FILTER (WHERE h.rest > 0),
           pg_catalog.sum(h.rest)::BIGINT
      INTO v_ids, v_rest, v_weights, v_there
      FROM pg_catalog.jsonb_to_recordset(v_open) AS o(place INTEGER, fund_id UUID, "left" BIGINT)
     CROSS JOIN LATERAL (SELECT o.fund_id, o.left AS rest) AS h
      LEFT JOIN pg_catalog.jsonb_to_recordset(v_own) AS w(fund_id UUID, rest BIGINT)
        ON w.fund_id = h.fund_id
     WHERE o.place = v_place;
    CONTINUE WHEN v_ids IS NULL;

    -- What a donor added for the fee goes with the gift when the opening has no Fund for it.
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_own) AS w(fund_id UUID, of_the_fee BOOLEAN)
       WHERE NOT w.of_the_fee
         AND NOT EXISTS (
           SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_open) AS o(place INTEGER, fund_id UUID)
            WHERE o.place = v_place AND o.fund_id = w.fund_id)) AND v_own IS NOT NULL
      INTO v_all_there;

    IF NOT v_all_there AND pg_catalog.cardinality(v_ids) > 1 THEN
      -- Whoever gave the money isn't there, so a person says whose money went back.
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('fund_id', r.fund_id, 'amount', r.rest)
               ORDER BY r.fund_id)
        INTO funds
        FROM ROWS FROM (pg_catalog.unnest(v_ids), pg_catalog.unnest(v_rest)) AS r(fund_id, rest)
       WHERE r.rest >= v_left;

      EXIT WHEN funds IS NOT NULL;
    END IF;

    -- The Funds of the payment give first, each what it still has to give back of it and no
    -- more than it has. The others give what is missing, by what each has left. The last one
    -- gives the exact rest.
    v_shares := pg_catalog.array_fill(0::BIGINT, ARRAY[pg_catalog.cardinality(v_ids)]);

    IF v_all_there AND (SELECT pg_catalog.sum(w.weight) FROM pg_catalog.unnest(v_weights) AS w(weight)) > 0 THEN
      SELECT pg_catalog.array_agg(LEAST(r.rest, COALESCE(p.share, 0)) ORDER BY r.place)
        INTO v_shares
        FROM ROWS FROM (pg_catalog.unnest(v_ids), pg_catalog.unnest(v_rest))
               WITH ORDINALITY AS r(fund_id, rest, place)
        LEFT JOIN (
          SELECT k.fund_id, k.share
            FROM (
              SELECT pg_catalog.array_agg(w.fund_id ORDER BY w.fund_id) AS ids,
                     private.split_by_weight(
                       v_left, pg_catalog.array_agg(w.rest ORDER BY w.fund_id)) AS shares
                FROM pg_catalog.jsonb_to_recordset(v_own) AS w(
                       fund_id UUID, rest BIGINT, of_the_fee BOOLEAN)
               WHERE w.rest > 0
                 AND EXISTS (
                   SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_open) AS o(place INTEGER, fund_id UUID)
                    WHERE o.place = v_place AND o.fund_id = w.fund_id)
            ) AS s
           CROSS JOIN LATERAL ROWS FROM (
             pg_catalog.unnest(s.ids), pg_catalog.unnest(s.shares)) AS k(fund_id, share)
        ) AS p ON p.fund_id = r.fund_id;
    END IF;

    SELECT v_left - pg_catalog.sum(g.share), pg_catalog.array_agg(r.rest - g.share ORDER BY r.place)
      INTO v_left, v_rest
      FROM ROWS FROM (pg_catalog.unnest(v_shares), pg_catalog.unnest(v_rest))
             WITH ORDINALITY AS r(share, rest, place)
     CROSS JOIN LATERAL (SELECT r.share) AS g;

    IF v_left > 0 AND (SELECT pg_catalog.sum(r.rest) FROM pg_catalog.unnest(v_rest) AS r(rest)) > 0 THEN
      SELECT pg_catalog.array_agg(s.share + m.more ORDER BY s.place), v_left - pg_catalog.sum(m.more)
        INTO v_shares, v_left
        FROM ROWS FROM (
               pg_catalog.unnest(v_shares), pg_catalog.unnest(private.split_by_weight(
                 LEAST(v_left, (SELECT pg_catalog.sum(r.rest)::BIGINT
                                  FROM pg_catalog.unnest(v_rest) AS r(rest))), v_rest)))
               WITH ORDINALITY AS s(share, more, place)
       CROSS JOIN LATERAL (SELECT s.more) AS m;
    END IF;

    SELECT v_given || COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('fund_id', g.fund_id, 'amount', g.share)
             ORDER BY g.fund_id), '[]'::JSONB)
      INTO v_given
      FROM ROWS FROM (pg_catalog.unnest(v_ids), pg_catalog.unnest(v_shares)) AS g(fund_id, share)
     WHERE g.share > 0;
  END LOOP;

  -- One Fund can have given at the provider and at the bank. What nobody has, a person assigns.
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', k.fund_id, 'amount', k.amount)
           ORDER BY k.fund_id)
    INTO parts
    FROM (
      SELECT (g.part ->> 'fund_id')::UUID AS fund_id,
             pg_catalog.sum((g.part ->> 'amount')::BIGINT)::BIGINT AS amount
        FROM pg_catalog.jsonb_array_elements(v_given) AS g(part)
       GROUP BY 1
    ) AS k;

  IF v_left > 0 AND parts IS NOT NULL THEN
    parts := parts || pg_catalog.jsonb_build_object('fund_id', NULL, 'amount', v_left);
  END IF;
END;
$$;

-- A failed refund can give the same loss another take. Each step can have several lines.
-- The list needs the latest total. A restored decision can stand for an earlier total.
-- A win returns all the takes together.
CREATE FUNCTION private.accounting_dispute_totals(
  p_tenant_id UUID, p_gift_id UUID, p_reference TEXT, p_kind TEXT
)
RETURNS TABLE (cents BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.abs(pg_catalog.sum(t.delta) OVER (ORDER BY t.step))::BIGINT
    FROM (
      SELECT CASE WHEN p_kind = 'lost' AND pg_catalog.split_part(l.source_key, '/', 3) <> ''
               THEN pg_catalog.split_part(l.source_key, '/', 2)::INTEGER ELSE 0 END AS step,
             pg_catalog.sum(l.amount_delta_cents) AS delta
        FROM public.posted_gift_entries AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.posted_gift_id = p_gift_id
         AND l.entry_kind = CASE p_kind WHEN 'lost' THEN 'dispute_reversal'
                              WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
         AND pg_catalog.split_part(l.source_key, '/', 1) = p_reference
       GROUP BY 1
    ) AS t;
$$;

CREATE FUNCTION private.accounting_money_facts_stored(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_money_ids UUID[]
)
RETURNS TABLE (
  money_id UUID,
  kind TEXT,
  state TEXT,
  amount BIGINT,
  happened_on DATE,
  recorded_on DATE,
  settlement_account_id UUID,
  component_id TEXT,
  gift_dispute_id UUID,
  revision INTEGER,
  class TEXT,
  category TEXT,
  evidence_sha256 TEXT,
  posted_gift_id UUID,
  contribution_id UUID,
  lines JSONB,
  held JSONB,
  funds JSONB,
  settled_ids UUID[],
  goes_with UUID,
  with_the_step BOOLEAN,
  belongs_to UUID,
  other_first BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = 'off'
AS $$
DECLARE
  v_zone TEXT;
  v_opening_zone TEXT := private.accounting_opening_zone(
    p_tenant_id, p_legal_entity_id, p_opening_date);
  v_test_counts BOOLEAN := (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE;
BEGIN
  IF p_money_ids = '{}'::UUID[] THEN
    RETURN;
  END IF;

  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  RETURN QUERY
  WITH account AS MATERIALIZED (
    SELECT a.id, a.provider_account_id AS ref, a.livemode
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND (a.livemode OR v_test_counts)
  ), newest AS MATERIALIZED (
    SELECT o.*, COALESCE(o.payment_intent_id, h.payment_intent_id) AS of_payment
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id AS account_id, c.component_id AS id, c.revision AS version,
               c.amount AS moved, c.net, c.currency, c.type, c.reporting_category, c.source_id,
               c.payment_intent_id, c.provider_created_at AS created_at, c.recorded_at AS read_at,
               c.evidence_sha256 AS evidence, a.ref, a.livemode
          FROM account AS a
          JOIN private.settlement_components AS c ON c.settlement_account_id = a.id
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS o
      LEFT JOIN private.accounting_payments_by_source(
             p_tenant_id, ARRAY(SELECT a.id FROM account AS a)) AS h
        ON h.settlement_account_id = o.account_id
       AND h.source_id = o.source_id
       AND o.payment_intent_id IS NULL
  ), sort AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (SELECT DISTINCT n.type, n.reporting_category FROM newest AS n) AS k
  ), later AS MATERIALIZED (
    SELECT p.settlement_account_id AS account_id, p.component_id AS id
      FROM private.accounting_payments_decided_later(
        p_tenant_id, p_legal_entity_id, p_opening_date, v_opening_zone, NULL) AS p
     WHERE p.decided
  ), given AS MATERIALIZED (
    SELECT DISTINCT ON (a.id, d.stripe_payment_intent_id)
           a.id AS account_id, d.stripe_payment_intent_id AS payment_intent_id,
           d.id AS donation_id, d.legal_entity_id = p_legal_entity_id AS is_ours,
           d.status IN ('failed', 'abandoned') AS failed, g.id IS NOT NULL AS posted
      FROM account AS a
      JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.provider_account_ref = a.ref
       AND d.livemode = a.livemode
      LEFT JOIN public.posted_gifts AS g ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
     WHERE d.stripe_payment_intent_id IS NOT NULL
     ORDER BY a.id, d.stripe_payment_intent_id, (d.legal_entity_id = p_legal_entity_id) DESC, d.id
  ), counted AS MATERIALIZED (
    -- Every movement beside its payment in Giving, and whether the opening holds the charge.
    SELECT n.*, pg_catalog.bool_or(n.class = 'charge' AND n.before AND NOT n.decided_later) OVER (
             PARTITION BY n.account_id, n.of_payment) AS held
      FROM (
        SELECT o.*, g.donation_id, g.is_ours, g.failed, g.posted,
               -- A join with these few rows would make the planner expect no movement at all.
               (SELECT k.class FROM sort AS k
                 WHERE k.type = o.type AND k.reporting_category = o.reporting_category) AS class,
               (o.created_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date AS before,
               (o.account_id, o.id) IN (SELECT l.account_id, l.id FROM later AS l) AS decided_later
          FROM newest AS o
          LEFT JOIN given AS g
            ON g.account_id = o.account_id AND g.payment_intent_id = o.of_payment
      ) AS n
  ), booked AS MATERIALIZED (
    SELECT b.*
      FROM private.accounting_movements_booked_stored(
        p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
  ), settled AS MATERIALIZED (
    -- What a person said of money that no gift explains, unless they took it back.
    SELECT i.id, i.settlement_account_id AS account_id, i.money_component_id AS component,
           i.money_id, i.money_dispute_id AS dispute_id, i.source_revision AS step,
           i.posted_gift_id AS gift_id, i.intent_content::JSONB #>> '{money,kind}' AS kind,
           (i.intent_content::JSONB #>> '{money,amount}')::BIGINT AS cents,
           i.intent_content::JSONB #>> '{source,class}' AS class,
           i.intent_content::JSONB #>> '{source,category}' AS category, (
             SELECT pg_catalog.max(r.money_component_id)
               FROM private.accounting_posting_intents AS r
              WHERE r.tenant_id = i.tenant_id
                AND r.money_intent_id = i.id
                AND r.source_event = 'money_returned'
                AND NOT EXISTS (
                  SELECT 1 FROM private.accounting_posting_intents AS b
                   WHERE b.tenant_id = r.tenant_id
                     AND b.money_intent_id = r.id
                     AND b.source_event = 'money_taken_back')) AS answered_by
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_id IS NOT NULL
       AND i.source_event = 'money_settled'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = i.tenant_id
            AND b.money_intent_id = i.id
            AND b.source_event = 'money_taken_back')
  ), pair AS MATERIALIZED (
    SELECT p.settlement_account_id AS account_id, p.component_id AS id,
           p.other_component_id AS other_id, p.source_id, p.turn, p.unbooked, p.crossed, p.undone
      FROM private.accounting_money_pairs_stored(
             p_tenant_id, p_legal_entity_id, p_opening_date, NULL) AS p
  ), returned_excess AS MATERIALIZED (
    -- Neither half waits when only the unbooked excess came back. Keep the decision if
    -- a payout divided the two or if the opening already holds one of them.
    SELECT p.account_id, p.id, e.partial_dispute_id
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT n.source_id) AS ids
          FROM counted AS n WHERE n.class = 'dispute_reversal' AND NOT n.before
      ) AS d
     CROSS JOIN LATERAL private.accounting_excess_came_back(
       p_tenant_id, ARRAY(SELECT a.id FROM account AS a), d.ids) AS e
      JOIN pair AS p
        ON p.account_id = e.settlement_account_id AND p.id = e.component_id
       AND p.other_id = e.other_component_id AND NOT p.crossed
      JOIN counted AS n ON n.account_id = p.account_id AND n.id = p.other_id
     WHERE d.ids IS NOT NULL AND e.partial_dispute_id IS NOT NULL AND NOT n.before
  ), half AS MATERIALIZED (
    SELECT h.account_id, h.id, pg_catalog.bool_or(h.unbooked) AS unbooked,
           pg_catalog.bool_or(h.undone) AS undone
      FROM (
        SELECT p.account_id, p.id, p.unbooked, p.undone FROM pair AS p
         UNION ALL
        SELECT p.account_id, p.other_id, p.unbooked, p.undone FROM pair AS p
      ) AS h
     GROUP BY h.account_id, h.id
  ), tied AS MATERIALIZED (
    -- What a person decided of one half binds the other one, whichever came first.
    -- Sorted by the movement first: sorted by the account, it would be joined on that alone.
    SELECT DISTINCT ON (k.id, k.account_id) k.account_id, k.id,
           CASE WHEN k.back THEN k.other_id END AS first_id, s.id AS settled_id, s.component,
           s.kind, s.cents, s.class, s.category, s.answered_by
      FROM (
        SELECT p.account_id, p.id, p.other_id, TRUE AS back FROM pair AS p
         UNION ALL
        SELECT p.account_id, p.other_id, p.id, FALSE FROM pair AS p
      ) AS k
      LEFT JOIN settled AS s ON s.account_id = k.account_id AND s.component = k.other_id
     ORDER BY k.id, k.account_id, s.id IS NOT NULL DESC, k.back DESC, k.other_id COLLATE "C"
  ), named_before AS MATERIALIZED (
    -- A movement that the provider named beside a settled one, before it called it something
    -- else.
    SELECT o.settlement_account_id AS account_id, o.component_id AS id,
           (pg_catalog.array_agg(s.id ORDER BY s.id))[1] AS settled_id
      FROM settled AS s
      JOIN counted AS k ON k.account_id = s.account_id AND k.id = s.component
      JOIN (
        SELECT v.settlement_account_id, v.component_id, v.source_id
          FROM counted AS n
          JOIN private.settlement_components AS v
            ON v.settlement_account_id = n.account_id
           AND v.component_id = n.id
           AND v.revision < n.version
         WHERE n.version > 1 AND v.source_id IS NOT NULL
      ) AS o
        ON o.settlement_account_id = k.account_id
       AND o.source_id = k.source_id
       AND o.component_id <> k.id
     GROUP BY o.settlement_account_id, o.component_id
  ), carried AS MATERIALIZED (
    SELECT o.gift_dispute_id AS dispute_id, o.step, d.dispute_id AS reference,
           pg_catalog.sum(o.amount)::BIGINT AS cents,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'fund_id', o.fund_id, 'amount', o.amount) ORDER BY o.fund_id) AS owed
      FROM private.accounting_opening_disputes(p_tenant_id, p_legal_entity_id, NULL) AS o
      JOIN public.gift_disputes AS d ON d.tenant_id = p_tenant_id AND d.id = o.gift_dispute_id
     GROUP BY o.gift_dispute_id, o.step, d.dispute_id
  ), movement AS MATERIALIZED (
    SELECT private.accounting_money_movement_id(n.account_id, n.id) AS id, n.account_id,
           n.id AS component, n.version, n.class, n.reporting_category, n.created_at, n.read_at,
           n.evidence,
           -- Core books the fee of a kind that it knows as a cost. Of any other it knows no part.
           -- What it booked while the provider still called the movement something else counts.
           CASE WHEN n.class IS NULL THEN n.net ELSE n.moved END - COALESCE(b.by_core, 0) AS cents,
           s.settled_id, s.component AS settled_component, s.kind AS settled_kind,
           s.cents AS settled_cents, s.class AS settled_class, s.category AS settled_category,
           s.answered_by, s.first_id,
           (n.account_id, n.id) IN (
             SELECT t.account_id, t.component FROM settled AS t WHERE t.component IS NOT NULL
              UNION ALL
             SELECT t.account_id, t.answered_by FROM settled AS t WHERE t.answered_by IS NOT NULL)
             AS is_settled,
           -- Giving never explains a kind that Core doesn't know. Of a posted gift it explains the
           -- refunds and the disputes that it knows, and no refund that failed before.
           (n.class IN ('topup', 'topup_reversal')) IS FALSE AND CASE
             WHEN n.donation_id IS NOT NULL AND NOT n.posted OR n.class IN ('charge', 'charge_failure')
               THEN n.donation_id IS NOT NULL
             WHEN n.class IN ('refund', 'refund_failure') THEN EXISTS (
               SELECT 1 FROM private.gift_refunds AS r
                WHERE r.tenant_id = p_tenant_id
                  AND r.account = n.ref
                  AND r.livemode = n.livemode
                  AND r.refund_id = n.source_id
                  AND CASE n.class WHEN 'refund' THEN r.posted OR r.state <> 'failed'
                        ELSE r.posted AND r.state = 'failed' END)
             ELSE EXISTS (
               SELECT 1 FROM public.gift_disputes AS d
                WHERE d.tenant_id = p_tenant_id
                  AND d.provider_account_ref = n.ref
                  AND d.livemode = n.livemode
                  AND d.dispute_id = n.source_id
                  AND (n.class = 'dispute' OR EXISTS (
                    SELECT 1 FROM private.gift_dispute_steps AS t
                     WHERE t.tenant_id = p_tenant_id
                       AND t.gift_dispute_id = d.id
                       AND t.kind NOT IN ('opened', 'lost')))) END AS in_giving,
           -- A payment that the opening holds and that nobody posted, as far as it went back since.
           CASE WHEN n.held AND NOT n.before AND n.is_ours AND n.class IN ('refund', 'dispute')
                  AND NOT n.posted THEN n.donation_id END AS donation_id,
           CASE WHEN NOT n.posted THEN n.donation_id END AS unposted_id, n.failed,
           h.unbooked IS TRUE AS unbooked,
           h.undone IS TRUE OR (n.account_id, n.id) IN (
             SELECT r.account_id, r.id FROM returned_excess AS r) AS undone,
           (n.class IN ('dispute', 'dispute_reversal')
             AND n.source_id IN (SELECT c.reference FROM carried AS c)) IS TRUE AS carried
      FROM counted AS n
      LEFT JOIN booked AS b
        ON b.settlement_account_id = n.account_id AND b.component_id = n.id
      LEFT JOIN half AS h ON h.account_id = n.account_id AND h.id = n.id
      LEFT JOIN tied AS s ON s.account_id = n.account_id AND s.id = n.id
     WHERE n.currency = 'usd'
       AND (n.class IS NULL
            OR n.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                           'dispute_reversal', 'topup', 'topup_reversal'))
       AND (n.decided_later OR NOT n.before)
  ), judged AS MATERIALIZED (
    -- Only an entry that is still right can be turned around, and only once. One whose movement
    -- changed since has to go, and what came back is a decision of its own.
    SELECT m.*, m.settled_id IS NOT NULL AND m.settled_cents = -m.cents
             AND (m.answered_by = m.component) IS NOT FALSE
             AND (NOT m.in_giving OR m.settled_kind = 'unposted' OR m.unbooked)
             AND (m.account_id, m.settled_component, m.settled_cents) IN (
               SELECT x.account_id, x.component, x.cents FROM movement AS x WHERE x.is_settled)
             AS returns,
           -- Of a payment that Giving knows, what Giving never books: nobody can post it any more,
           -- or it went and came back, and a payout, the opening or a person has one half.
           m.settled_id IS NOT NULL AND m.settled_kind = 'unposted'
             OR CASE WHEN m.undone THEN FALSE
                  WHEN NOT m.in_giving THEN TRUE
                  WHEN m.carried THEN FALSE
                  WHEN m.unbooked OR m.unposted_id IS NOT NULL AND m.failed THEN TRUE
                  WHEN m.unposted_id IS NULL THEN FALSE
                  ELSE private.returned_staged_gift_closed(p_tenant_id, m.unposted_id) END AS waits
      FROM movement AS m
  ), step AS MATERIALIZED (
    SELECT s.*, d.dispute_id AS reference, d.donation_id, g.id AS gift_id,
           (s.recorded_at < p_approved_at
             AND (s.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) AS before,
           pg_catalog.lag(s.kind) OVER steps AS kind_before,
           pg_catalog.lag(s.step) OVER steps AS previous_step,
           pg_catalog.lead(s.kind) OVER steps AS kind_after,
           pg_catalog.count(*) FILTER (WHERE s.kind NOT IN ('opened', 'lost', 'lost_more')) OVER (
             PARTITION BY s.gift_dispute_id ORDER BY s.step
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) + 1 AS turn
      FROM private.gift_dispute_steps AS s
      JOIN public.gift_disputes AS d
        ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
      JOIN public.donations AS o
        ON o.tenant_id = d.tenant_id AND o.id = d.donation_id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
     WHERE s.tenant_id = p_tenant_id
       AND COALESCE(g.legal_entity_id, o.legal_entity_id) = p_legal_entity_id
       AND g.recorded_outside_asym IS NOT TRUE
       AND d.currency = 'usd'
       AND (d.livemode OR v_test_counts)
       -- A later take assigns more of the same loss to the gift. It is not a new processor
       -- movement. The sum of reversal entries below includes every take.
       AND s.kind <> 'lost_more'
    WINDOW steps AS (PARTITION BY s.gift_dispute_id ORDER BY s.step)
  ), taking AS MATERIALIZED (
    SELECT s.*, pg_catalog.max(s.step) FILTER (WHERE s.kind = 'opened'
             OR s.kind = 'lost' AND s.kind_before IS DISTINCT FROM 'opened') OVER (
             PARTITION BY s.gift_dispute_id ORDER BY s.step) AS taken_step
      FROM step AS s
  ), taken AS MATERIALIZED (
    -- Every step beside the one that took its money: the one that opened the dispute, or the
    -- loss itself. What of it was the gift's: what Giving wrote for the loss, or the shares
    -- that it kept when the dispute opened.
    SELECT s.*, w.amount_cents AS taken_cents, w.happened_at AS taken_at,
           w.recorded_at AS heard_at, w.before AS taken_before, c.cents AS carried_cents,
           c.owed AS carried_owed,
           e.cents AS written_cents,
           CASE WHEN w.line_shares IS NOT NULL THEN w.gift_cents ELSE 0 END AS shared_cents
      FROM taking AS s
      JOIN step AS w
        ON w.gift_dispute_id = s.gift_dispute_id AND w.step = s.taken_step
      LEFT JOIN carried AS c
        ON c.dispute_id = s.gift_dispute_id AND c.step = w.step
      LEFT JOIN LATERAL (
        SELECT pg_catalog.max(t.cents) AS cents
          FROM private.accounting_dispute_totals(p_tenant_id, s.gift_id, s.reference, s.kind) AS t
         WHERE s.kind IN ('lost', 'won_after_loss')
      ) AS e ON TRUE
  ), excess AS (
    SELECT t.*,
           CASE
             WHEN t.kind = 'opened' THEN -(t.taken_cents - t.shared_cents)
             WHEN t.kind = 'lost' THEN -(t.taken_cents - COALESCE(t.written_cents, 0))
             ELSE t.taken_cents - COALESCE(CASE WHEN t.kind = 'won_after_loss' THEN t.written_cents
                                             ELSE t.carried_cents END, 0)
           END AS cents,
           CASE
             WHEN t.kind IN ('opened', 'lost') AND t.gift_dispute_id IN (
               SELECT r.partial_dispute_id FROM returned_excess AS r) THEN 'came_back'
             WHEN t.kind = 'opened' THEN CASE
               WHEN t.kind_after IS NULL THEN CASE WHEN t.line_shares IS NOT NULL THEN 'open'
                 ELSE 'gone' END
               WHEN t.kind_after <> 'lost' AND c.stays THEN 'decide' ELSE 'gone' END
             WHEN t.kind <> 'lost' THEN 'decide'
             -- Giving writes the loss a moment after it hears of it.
             WHEN t.written_cents IS NULL AND t.shared_cents > 0 THEN 'gone'
             -- What came back before anyone said what it was needs no answer, unless a payout
             -- has only one half of it, or something else came back.
             WHEN t.kind_after IS NULL OR c.stays THEN 'decide'
             ELSE 'came_back' END AS standing
      FROM taken AS t
      LEFT JOIN (
        -- A payout has one half, or what came back isn't what went.
        SELECT o.source_id, o.turn, pg_catalog.bool_or(o.stays) AS stays,
               pg_catalog.bool_or(o.unbooked) AS unbooked
          FROM (
            SELECT p.source_id, p.turn, p.crossed AS stays, p.unbooked
              FROM pair AS p
             WHERE p.source_id IS NOT NULL
             UNION ALL
            SELECT h.source_id, h.turn,
                   pg_catalog.count(*) = 2 AND (pg_catalog.sum(h.moved) <> 0
                     OR pg_catalog.count(DISTINCT h.currency) = 2), FALSE
              FROM (
                SELECT n.account_id, n.source_id, n.moved, n.currency, pg_catalog.row_number() OVER (
                         PARTITION BY n.account_id, n.source_id, n.class
                         ORDER BY n.created_at, n.id COLLATE "C") AS turn
                  FROM counted AS n
                 WHERE n.class IN ('dispute', 'dispute_reversal')
              ) AS h
             GROUP BY h.account_id, h.source_id, h.turn
          ) AS o
         GROUP BY o.source_id, o.turn
      ) AS c ON c.source_id = t.reference AND c.turn = t.turn
     WHERE t.gift_id IS NOT NULL
       -- Of a dispute that Giving never books, each movement is asked for itself.
       AND c.unbooked IS NOT TRUE
       -- What the provider took before the opening is no more at the provider in its balances,
       -- and only what comes back of it is news.
       AND CASE WHEN t.kind IN ('opened', 'lost') THEN NOT t.taken_before
             ELSE t.taken_before AND NOT t.before END
  ), told AS MATERIALIZED (
    SELECT b.settlement_account_id AS account_id, b.component_id AS id, b.amount, b.by_core,
           f.fact_id
      FROM booked AS b
     CROSS JOIN LATERAL pg_catalog.unnest(b.fact_ids) AS f(fact_id)
  ), won AS MATERIALIZED (
    -- The provider gave back what it had taken for good, and a person had booked the loss or
    -- what it took above the gift. The gift's part of it is a step in the list of refunds.
    SELECT t.gift_dispute_id AS dispute_id, t.step, t.happened_at, t.recorded_at, t.gift_id,
           t.donation_id, l.id AS loss_id, x.id AS excess_id, l.kind AS loss_kind,
           l.cents AS loss_cents, x.cents AS excess_cents,
           l.id IS NULL AND t.kind = 'won_after_loss' AND COALESCE(p.written_cents, 0) > 0
             AS with_the_step,
           CASE WHEN l.id IS NULL
             THEN CASE t.kind WHEN 'won_after_loss' THEN COALESCE(t.written_cents, p.written_cents, 0)
               ELSE t.shared_cents END ELSE 0 END AS of_the_gift,
           private.accounting_dispute_fact_id(t.gift_dispute_id, t.step) AS fact_id,
           private.accounting_dispute_fact_id(t.gift_dispute_id, p.step) AS lost_id,
           private.accounting_money_excess_id(t.gift_dispute_id, t.step) AS rest_id
      FROM taken AS t
      JOIN taken AS p
        ON p.gift_dispute_id = t.gift_dispute_id AND p.step = t.previous_step
      LEFT JOIN settled AS l
        ON l.dispute_id = p.gift_dispute_id AND l.step = p.step AND l.kind <> 'excess'
      LEFT JOIN settled AS x
        ON x.dispute_id = p.gift_dispute_id AND x.step = p.step AND x.kind = 'excess'
     WHERE t.kind IN ('won', 'called_off', 'won_after_loss')
       AND (l.id IS NOT NULL OR x.id IS NOT NULL)
  ), failed AS MATERIALIZED (
    -- A refund that failed after all, and a person had booked it.
    SELECT s.*, b.fact_id, b.entry_number, b.happened_at, b.recorded_at, g.donation_id
      FROM settled AS s
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = s.gift_id
     CROSS JOIN LATERAL (
       SELECT private.accounting_refund_fact_id(
                s.gift_id, pg_catalog.min(l.source_key), 'refund_reinstatement') AS fact_id,
              pg_catalog.max(l.entry_number)::INTEGER AS entry_number,
              pg_catalog.min(private.gift_change_happened_at(l)) AS happened_at,
              pg_catalog.min(l.created_at) AS recorded_at
         FROM public.posted_gift_entries AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.posted_gift_id = s.gift_id
          AND l.entry_kind = 'refund_reinstatement'
          AND private.accounting_refund_fact_id(
                l.posted_gift_id, l.source_key, 'refund_reversal') = s.money_id
       HAVING pg_catalog.count(*) > 0
     ) AS b
     WHERE s.kind = 'refund'
  ), answer AS MATERIALIZED (
    -- Both beside the movement that brought the money. What a person booked is reversed as it
    -- was when exactly that came back.
    SELECT w.fact_id, w.rest_id, w.loss_id, w.excess_id, w.loss_kind, w.loss_cents,
           w.excess_cents, w.dispute_id, w.step AS version, w.happened_at, w.recorded_at,
           w.gift_id, w.donation_id, w.with_the_step, w.of_the_gift, t.account_id, t.id,
           t.amount AS moved,
           t.amount IS NULL
             OR t.amount = w.of_the_gift - COALESCE(w.loss_cents, 0) - COALESCE(w.excess_cents, 0)
             -- What was above the gift and nobody booked came back with it.
             OR (w.excess_id IS NULL AND t.amount = -o.amount) IS TRUE AS exact
      FROM won AS w
      LEFT JOIN told AS t ON t.fact_id = w.fact_id
      LEFT JOIN told AS o ON o.fact_id = w.lost_id
     UNION ALL
    SELECT f.fact_id, NULL, f.id, NULL, 'refund', f.cents, NULL, NULL, f.entry_number,
           f.happened_at, f.recorded_at, f.gift_id, f.donation_id, FALSE, 0, t.account_id, t.id,
           t.amount, (t.amount = -f.cents) IS NOT FALSE
      FROM failed AS f
      LEFT JOIN told AS t ON t.fact_id = f.fact_id
  ), found AS (
    SELECT m.id, CASE WHEN m.returns THEN m.settled_kind
                   WHEN m.donation_id IS NULL THEN 'movement' ELSE 'unposted' END AS kind,
           CASE WHEN m.returns THEN 'returns' WHEN m.waits THEN 'decide' ELSE 'gone' END AS state,
           m.cents, m.created_at, m.read_at, m.account_id, m.component, NULL::UUID AS dispute_id,
           m.version, CASE WHEN m.returns THEN m.settled_class ELSE m.class END AS class,
           CASE WHEN m.returns THEN m.settled_category ELSE m.reporting_category END
             AS reporting_category,
           m.evidence, NULL::UUID AS gift_id, COALESCE(m.donation_id, m.unposted_id) AS donation_id,
           o.parts AS shares, NULL::JSONB AS owed,
           o.funds, CASE WHEN m.returns THEN ARRAY[m.settled_id] END AS settled_ids,
           NULL::UUID AS goes_with, FALSE AS with_the_step,
           COALESCE(m.settled_id, (
             SELECT b.settled_id FROM named_before AS b
              WHERE b.account_id = m.account_id AND b.id = m.component)) AS belongs_to,
           -- Half of money that came and went says nothing before the other half is decided.
           NOT m.returns AND ((m.account_id, m.first_id) IN (
             SELECT x.account_id, x.component FROM judged AS x
              WHERE x.waits AND x.cents <> 0 AND NOT x.is_settled)) IS TRUE AS other_first
      FROM judged AS m
      LEFT JOIN LATERAL (
        SELECT h.parts, h.funds
          FROM private.accounting_opening_payment_funds(
            p_tenant_id, p_legal_entity_id, m.donation_id, -m.cents, m.id, NULL, NULL) AS h
         WHERE m.donation_id IS NOT NULL AND m.waits
           AND (p_money_ids IS NULL OR m.id = ANY (p_money_ids))
      ) AS o ON TRUE
     UNION ALL
    SELECT private.accounting_money_excess_id(e.gift_dispute_id, e.step), 'excess', e.standing,
           e.cents, CASE WHEN e.kind IN ('opened', 'lost') THEN e.taken_at ELSE e.happened_at END,
           e.recorded_at, NULL, NULL, e.gift_dispute_id, e.step, NULL, NULL, NULL, e.gift_id,
           e.donation_id, NULL, NULL, NULL, NULL, NULL, FALSE, NULL, FALSE
      FROM excess AS e
     WHERE CASE WHEN e.kind IN ('opened', 'lost') THEN e.cents < 0 ELSE e.cents > 0 END
     UNION ALL
    -- The end of a dispute that the opening holds, of a payment that nobody ever posted. One
    -- that was lost and won before anyone booked the loss only brought the money back.
    SELECT private.accounting_dispute_fact_id(t.gift_dispute_id, t.step), 'unposted',
           CASE WHEN t.kind_after IS NULL THEN 'decide' ELSE 'came_back' END,
           CASE t.kind WHEN 'lost' THEN -t.carried_cents ELSE t.carried_cents END,
           t.happened_at, t.recorded_at, NULL, NULL, t.gift_dispute_id, t.step, NULL, NULL, NULL,
           NULL, t.donation_id, NULL, t.carried_owed, NULL, NULL, NULL, FALSE, NULL, FALSE
      FROM taken AS t
     WHERE t.gift_id IS NULL
       AND t.carried_cents IS NOT NULL
       AND CASE WHEN t.kind = 'won_after_loss' THEN t.step = t.taken_step + 2
                  AND NOT EXISTS (SELECT 1 FROM won AS w
                                   WHERE w.dispute_id = t.gift_dispute_id AND w.step = t.step)
             ELSE t.step = t.taken_step + 1 AND t.kind IN ('lost', 'won', 'called_off') END
     UNION ALL
    SELECT a.fact_id, a.loss_kind, 'returns', -a.loss_cents, a.happened_at, a.recorded_at, NULL,
           NULL, a.dispute_id, a.version, NULL, NULL, NULL, a.gift_id, a.donation_id, NULL, NULL,
           NULL, ARRAY[a.loss_id], NULL, FALSE, NULL, FALSE
      FROM answer AS a
     WHERE a.exact AND a.loss_id IS NOT NULL
     UNION ALL
    SELECT a.rest_id, 'excess', 'returns', -a.excess_cents, a.happened_at, a.recorded_at, NULL,
           NULL, a.dispute_id, a.version, NULL, NULL, NULL, a.gift_id, a.donation_id, NULL, NULL,
           NULL, ARRAY[a.excess_id], CASE WHEN a.loss_id IS NOT NULL THEN a.fact_id END,
           a.with_the_step, NULL, FALSE
      FROM answer AS a
     WHERE a.exact AND a.excess_id IS NOT NULL
     UNION ALL
    -- More or less than that is a decision of its own, about what the movement still has.
    SELECT CASE WHEN a.loss_id IS NULL THEN a.rest_id ELSE a.fact_id END, 'movement', 'decide',
           a.moved - a.of_the_gift, n.created_at, n.read_at, n.account_id, n.id, NULL, n.version,
           n.class, n.reporting_category, n.evidence, NULL, a.donation_id, NULL, NULL, NULL, NULL,
           NULL, FALSE, COALESCE(changed.id, a.loss_id, a.excess_id), changed.id IS NOT NULL
      FROM answer AS a
      JOIN counted AS n ON n.account_id = a.account_id AND n.id = a.id
      -- A later take reduced the excess. Once its old entry goes, the apparent
      -- difference on the return can disappear. The list and preview wait together.
      LEFT JOIN settled AS changed ON changed.id = a.excess_id AND EXISTS (
        SELECT 1 FROM private.gift_dispute_steps AS t
         WHERE t.tenant_id = p_tenant_id AND t.gift_dispute_id = changed.dispute_id
           AND t.step > changed.step AND t.kind = 'lost_more'
           AND t.gift_cents - t.amount_cents > changed.cents)
     WHERE NOT a.exact
  )
  SELECT f.id, f.kind, f.state, f.cents,
         GREATEST((f.created_at AT TIME ZONE v_zone)::DATE, p_opening_date),
         (f.read_at AT TIME ZONE v_zone)::DATE, f.account_id, f.component, f.dispute_id, f.version,
         f.class, f.reporting_category, f.evidence, f.gift_id, f.donation_id, f.shares, f.owed,
         f.funds, f.settled_ids, f.goes_with, f.with_the_step, f.belongs_to, f.other_first
    FROM found AS f
   WHERE CASE WHEN p_money_ids IS NULL THEN f.cents <> 0 AND f.state IN ('decide', 'open', 'returns')
           ELSE f.id = ANY (p_money_ids) OR f.goes_with = ANY (p_money_ids) END
   UNION ALL
  -- A refund or a loss of a gift, for which the books have nothing left. The list of refunds
  -- says which these are (private.accounting_refund_candidate).
  SELECT r.refund_id, CASE r.event WHEN 'refund' THEN 'refund' ELSE 'loss' END, 'passed_on',
         -r.amount, GREATEST(r.happened_on, p_opening_date), r.recorded_on, NULL, NULL,
         (r.dispute ->> 'id')::UUID, r.revision, NULL, NULL, NULL, r.posted_gift_id,
         r.contribution_id, r.lines, NULL, NULL, NULL, NULL, FALSE, NULL, FALSE
    FROM private.accounting_refund_facts_stored(
           p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at,
           COALESCE(p_money_ids, '{}'::UUID[]), NULL, NULL) AS r
   WHERE p_money_ids IS NOT NULL
     AND r.refund_id = ANY (p_money_ids)
     AND r.event IN ('refund', 'dispute_lost', 'dispute_lost_more')
     AND r.amount > 0;
END;
$$;

CREATE FUNCTION private.accounting_money_facts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_money_ids UUID[]
)
RETURNS TABLE (
  money_id UUID,
  kind TEXT,
  state TEXT,
  amount BIGINT,
  happened_on DATE,
  recorded_on DATE,
  settlement_account_id UUID,
  component_id TEXT,
  gift_dispute_id UUID,
  revision INTEGER,
  class TEXT,
  category TEXT,
  evidence_sha256 TEXT,
  posted_gift_id UUID,
  contribution_id UUID,
  lines JSONB,
  held JSONB,
  funds JSONB,
  settled_ids UUID[],
  goes_with UUID,
  with_the_step BOOLEAN,
  belongs_to UUID,
  other_first BOOLEAN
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

  RETURN QUERY
  SELECT f.*
    FROM private.accounting_money_facts_stored(
      p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, p_money_ids) AS f;
END;
$$;

CREATE FUNCTION private.accounting_money_parts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_money_id UUID,
  p_posted_gift_id UUID,
  p_refund_role TEXT,
  p_dispute_role TEXT,
  OUT parts JSONB,
  OUT held JSONB,
  OUT fund_fixed BOOLEAN,
  OUT others_first BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fact RECORD;
  v_gift_lines JSONB;
BEGIN
  SELECT * INTO v_fact
    FROM private.accounting_refund_facts(
           p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, ARRAY[p_money_id], NULL,
           p_posted_gift_id) AS f
   WHERE f.refund_id = p_money_id;

  SELECT k.lines INTO v_gift_lines
    FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

  -- While another change of the gift can go in, it takes what still stands before this one does.
  others_first := EXISTS (
    SELECT 1
      FROM private.accounting_refund_turns(
             p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, p_posted_gift_id,
             p_refund_role, v_gift_lines, FALSE, p_dispute_role) AS t);
  fund_fixed := v_fact.dispute ->> 'opening' IS NOT NULL;

  IF fund_fixed THEN
    parts := private.accounting_opening_dispute_parts_found(
      p_tenant_id, p_posted_gift_id, v_fact.lines, v_gift_lines, v_fact.dispute -> 'opening',
      p_dispute_role, '[]');

    SELECT pg_catalog.jsonb_agg(o.owed OPERATOR(pg_catalog.-) 'restricted' ORDER BY o.place)
      INTO held
      FROM pg_catalog.jsonb_array_elements(v_fact.dispute -> 'opening')
             WITH ORDINALITY AS o(owed, place);
  ELSE
    parts := private.accounting_refund_parts_found(
      p_tenant_id, p_posted_gift_id, v_fact.lines,
      CASE v_fact.event WHEN 'refund' THEN p_refund_role ELSE p_dispute_role END,
      v_gift_lines, '[]');

    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('fund_id', o.fund_id, 'amount', o.amount)
             ORDER BY o.fund_id)
      INTO held
      FROM (
        SELECT l.fund_id, pg_catalog.sum(l.debit_amount)::BIGINT AS amount
          FROM private.accounting_posting_intents AS i
          JOIN private.accounting_effect_lines AS l
            ON l.tenant_id = i.tenant_id
           AND l.posting_intent_id = i.id
           AND l.account_role = 'processor_dispute_receivable'
         WHERE i.tenant_id = p_tenant_id
           AND i.posted_gift_id = p_posted_gift_id
           AND i.source_event = 'dispute_opened'
           AND i.source_fact_id = (v_fact.dispute ->> 'before_fact_id')::UUID
         GROUP BY l.fund_id
      ) AS o;
  END IF;

  held := COALESCE(held, '[]');
END;
$$;

CREATE FUNCTION private.accounting_money_rows(
  p_amount BIGINT,
  p_choice JSONB,
  p_parts JSONB,
  p_held JSONB
)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH empty AS (
    SELECT pg_catalog.jsonb_build_object(
             'posted_gift_line_id', NULL, 'account_id', NULL, 'activity', NULL, 'purpose', NULL,
             'missionary_id', NULL, 'donor_restriction', NULL, 'support_condition', NULL,
             'expense_function', NULL, 'activity_region', NULL) AS line
  ), chosen AS (
    SELECT pg_catalog.jsonb_build_object(
             'account_role', p_choice -> 'role',
             'account_id', p_choice -> 'account_id',
             'donor_restriction', CASE WHEN p_choice ->> 'role' IN ('expense', 'other_income')
               THEN 'without_donor_restrictions' END,
             'expense_function', p_choice -> 'expense_function',
             'activity_region', p_choice -> 'activity_region') AS line
     WHERE p_choice ->> 'role' IS NOT NULL
  ), written AS (
    -- What the books still have of a gift goes from where it stands. The rest goes where the
    -- person said.
    SELECT 1 AS block, p.place,
           e.line || CASE WHEN p.part ->> 'account_role' IS NULL
             THEN p.part || c.line || pg_catalog.jsonb_build_object(
               'fund_id', CASE WHEN p.part ->> 'posted_gift_line_id' IS NULL
                 THEN COALESCE(p.part ->> 'fund_id', p_choice ->> 'fund_id')
                 ELSE COALESCE(p_choice ->> 'fund_id', p.part ->> 'fund_id') END)
             ELSE p.part END || '{"side": "debit"}'::JSONB AS line
      FROM pg_catalog.jsonb_array_elements(p_parts) WITH ORDINALITY AS p(part, place)
     CROSS JOIN empty AS e
      LEFT JOIN chosen AS c ON TRUE
     UNION ALL
    SELECT 2, h.place,
           e.line || c.line || h.owed || pg_catalog.jsonb_build_object(
             'side', CASE WHEN p_amount < 0 THEN 'debit' ELSE 'credit' END)
      FROM pg_catalog.jsonb_array_elements(p_held) WITH ORDINALITY AS h(owed, place)
     CROSS JOIN empty AS e
     CROSS JOIN chosen AS c
     WHERE p_parts = '[]'::JSONB
     UNION ALL
    SELECT 3, 1,
           e.line || c.line || pg_catalog.jsonb_build_object(
             'side', CASE WHEN p_amount < 0 THEN 'debit' ELSE 'credit' END,
             'amount', pg_catalog.abs(p_amount),
             'fund_id', p_choice -> 'fund_id')
      FROM empty AS e
     CROSS JOIN chosen AS c
     WHERE p_parts || p_held = '[]'::JSONB
     UNION ALL
    -- What the provider owed for a dispute is over, however it ended.
    SELECT 4, h.place,
           e.line || h.owed || pg_catalog.jsonb_build_object(
             'side', 'credit', 'account_role', 'processor_dispute_receivable')
      FROM pg_catalog.jsonb_array_elements(p_held) WITH ORDINALITY AS h(owed, place)
     CROSS JOIN empty AS e
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(w.line ORDER BY w.block, w.place), '[]'::JSONB)
    FROM written AS w;
$$;

CREATE FUNCTION private.accounting_money_turned_rows(
  p_tenant_id UUID,
  p_intent_id UUID,
  p_with_owed BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', u.posted_gift_line_id,
             'side', CASE WHEN l.debit_amount IS NULL THEN 'debit' ELSE 'credit' END,
             'amount', COALESCE(l.debit_amount, l.credit_amount),
             'account_role', l.account_role,
             'account_id', l.account_id,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition,
             'expense_function', l.expense_function,
             'activity_region', l.activity_region)
           ORDER BY l.ordinal), '[]'::JSONB)
    FROM private.accounting_effect_lines AS l
    LEFT JOIN private.accounting_coverage_units AS u
      ON u.tenant_id = l.tenant_id
     AND u.posting_intent_id = l.posting_intent_id
     AND u.covered_by_ordinal = l.ordinal
   WHERE l.tenant_id = p_tenant_id
     AND l.posting_intent_id = p_intent_id
     AND l.account_role <> 'processor_clearing'
     -- Money that comes back comes to the provider's balance and is owed no more.
     AND (p_with_owed OR l.account_role <> 'processor_dispute_receivable');
$$;

CREATE FUNCTION private.accounting_money_lines(p_rows JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH part AS (
    SELECT r.line, r.place, r.line ->> 'fund_id' AS fund_id,
           CASE r.line ->> 'side' WHEN 'debit' THEN 1 ELSE -1 END
             * (r.line ->> 'amount')::BIGINT AS cents
      FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r(line, place)
  ), written AS (
    SELECT 1 AS block, p.place,
           p.line OPERATOR(pg_catalog.-) 'posted_gift_line_id'
             OPERATOR(pg_catalog.-) CASE WHEN p.line ->> 'account_id' IS NULL
               THEN 'account_id' ELSE '' END
             || pg_catalog.jsonb_build_object('line_key', 'money:' || p.place) AS line
      FROM part AS p
     UNION ALL
    -- The rest of every Fund is its money at the provider.
    SELECT 2, pg_catalog.min(p.place),
           pg_catalog.jsonb_build_object(
             'line_key', 'money:processor:' || p.fund_id,
             'side', CASE WHEN pg_catalog.sum(p.cents) > 0 THEN 'credit' ELSE 'debit' END,
             'amount', pg_catalog.abs(pg_catalog.sum(p.cents)),
             'account_role', 'processor_clearing',
             'activity', NULL,
             'purpose', NULL,
             'fund_id', p.fund_id,
             'missionary_id', NULL,
             'donor_restriction', NULL,
             'support_condition', NULL,
             'expense_function', NULL,
             'activity_region', NULL)
      FROM part AS p
     GROUP BY p.fund_id
    HAVING pg_catalog.sum(p.cents) <> 0
  ), ordered AS (
    SELECT w.line, pg_catalog.row_number() OVER (ORDER BY w.block, w.place) AS ordinal
      FROM written AS w
  )
  SELECT pg_catalog.jsonb_agg(
           o.line || pg_catalog.jsonb_build_object('ordinal', o.ordinal) ORDER BY o.ordinal)
    FROM ordered AS o;
$$;

CREATE FUNCTION private.accounting_money_units(p_rows JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', r.line -> 'posted_gift_line_id',
             'amount', r.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', r.place)
           ORDER BY r.place), '[]'::JSONB)
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r(line, place)
   WHERE r.line ->> 'posted_gift_line_id' IS NOT NULL;
$$;

CREATE FUNCTION private.accounting_money_content(
  p_facts JSONB,
  p_rows JSONB,
  OUT amount BIGINT,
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
  v_lines JSONB := private.accounting_money_lines(p_rows);
  v_intent_sha256 TEXT;
BEGIN
  SELECT pg_catalog.sum((l.line ->> 'amount')::BIGINT) INTO amount
    FROM pg_catalog.jsonb_array_elements(v_lines) AS l(line)
   WHERE l.line ->> 'side' = 'debit';

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 7,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'currency', 'usd',
    'amount', amount,
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'event', p_facts -> 'event',
      'money_fact_id', p_facts -> 'fact_id',
      'money_id', p_facts -> 'money_id',
      'settlement_account_id', p_facts -> 'settlement_account_id',
      'money_component_id', p_facts -> 'component_id',
      'money_dispute_id', p_facts -> 'gift_dispute_id',
      'posted_gift_id', p_facts -> 'posted_gift_id',
      'revision', p_facts -> 'revision',
      'evidence_sha256', p_facts -> 'evidence_sha256',
      'class', p_facts -> 'class',
      'category', p_facts -> 'category'),
    'money', p_facts -> 'money',
    'dates', pg_catalog.jsonb_build_object(
      'source_effective_date', p_facts -> 'happened_on',
      'discovery_date', p_facts -> 'recorded_on',
      'accounting_date', p_facts -> 'accounting_date',
      'provider_posting_date', NULL,
      'month_state', p_facts -> 'month_state'),
    'treatment', p_facts -> 'treatment',
    'correction_rules', p_facts -> 'correction_rules',
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version', 'sha256', p_facts -> 'policy_sha256')
  )::TEXT;
  v_intent_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex');

  effect := pg_catalog.jsonb_build_object(
    'builder_version', 7,
    'destination', 'core_ledger',
    'intent_sha256', v_intent_sha256,
    'currency', 'usd',
    'lines', v_lines
  )::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 5,
    'intent_sha256', v_intent_sha256,
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', 'usd',
    'amount', amount,
    'units', private.accounting_money_units(p_rows)
  )::TEXT;
END;
$$;

CREATE FUNCTION private.accounting_store_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_policy_version BIGINT,
  p_policy_sha256 TEXT,
  p_money JSONB,
  p_command_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stored private.accounting_posting_intents;
BEGIN
  INSERT INTO private.accounting_posting_intents (
    tenant_id, legal_entity_id, source_family, contract_version, source_event, source_fact_id,
    money_id, money_component_id, money_dispute_id, money_intent_id, settlement_account_id,
    posted_gift_id, source_revision, currency, amount, accounting_date, policy_version,
    policy_sha256, intent_content, intent_sha256, effect_content, effect_sha256,
    coverage_content, coverage_sha256, command_id
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, p_money ->> 'event',
    (p_money ->> 'fact_id')::UUID, (p_money ->> 'money_id')::UUID, p_money ->> 'component_id',
    (p_money ->> 'gift_dispute_id')::UUID, (p_money ->> 'undoes_intent_id')::UUID,
    (p_money ->> 'settlement_account_id')::UUID, (p_money ->> 'posted_gift_id')::UUID,
    (p_money ->> 'revision')::INTEGER, 'usd', (p_money ->> 'amount')::BIGINT,
    (p_money ->> 'accounting_date')::DATE, p_policy_version, p_policy_sha256,
    p_money ->> 'intent',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_money ->> 'intent', 'UTF8')), 'hex'),
    p_money ->> 'effect',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_money ->> 'effect', 'UTF8')), 'hex'),
    p_money ->> 'coverage',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_money ->> 'coverage', 'UTF8')), 'hex'),
    p_command_id
  )
  RETURNING * INTO v_stored;

  INSERT INTO private.accounting_effect_lines (
    tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, account_id,
    debit_amount, credit_amount, activity, purpose, fund_id, missionary_id, donor_restriction,
    support_condition, expense_function, activity_region
  )
  SELECT p_tenant_id, v_stored.id, l.ordinal, l.line_key, v_stored.currency, l.account_role,
         l.account_id,
         CASE WHEN l.side = 'debit' THEN l.amount END,
         CASE WHEN l.side = 'credit' THEN l.amount END,
         l.activity, l.purpose, l.fund_id, l.missionary_id, l.donor_restriction,
         l.support_condition, l.expense_function, l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_stored.effect_content::JSONB -> 'lines') AS l(
      ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT,
      account_id UUID, activity TEXT, purpose TEXT, fund_id UUID, missionary_id UUID,
      donor_restriction TEXT, support_condition TEXT, expense_function TEXT,
      activity_region TEXT);

  INSERT INTO private.accounting_coverage_units (
    tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
    posted_gift_line_id, amount, disposition, exclusion_reason, covered_by_ordinal
  )
  SELECT p_tenant_id, v_stored.id, v_stored.posted_gift_id, p_legal_entity_id, v_stored.currency,
         u.posted_gift_line_id, u.amount, u.disposition, u.exclusion_reason, u.covered_by_ordinal
    FROM pg_catalog.jsonb_to_recordset(v_stored.coverage_content::JSONB -> 'units') AS u(
      posted_gift_line_id UUID, amount BIGINT, disposition TEXT, exclusion_reason TEXT,
      covered_by_ordinal INTEGER);

  RETURN v_stored.id;
END;
$$;

CREATE FUNCTION private.accounting_money_review_lines(p_intents JSONB)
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
             'purpose', s.purpose,
             'amount', s.amount)
           || CASE WHEN s.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', s.account_id) END
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C", s.account_id),
         '[]'::JSONB)
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.purpose, l.account_id,
             pg_catalog.sum(l.amount)::BIGINT AS amount
        FROM pg_catalog.jsonb_array_elements(p_intents) AS i(intent),
             LATERAL pg_catalog.jsonb_to_recordset(
               (i.intent ->> 'effect')::JSONB -> 'lines') AS l(
                 side TEXT, amount BIGINT, account_role TEXT, fund_id UUID, donor_restriction TEXT,
                 purpose TEXT, account_id UUID)
       GROUP BY 1, 2, 3, 4, 5, 6
    ) AS s;
$$;

CREATE FUNCTION private.accounting_money_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_intents JSONB,
  p_facts JSONB,
  OUT blocks JSONB,
  OUT recorded JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_lines JSONB := private.accounting_money_review_lines(p_intents);
  v_accounts JSONB;
BEGIN
  SELECT r.accounts, r.blocks INTO v_accounts, blocks
    FROM private.accounting_review_accounts(p_tenant_id, p_legal_entity_id, p_intents) AS r;

  recorded := private.accounting_review_recorded(p_tenant_id, v_lines, v_accounts);

  IF p_intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'review_version', 6,
    'holds', 'money',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', pg_catalog.jsonb_build_object(
      'kind', 'core_ledger', 'native_preparation', p_facts -> 'native_preparation'),
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version', 'sha256', p_facts -> 'policy_sha256'),
    'period', pg_catalog.jsonb_build_object(
      'start', p_facts -> 'period_start', 'state', p_facts -> 'period_state'),
    'currency', 'usd',
    'totals', (
      SELECT pg_catalog.jsonb_build_object(
               'money', pg_catalog.count(*),
               'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT))
        FROM pg_catalog.jsonb_array_elements(p_intents) AS i(intent)),
    'money', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fact_id', i.intent -> 'fact_id',
                 'money_id', i.intent -> 'money_id',
                 'event', i.intent -> 'event',
                 'revision', i.intent -> 'revision',
                 'amount', i.intent -> 'amount',
                 'accounting_date', i.intent -> 'accounting_date',
                 'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
                 'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
               ORDER BY i.place)
        FROM pg_catalog.jsonb_array_elements(p_intents) WITH ORDINALITY AS i(intent, place)),
    'lines', v_lines,
    'accounts', v_accounts
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;

CREATE FUNCTION private.accounting_store_money_release(
  p_person tenant_guard.command_context,
  p_release private.accounting_releases,
  p_intents UUID[],
  p_correlation_id UUID
)
RETURNS private.accounting_releases
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_release private.accounting_releases;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
  INSERT INTO private.accounting_releases (
    id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
    holds, period_start, currency, gift_count, amount, policy_version, review_content,
    review_sha256, reason, released_by, released_by_assignment_id, command_id
  )
  SELECT (p_release).id, (p_person).tenant_id, (p_release).legal_entity_id,
         COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                    WHERE r.tenant_id = (p_person).tenant_id
                      AND r.legal_entity_id = (p_release).legal_entity_id), 0) + 1,
         'core_ledger', (p_release).native_preparation, 'posted_contributions', 'money',
         (p_release).period_start, c.content ->> 'currency', pg_catalog.cardinality(p_intents),
         (c.content #>> '{totals,amount}')::BIGINT, (p_release).policy_version,
         (p_release).review_content, (p_release).review_sha256, (p_release).reason,
         (p_person).actor_id, (p_person).assignment_id, (p_release).command_id
    FROM (SELECT (p_release).review_content::JSONB AS content) AS c
  RETURNING * INTO v_release;

  INSERT INTO private.accounting_release_gifts (
    tenant_id, release_id, legal_entity_id, currency, ordinal, posting_intent_id, posted_gift_id
  )
  SELECT v_release.tenant_id, v_release.id, v_release.legal_entity_id, v_release.currency,
         u.place, i.id, i.posted_gift_id
    FROM pg_catalog.unnest(p_intents) WITH ORDINALITY AS u(id, place)
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = v_release.tenant_id AND i.id = u.id;

  -- All Funds first, in one order, as every release takes them.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_release.tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM private.accounting_effect_lines AS l
         WHERE l.tenant_id = v_release.tenant_id AND l.posting_intent_id = ANY (p_intents))
    ORDER BY f.id
      FOR KEY SHARE;

  FOR v_posting IN
    SELECT i.id, i.source_fact_id AS fact_id, i.accounting_date, (
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'account_role', l.account_role,
                        'debit_amount', l.debit_amount,
                        'credit_amount', l.credit_amount,
                        'fund_id', l.fund_id,
                        'missionary_id', l.missionary_id,
                        'donor_restriction', l.donor_restriction)
                      || CASE WHEN l.expense_function IS NULL THEN '{}'::JSONB
                           ELSE pg_catalog.jsonb_build_object(
                             'expense_function', l.expense_function,
                             'activity_region', l.activity_region) END
                      || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                           ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
                      ORDER BY l.ordinal)
               FROM private.accounting_effect_lines AS l
              WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id) AS lines
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
     WHERE g.tenant_id = v_release.tenant_id AND g.release_id = v_release.id
     ORDER BY g.ordinal
  LOOP
    v_posted := private.post_native_entry(
      v_release.tenant_id, v_release.legal_entity_id, 'source_fact', p_person,
      pg_catalog.jsonb_build_object(
        'entry_date', v_posting.accounting_date,
        'entry_kind', 'release',
        'reason', v_release.reason,
        'posting_intent_id', v_posting.id,
        'lines', v_posting.lines),
      NULL,
      pg_catalog.md5(
        v_release.command_id::TEXT || ':entry:' || v_posting.fact_id::TEXT)::UUID,
      p_correlation_id);

    IF v_posted ->> 'outcome' <> 'applied' THEN
      RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
    END IF;
  END LOOP;

  v_evidence := private.accounting_release_evidence(v_release.tenant_id, v_release.id);

  INSERT INTO private.accounting_evidence_artifacts (
    tenant_id, release_id, content, content_sha256
  )
  VALUES (
    v_release.tenant_id, v_release.id, v_evidence,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_evidence, 'UTF8')), 'hex')
  );

  RETURN v_release;
END;
$$;

CREATE FUNCTION private.accounting_money_undoing(
  p_intent private.accounting_posting_intents,
  p_event TEXT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- What the entry of another one keeps of it: the same source, and the text it answers.
  SELECT pg_catalog.jsonb_build_object(
    'event', p_event,
    'fact_id', private.accounting_money_fact_id(p_event, (p_intent).id),
    'undoes_intent_id', (p_intent).id,
    'money_id', (p_intent).money_id,
    'settlement_account_id', (p_intent).settlement_account_id,
    'component_id', (p_intent).money_component_id,
    'gift_dispute_id', (p_intent).money_dispute_id,
    'posted_gift_id', (p_intent).posted_gift_id,
    'revision', (p_intent).source_revision,
    'evidence_sha256', (p_intent).intent_content::JSONB #> '{source,evidence_sha256}',
    'class', (p_intent).intent_content::JSONB #> '{source,class}',
    'category', (p_intent).intent_content::JSONB #> '{source,category}',
    'money', pg_catalog.jsonb_build_object(
      'kind', (p_intent).intent_content::JSONB #> '{money,kind}',
      'amount', -((p_intent).intent_content::JSONB #>> '{money,amount}')::BIGINT,
      'undoes_sha256', (p_intent).intent_sha256));
$$;

CREATE FUNCTION private.accounting_money_after(p_tenant_id UUID, p_money_id UUID, p_but_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The take-back that the next entry of this money follows, or the money itself for the first.
  SELECT COALESCE((
    SELECT b.id
      FROM private.accounting_posting_intents AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.money_id = p_money_id
       AND b.source_event = 'money_taken_back'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS s
          WHERE s.tenant_id = b.tenant_id
            AND s.money_id = b.money_id
            AND s.source_event <> 'money_taken_back'
            AND s.source_fact_id = private.accounting_money_fact_id(s.source_event, b.id)
            AND s.id IS DISTINCT FROM p_but_id)
  ), p_money_id);
$$;

CREATE FUNCTION private.accounting_money_not_before(
  p_tenant_id UUID,
  p_day DATE,
  p_money_id UUID,
  p_dispute_id UUID,
  p_step INTEGER,
  p_undoes_id UUID,
  p_but_id UUID
)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Never before what it answers: the time it was booked before, the step that opened the
  -- dispute, what a person booked of it, or the entry that it comes back for. When that is money
  -- that came later, it keeps its own day.
  SELECT GREATEST(p_day, pg_catalog.max(i.accounting_date))
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id IS DISTINCT FROM p_but_id
     AND (i.money_id = p_money_id
          OR i.id = p_undoes_id
             AND (i.intent_content::JSONB #>> '{dates,source_effective_date}')::DATE <= p_day
          OR i.gift_dispute_id = p_dispute_id AND i.source_revision <= p_step
          OR p_undoes_id IS NOT NULL
             AND i.money_dispute_id = p_dispute_id
             AND (i.source_revision < p_step
                  OR i.source_revision = p_step AND i.source_event = 'money_taken_back'));
$$;

CREATE FUNCTION private.accounting_money_text_rows(p_money JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.accounting_money_rows(
    (p_money ->> 'amount')::BIGINT, NULLIF(p_money -> 'choice', 'null'::JSONB),
    p_money -> 'parts', p_money -> 'held');
$$;

CREATE FUNCTION private.accounting_money_complete(p_intent private.accounting_posting_intents)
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
  v_money JSONB := v_intent -> 'money';
  v_opening DATE;
  v_approved_at TIMESTAMPTZ;
  v_zone TEXT;
  v_undone private.accounting_posting_intents;
  v_fact RECORD;
  v_rows JSONB;
  v_source BOOLEAN;
  v_day DATE;
  v_heard DATE;
  v_from DATE;
BEGIN
  IF private.native_money_intent_holds(p_intent) IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  SELECT p.opening_date, d.decided_at, COALESCE(le.tax_time_zone, 'UTC')
    INTO v_opening, v_approved_at, v_zone
    FROM private.accounting_books_state((p_intent).tenant_id, (p_intent).legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = (p_intent).tenant_id
     AND p.legal_entity_id = (p_intent).legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
    JOIN public.legal_entities AS le
      ON le.tenant_id = p.tenant_id AND le.id = p.legal_entity_id;

  -- Read again from Giving and from the provider: what a person decides is where the amount
  -- goes, and never the amount.
  SELECT * INTO v_fact
    FROM private.accounting_money_facts_stored(
      (p_intent).tenant_id, (p_intent).legal_entity_id, v_opening, v_approved_at,
      ARRAY[(p_intent).money_id]) AS f
   WHERE f.money_id = (p_intent).money_id;

  IF (p_intent).source_event = 'money_settled' THEN
    v_rows := private.accounting_money_text_rows(v_money);
    v_day := v_fact.happened_on;
    v_heard := v_fact.recorded_on;
    v_from := private.accounting_money_not_before(
      (p_intent).tenant_id, v_day, (p_intent).money_id,
      CASE WHEN v_fact.kind = 'loss' THEN v_fact.gift_dispute_id END, v_fact.revision, NULL,
      (p_intent).id);
    v_source := (
      ((p_intent).settlement_account_id, (p_intent).money_component_id,
       (p_intent).money_dispute_id, (p_intent).posted_gift_id, (p_intent).source_revision)
        IS NOT DISTINCT FROM (v_fact.settlement_account_id, v_fact.component_id,
                              v_fact.gift_dispute_id, v_fact.posted_gift_id, v_fact.revision)
      -- What came back of an entry is that entry the other way round, and never a new choice.
      -- The provider can give the money back at the same moment. That answers this entry then.
      AND v_fact.state IN ('decide', 'passed_on', 'came_back')
      AND NOT v_fact.other_first
      AND (v_money ->> 'kind', (v_money ->> 'amount')::BIGINT) = (v_fact.kind, v_fact.amount)
      AND v_money ->> 'answers_sha256' IS NOT DISTINCT FROM (
        SELECT i.intent_sha256 FROM private.accounting_posting_intents AS i
         WHERE i.tenant_id = (p_intent).tenant_id AND i.id = v_fact.belongs_to)
      AND v_intent -> 'source' @> pg_catalog.jsonb_build_object(
        'class', v_fact.class, 'category', v_fact.category,
        'evidence_sha256', v_fact.evidence_sha256)
      AND (p_intent).source_fact_id = private.accounting_money_fact_id(
        'money_settled', private.accounting_money_after(
          (p_intent).tenant_id, (p_intent).money_id, (p_intent).id))
      AND CASE WHEN v_money -> 'choice' = 'null'::JSONB THEN v_fact.kind = 'unposted'
            ELSE v_money #>> '{choice,role}' = ANY (private.accounting_money_roles(
              v_fact.kind, v_fact.class, v_fact.amount)) END
      AND v_money -> 'held' = CASE v_fact.kind WHEN 'unposted' THEN COALESCE(v_fact.held, '[]')
            WHEN 'loss' THEN v_money -> 'held' ELSE '[]'::JSONB END
      -- A refund or a loss is taken line by line of its gift, first from what the books still
      -- have of it. A payment that nobody posted has no lines, only Funds of the opening.
      AND (v_fact.kind = 'unposted' OR NOT EXISTS (
        SELECT 1
          FROM (
            SELECT p.part ->> 'posted_gift_line_id' AS line_id,
                   pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount
              FROM pg_catalog.jsonb_array_elements(v_money -> 'parts') AS p(part)
             GROUP BY 1
          ) AS t
          FULL JOIN (
            SELECT n.line ->> 'posted_gift_line_id' AS line_id,
                   (n.line ->> 'amount')::BIGINT AS amount
              FROM pg_catalog.jsonb_array_elements(COALESCE(v_fact.lines, '[]'::JSONB)) AS n(line)
          ) AS n ON n.line_id = t.line_id
         WHERE t.amount IS DISTINCT FROM n.amount))
      AND NOT EXISTS (
        SELECT 1
          FROM private.accounting_gift_standing(
                 (p_intent).tenant_id, v_fact.posted_gift_id, '[]') AS s
         WHERE v_fact.lines IS NOT NULL
           AND (s.amount < 0
                OR s.stands_as = 'liability' AND v_money -> 'parts' @>
                     pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                       'account_role', NULL, 'fund_id', s.fund_id))))
      -- Once a dispute is over, the provider owes nothing for it.
      AND (v_fact.kind NOT IN ('loss', 'unposted') OR NOT EXISTS (
        SELECT 1 FROM private.accounting_dispute_standing(
          (p_intent).tenant_id, (p_intent).money_dispute_id)))) IS TRUE;
  ELSE
    SELECT * INTO v_undone
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = (p_intent).tenant_id AND i.id = (p_intent).money_intent_id;

    v_rows := private.accounting_money_turned_rows(
      (p_intent).tenant_id, v_undone.id, (p_intent).source_event = 'money_taken_back');

    IF (p_intent).source_event = 'money_taken_back' THEN
      v_day := v_undone.accounting_date;
      v_heard := ((p_intent).admitted_at AT TIME ZONE v_zone)::DATE;
      v_source := (p_intent).money_id = v_undone.money_id
        AND (p_intent).source_revision = v_undone.source_revision
        AND (p_intent).money_component_id IS NOT DISTINCT FROM v_undone.money_component_id
        -- What the provider gave back, and is booked, goes first.
        AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS r
           WHERE r.tenant_id = v_undone.tenant_id
             AND r.money_intent_id = v_undone.id
             AND r.source_event = 'money_returned'
             AND NOT EXISTS (
               SELECT 1 FROM private.accounting_posting_intents AS b
                WHERE b.tenant_id = r.tenant_id
                  AND b.money_intent_id = r.id
                  AND b.source_event = 'money_taken_back'));
      v_from := private.accounting_money_not_before(
        (p_intent).tenant_id, v_day, NULL, NULL, (p_intent).source_revision, v_undone.id,
        (p_intent).id);
    ELSE
      v_day := v_fact.happened_on;
      v_heard := v_fact.recorded_on;
      v_source := v_fact.state = 'returns'
        AND v_fact.settled_ids = ARRAY[v_undone.id]
        AND (p_intent).source_revision = v_fact.revision
        AND (p_intent).money_component_id IS NOT DISTINCT FROM v_fact.component_id
        AND (p_intent).source_fact_id = private.accounting_money_fact_id(
          'money_returned', private.accounting_money_after(
            (p_intent).tenant_id, (p_intent).money_id, (p_intent).id));
      v_from := private.accounting_money_not_before(
        (p_intent).tenant_id, v_day, (p_intent).money_id, v_undone.money_dispute_id,
        (p_intent).source_revision, v_undone.id, (p_intent).id);
    END IF;

    v_source := (
      v_source
      AND (p_intent).legal_entity_id = v_undone.legal_entity_id
      AND ((p_intent).settlement_account_id, (p_intent).money_dispute_id,
           (p_intent).posted_gift_id)
        IS NOT DISTINCT FROM (v_undone.settlement_account_id, v_undone.money_dispute_id,
                              v_undone.posted_gift_id)
      AND (v_money ->> 'amount')::BIGINT
        = -(v_undone.intent_content::JSONB #>> '{money,amount}')::BIGINT
      AND v_money -> 'kind' = v_undone.intent_content::JSONB #> '{money,kind}'
      AND v_intent -> 'source' @> pg_catalog.jsonb_build_object(
        'class', v_undone.intent_content::JSONB #> '{source,class}',
        'category', v_undone.intent_content::JSONB #> '{source,category}',
        'evidence_sha256', v_undone.intent_content::JSONB #> '{source,evidence_sha256}')) IS TRUE;
  END IF;

  RETURN (
    v_source
    AND EXISTS (
      SELECT 1 FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = (p_intent).tenant_id
         AND v.legal_entity_id = (p_intent).legal_entity_id
         AND v.source_family = (p_intent).source_family
         AND v.version = (p_intent).policy_version
         AND v.content_sha256 = (p_intent).policy_sha256)
    AND CASE v_intent ->> 'treatment'
          WHEN 'own_date' THEN (p_intent).accounting_date = v_from
          WHEN 'first_open_month' THEN (p_intent).accounting_date > v_from
            AND EXTRACT(DAY FROM (p_intent).accounting_date) = 1
        END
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
      'intent_version', 7,
      'tenant_id', (p_intent).tenant_id,
      'legal_entity_id', (p_intent).legal_entity_id,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'source', pg_catalog.jsonb_build_object(
        'family', (p_intent).source_family,
        'contract_version', (p_intent).contract_version,
        'event', (p_intent).source_event,
        'money_fact_id', (p_intent).source_fact_id,
        'money_id', (p_intent).money_id,
        'settlement_account_id', (p_intent).settlement_account_id,
        'money_component_id', (p_intent).money_component_id,
        'money_dispute_id', (p_intent).money_dispute_id,
        'posted_gift_id', (p_intent).posted_gift_id,
        'revision', (p_intent).source_revision),
      'dates', pg_catalog.jsonb_build_object(
        'source_effective_date', v_day,
        'discovery_date', v_heard,
        'accounting_date', (p_intent).accounting_date,
        'provider_posting_date', NULL),
      'policy', pg_catalog.jsonb_build_object(
        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND v_effect = pg_catalog.jsonb_build_object(
      'builder_version', 7,
      'destination', 'core_ledger',
      'intent_sha256', (p_intent).intent_sha256,
      'currency', (p_intent).currency,
      'lines', private.accounting_money_lines(v_rows))
    AND v_effect -> 'lines'
      = private.accounting_effect_lines_shown((p_intent).tenant_id, (p_intent).id)
    AND (p_intent).amount = (
      SELECT pg_catalog.sum(l.debit_amount) FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    AND v_coverage = pg_catalog.jsonb_build_object(
      'builder_version', 5,
      'intent_sha256', (p_intent).intent_sha256,
      'effect_sha256', (p_intent).effect_sha256,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'units', private.accounting_money_units(v_rows))
    AND v_coverage -> 'units' = (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', u.posted_gift_line_id,
                 'amount', u.amount,
                 'disposition', u.disposition,
                 'exclusion_reason', u.exclusion_reason,
                 'covered_by_ordinal', u.covered_by_ordinal)
               ORDER BY u.covered_by_ordinal), '[]'::JSONB)
        FROM private.accounting_coverage_units AS u
       WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id)
  ) IS TRUE;
END;
$$;

CREATE FUNCTION private.accounting_money_release_complete(p_release private.accounting_releases)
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
              b.money_id IS NOT NULL
              AND b.gift IS NOT DISTINCT FROM b.posted_gift_id
              AND (b.legal_entity_id, b.currency, b.admitted_at, b.source_family, b.policy_version)
                = ((p_release).legal_entity_id, (p_release).currency, (p_release).released_at,
                   (p_release).source_family, (p_release).policy_version)
              AND pg_catalog.date_trunc('month', b.accounting_date::TIMESTAMP)::DATE
                = (p_release).period_start
              AND b.text #> '{dates,month_state}' = r.content #> '{period,state}') IS TRUE)
            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'fact_id', b.source_fact_id,
                'money_id', b.money_id,
                'event', b.source_event,
                'revision', b.source_revision,
                'amount', b.amount,
                'accounting_date', b.accounting_date,
                'intent_sha256', b.intent_sha256,
                'effect_sha256', b.effect_sha256)
              ORDER BY b.ordinal) = r.content -> 'money'
       FROM booked AS b)
    AND r.content -> 'lines' = (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(r.lines) WITH ORDINALITY AS s(line, place))
    -- The accounts that were reviewed are those that the entries have.
    AND NOT EXISTS (
      SELECT 1
        FROM booked AS b
        JOIN private.accounting_entries AS e
          ON e.tenant_id = b.tenant_id AND e.posting_intent_id = b.id
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
        JOIN private.accounting_accounts AS a
          ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
       WHERE (r.content -> 'accounts' @> pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object(
                  'role', l.account_role, 'account_id', a.account_id,
                  'number', a.number, 'name', a.name))) IS NOT TRUE)
    AND r.content @> pg_catalog.jsonb_build_object(
      'review_version', 6,
      'holds', 'money',
      'tenant_id', (p_release).tenant_id,
      'legal_entity_id', (p_release).legal_entity_id,
      'destination', pg_catalog.jsonb_build_object(
        'kind', (p_release).destination, 'native_preparation', (p_release).native_preparation),
      'policy', pg_catalog.jsonb_build_object('version', (p_release).policy_version),
      'period', pg_catalog.jsonb_build_object('start', (p_release).period_start),
      'currency', (p_release).currency,
      'totals', pg_catalog.jsonb_build_object(
        'money', (p_release).gift_count, 'amount', (p_release).amount))
    AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
          WHERE a.tenant_id = (p_release).tenant_id AND a.release_id = (p_release).id)
        = private.accounting_release_evidence((p_release).tenant_id, (p_release).id)
  ) IS TRUE
    FROM review AS r;
$$;

CREATE FUNCTION private.accounting_money_answers(p_settled private.accounting_posting_intents)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The facts with which the provider gives back what this entry booked of a refund or of a
  -- dispute: of the gift, and of what was above it.
  SELECT CASE WHEN (p_settled).money_dispute_id IS NOT NULL THEN ARRAY[
           private.accounting_dispute_fact_id(
             (p_settled).money_dispute_id, answer.step),
           private.accounting_money_excess_id(
             (p_settled).money_dispute_id, answer.step)]
         ELSE ARRAY(
           SELECT DISTINCT private.accounting_refund_fact_id(
                    l.posted_gift_id, l.source_key, l.entry_kind)
             FROM public.posted_gift_entries AS l
            WHERE l.tenant_id = (p_settled).tenant_id
              AND l.posted_gift_id = (p_settled).posted_gift_id
              AND l.entry_kind = 'refund_reinstatement'
              AND private.accounting_refund_fact_id(
                    l.posted_gift_id, l.source_key, 'refund_reversal') = (p_settled).money_id) END
    FROM (
      SELECT pg_catalog.min(s.step) AS step
        FROM private.gift_dispute_steps AS s
       WHERE s.tenant_id = (p_settled).tenant_id
         AND s.gift_dispute_id = (p_settled).money_dispute_id
         AND s.step > (p_settled).source_revision AND s.kind <> 'lost_more'
    ) AS answer;
$$;

CREATE FUNCTION private.accounting_money_share_of_core(p_intent private.accounting_posting_intents)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- What a movement had of Core when a person settled the rest of it: its own entries before, or
  -- what Giving wrote for the step that gave back something else than what a person had booked.
  SELECT CASE WHEN (p_intent).money_id = private.accounting_money_movement_id(
             (p_intent).settlement_account_id, (p_intent).money_component_id)
    THEN (
      SELECT COALESCE(pg_catalog.sum((e.entry -> 'amount')::BIGINT), 0)
        FROM private.accounting_movements_booked_stored(
               (p_intent).tenant_id, (p_intent).legal_entity_id,
               ARRAY[(p_intent).money_component_id], '{}') AS b
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(b.entries) AS e(entry)
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = (p_intent).tenant_id
         AND i.id = (e.entry ->> 'posting_intent_id')::UUID
       WHERE b.settlement_account_id = (p_intent).settlement_account_id
         AND b.component_id = (p_intent).money_component_id
         AND NOT (e.entry -> 'by_hand')::BOOLEAN
         AND (b.cost IS NULL OR NOT (e.entry -> 'cost')::BOOLEAN)
         AND EXISTS (
           SELECT 1
             FROM private.accounting_release_gifts AS g
             JOIN private.accounting_releases AS r
               ON r.tenant_id = g.tenant_id AND r.id = g.release_id
             JOIN private.accounting_releases AS o
               ON o.tenant_id = r.tenant_id
              AND o.legal_entity_id = r.legal_entity_id
              AND r.sequence < o.sequence
             JOIN private.accounting_release_gifts AS w
               ON w.tenant_id = o.tenant_id AND w.release_id = o.id
            WHERE g.tenant_id = i.tenant_id
              AND g.posting_intent_id = i.id
              AND w.posting_intent_id = (p_intent).id))
    ELSE (
      SELECT COALESCE(pg_catalog.sum(CASE
               WHEN s.kind <> 'won_after_loss' THEN CASE WHEN o.line_shares IS NOT NULL
                 THEN o.gift_cents ELSE 0 END
               ELSE COALESCE((
                 SELECT pg_catalog.sum(w.value::BIGINT)
                   FROM pg_catalog.jsonb_each_text(private.gift_dispute_entry_shares(
                          b.tenant_id, b.posted_gift_id, d.dispute_id, s.kind)) AS w), (
                 SELECT pg_catalog.sum(w.value::BIGINT)
                   FROM pg_catalog.jsonb_each_text(private.gift_dispute_entry_shares(
                          b.tenant_id, b.posted_gift_id, d.dispute_id, o.kind)) AS w), 0) END), 0)
        FROM private.accounting_posting_intents AS b
        JOIN public.gift_disputes AS d ON d.tenant_id = b.tenant_id AND d.id = b.money_dispute_id
        JOIN private.gift_dispute_steps AS o
          ON o.tenant_id = b.tenant_id
         AND o.gift_dispute_id = b.money_dispute_id
         AND o.step = b.source_revision
        JOIN private.gift_dispute_steps AS s
          ON s.tenant_id = o.tenant_id
         AND s.gift_dispute_id = o.gift_dispute_id
         AND s.step = (
           SELECT pg_catalog.min(n.step) FROM private.gift_dispute_steps AS n
            WHERE n.tenant_id = o.tenant_id AND n.gift_dispute_id = o.gift_dispute_id
              AND n.step > o.step AND n.kind <> 'lost_more')
       WHERE b.tenant_id = (p_intent).tenant_id
         AND b.intent_sha256 = (p_intent).intent_content::JSONB #>> '{money,answers_sha256}'
         AND b.intent_content::JSONB #>> '{money,kind}' = 'excess') END::BIGINT;
$$;

CREATE FUNCTION private.native_money_intent_holds(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_text JSONB;
  v_money JSONB;
  v_undone private.accounting_posting_intents;
  v_rows JSONB;
  v_step RECORD;
  v_split RECORD;
  v_written JSONB := '{}';
  v_cents BIGINT;
  v_donation_id UUID;
  v_source_id TEXT;
  v_payment_id TEXT;
  -- Where every part of it knows its Fund, a person names none.
  v_fixed BOOLEAN := FALSE;
  v_holds BOOLEAN;
BEGIN
  IF ((p_intent).intent_content IS JSON OBJECT) IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  v_text := (p_intent).intent_content::JSONB;
  v_money := v_text -> 'money';

  IF (p_intent).money_component_id IS NOT NULL THEN
    SELECT CASE WHEN private.settlement_component_class(c.type, c.reporting_category) IS NULL
             THEN c.net ELSE c.amount END, d.id, c.source_id, p.id
      INTO v_cents, v_donation_id, v_source_id, v_payment_id
      FROM private.settlement_components AS c
      JOIN private.settlement_accounts AS a ON a.id = c.settlement_account_id
     CROSS JOIN LATERAL (
       SELECT COALESCE(c.payment_intent_id, (
                SELECT h.payment_intent_id
                  FROM private.accounting_payments_by_source(
                         c.tenant_id, ARRAY[c.settlement_account_id]) AS h
                 WHERE h.source_id = c.source_id)) AS id
     ) AS p
      LEFT JOIN public.donations AS d
        ON d.tenant_id = c.tenant_id
       AND d.provider_account_ref = a.provider_account_id
       AND d.livemode = a.livemode
       AND d.stripe_payment_intent_id = p.id
     WHERE c.tenant_id = (p_intent).tenant_id
       AND a.legal_entity_id = (p_intent).legal_entity_id
       AND c.settlement_account_id = (p_intent).settlement_account_id
       AND c.component_id = (p_intent).money_component_id
       AND c.revision = (p_intent).source_revision
       AND c.currency = (p_intent).currency
       -- What comes back names the evidence of the entry that it answers.
       AND ((p_intent).money_intent_id IS NOT NULL
            OR c.evidence_sha256 = v_text #>> '{source,evidence_sha256}');
  END IF;

  IF (p_intent).money_intent_id IS NOT NULL THEN
    SELECT * INTO v_undone
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = (p_intent).tenant_id AND i.id = (p_intent).money_intent_id;

    v_rows := private.accounting_money_turned_rows(
      (p_intent).tenant_id, v_undone.id, (p_intent).source_event = 'money_taken_back');
    v_holds := v_money ->> 'undoes_sha256' = v_undone.intent_sha256
      AND (v_money ->> 'amount')::BIGINT
        = -(v_undone.intent_content::JSONB #>> '{money,amount}')::BIGINT
      AND CASE (p_intent).source_event
        WHEN 'money_taken_back' THEN v_undone.source_event <> 'money_taken_back'
          AND (p_intent).source_fact_id
            = private.accounting_money_fact_id('money_taken_back', v_undone.id)
        ELSE v_undone.source_event = 'money_settled'
          AND EXISTS (
            SELECT 1
              FROM (
                SELECT (p_intent).money_id AS id
                 UNION ALL
                SELECT b.id FROM private.accounting_posting_intents AS b
                 WHERE b.tenant_id = (p_intent).tenant_id
                   AND b.money_id = (p_intent).money_id
                   AND b.source_event = 'money_taken_back'
              ) AS k
             WHERE (p_intent).source_fact_id
               = private.accounting_money_fact_id('money_returned', k.id))
          -- It is what the movement gave back of the other one, or the step after the entry.
          AND CASE WHEN (p_intent).money_component_id IS NULL
            THEN v_undone.money_component_id IS NULL
              AND (v_undone.money_dispute_id IS NULL
                OR (p_intent).money_id = CASE v_money ->> 'kind'
                  WHEN 'excess' THEN private.accounting_money_excess_id(
                    v_undone.money_dispute_id, (p_intent).source_revision)
                  ELSE private.accounting_dispute_fact_id(
                    v_undone.money_dispute_id, (p_intent).source_revision) END)
              AND (p_intent).money_id = (private.accounting_money_answers(v_undone))[
                CASE v_money ->> 'kind' WHEN 'excess' THEN 2 ELSE 1 END]
            ELSE v_cents = (v_money ->> 'amount')::BIGINT
                + COALESCE((v_money ->> 'of_core')::BIGINT, 0)
              AND (p_intent).money_id = private.accounting_money_movement_id(
                (p_intent).settlement_account_id, (p_intent).money_component_id)
              AND (p_intent).money_component_id <> v_undone.money_component_id
              AND EXISTS (
                SELECT 1
                  FROM private.settlement_components AS o
                 WHERE o.settlement_account_id = v_undone.settlement_account_id
                   AND o.component_id = v_undone.money_component_id
                   AND (o.source_id = v_source_id
                     OR COALESCE(o.payment_intent_id, (
                          SELECT h.payment_intent_id
                            FROM private.accounting_payments_by_source(
                                   o.tenant_id, ARRAY[o.settlement_account_id]) AS h
                           WHERE h.source_id = o.source_id)) = v_payment_id)) END END;
  ELSIF (p_intent).money_component_id IS NOT NULL THEN
    v_rows := private.accounting_money_text_rows(v_money);

    IF v_money ->> 'kind' = 'unposted' THEN
      -- From where the opening had it when this was booked, and no more than each Fund had.
      SELECT * INTO v_split
        FROM private.accounting_opening_payment_funds(
          (p_intent).tenant_id, (p_intent).legal_entity_id, v_donation_id,
          -(v_money ->> 'amount')::BIGINT, (p_intent).money_id, (
            -- The restore check reports a missing key and the incomplete release separately.
            -- Use the first booking here so a duplicate cannot abort that report.
            SELECT min(r.sequence)
              FROM private.accounting_release_gifts AS g
              JOIN private.accounting_releases AS r
                ON r.tenant_id = g.tenant_id AND r.id = g.release_id
             WHERE g.tenant_id = (p_intent).tenant_id
               AND g.posting_intent_id = (p_intent).id), (p_intent).admitted_at);
      v_fixed := v_split.parts IS NOT NULL AND NOT v_split.parts @> '[{"fund_id": null}]';
      v_holds := v_money -> 'parts' = COALESCE(v_split.parts, '[]')
        AND (v_split.funds IS NULL OR v_split.funds @> pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('fund_id', v_money #> '{choice,fund_id}')));
    ELSE
      v_holds := v_money ->> 'kind' = 'movement' AND v_money -> 'parts' = '[]'::JSONB;
    END IF;

    -- Of a movement that Core books in part, the rest is what the person settled.
    v_holds := v_holds
      AND v_cents = (v_money ->> 'amount')::BIGINT + COALESCE((v_money ->> 'of_core')::BIGINT, 0)
      AND ((p_intent).money_id = private.accounting_money_movement_id(
             (p_intent).settlement_account_id, (p_intent).money_component_id)
        -- It gave back something else than what a person had booked of a refund or a dispute.
        OR v_money ->> 'kind' = 'movement' AND EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS b
           WHERE b.tenant_id = (p_intent).tenant_id
             AND b.intent_sha256 = v_money ->> 'answers_sha256'
             AND b.source_event = 'money_settled'
             AND (p_intent).money_id = ANY (private.accounting_money_answers(b))));
  ELSE
    v_rows := private.accounting_money_text_rows(v_money);

    IF v_money ->> 'kind' = 'refund' THEN
      SELECT COALESCE(pg_catalog.jsonb_object_agg(l.line_id, l.amount), '{}'::JSONB),
             pg_catalog.sum(-l.amount)::BIGINT
        INTO v_written, v_cents
        FROM (
          SELECT e.posted_gift_line_id AS line_id, -pg_catalog.sum(e.amount_delta_cents) AS amount
            FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = (p_intent).tenant_id
             AND e.posted_gift_id = (p_intent).posted_gift_id
             AND e.entry_kind = 'refund_reversal'
             AND private.accounting_refund_fact_id(e.posted_gift_id, e.source_key, e.entry_kind)
               = (p_intent).money_id
           GROUP BY e.posted_gift_line_id
        ) AS l;
      v_holds := TRUE;
    ELSE
      SELECT s.kind, d.dispute_id AS reference, d.donation_id,
             CASE WHEN s.line_shares IS NOT NULL THEN s.gift_cents ELSE 0 END AS shared_cents,
             private.gift_dispute_entry_shares(
               s.tenant_id, (p_intent).posted_gift_id, d.dispute_id, s.kind) AS written, (
               SELECT w.amount_cents FROM private.gift_dispute_steps AS w
                WHERE w.tenant_id = s.tenant_id
                  AND w.gift_dispute_id = s.gift_dispute_id
                  AND w.step <= s.step
                  AND w.kind IN ('opened', 'lost')
                  AND NOT EXISTS (
                    SELECT 1 FROM private.gift_dispute_steps AS b
                     WHERE b.tenant_id = w.tenant_id
                       AND b.gift_dispute_id = w.gift_dispute_id
                       AND b.step = w.step - 1
                       AND b.kind = 'opened'
                       AND w.kind = 'lost')
                ORDER BY w.step DESC LIMIT 1) AS taken_cents, (
               SELECT pg_catalog.sum(o.amount)::BIGINT
                 FROM private.accounting_opening_disputes(
                        s.tenant_id, (p_intent).legal_entity_id, d.donation_id) AS o
                WHERE o.gift_dispute_id = s.gift_dispute_id) AS carried_cents
        INTO v_step
        FROM private.gift_dispute_steps AS s
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
       WHERE s.tenant_id = (p_intent).tenant_id
         AND s.gift_dispute_id = (p_intent).money_dispute_id
         AND s.step = (p_intent).source_revision;

      SELECT COALESCE(pg_catalog.sum(w.value::BIGINT), 0) INTO v_cents
        FROM pg_catalog.jsonb_each_text(v_step.written) AS w;

      -- What of a dispute was above its gift is what the provider took and Giving never wrote.
      v_cents := CASE v_money ->> 'kind'
        WHEN 'loss' THEN -v_cents
        WHEN 'unposted' THEN
          CASE v_step.kind WHEN 'lost' THEN -v_step.carried_cents ELSE v_step.carried_cents END
        WHEN 'excess' THEN CASE v_step.kind
          WHEN 'opened' THEN v_step.shared_cents - v_step.taken_cents
          WHEN 'lost' THEN (
            SELECT COALESCE(pg_catalog.max(t.cents), v_cents) - v_step.taken_cents
              FROM private.accounting_dispute_totals(
                (p_intent).tenant_id, (p_intent).posted_gift_id, v_step.reference, v_step.kind) AS t
             WHERE t.cents <= v_step.taken_cents + (v_money ->> 'amount')::BIGINT)
          WHEN 'won_after_loss' THEN (
            SELECT v_step.taken_cents - COALESCE(pg_catalog.max(t.cents), 0)
              FROM private.accounting_dispute_totals(
                (p_intent).tenant_id, (p_intent).posted_gift_id, v_step.reference, v_step.kind) AS t)
          ELSE v_step.taken_cents - v_step.carried_cents END END;
      v_written := CASE WHEN v_money ->> 'kind' = 'loss' THEN v_step.written ELSE '{}'::JSONB END;
      v_fixed := v_money ->> 'kind' = 'unposted'
        OR v_money ->> 'kind' = 'loss' AND v_step.carried_cents IS NOT NULL;
      v_holds := (v_step.kind <> 'opened' OR v_money ->> 'kind' = 'excess')
        AND (p_intent).money_id = CASE v_money ->> 'kind' WHEN 'excess'
          THEN private.accounting_money_excess_id(
            (p_intent).money_dispute_id, (p_intent).source_revision)
          ELSE private.accounting_dispute_fact_id(
            (p_intent).money_dispute_id, (p_intent).source_revision) END;
    END IF;

    v_holds := v_holds
      AND v_cents = (v_money ->> 'amount')::BIGINT
      AND v_written = (
        SELECT COALESCE(pg_catalog.jsonb_object_agg(p.line_id, p.amount), '{}'::JSONB)
          FROM (
            SELECT q.part ->> 'posted_gift_line_id' AS line_id,
                   pg_catalog.sum((q.part ->> 'amount')::BIGINT) AS amount
              FROM pg_catalog.jsonb_array_elements(v_money -> 'parts') AS q(part)
             GROUP BY 1
          ) AS p);
  END IF;

  IF (p_intent).source_event = 'money_settled' THEN
    v_holds := v_holds AND CASE WHEN v_money -> 'choice' = 'null'::JSONB
      THEN v_money ->> 'kind' = 'unposted' AND (v_money ->> 'amount')::BIGINT > 0
      ELSE (v_money #>> '{choice,fund_id}' IS NULL) = v_fixed END;
  END IF;

  RETURN (
    v_holds
    -- What it leaves to Core is what Core has of it.
    AND (v_money ->> 'of_core' IS NULL
      OR (p_intent).source_event = 'money_taken_back'
      OR (v_money ->> 'of_core')::BIGINT = private.accounting_money_share_of_core(p_intent)
      OR EXISTS (
        SELECT 1 FROM private.accounting_posting_intents AS b
         WHERE b.tenant_id = (p_intent).tenant_id
           AND b.money_intent_id = (p_intent).id
           AND b.source_event = 'money_taken_back'))
    -- Of one amount one entry stands, and one that answers another.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = (p_intent).tenant_id
         AND (i.money_id = (p_intent).money_id
              OR i.money_intent_id = (p_intent).money_intent_id
                AND i.source_event = 'money_returned')
         AND (p_intent).source_event <> 'money_taken_back'
         AND i.source_event <> 'money_taken_back'
         AND i.id <> (p_intent).id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS b
            WHERE b.tenant_id = i.tenant_id
              AND b.money_intent_id IN (i.id, (p_intent).id)
              AND b.source_event = 'money_taken_back'))
    AND private.accounting_effect_lines_shown((p_intent).tenant_id, (p_intent).id)
      = private.accounting_money_lines(v_rows)
    AND (p_intent).amount = (
      SELECT pg_catalog.sum(l.debit_amount) FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
  ) IS TRUE;
END;
$$;

CREATE FUNCTION private.accounting_money_choice_valid(p_money JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_money) = 'object' THEN (
    pg_catalog.jsonb_typeof(p_money -> 'money_id') = 'string'
    AND pg_catalog.pg_input_is_valid(p_money ->> 'money_id', 'uuid')
    AND COALESCE(p_money ->> 'treatment', 'own_date')
      IN ('own_date', 'first_open_month', 'reopen_own_month')
    AND CASE
      WHEN p_money OPERATOR(pg_catalog.-) ARRAY['money_id', 'treatment', 'take_back'] = '{}'::JSONB
        THEN p_money -> 'take_back' = 'true'::JSONB
      WHEN p_money OPERATOR(pg_catalog.-) ARRAY['money_id', 'treatment', 'confirm'] = '{}'::JSONB
        THEN p_money -> 'confirm' = 'true'::JSONB
      ELSE p_money OPERATOR(pg_catalog.-) ARRAY[
             'money_id', 'treatment', 'role', 'account_id', 'fund_id', 'expense_function',
             'activity_region'] = '{}'::JSONB
        AND p_money ->> 'role' IN (
          'expense', 'other_asset', 'other_liability', 'other_income', 'bank')
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_each(p_money) AS v(key, value)
           WHERE pg_catalog.jsonb_typeof(v.value) NOT IN ('string', 'null'))
        AND pg_catalog.pg_input_is_valid(COALESCE(p_money ->> 'account_id', p_money ->> 'money_id'), 'uuid')
        AND pg_catalog.pg_input_is_valid(COALESCE(p_money ->> 'fund_id', p_money ->> 'money_id'), 'uuid')
        AND pg_catalog.length(pg_catalog.concat(
          p_money ->> 'expense_function', p_money ->> 'activity_region')) <= 100
    END) IS TRUE ELSE FALSE END;
$$;

CREATE FUNCTION private.accounting_money_by_hand(
  p_person tenant_guard.command_context,
  p_legal_entity_id UUID,
  p_money JSONB,
  p_reason TEXT,
  OUT outcome TEXT,
  OUT refusals JSONB,
  OUT blocks JSONB,
  OUT money JSONB,
  OUT recorded JSONB,
  OUT decision JSONB,
  OUT period_start DATE,
  OUT period_state TEXT,
  OUT native_preparation BIGINT,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT intents JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID := (p_person).tenant_id;
  v_money_id UUID := (p_money ->> 'money_id')::UUID;
  v_confirm BOOLEAN := pg_catalog.jsonb_exists(p_money, 'confirm');
  v_state TEXT;
  v_choice JSONB;
  v_books RECORD;
  v_policy RECORD;
  v_fact RECORD;
  v_back RECORD;
  v_refund JSONB;
  v_undone private.accounting_posting_intents;
  v_parts RECORD;
  v_account RECORD;
  v_month RECORD;
  v_text RECORD;
  v_review RECORD;
  v_movement JSONB;
  v_way JSONB;
  v_adding BIGINT;
  -- Every entry of this decision. What a person booked in two comes back in two.
  v_entries JSONB := '[]';
  v_facts JSONB;
  v_lines JSONB := '[]';
  v_held JSONB := '[]';
  v_fixed BOOLEAN := FALSE;
  v_counted BOOLEAN := FALSE;
  v_amount BIGINT;
  v_bank_id UUID;
  v_until DATE;
  v_today DATE;
  v_date DATE;
  v_from DATE;
  v_hold TEXT;
  v_problems TEXT[] := '{}';
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_tenant_id::TEXT, 0)
  );
  -- Whether a second person has to agree is a rule of the organization, held as for an entry
  -- by hand.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_tenant_id::TEXT, 2896)
  );

  refusals := '[]';
  blocks := '[]';
  recorded := '[]';
  intents := '[]';

  SELECT p.preparation, p.opening_date, d.decided_at INTO v_books
    FROM private.accounting_books_state(v_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = v_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE b.state = 'native';

  IF v_books.preparation IS NULL THEN
    outcome := 'books_not_started';
    RETURN;
  END IF;

  native_preparation := v_books.preparation;

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      v_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'refund');
  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;

  SELECT (pg_catalog.transaction_timestamp()
            AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_tenant_id AND le.id = p_legal_entity_id;

  v_hold := private.native_books_hold(v_tenant_id, p_legal_entity_id, native_preparation);
  blocks := CASE WHEN v_hold IS NOT NULL
      THEN pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('cause', 'period', 'reason', v_hold))
      ELSE '[]'::JSONB END
    || CASE WHEN v_policy.status <> 'confirmed'
         THEN pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('cause', 'policy', 'reason', v_policy.status))
         ELSE '[]'::JSONB END;

  IF pg_catalog.jsonb_exists(p_money, 'take_back') THEN
    SELECT * INTO v_undone
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = v_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.id = private.accounting_money_booked(v_tenant_id, v_money_id);

    IF v_undone.id IS NULL THEN
      outcome := CASE WHEN EXISTS (
        SELECT 1 FROM private.accounting_posting_intents AS i
         WHERE i.tenant_id = v_tenant_id
           AND i.legal_entity_id = p_legal_entity_id
           AND i.money_id = v_money_id) THEN 'stale' ELSE 'not_found' END;
      RETURN;
    END IF;

    v_entries := pg_catalog.jsonb_build_array(
      private.accounting_money_undoing(v_undone, 'money_taken_back')
        || pg_catalog.jsonb_build_object(
          'happened_on', v_undone.accounting_date,
          'recorded_on', v_today,
          'not_before', private.accounting_money_not_before(
            v_tenant_id, v_undone.accounting_date, NULL, NULL, v_undone.source_revision,
            v_undone.id, NULL),
          'rows', private.accounting_money_turned_rows(v_tenant_id, v_undone.id, TRUE)));

    -- The provider gave it back, and that is booked. That entry goes first.
    IF EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS r
       WHERE r.tenant_id = v_tenant_id
         AND r.money_intent_id = v_undone.id
         AND r.id = private.accounting_money_booked(v_tenant_id, r.money_id)) THEN
      v_problems := ARRAY['money_came_back'];
    END IF;

    -- A payout that counted it stays as it is. Only how the money at the provider splits by
    -- Fund can stay uneven until another payout goes by the balance.
    v_counted := EXISTS (
      SELECT 1 FROM private.accounting_payout_sources AS s
       WHERE s.tenant_id = v_tenant_id AND s.posting_intent_id = v_undone.id)
      OR EXISTS (
      SELECT 1 FROM private.accounting_payout_counted AS s
       WHERE s.tenant_id = v_tenant_id AND s.posting_intent_id = v_undone.id);
  ELSE
    SELECT * INTO v_fact
      FROM private.accounting_money_facts(
        v_tenant_id, p_legal_entity_id, v_books.opening_date, v_books.decided_at,
        ARRAY[v_money_id]) AS f
     WHERE f.money_id = v_money_id;

    v_state := v_fact.state;

    IF v_fact.money_id IS NULL THEN
      outcome := 'not_found';
      RETURN;
    ELSIF v_fact.kind IN ('refund', 'loss') AND v_state = 'passed_on' THEN
      SELECT r.refunds -> 0 INTO v_refund
        FROM private.accounting_refund_candidate(
          v_tenant_id, p_legal_entity_id, p_person, NULL, NULL,
          pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('refund_id', v_money_id)),
          TRUE, p_reason) AS r;
    END IF;

    IF private.accounting_money_booked(v_tenant_id, v_money_id) IS NOT NULL
       OR v_state IN ('gone', 'came_back')
       OR v_fact.amount = 0
       OR v_refund ->> 'state' IN ('released', 'excluded') THEN
      outcome := 'stale';
      RETURN;
    END IF;

    IF v_state = 'returns' THEN
      -- The provider gave back what a person had booked, so it comes back as it went.
      FOR v_back IN
        SELECT f.*
          FROM private.accounting_money_facts(
            v_tenant_id, p_legal_entity_id, v_books.opening_date, v_books.decided_at,
            ARRAY[COALESCE(v_fact.goes_with, v_money_id)]) AS f
         WHERE f.state = 'returns'
           AND private.accounting_money_booked(v_tenant_id, f.money_id) IS NULL
         ORDER BY f.goes_with NULLS FIRST
      LOOP
        SELECT * INTO v_undone
          FROM private.accounting_posting_intents AS i
         WHERE i.tenant_id = v_tenant_id AND i.id = v_back.settled_ids[1];

        v_entries := v_entries || (
          private.accounting_money_undoing(v_undone, 'money_returned')
            || pg_catalog.jsonb_build_object(
              'fact_id', private.accounting_money_fact_id('money_returned',
                private.accounting_money_after(v_tenant_id, v_back.money_id, NULL)),
              'money_id', v_back.money_id,
              'component_id', v_back.component_id,
              'revision', v_back.revision,
              'happened_on', v_back.happened_on,
              'recorded_on', v_back.recorded_on,
              'not_before', private.accounting_money_not_before(
                v_tenant_id, v_back.happened_on, v_back.money_id, v_undone.money_dispute_id,
                v_back.revision, v_undone.id, NULL),
              'rows', private.accounting_money_turned_rows(v_tenant_id, v_undone.id, FALSE)));

        IF v_back.with_the_step AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS i
           WHERE i.tenant_id = v_tenant_id
             AND i.gift_dispute_id = v_undone.money_dispute_id
             AND i.source_revision = v_back.revision) THEN
          v_problems := ARRAY['comes_with_the_step'];
        END IF;
      END LOOP;

      v_problems := v_problems
        || CASE WHEN NOT v_confirm THEN ARRAY['account_not_allowed'] ELSE '{}'::TEXT[] END;
      v_fixed := TRUE;
    ELSE
      v_facts := pg_catalog.jsonb_build_object(
        'event', 'money_settled',
        'fact_id', private.accounting_money_fact_id('money_settled',
          private.accounting_money_after(v_tenant_id, v_money_id, NULL)),
        'money_id', v_money_id,
        'settlement_account_id', v_fact.settlement_account_id,
        'component_id', v_fact.component_id,
        'gift_dispute_id', v_fact.gift_dispute_id,
        'posted_gift_id', v_fact.posted_gift_id,
        'revision', v_fact.revision,
        'evidence_sha256', v_fact.evidence_sha256,
        'class', v_fact.class,
        'category', v_fact.category,
        'happened_on', v_fact.happened_on,
        'recorded_on', v_fact.recorded_on,
        'not_before', private.accounting_money_not_before(
          v_tenant_id, v_fact.happened_on, v_money_id,
          CASE WHEN v_fact.kind = 'loss' THEN v_fact.gift_dispute_id END, v_fact.revision, NULL,
          NULL));
      v_choice := CASE WHEN NOT v_confirm THEN
        pg_catalog.jsonb_build_object(
          'role', p_money -> 'role',
          'account_id', pg_catalog.lower(p_money ->> 'account_id'),
          'fund_id', pg_catalog.lower(p_money ->> 'fund_id'),
          'expense_function', p_money -> 'expense_function',
          'activity_region', p_money -> 'activity_region') END;
      v_problems := pg_catalog.array_remove(ARRAY[
        CASE WHEN v_fact.other_first THEN 'decide_the_other_first' END,
        CASE WHEN v_state = 'open' THEN 'dispute_still_open' END,
        CASE WHEN v_refund IS NOT NULL AND v_refund ->> 'reason' IS DISTINCT FROM 'nothing_left'
          THEN 'core_books_it' END], NULL);

      IF v_fact.kind = 'unposted' THEN
        v_held := COALESCE(v_fact.held, '[]');
        v_lines := COALESCE(v_fact.lines, '[]');
        v_fixed := v_fact.component_id IS NULL
          OR v_lines <> '[]' AND NOT v_lines @> '[{"fund_id": null}]';
      ELSIF v_fact.kind IN ('refund', 'loss') AND v_problems = '{}'::TEXT[] THEN
        SELECT * INTO v_parts
          FROM private.accounting_money_parts(
            v_tenant_id, p_legal_entity_id, v_books.opening_date, v_books.decided_at,
            v_money_id, v_fact.posted_gift_id, v_policy.content #>> '{events,refund,debit}',
            v_policy.content #>> '{events,dispute_lost,debit}');
        v_lines := v_parts.parts;
        v_held := v_parts.held;
        v_fixed := v_parts.fund_fixed;
        v_problems := v_problems
          || CASE WHEN v_parts.others_first THEN ARRAY['release_first'] ELSE '{}'::TEXT[] END
          -- The opening says how much of a Fund is restricted, and not to which gift.
          || CASE WHEN v_lines @> '[{"donor_restriction": "with_donor_restrictions"}]'
                    AND NOT EXISTS (
                      SELECT 1 FROM private.accounting_posting_intents AS i
                       WHERE i.tenant_id = v_tenant_id
                         AND i.posted_gift_id = v_fact.posted_gift_id
                         AND i.source_event = 'gift_posted')
               THEN ARRAY['opening_restriction_unknown'] ELSE '{}'::TEXT[] END;
      END IF;

      IF v_choice IS NULL THEN
        v_problems := v_problems || CASE
          WHEN v_fact.kind = 'unposted' AND v_fact.amount > 0 THEN '{}'::TEXT[]
          ELSE ARRAY['choice_needed'] END;
      ELSIF ((v_choice ->> 'role') = ANY (private.accounting_money_roles(
              v_fact.kind, v_fact.class, v_fact.amount))) IS NOT TRUE THEN
        v_problems := v_problems || 'account_not_allowed'::TEXT;
      ELSE
        SELECT a.status INTO v_account
          FROM private.native_posting_admission(
            v_tenant_id, p_legal_entity_id, v_choice ->> 'role',
            (v_choice ->> 'account_id')::UUID, FALSE, '{}') AS a;

        v_problems := v_problems
          || CASE WHEN v_account.status IN ('account_needed', 'account_unknown', 'account_retired')
               THEN ARRAY[v_account.status] ELSE '{}'::TEXT[] END
          || private.native_expense_problems(
               v_choice ->> 'role', v_choice ->> 'expense_function', v_choice ->> 'activity_region')
          || CASE WHEN v_fixed AND v_choice ->> 'fund_id' IS NOT NULL THEN ARRAY['fund_is_fixed']
               WHEN NOT v_fixed AND v_choice ->> 'fund_id' IS NULL THEN ARRAY['fund_needed']
               ELSE '{}'::TEXT[] END;
        v_bank_id := CASE WHEN v_choice ->> 'role' = 'bank'
          THEN (v_choice ->> 'account_id')::UUID END;

        IF v_fact.funds IS NOT NULL THEN
          -- The opening limits the choice to the Funds that held the payment.
          IF v_choice ->> 'fund_id' IS NOT NULL AND NOT v_fact.funds @> pg_catalog.jsonb_build_array(
               pg_catalog.jsonb_build_object('fund_id', v_choice -> 'fund_id')) THEN
            refusals := refusals || pg_catalog.jsonb_build_object(
              'reason', 'fund_not_in_the_opening', 'fund_id', v_choice -> 'fund_id');
          END IF;
        ELSIF v_choice ->> 'fund_id' IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM public.funds AS f
           WHERE f.tenant_id = v_tenant_id
             AND f.legal_entity_id = p_legal_entity_id
             AND f.id = (v_choice ->> 'fund_id')::UUID
             AND f.fund_kind <> 'missionary') THEN
          refusals := refusals || pg_catalog.jsonb_build_object(
            'reason', 'fund_unknown', 'fund_id', v_choice -> 'fund_id');
        END IF;
      END IF;

      v_entries := pg_catalog.jsonb_build_array(v_facts || pg_catalog.jsonb_build_object(
        'money', pg_catalog.jsonb_build_object(
          'kind', v_fact.kind,
          'amount', v_fact.amount,
          'choice', v_choice,
          'parts', v_lines,
          'held', v_held)
          || CASE WHEN v_fact.belongs_to IS NULL THEN '{}'::JSONB
               ELSE pg_catalog.jsonb_build_object('answers_sha256', (
                 SELECT i.intent_sha256 FROM private.accounting_posting_intents AS i
                  WHERE i.tenant_id = v_tenant_id AND i.id = v_fact.belongs_to)) END));
    END IF;
  END IF;

  outcome := 'found';

  SELECT pg_catalog.sum((e.entry #>> '{money,amount}')::BIGINT)::BIGINT,
         pg_catalog.max((e.entry ->> 'not_before')::DATE)
    INTO v_amount, v_from
    FROM pg_catalog.jsonb_array_elements(v_entries) AS e(entry);

  IF v_state IS NOT NULL THEN
    -- What stands for the movement in the books is never more than the movement, whoever
    -- booked it. Money of a dispute that the provider owes for already left with its opening.
    v_adding := v_amount + CASE WHEN v_amount < 0
      THEN private.accounting_shares_total(v_held) ELSE 0 END;

    SELECT pg_catalog.to_jsonb(b) INTO v_movement
      FROM private.accounting_movements_booked(
        v_tenant_id, p_legal_entity_id,
        CASE WHEN v_fact.component_id IS NULL THEN '{}'::TEXT[] ELSE ARRAY[v_fact.component_id] END,
        CASE WHEN v_fact.component_id IS NULL AND v_fact.contribution_id IS NOT NULL
          THEN ARRAY[v_fact.contribution_id] ELSE '{}'::UUID[] END) AS b
     WHERE CASE WHEN v_fact.component_id IS NULL THEN v_money_id = ANY (b.fact_ids)
             ELSE (b.settlement_account_id, b.component_id)
               = (v_fact.settlement_account_id, v_fact.component_id) END
     LIMIT 1;

    v_way := private.accounting_movement_in_the_way(v_movement, v_adding, FALSE);

    -- Of a movement that Core books in part, the rest is what a person settles.
    IF v_fact.component_id IS NOT NULL AND (v_movement ->> 'amount')::BIGINT <> v_amount THEN
      v_entries := pg_catalog.jsonb_set(v_entries, '{0,money,of_core}', pg_catalog.to_jsonb(
        (v_movement ->> 'amount')::BIGINT - v_amount));
    END IF;
  END IF;

  IF v_undone.id IS NOT NULL THEN
    SELECT l.account_id INTO v_bank_id
      FROM private.accounting_effect_lines AS l
     WHERE l.tenant_id = v_tenant_id
       AND l.posting_intent_id = v_undone.id
       AND l.account_role = 'bank';
  END IF;

  SELECT * INTO v_month
    FROM private.accounting_month_decision(
      v_tenant_id, p_legal_entity_id, p_person, native_preparation,
      v_from, (v_entries #>> '{0,recorded_on}')::DATE, 'money', p_money ->> 'treatment', p_reason);
  decision := v_month.decision;
  period_start := v_month.period_start;
  period_state := v_month.period_state;

  IF decision ->> 'state' = 'ready' THEN
    v_date := COALESCE(v_month.shared_date, v_from);
  ELSIF decision ->> 'state' = 'waits' THEN
    v_problems := v_problems || (decision ->> 'reason');
  END IF;

  IF v_bank_id IS NOT NULL AND v_date IS NOT NULL THEN
    -- Where a reconciliation takes it: after the books, the policy and the mapping.
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('accounting_bank_evidence:' || v_tenant_id::TEXT, 0)
    );

    SELECT r.end_date INTO v_until
      FROM private.reconciled_balance_problem(
        v_tenant_id, v_date, pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'account_id', v_bank_id, 'debit_amount', 1))) AS r;

    IF v_until IS NOT NULL THEN
      refusals := refusals || pg_catalog.jsonb_build_object(
        'reason', 'bank_balance_reconciled', 'until', v_until);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.contribution_approval_policies AS a
     WHERE a.tenant_id = v_tenant_id
       AND (a.ownership_mode = 'separation_of_duties'
            OR pg_catalog.abs(v_amount) > a.second_approver_amount_cents)) THEN
    v_problems := v_problems || 'second_person_needed'::TEXT;
  END IF;

  SELECT CASE WHEN v_way IS NULL THEN '[]'::JSONB ELSE pg_catalog.jsonb_build_array(v_way) END
           || COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('reason', p.problem) ORDER BY p.place), '[]'::JSONB)
           || refusals
    INTO refusals
    FROM pg_catalog.unnest(v_problems) WITH ORDINALITY AS p(problem, place);

  money := pg_catalog.jsonb_build_object(
    'money_id', v_money_id,
    'event', v_entries #> '{0,event}',
    'kind', v_entries #> '{0,money,kind}',
    'amount', v_amount,
    'class', v_entries #> '{0,class}',
    'category', v_entries #> '{0,category}',
    'happened_on', v_entries #> '{0,happened_on}',
    'recorded_on', v_entries #> '{0,recorded_on}',
    'accounting_date', v_date,
    'fund_is_fixed', v_fixed,
    'payout_counted', v_counted);

  IF refusals <> '[]'::JSONB OR v_date IS NULL THEN
    RETURN;
  END IF;

  FOR v_facts IN SELECT e.entry FROM pg_catalog.jsonb_array_elements(v_entries) AS e(entry) LOOP
    v_facts := v_facts || pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'accounting_date', v_date,
      'month_state', period_state,
      'treatment', decision -> 'treatment',
      'correction_rules', v_month.corrections,
      'policy_version', policy_version,
      'policy_sha256', policy_sha256);

    SELECT * INTO v_text
      FROM private.accounting_money_content(v_facts, COALESCE(
        v_facts -> 'rows', private.accounting_money_text_rows(v_facts -> 'money')));
    intents := intents || pg_catalog.jsonb_build_array(
      v_facts OPERATOR(pg_catalog.-) ARRAY['rows', 'not_before'] || pg_catalog.jsonb_build_object(
        'amount', v_text.amount,
        'intent', v_text.intent,
        'effect', v_text.effect,
        'coverage', v_text.coverage));
  END LOOP;

  SELECT * INTO v_review
    FROM private.accounting_money_review(
      v_tenant_id, p_legal_entity_id, intents, pg_catalog.jsonb_build_object(
        'native_preparation', native_preparation,
        'policy_version', policy_version,
        'policy_sha256', policy_sha256,
        'period_start', period_start,
        'period_state', period_state)) AS r;
  blocks := blocks || v_review.blocks;
  recorded := v_review.recorded;

  IF blocks = '[]'::JSONB THEN
    content := v_review.content;
    content_sha256 := v_review.content_sha256;
  END IF;
END;
$$;

CREATE FUNCTION private.accounting_excess_came_back(
  p_tenant_id UUID,
  p_account_ids UUID[],
  p_dispute_ids TEXT[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  other_component_id TEXT,
  excess BIGINT,
  booked BOOLEAN,
  partial_dispute_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
  WITH side AS MATERIALIZED (
    SELECT v.gift_dispute_id, v.taken, v.turn, v.settlement_account_id AS account_id,
           v.component_id AS id, c.amount, COALESCE(b.amount, 0) AS held,
           c.source_id, c.payment_intent_id, c.created_at, c.class, v.gift_cents,
           pg_catalog.count(*) OVER (PARTITION BY v.settlement_account_id, c.source_id) AS sides,
           v.posting_intent_ids <> '{}' AS booked,
           v.posting_intent_ids <> '{}' OR v.gift_cents = 0 AS known
      FROM private.accounting_dispute_moves(p_tenant_id, p_account_ids, p_dispute_ids) AS v
     CROSS JOIN LATERAL (
       SELECT CASE k.currency WHEN 'usd' THEN k.amount END AS amount,
              k.source_id, k.payment_intent_id, k.provider_created_at AS created_at,
              CASE WHEN k.source_kind = 'dispute'
                   THEN private.settlement_component_class(k.type, k.reporting_category) END AS class
         FROM private.settlement_components AS k
        WHERE k.settlement_account_id = v.settlement_account_id
          AND k.component_id = v.component_id
          AND k.tenant_id = p_tenant_id
        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
     ) AS c
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS amount
         FROM private.accounting_effect_lines AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.posting_intent_id = ANY (v.posting_intent_ids)
          AND l.account_role = 'processor_clearing'
     ) AS b
  )
  -- Only a remainder that nobody booked. More than the movement is never excused.
  SELECT t.account_id, t.id, r.id, (t.amount - t.held)::BIGINT, t.booked, NULL::UUID
    FROM side AS t
    JOIN side AS r
      ON r.gift_dispute_id = t.gift_dispute_id
     AND r.account_id = t.account_id
     AND r.turn = t.turn
     AND r.taken <> t.taken
   WHERE t.known
     AND r.known
     AND t.amount = -r.amount
     AND t.held = -r.held
     AND t.held <> t.amount
     AND NOT private.accounting_movement_exceeded(t.amount, 0, t.held::BIGINT)
   UNION ALL
  -- A return of just the excess has no winning step in Giving. The original entry
  -- still stands for the whole disputed share of the gift. Never offset a different
  -- payment, an ambiguous sequence or money a person has already placed in a Fund.
  SELECT t.account_id, h.id, h.other_id, h.excess, h.booked, t.gift_dispute_id
    FROM side AS t
    JOIN side AS r
      ON r.account_id = t.account_id AND r.source_id = t.source_id
     AND r.payment_intent_id = t.payment_intent_id AND r.turn = t.turn
    JOIN public.gift_disputes AS d
      ON d.tenant_id = p_tenant_id AND d.id = t.gift_dispute_id
     AND d.payment_intent_id = t.payment_intent_id AND d.amount_cents = -t.amount
   CROSS JOIN LATERAL (VALUES
     (t.id, r.id, -r.amount, TRUE), (r.id, t.id, r.amount, FALSE)
   ) AS h(id, other_id, excess, booked)
   WHERE t.sides = 2 AND t.class = 'dispute' AND r.class = 'dispute_reversal'
     AND r.gift_dispute_id IS NULL AND t.created_at < r.created_at
     AND t.booked AND t.held < 0 AND t.held = -t.gift_cents
     AND r.amount > 0 AND t.amount + r.amount = t.held
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = p_tenant_id
          AND (i.money_dispute_id = t.gift_dispute_id
               OR i.settlement_account_id = t.account_id AND i.money_component_id IN (t.id, r.id))
          AND i.id = private.accounting_money_booked(p_tenant_id, i.money_id));
$$;

CREATE FUNCTION private.accounting_money_coming_back(
  p_tenant_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_gift_dispute_id UUID,
  p_step INTEGER
)
RETURNS TABLE (
  settled_id UUID,
  money_id UUID,
  amount BIGINT,
  revision INTEGER,
  happened_on DATE,
  recorded_on DATE
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- What a dispute took above its gift, a person booked, and now comes back with this step.
  SELECT i.id, f.money_id, f.amount, f.revision, f.happened_on, f.recorded_on
    FROM private.accounting_posting_intents AS i
   CROSS JOIN LATERAL private.accounting_money_facts(
     i.tenant_id, i.legal_entity_id, p_opening_date, p_approved_at,
     ARRAY[private.accounting_money_excess_id(p_gift_dispute_id, p_step)]) AS f
   WHERE i.tenant_id = p_tenant_id
     AND i.id = private.accounting_money_booked(
       p_tenant_id, private.accounting_money_excess_id(p_gift_dispute_id, (
         SELECT pg_catalog.max(s.step) FROM private.gift_dispute_steps AS s
          WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = p_gift_dispute_id
            AND s.step < p_step AND s.kind <> 'lost_more')))
     AND i.source_event = 'money_settled'
     AND f.state = 'returns'
     AND f.with_the_step
     AND f.settled_ids = ARRAY[i.id]
     AND private.accounting_money_booked(p_tenant_id, f.money_id) IS NULL;
$$;

CREATE FUNCTION private.accounting_money_returns(
  p_person tenant_guard.command_context,
  p_release private.accounting_releases,
  p_intents UUID[],
  p_correlation_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID := (p_person).tenant_id;
  v_step RECORD;
  v_date DATE;
  v_month RECORD;
  v_facts JSONB;
  v_text RECORD;
  v_intent JSONB;
  v_review RECORD;
  v_release private.accounting_releases;
  v_stored UUID;
BEGIN
  FOR v_step IN
    SELECT i.intent_content::JSONB ->> 'treatment' AS treatment, s AS settled, b.money_id,
           b.revision, b.happened_on, b.recorded_on
      FROM pg_catalog.unnest(p_intents) WITH ORDINALITY AS u(id, place)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = v_tenant_id AND i.id = u.id
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = v_tenant_id
       AND p.legal_entity_id = (p_release).legal_entity_id
       AND p.preparation = (p_release).native_preparation
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
       AND d.outcome = 'approved'
     CROSS JOIN LATERAL private.accounting_money_coming_back(
       v_tenant_id, p.opening_date, d.decided_at, i.gift_dispute_id, i.source_revision) AS b
      JOIN private.accounting_posting_intents AS s
        ON s.tenant_id = v_tenant_id AND s.id = b.settled_id
     WHERE i.source_event = 'dispute_won_after_loss'
     ORDER BY u.place
  LOOP
    v_date := private.accounting_money_not_before(
      v_tenant_id, v_step.happened_on, v_step.money_id, (v_step.settled).money_dispute_id,
      v_step.revision, (v_step.settled).id, NULL);

    -- What was chosen for the step counts for this, too. When that isn't enough for a day, it
    -- waits in the list for a person.
    SELECT * INTO v_month
      FROM private.accounting_month_decision(
        v_tenant_id, (p_release).legal_entity_id, p_person, (p_release).native_preparation,
        v_date, v_step.recorded_on, 'money', v_step.treatment, (p_release).reason);
    CONTINUE WHEN v_month.decision ->> 'state' <> 'ready';
    v_date := COALESCE(v_month.shared_date, v_date);

    v_facts := private.accounting_money_undoing(v_step.settled, 'money_returned')
      || pg_catalog.jsonb_build_object(
        'tenant_id', v_tenant_id,
        'legal_entity_id', (p_release).legal_entity_id,
        'fact_id', private.accounting_money_fact_id('money_returned',
          private.accounting_money_after(v_tenant_id, v_step.money_id, NULL)),
        'money_id', v_step.money_id,
        'revision', v_step.revision,
        'happened_on', v_step.happened_on,
        'recorded_on', v_step.recorded_on,
        'accounting_date', v_date,
        'month_state', v_month.period_state,
        'treatment', v_month.decision -> 'treatment',
        'correction_rules', v_month.corrections,
        'policy_version', (p_release).policy_version,
        'policy_sha256', (p_release).review_content::JSONB #> '{policy,sha256}');

    SELECT * INTO v_text
      FROM private.accounting_money_content(v_facts, private.accounting_money_turned_rows(
        v_tenant_id, (v_step.settled).id, FALSE));
    v_intent := v_facts || pg_catalog.jsonb_build_object(
      'amount', v_text.amount, 'intent', v_text.intent, 'effect', v_text.effect,
      'coverage', v_text.coverage);

    v_release := NULL;
    v_release.id := pg_catalog.gen_random_uuid();
    v_release.legal_entity_id := (p_release).legal_entity_id;
    v_release.native_preparation := (p_release).native_preparation;
    v_release.period_start := v_month.period_start;
    v_release.policy_version := (p_release).policy_version;
    v_release.reason := (p_release).reason;
    v_release.command_id := pg_catalog.md5(
      (p_release).command_id::TEXT || ':money:' || (v_step.settled).id::TEXT)::UUID;

    SELECT * INTO v_review
      FROM private.accounting_money_review(
        v_tenant_id, v_release.legal_entity_id, pg_catalog.jsonb_build_array(v_intent),
        pg_catalog.jsonb_build_object(
          'native_preparation', v_release.native_preparation,
          'policy_version', v_release.policy_version,
          'policy_sha256', v_facts -> 'policy_sha256',
          'period_start', v_release.period_start,
          'period_state', v_month.period_state)) AS r;

    IF v_review.content IS NULL THEN
      RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
    END IF;

    v_release.review_content := v_review.content;
    v_release.review_sha256 := v_review.content_sha256;
    v_stored := private.accounting_store_money(
      v_tenant_id, v_release.legal_entity_id, v_release.policy_version,
      v_facts ->> 'policy_sha256', v_intent, v_release.command_id);
    v_release := private.accounting_store_money_release(
      p_person, v_release, ARRAY[v_stored], p_correlation_id);

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_tenant_id, (p_person).actor_id, 'accounting_money_returned', 'legal_entity',
      v_release.legal_entity_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', (p_person).assignment_id,
        'release_id', v_release.id,
        'sequence', v_release.sequence,
        'money_id', v_step.money_id,
        'with_release_id', (p_release).id,
        'review_sha256', v_release.review_sha256,
        'command_id', v_release.command_id,
        'correlation_id', p_correlation_id));
  END LOOP;
END;
$$;

CREATE FUNCTION private.accounting_money_passed_on(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ
)
RETURNS TABLE (money_id UUID, fund_is_fixed BOOLEAN)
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

  -- The books can have less of a gift than Giving says when the opening may hold only a part of
  -- it, when Giving corrected it, or when an entry other than Core's own for the gift took some
  -- of it. Every other change fits line by line and needs no question.
  RETURN QUERY
  SELECT f.refund_id, f.dispute ->> 'opening' IS NOT NULL
    FROM (
      SELECT DISTINCT n.posted_gift_id
        FROM private.accounting_gift_changes_not_booked(
               p_tenant_id, p_legal_entity_id, p_native_preparation) AS n
        JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id AND g.id = n.posted_gift_id
       WHERE g.gift_date < p_opening_date
          OR EXISTS (
            SELECT 1 FROM public.posted_gift_entries AS l
             WHERE l.tenant_id = p_tenant_id
               AND l.posted_gift_id = g.id
               AND l.entry_kind NOT IN ('refund_reversal', 'refund_reinstatement',
                                        'dispute_reversal', 'dispute_reinstatement'))
          OR EXISTS (
            SELECT 1 FROM private.accounting_posting_intents AS i
             WHERE i.tenant_id = p_tenant_id
               AND i.posted_gift_id = g.id
               AND i.source_event NOT IN ('gift_posted', 'refund', 'refund_returned',
                                          'dispute_opened', 'dispute_won', 'dispute_called_off',
                                          'dispute_lost', 'dispute_lost_more', 'dispute_won_after_loss'))
    ) AS c
   CROSS JOIN LATERAL private.accounting_refund_facts_stored(
     p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, NULL, NULL,
     c.posted_gift_id) AS f
   WHERE f.event IN ('refund', 'dispute_lost', 'dispute_lost_more')
   ORDER BY f.happened_on, f.refund_id;
END;
$$;

CREATE FUNCTION private.accounting_open_disputes(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TABLE (gift_dispute_id UUID, contribution_id UUID, opened_on DATE, funds JSONB)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET jit = 'off'
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT d.id, d.donation_id, (
           SELECT (pg_catalog.max(s.happened_at) AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
             FROM private.gift_dispute_steps AS s
            WHERE s.tenant_id = d.tenant_id
              AND s.gift_dispute_id = d.id
              AND s.kind = 'opened'), o.funds
    FROM (
      SELECT b.id
        FROM (
          SELECT COALESCE(i.gift_dispute_id, i.money_dispute_id) AS id,
                 COALESCE(l.debit_amount, -l.credit_amount) AS amount, l.fund_id
            FROM private.accounting_posting_intents AS i
            JOIN private.accounting_entries AS e
              ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
            JOIN private.accounting_entry_lines AS l
              ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
           WHERE i.tenant_id = p_tenant_id
             AND i.legal_entity_id = p_legal_entity_id
             AND l.account_role = 'processor_dispute_receivable'
        ) AS b
       WHERE b.id IS NOT NULL
       GROUP BY b.id, b.fund_id
      HAVING pg_catalog.sum(b.amount) <> 0
       UNION
      SELECT c.gift_dispute_id
        FROM private.accounting_opening_disputes(p_tenant_id, p_legal_entity_id, NULL) AS c
    ) AS k
    JOIN public.gift_disputes AS d
      ON d.tenant_id = p_tenant_id AND d.id = k.id
    JOIN public.legal_entities AS le
      ON le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
   CROSS JOIN LATERAL (
     SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'fund_id', s.fund_id, 'amount', s.amount) ORDER BY s.fund_id) AS funds
       FROM private.accounting_dispute_standing(p_tenant_id, d.id) AS s
   ) AS o
   WHERE o.funds IS NOT NULL
   ORDER BY 3, d.id;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_refund_parts_found(UUID, UUID, JSONB, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_parts_found(UUID, UUID, JSONB, TEXT, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_refund_parts_found(UUID, UUID, JSONB, TEXT, JSONB, JSONB) IS
  'What a refund takes, line by line of its gift, as far as the books still have it. A rest without a purpose is money that they already passed on (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_opening_dispute_parts_found(UUID, UUID, JSONB, JSONB, JSONB, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_dispute_parts_found(UUID, UUID, JSONB, JSONB, JSONB, TEXT, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_dispute_parts_found(UUID, UUID, JSONB, JSONB, JSONB, TEXT, JSONB) IS
  'What a loss takes of a dispute that the opening balances hold, in the Fund where they have it. A rest without a purpose is money that the books already passed on (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_movement_id(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_movement_id(UUID, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_movement_id(UUID, TEXT) IS
  'The ID of a movement at the processor as money to settle. Each revision of it has the same one (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_excess_id(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_excess_id(UUID, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_excess_id(UUID, INTEGER) IS
  'The ID of what a step of a dispute moved above its gift (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_fact_id(TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_fact_id(TEXT, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_fact_id(TEXT, UUID) IS
  'The ID of an entry about settled money: what happened, after what. The money itself for the first one, the entry taken back for the next, the entry undone for its reversal (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_booked(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_booked(UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_booked(UUID, UUID) IS
  'The entry that stands for this money, or NULL when a person has to say where it belongs (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_kept(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_money_kept(UUID, UUID) IS
  'Whether a payout took this entry of a person with its list, and not what took it back. Then that payout keeps it, also when a person takes it back (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_movements_booked_stored(UUID, UUID, TEXT[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_movements_booked_stored(UUID, UUID, TEXT[], UUID[]) IS
  'How much of a movement at the processor is booked, and by what: the newest revision of each, beside every entry that Core or a person made for it. Without a question about certain ones, those that a person booked and those that changed what they were (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_movements_booked(UUID, UUID, TEXT[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_movements_booked(UUID, UUID, TEXT[], UUID[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_movements_booked(UUID, UUID, TEXT[], UUID[]) IS
  'private.accounting_movements_booked_stored for the organization that the caller has entered (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_movement_exceeded(BIGINT, BIGINT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_movement_exceeded(BIGINT, BIGINT, BIGINT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_movement_exceeded(BIGINT, BIGINT, BIGINT) IS
  'Whether an entry would make what stands for a movement more than the movement itself (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_movement_in_the_way(JSONB, BIGINT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_movement_in_the_way(JSONB, BIGINT, BOOLEAN)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_movement_in_the_way(JSONB, BIGINT, BOOLEAN) IS
  'The entry that has to be taken back before another one for the same movement can come, or NULL when there is room for it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_movements_to_compare(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_movements_to_compare(UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_movements_to_compare(UUID, UUID) IS
  'Every movement at the processor that can have too much in the books: one that a person booked, that changed, or that Giving tells otherwise. By its own ID and by each fact that Core books of it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_payments_by_source(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payments_by_source(UUID, UUID[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payments_by_source(UUID, UUID[]) IS
  'The payment of a refund, a dispute or a failed charge that the processor names without it: the one that Giving knows by its ID, else the one that the same ID stands beside (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_answers(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_money_answers(private.accounting_posting_intents) IS
  'The facts with which the processor gives back what a settled refund or dispute took (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_share_of_core(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_money_share_of_core(private.accounting_posting_intents) IS
  'What of a movement was Core''s when a person settled the rest of it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_release_exceeds(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_release_exceeds(private.accounting_releases) IS
  'At commit: whether an entry of the release makes what stands for a movement more than the movement, where a person booked a part of it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_roles(TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_roles(TEXT, TEXT, BIGINT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_roles(TEXT, TEXT, BIGINT) IS
  'The kinds of account that a person may choose for this money. Contribution income is never among them. Empty when nothing is to choose (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_opening_payment_funds(UUID, UUID, UUID, BIGINT, UUID, BIGINT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_payment_funds(UUID, UUID, UUID, BIGINT, UUID, BIGINT, TIMESTAMPTZ) IS
  'From which Funds of the opening a payment went back that nobody ever posted: parts when the opening says it by itself, or else funds, of which a person names one. A part without a Fund is what the opening can''t cover. No Fund gives more than it still has (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_dispute_totals(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_dispute_totals(UUID, UUID, TEXT, TEXT) IS
  'The cumulative amount Giving wrote after each take of a loss, or the amount reinstated when it was won (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_money_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[]) IS
  'Money at the processor that no gift explains, read from what the provider and Giving wrote. Without p_money_ids only what waits for a decision or is still open. With them also a refund or a loss of money that was passed on (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[]) IS
  'private.accounting_money_facts_stored for the organization that the caller has entered (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_parts(UUID, UUID, DATE, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_parts(UUID, UUID, DATE, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_parts(UUID, UUID, DATE, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT) IS
  'What a refund or a loss of money already passed on still takes from the books, and the rest that a person places. others_first: another change of the gift can go in before it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_rows(BIGINT, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_rows(BIGINT, JSONB, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_rows(BIGINT, JSONB, JSONB, JSONB) IS
  'The lines of an entry for settled money beside the processor''s: what the books still had, then what the person chose, then what the provider owed for the dispute (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_text_rows(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_text_rows(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_text_rows(JSONB) IS
  'private.accounting_money_rows from the money of an intent''s text (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_turned_rows(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_turned_rows(UUID, UUID, BOOLEAN)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_turned_rows(UUID, UUID, BOOLEAN) IS
  'The lines of a settled entry the other way round. Money that the provider gave back is owed no more, so p_with_owed leaves that line in only for an entry taken back (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_lines(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_lines(JSONB) IS
  'The whole entry for settled money: the lines, and for each Fund the difference on processor_clearing (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_units(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_units(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_units(JSONB) IS
  'Which line of the entry covers which line of the gift, for a refund or a loss that was settled (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_content(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_content(JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_content(JSONB, JSONB) IS
  'The three texts of an entry for settled money, as they are stored (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_store_money(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_money(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_money(UUID, UUID, BIGINT, TEXT, JSONB, UUID) IS
  'Stores an entry for settled money before it is posted (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_review_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_review_lines(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_review_lines(JSONB) IS
  'What a person sees before they settle money: the lines of the entry, added up (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_review(UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_review(UUID, UUID, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_review(UUID, UUID, JSONB, JSONB) IS
  'The text that a person agrees to when they settle money, with the accounts it goes to. No text while an account is missing (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_store_money_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_money_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_money_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID) IS
  'Stores the release of settled money, posts its entries and keeps the evidence, as every release does (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_undoing(private.accounting_posting_intents, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_undoing(private.accounting_posting_intents, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_undoing(private.accounting_posting_intents, TEXT) IS
  'What the entry that undoes a settled one takes over from it (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_after(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_after(UUID, UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_after(UUID, UUID, UUID) IS
  'What a new entry for this money comes after: the last one that was taken back, or the money itself (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_not_before(UUID, DATE, UUID, UUID, INTEGER, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_not_before(UUID, DATE, UUID, UUID, INTEGER, UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_not_before(UUID, DATE, UUID, UUID, INTEGER, UUID, UUID) IS
  'The day of an entry for settled money: its own day, and never before an entry that it answers, unless that one is about later money (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_complete(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_money_complete(private.accounting_posting_intents) IS
  'At commit: the entry for settled money says what the provider and Giving say, its amount is theirs, and its lines follow from its text (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_money_release_complete(private.accounting_releases) IS
  'At commit: the release of settled money holds what the person agreed to (AL-3702).';
REVOKE ALL ON FUNCTION private.native_money_intent_holds(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.native_money_intent_holds(private.accounting_posting_intents) IS
  'After a restore: the stored entry for settled money still follows from its source and its text (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_choice_valid(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_choice_valid(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_choice_valid(JSONB) IS
  'Whether p_money of the commands about settled money has a form that they know (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT) IS
  'What a person''s decision about money at the processor would book, or every reason why it can''t. The preview and the command ask the same function (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_pairs_stored(UUID, UUID, DATE, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[]) IS
  'The movements of a posted gift that never get an entry of their own (undone), because its refund failed or its dispute was won before anyone booked them, with the payment itself. Once a person booked one half, or a payout took what they had booked with its list, a half without an entry needs its own (undone is null). When a payout went out with the payment and what undid it, the money of the gift came back with a later movement, and that one takes the gift''s entry (takes_the_gift), unless an earlier payout that doesn''t say what it took can have had the payment. Only for the organization that is entered (AL-3702).';
COMMENT ON FUNCTION private.accounting_money_pairs_stored(UUID, UUID, DATE, TEXT[]) IS
  'Every movement at the payment processor that gave back what another one brought or took, by its refund, dispute, payment or top-up. undone: both came and went in the same amount before anyone booked a part, and no payout left with one half, so neither needs an entry (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_pairs(UUID, UUID, DATE, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_pairs(UUID, UUID, DATE, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_pairs(UUID, UUID, DATE, TEXT[]) IS
  'What came and went at the payment processor, for the organization that is entered (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_excess_came_back(UUID, UUID[], TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_excess_came_back(UUID, UUID[], TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_excess_came_back(UUID, UUID[], TEXT[]) IS
  'What a dispute took above its gift and gave back again, while the books have no entry for either. Both movements are known, so nobody has to explain them (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_coming_back(UUID, DATE, TIMESTAMPTZ, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_coming_back(UUID, DATE, TIMESTAMPTZ, UUID, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_coming_back(UUID, DATE, TIMESTAMPTZ, UUID, INTEGER) IS
  'For a dispute won after its loss: the settled excess that Core reverses with this step, or nothing (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_returns(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_returns(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_returns(tenant_guard.command_context, private.accounting_releases, UUID[], UUID) IS
  'Reverses what a person had settled of a dispute when the release books that the provider gave it back, by the same rule for a closed month (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_money_passed_on(UUID, UUID, BIGINT, DATE, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_money_passed_on(UUID, UUID, BIGINT, DATE, TIMESTAMPTZ)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_money_passed_on(UUID, UUID, BIGINT, DATE, TIMESTAMPTZ) IS
  'Refunds and losses that may concern money already passed on, for the list of refunds to judge (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_open_disputes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_open_disputes(UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_open_disputes(UUID, UUID) IS
  'The disputes for which the provider still holds money, by Fund (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_money_to_settle(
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
  v_asked JSONB;
  v_refunds JSONB;
  v_after JSONB;
  v_rows JSONB;
  v_open JSONB;
  v_settled JSONB;
  v_held_back JSONB;
  v_found UUID[];
  v_payments JSONB;
  v_by_hand JSONB;
  v_policy JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT p.preparation, p.opening_date, d.decided_at INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE b.state = 'native';

  IF v_books.preparation IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  -- A refund or a loss for which the books have nothing left. The list of refunds says so, as
  -- many of them at once as it can take.
  SELECT COALESCE(pg_catalog.jsonb_object_agg(p.money_id, p.fund_is_fixed), '{}'::JSONB)
    INTO v_asked
    FROM private.accounting_money_passed_on(
      v_ctx.tenant_id, v_entity, v_books.preparation, v_books.opening_date,
      v_books.decided_at) AS p;
  v_refunds := '[]';
  v_after := v_asked;

  WHILE v_after <> '{}'::JSONB LOOP
    SELECT c.refunds INTO v_rows
      FROM private.accounting_refund_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, (
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('refund_id', k.id))
            FROM pg_catalog.jsonb_object_keys(v_after) AS k(id)), TRUE, NULL) AS c;
    EXIT WHEN v_rows = '[]'::JSONB;
    v_refunds := v_refunds || v_rows;

    SELECT v_after OPERATOR(pg_catalog.-) pg_catalog.array_agg(r.refund ->> 'refund_id')
      INTO v_after
      FROM pg_catalog.jsonb_array_elements(v_rows) AS r(refund);
  END LOOP;

  v_by_hand := private.accounting_movements_to_compare(v_ctx.tenant_id, v_entity);

  SELECT p.content INTO v_policy
    FROM private.accounting_policy_admission(
      v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'refund') AS p;

  WITH fact AS MATERIALIZED (
    SELECT f.*
      FROM private.accounting_money_facts(
             v_ctx.tenant_id, v_entity, v_books.opening_date, v_books.decided_at, NULL) AS f
     WHERE private.accounting_money_booked(v_ctx.tenant_id, f.money_id) IS NULL
  ), found AS (
    -- What comes back as it was booked is confirmed, in one go when a person booked it in two.
    SELECT f.money_id, f.kind, CASE f.state WHEN 'returns' THEN 'decide' ELSE f.state END AS state,
           f.amount + COALESCE((
             SELECT pg_catalog.sum(o.amount) FROM fact AS o WHERE o.goes_with = f.money_id
           ), 0)::BIGINT AS amount,
           f.class, f.category, f.happened_on, f.recorded_on, f.gift_dispute_id,
           f.contribution_id,
           f.state = 'returns' OR f.kind = 'unposted' AND (
             f.component_id IS NULL
             OR f.lines IS NOT NULL AND NOT f.lines @> '[{"fund_id": null}]') AS fund_is_fixed,
           f.state = 'returns' OR f.kind = 'unposted' AND f.amount > 0 AS confirm, f.funds,
           -- Distinguish a booked loss from the receivable still in the opening balances.
           CASE WHEN f.kind = 'unposted' AND f.state = 'returns' THEN f.settled_ids[1]
                ELSE f.belongs_to END AS belongs_to,
           CASE WHEN f.other_first THEN 'decide_the_other_first' END AS problem,
           -- Money of a dispute that the provider owes for left already when it was opened.
           private.accounting_movement_in_the_way(
             v_by_hand -> COALESCE(
               f.settlement_account_id::TEXT || '/' || f.component_id, f.money_id::TEXT),
             CASE WHEN f.held IS NULL OR f.amount > 0 THEN f.amount ELSE 0 END, FALSE) AS way
      FROM fact AS f
     WHERE (f.goes_with IN (SELECT o.money_id FROM fact AS o)) IS NOT TRUE
       AND (NOT f.with_the_step OR EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS s
          WHERE s.tenant_id = v_ctx.tenant_id
            AND s.gift_dispute_id = f.gift_dispute_id
            AND s.source_revision = f.revision))
     UNION ALL
    SELECT (r.refund ->> 'refund_id')::UUID,
           CASE r.refund ->> 'event' WHEN 'refund' THEN 'refund' ELSE 'loss' END, 'decide',
           -(r.refund ->> 'amount')::BIGINT, NULL, NULL, (r.refund ->> 'happened_on')::DATE,
           (r.refund ->> 'recorded_on')::DATE, (r.refund #>> '{dispute,id}')::UUID,
           (r.refund ->> 'contribution_id')::UUID,
           (v_asked ->> (r.refund ->> 'refund_id'))::BOOLEAN, FALSE, NULL, NULL,
           CASE WHEN p.others_first THEN 'release_first' END, NULL
      FROM pg_catalog.jsonb_array_elements(v_refunds) AS r(refund)
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v_ctx.tenant_id AND g.donation_id = (r.refund ->> 'contribution_id')::UUID
     CROSS JOIN LATERAL private.accounting_money_parts(
       v_ctx.tenant_id, v_entity, v_books.opening_date, v_books.decided_at,
       (r.refund ->> 'refund_id')::UUID, g.id, v_policy #>> '{events,refund,debit}',
       v_policy #>> '{events,dispute_lost,debit}') AS p
     WHERE r.refund ->> 'reason' = 'nothing_left'
  ), judged AS (
    SELECT f.*, COALESCE(f.problem, f.way ->> 'reason', CASE WHEN EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS a
              WHERE a.tenant_id = v_ctx.tenant_id
                AND (a.ownership_mode = 'separation_of_duties'
                     OR pg_catalog.abs(f.amount) > a.second_approver_amount_cents))
             THEN 'second_person_needed' END) AS reason
      FROM found AS f WHERE f.state = 'decide'
  ), decide AS (
    -- What this person can do now comes first.
    SELECT j.*, pg_catalog.row_number() OVER (
             ORDER BY j.reason IS NOT NULL, j.happened_on, j.money_id) AS place
      FROM judged AS j
  )
  SELECT pg_catalog.jsonb_build_object(
           'count', pg_catalog.count(*),
           'waiting', pg_catalog.count(*) FILTER (WHERE d.reason IS NOT NULL),
           'amount', COALESCE(pg_catalog.sum(d.amount), 0),
           'rows', COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'money_id', d.money_id,
               'kind', d.kind,
               'amount', d.amount,
               'class', d.class,
               'category', d.category,
               'contribution_id', d.contribution_id,
               'happened_on', d.happened_on,
               'recorded_on', d.recorded_on,
               'roles', CASE WHEN d.confirm THEN '[]'::JSONB ELSE pg_catalog.to_jsonb(
                 private.accounting_money_roles(d.kind, d.class, d.amount)) END,
               'fund_is_fixed', d.fund_is_fixed,
               'funds', CASE WHEN d.funds IS NOT NULL
                 THEN private.accounting_funds_named(v_ctx.tenant_id, d.funds) END,
               'confirm', d.confirm,
               'reason', d.reason,
               'by_hand', CASE WHEN d.reason = d.way ->> 'reason'
                 THEN d.way OPERATOR(pg_catalog.-) 'reason' END,
               'belongs_to', (
                 SELECT pg_catalog.jsonb_build_object(
                          'entry_id', e.id, 'entry_date', i.accounting_date,
                          'amount', i.intent_content::JSONB #> '{money,amount}')
                   FROM private.accounting_posting_intents AS i
                   JOIN private.accounting_entries AS e
                     ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
                  WHERE i.tenant_id = v_ctx.tenant_id AND i.id = d.belongs_to))
             ORDER BY d.place) FILTER (WHERE d.place <= 200), '[]'::JSONB)), (
           SELECT COALESCE(pg_catalog.jsonb_object_agg(
                    f.gift_dispute_id, pg_catalog.jsonb_build_object(
                      'amount', f.amount, 'opened_on', f.happened_on)), '{}'::JSONB)
             FROM found AS f WHERE f.state = 'open')
    INTO v_rows, v_open
    FROM decide AS d;

  SELECT pg_catalog.jsonb_build_object(
           'count', pg_catalog.count(*),
           'rows', COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'gift_dispute_id', k.gift_dispute_id,
               'contribution_id', k.contribution_id,
               'opened_on', k.opened_on,
               'funds', private.accounting_funds_named(v_ctx.tenant_id, k.funds),
               'above_the_gift', COALESCE(
                 -(v_open -> k.gift_dispute_id::TEXT ->> 'amount')::BIGINT, 0))
             ORDER BY k.opened_on, k.gift_dispute_id) FILTER (WHERE k.place <= 200),
             '[]'::JSONB))
    INTO v_open
    FROM (
      SELECT o.*, pg_catalog.row_number() OVER (ORDER BY o.opened_on, o.gift_dispute_id) AS place
        FROM (
          SELECT o.* FROM private.accounting_open_disputes(v_ctx.tenant_id, v_entity) AS o
           UNION ALL
          -- A dispute that is wholly above its gift has nothing in the books.
          SELECT d.id, d.donation_id, (u.money ->> 'opened_on')::DATE, '[]'::JSONB
            FROM pg_catalog.jsonb_each(v_open) AS u(id, money)
            JOIN public.gift_disputes AS d
              ON d.tenant_id = v_ctx.tenant_id AND d.id = u.id::UUID
           WHERE NOT EXISTS (
             SELECT 1 FROM private.accounting_open_disputes(v_ctx.tenant_id, v_entity) AS b
              WHERE b.gift_dispute_id = d.id)
        ) AS o
    ) AS k;

  SELECT pg_catalog.array_agg(f.money_id) FILTER (WHERE f.kind = 'movement' AND f.state = 'gone'),
         COALESCE(pg_catalog.jsonb_object_agg(f.money_id, f.contribution_id)
           FILTER (WHERE f.contribution_id IS NOT NULL), '{}'::JSONB)
    INTO v_found, v_payments
    FROM private.accounting_money_facts(
           v_ctx.tenant_id, v_entity, v_books.opening_date, v_books.decided_at, ARRAY(
             SELECT i.money_id FROM private.accounting_posting_intents AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.legal_entity_id = v_entity
                AND i.source_event = 'money_settled'
                AND i.money_component_id IS NOT NULL)) AS f;

  SELECT pg_catalog.jsonb_build_object(
           'count', pg_catalog.count(*),
           'to_take_back', pg_catalog.count(*) FILTER (WHERE s.wrong),
           'rows', COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'money_id', s.money_id,
               'event', s.source_event,
               'kind', s.text #> '{money,kind}',
               'amount', s.text #> '{money,amount}',
               'class', s.text #> '{source,class}',
               'contribution_id', s.donation_id,
               'happened_on', s.text #> '{dates,source_effective_date}',
               'entry_id', s.entry_id,
               'entry_date', s.accounting_date,
               'reason', s.reason,
               'account', (
                 SELECT pg_catalog.jsonb_build_object(
                          'role', l.account_role, 'number', a.number, 'name', a.name)
                   FROM private.accounting_effect_lines AS l
                   JOIN private.accounting_accounts AS a
                     ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
                  WHERE l.tenant_id = v_ctx.tenant_id AND l.posting_intent_id = s.id
                  ORDER BY l.ordinal LIMIT 1),
               'state', s.state)
             ORDER BY s.place) FILTER (WHERE s.place <= 200), '[]'::JSONB))
    INTO v_settled
    FROM (
      SELECT o.*, o.state IN ('gift_found', 'cost_found', 'changed') AS wrong,
             -- An entry that has to go comes first.
             pg_catalog.row_number() OVER (
               ORDER BY o.state IN ('gift_found', 'cost_found', 'changed') DESC, o.sequence DESC,
                        o.ordinal) AS place
        FROM (
      SELECT i.id, i.money_id, i.source_event, i.accounting_date, i.intent_content::JSONB AS text,
             e.id AS entry_id, r.reason,
             COALESCE(p.donation_id, d.donation_id,
                      (v_payments ->> COALESCE(u.money_id, i.money_id)::TEXT)::UUID) AS donation_id,
             CASE
               WHEN i.source_event = 'money_taken_back' THEN 'answers'
               WHEN EXISTS (
                 SELECT 1 FROM private.accounting_posting_intents AS b
                  WHERE b.tenant_id = i.tenant_id
                    AND b.money_intent_id = i.id
                    AND b.source_event = 'money_taken_back') THEN 'taken_back'
               WHEN EXISTS (
                 SELECT 1 FROM private.accounting_posting_intents AS b
                  WHERE b.tenant_id = i.tenant_id
                    AND b.money_intent_id = i.id
                    AND b.id = private.accounting_money_booked(b.tenant_id, b.money_id))
                 THEN 'came_back'
               -- Each later take records the cumulative part of the loss now on the gift.
               -- It can leave less above the gift, or nothing, before release.
               WHEN i.source_event = 'money_settled'
                 AND i.intent_content::JSONB #>> '{money,kind}' = 'excess'
                 AND EXISTS (
                   SELECT 1 FROM private.gift_dispute_steps AS t
                    WHERE t.tenant_id = i.tenant_id
                      AND t.gift_dispute_id = i.money_dispute_id
                      AND t.step > i.source_revision AND t.kind = 'lost_more'
                      AND t.gift_cents - t.amount_cents >
                            (i.intent_content::JSONB #>> '{money,amount}')::BIGINT)
                 THEN 'changed'
               WHEN m.fault IS NOT NULL THEN m.fault
               WHEN i.source_event = 'money_returned' THEN 'returned'
               ELSE 'stands' END AS state,
             r.sequence, g.ordinal
        FROM private.accounting_posting_intents AS i
        JOIN private.accounting_release_gifts AS g
          ON g.tenant_id = i.tenant_id AND g.posting_intent_id = i.id
        JOIN private.accounting_releases AS r
          ON r.tenant_id = g.tenant_id AND r.id = g.release_id
        JOIN private.accounting_entries AS e
          ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
        LEFT JOIN public.posted_gifts AS p
          ON p.tenant_id = i.tenant_id AND p.id = i.posted_gift_id
        LEFT JOIN public.gift_disputes AS d
          ON d.tenant_id = i.tenant_id AND d.id = i.money_dispute_id
        LEFT JOIN private.accounting_posting_intents AS u
          ON u.tenant_id = i.tenant_id AND u.id = i.money_intent_id
        LEFT JOIN LATERAL (
          -- What is wrong with this entry. An entry that answers a return also has to go when
          -- the one that it returns is wrong: that one can be taken back only after it.
          SELECT k.fault
            FROM (
              SELECT x.place, CASE
                       -- Giving has the gift by now, or the provider calls it a cost.
                       WHEN x.event = 'money_settled' AND x.money_id = ANY (v_found)
                         THEN 'gift_found'
                       WHEN x.movement ->> 'class' IN ('provider_fee', 'tax') THEN 'cost_found'
                       WHEN x.whole AND (x.movement ->> 'booked')::BIGINT
                                          <> (x.movement ->> 'amount')::BIGINT
                            OR (x.movement ->> 'booked')::BIGINT
                                 NOT BETWEEN LEAST((x.movement ->> 'amount')::BIGINT, 0)
                                     AND GREATEST((x.movement ->> 'amount')::BIGINT, 0)
                         THEN 'changed' END AS fault
                FROM (
                  SELECT 1 AS place, i.source_event AS event, i.money_id,
                         i.money_component_id IS NOT NULL AS whole,
                         v_by_hand -> COALESCE(
                           i.settlement_account_id::TEXT || '/' || i.money_component_id,
                           i.money_id::TEXT) AS movement
                   UNION ALL
                  SELECT 2, u.source_event, u.money_id, u.money_component_id IS NOT NULL,
                         v_by_hand -> COALESCE(
                           u.settlement_account_id::TEXT || '/' || u.money_component_id,
                           u.money_id::TEXT)
                   WHERE i.source_event = 'money_returned'
                ) AS x
            ) AS k
           WHERE k.fault IS NOT NULL
           ORDER BY k.place
           LIMIT 1
        ) AS m ON TRUE
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.legal_entity_id = v_entity
         AND i.money_id IS NOT NULL
        ) AS o
    ) AS s;

  -- What the provider keeps back is still the organization's money. It has no entry.
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('class', h.class, 'amount', h.amount)
           ORDER BY h.class), '[]'::JSONB)
    INTO v_held_back
    FROM (
      SELECT n.class, -pg_catalog.sum(n.net)::BIGINT AS amount
        FROM (
          -- A movement is what its newest evidence says, so the kind is asked of that one.
          SELECT DISTINCT ON (c.settlement_account_id, c.component_id) c.net, c.currency,
                 private.settlement_component_class(c.type, c.reporting_category) AS class
            FROM private.settlement_components AS c
           WHERE (c.settlement_account_id, c.component_id) IN (
             SELECT k.settlement_account_id, k.component_id
               FROM private.settlement_accounts AS a
               JOIN private.settlement_components AS k ON k.settlement_account_id = a.id
              WHERE a.tenant_id = v_ctx.tenant_id
                AND a.legal_entity_id = v_entity
                AND (a.livemode OR private.accounting_environment() IN ('disposable', 'shared'))
                AND k.type IN ('reserved_funds', 'payment_network_reserve_hold',
                               'payment_network_reserve_release', 'payout_minimum_balance_hold',
                               'payout_minimum_balance_release'))
           ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                    c.revision DESC
        ) AS n
       WHERE n.currency = 'usd' AND n.class IN ('reserve', 'minimum_balance')
       GROUP BY n.class
      HAVING pg_catalog.sum(n.net) <> 0
    ) AS h;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'can_settle', ('accounting.manage_setup'
      = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS TRUE,
    'decide', v_rows,
    'open', v_open,
    'settled', v_settled,
    'held_back', v_held_back);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_money_to_settle(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_money_to_settle(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_money_to_settle(UUID, UUID) IS
  'Money at the payment processor that Core can''t book by itself, with what a person may say about each, the disputes that are still open by Fund, what was settled, and what the provider keeps back. Names no donor and no worker (AL-3702).';

CREATE FUNCTION tenant_guard.preview_settled_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_money JSONB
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
  v_asked RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF private.accounting_money_choice_valid(p_money) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_money_invalid'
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

  SELECT * INTO v_asked
    FROM private.accounting_money_by_hand(v_ctx, v_entity, p_money, NULL);

  -- The books were read after the locks. Whoever lost the right meanwhile gets no answer.
  IF ('accounting.manage_setup' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)))
       IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  ELSIF v_asked.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_asked.outcome);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'refusals', v_asked.refusals,
    'blocks', v_asked.blocks,
    'money', v_asked.money,
    'recorded', v_asked.recorded,
    'decision', v_asked.decision,
    'period_start', v_asked.period_start,
    'period_state', v_asked.period_state,
    'review_sha256', v_asked.content_sha256
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.preview_settled_money(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_settled_money(UUID, UUID, JSONB) TO authenticated;
COMMENT ON FUNCTION tenant_guard.preview_settled_money(UUID, UUID, JSONB) IS
  'Shows what the books would take for money at the payment processor that no gift explains, with every reason why it can''t be. Needs accounting.manage_setup, as an entry by hand does (AL-3702).';

CREATE FUNCTION tenant_guard.settle_processor_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_money JSONB,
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
  v_release private.accounting_releases;
  v_asked RECORD;
  v_intent JSONB;
  v_intent_ids UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  ELSIF p_command_id IS NULL
        OR p_correlation_id IS NULL
        OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
        OR private.accounting_money_choice_valid(p_money) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_money_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long' END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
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
    RETURN CASE WHEN (
      v_release.released_by = v_ctx.actor_id
      AND v_release.legal_entity_id = v_entity
      AND v_release.review_sha256 = p_review_sha256
      AND v_release.reason = v_reason
      AND EXISTS (
        SELECT 1
          FROM private.accounting_release_gifts AS g
          JOIN private.accounting_posting_intents AS i
            ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
         WHERE g.tenant_id = v_ctx.tenant_id
           AND g.release_id = v_release.id
           AND i.money_id = (p_money ->> 'money_id')::UUID
           AND CASE
             WHEN pg_catalog.jsonb_exists(p_money, 'take_back')
               THEN i.source_event = 'money_taken_back'
             WHEN pg_catalog.jsonb_exists(p_money, 'confirm')
               THEN i.source_event = 'money_returned'
                 OR i.intent_content::JSONB #> '{money,choice}' = 'null'::JSONB
             ELSE i.source_event = 'money_settled'
               AND i.intent_content::JSONB #> '{money,choice}' = pg_catalog.jsonb_build_object(
                 'role', p_money -> 'role',
                 'account_id', pg_catalog.lower(p_money ->> 'account_id'),
                 'fund_id', pg_catalog.lower(p_money ->> 'fund_id'),
                 'expense_function', p_money -> 'expense_function',
                 'activity_region', p_money -> 'activity_region') END)) IS TRUE
      THEN pg_catalog.jsonb_build_object(
        'outcome', 'exact_replay',
        'tenant_id', v_ctx.tenant_id,
        'legal_entity_id', v_entity,
        'release_id', v_release.id,
        'sequence', v_release.sequence)
      ELSE pg_catalog.jsonb_build_object('outcome', 'semantic_conflict') END;
  END IF;

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_asked
    FROM private.accounting_money_by_hand(v_ctx, v_entity, p_money, v_reason);

  IF v_asked.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_asked.outcome);
  ELSIF v_asked.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_asked.refusals #> '{0,reason}',
      'refusals', v_asked.refusals);
  ELSIF v_asked.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_asked.blocks #> '{0,reason}');
  ELSIF v_asked.content_sha256 IS DISTINCT FROM p_review_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_release.id := pg_catalog.gen_random_uuid();
  v_release.legal_entity_id := v_entity;
  v_release.native_preparation := v_asked.native_preparation;
  v_release.period_start := v_asked.period_start;
  v_release.policy_version := v_asked.policy_version;
  v_release.review_content := v_asked.content;
  v_release.review_sha256 := v_asked.content_sha256;
  v_release.reason := v_reason;
  v_release.command_id := p_command_id;

  BEGIN
    -- What a person booked in two entries comes back in two.
    v_intent_ids := '{}';

    FOR v_intent IN SELECT i.intent FROM pg_catalog.jsonb_array_elements(v_asked.intents) AS i(intent)
    LOOP
      v_intent_ids := v_intent_ids || private.accounting_store_money(
        v_ctx.tenant_id, v_entity, v_asked.policy_version, v_asked.policy_sha256, v_intent,
        pg_catalog.md5(p_command_id::TEXT || ':' || (v_intent ->> 'fact_id'))::UUID);
    END LOOP;

    v_release := private.accounting_store_money_release(
      v_ctx, v_release, v_intent_ids, p_correlation_id);
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_' || (v_asked.money ->> 'event'),
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'money_id', v_asked.money -> 'money_id',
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
REVOKE ALL ON FUNCTION tenant_guard.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID) IS
  'Books money at the payment processor that no gift explains where a person says it belongs, or takes such an entry back by the same one the other way round. The amount is the processor''s. Needs accounting.manage_setup and a reason (AL-3702).';

RESET ROLE;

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
      ('private.accounting_posting_intent_complete()', 1,
       $old$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
$old$,
       $new$    IF (CASE WHEN NEW.money_id IS NOT NULL THEN private.accounting_money_complete(NEW)
          WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
$new$),
      ('private.accounting_release_complete()', 1,
       $old$          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
$old$,
       $new$          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
          WHEN 'money' THEN private.accounting_money_release_complete(NEW)
$new$),
      ('private.accounting_release_complete()', 2,
       $old$    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;
$old$,
       $new$    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;

  -- What stands for a movement of the processor is never more than the movement.
  IF private.accounting_release_exceeds(NEW) THEN
    RAISE EXCEPTION 'accounting_movement_booked_twice'
      USING ERRCODE = '23514';
  END IF;
$new$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $old$|| CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
$old$,
       $new$|| CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
                    WHEN i.money_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'fact_id', i.source_fact_id, 'money_id', i.money_id)
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
$old$,
       $new$'money_fact_id', CASE WHEN i.money_id IS NOT NULL THEN i.source_fact_id END,
                             'money_id', i.money_id,
                             'money_component_id', i.money_component_id,
                             'money_dispute_id', i.money_dispute_id,
                             'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
                                                AND i.money_id IS NULL
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
$old$,
       $new$                    WHEN i.money_id IS NOT NULL THEN private.native_money_intent_holds(i)
                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$CASE WHEN l.account_role = 'bank' THEN '' ELSE 'account_id' END$old$,
       $new$CASE WHEN l.account_role IN (
                                'bank', 'expense', 'other_asset', 'other_liability', 'other_income')
                                THEN '' ELSE 'account_id' END$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $old$AND r.holds = CASE WHEN i.component_id IS NOT NULL THEN 'costs'
$old$,
       $new$AND r.holds = CASE WHEN i.money_id IS NOT NULL THEN 'money'
                                  WHEN i.component_id IS NOT NULL THEN 'costs'
$new$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.money_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'money', pg_catalog.jsonb_build_object(
                  'money_id', i.money_id,
                  'kind', i.intent_content::JSONB #> '{money,kind}',
                  'amount', i.intent_content::JSONB #> '{money,amount}',
                  'class', i.intent_content::JSONB #> '{source,class}',
                  'settled_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.money_intent_id),
                  -- What came back of it can have been taken back, and booked again.
                  'undone_entry_id', (
                    SELECT e.id
                      FROM private.accounting_posting_intents AS u
                      JOIN private.accounting_entries AS e
                        ON e.tenant_id = u.tenant_id AND e.posting_intent_id = u.id
                     WHERE u.tenant_id = i.tenant_id
                       AND u.money_intent_id = i.id
                       AND (u.source_event = 'money_taken_back'
                            OR u.id = private.accounting_money_booked(u.tenant_id, u.money_id))
                     ORDER BY u.source_event = 'money_taken_back' DESC
                     LIMIT 1)),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $old$         AND i.component_id IS NOT NULL
    ),
$old$,
       $new$         AND i.component_id IS NOT NULL
    ),
    'money', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'money_id', i.money_id,
                 'event', i.source_event,
                 'kind', i.intent_content::JSONB #> '{money,kind}',
                 'class', i.intent_content::JSONB #> '{source,class}',
                 'amount', i.intent_content::JSONB #> '{money,amount}',
                 'date', i.accounting_date,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'settled_entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = i.money_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates'
                   || pg_catalog.jsonb_build_object(
                     'treatment', i.intent_content::JSONB -> 'treatment'))
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.money_id IS NOT NULL
    ),
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 2,
       $old$         AND i.source_event <> 'gift_posted'
$old$,
       $new$         AND i.source_event <> 'gift_posted'
         AND i.money_id IS NULL
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 1,
       $old$  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
$old$,
       $new$
    -- What came back of money that a person had settled goes with its step.
    IF v_holds = 'refunds' THEN
      PERFORM private.accounting_money_returns(v_ctx, v_release, v_intents, p_correlation_id);
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $old$                       AND i.gift_dispute_id = f.dispute_id
                       AND i.source_revision = f.step)
$old$,
       $new$                       AND i.gift_dispute_id = f.dispute_id
                       AND i.source_revision = f.step)
                  -- Nor what a person settled, because the books had nothing left for it.
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_posting_intents AS i
                     WHERE i.tenant_id = p_tenant_id
                       AND i.source_event IN ('money_settled', 'money_returned')
                       AND i.money_id = CASE WHEN f.step IS NULL THEN f.id
                             ELSE private.accounting_dispute_fact_id(f.dispute_id, f.step) END
                       AND NOT EXISTS (
                       SELECT 1 FROM private.accounting_posting_intents AS k
                        WHERE k.tenant_id = i.tenant_id
                          AND k.money_intent_id = i.id
                          AND k.source_event = 'money_taken_back'))
$new$),
      ('private.close_gift_changes(uuid,uuid,bigint,date)', 1,
       $old$                AND b.source_fact_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind))
$old$,
       $new$                AND b.source_fact_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind))
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS b
              WHERE b.tenant_id = l.tenant_id
                AND b.source_event IN ('money_settled', 'money_returned')
                AND b.money_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind)
                AND NOT EXISTS (
                  SELECT 1 FROM private.accounting_posting_intents AS k
                   WHERE k.tenant_id = b.tenant_id
                     AND k.money_intent_id = b.id
                     AND k.source_event = 'money_taken_back'))
$new$),
      ('private.accounting_gift_changes_not_booked(uuid,uuid,bigint)', 1,
       $old$          AND b.source_fact_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind))
$old$,
       $new$          AND b.source_fact_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind))
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS b
        WHERE b.tenant_id = l.tenant_id
          AND b.source_event IN ('money_settled', 'money_returned')
          AND b.money_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind)
          AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS k
           WHERE k.tenant_id = b.tenant_id
             AND k.money_intent_id = b.id
             AND k.source_event = 'money_taken_back'))
$new$),
      ('private.accounting_dispute_steps_not_booked(uuid,uuid,bigint)', 1,
       $old$          AND i.gift_dispute_id = s.gift_dispute_id
          AND i.source_revision = s.step)
$old$,
       $new$          AND i.gift_dispute_id = s.gift_dispute_id
          AND i.source_revision = s.step)
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = s.tenant_id
          AND (i.money_id = private.accounting_dispute_fact_id(s.gift_dispute_id, s.step)
            -- Of a payment that nobody posted, a loss that was won back before anyone booked
            -- it is no loss. The money's return settles both.
            OR g.id IS NULL AND s.kind = 'lost'
              AND i.money_id = private.accounting_dispute_fact_id(s.gift_dispute_id, s.step + 1))
          AND i.source_event IN ('money_settled', 'money_returned')
          AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS k
           WHERE k.tenant_id = i.tenant_id
             AND k.money_intent_id = i.id
             AND k.source_event = 'money_taken_back'))
$new$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 1,
       $old$                        AND r.source_fact_id = private.accounting_refund_fact_id(
                          e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
$old$,
       $new$                        AND COALESCE(r.money_id, r.source_fact_id)
                          = private.accounting_refund_fact_id(
                            e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
$new$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 2,
       $old$                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)))))
$old$,
       $new$                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = s.tenant_id
                        AND r.money_id = private.accounting_dispute_fact_id(
                          s.gift_dispute_id, s.step))))))
$new$),
      ('private.accounting_gifts_not_released(uuid,uuid,date,date)', 1,
       $old$            AND i.posted_gift_id = g.id)
$old$,
       $new$            AND i.posted_gift_id = g.id
            AND i.money_id IS NULL)
$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $old$            AND i.posted_gift_id = g.id)
$old$,
       $new$            AND i.posted_gift_id = g.id
            AND i.money_id IS NULL)
$new$),
      ('private.accounting_costs_open(uuid,uuid,date,uuid[],uuid)', 1,
       $old$             WHEN k.class IS NULL THEN TRUE
$old$,
       $new$             -- A kind of movement that Core doesn't know waits until a person says what it was,
             -- unless the books have all of it from when Core still knew it.
             WHEN k.class IS NULL THEN ((n.account_id, n.component) IN (
               SELECT e.account_id, e.component FROM explained AS e)) IS NOT TRUE
$new$),
      ('private.accounting_costs_open(uuid,uuid,date,uuid[],uuid)', 2,
       $old$  ), waiting AS (
    SELECT n.*, COALESCE(h.amount, 0) AS booked,
$old$,
       $new$  ), explained AS MATERIALIZED (
    SELECT b.settlement_account_id AS account_id, b.component_id AS component
      FROM (
        SELECT pg_catalog.array_agg(n.component) AS ids
          FROM newest AS n
          JOIN kinds AS k
            ON k.type = n.type AND k.reporting_category = n.reporting_category
         WHERE k.class IS NULL
      ) AS u
     CROSS JOIN LATERAL private.accounting_movements_booked(
       p_tenant_id, p_legal_entity_id, u.ids, '{}') AS b
     WHERE u.ids IS NOT NULL
       AND b.booked = b.amount
       AND (b.by_hand OR b.by_core <> 0)
  ), waiting AS (
    SELECT n.*, COALESCE(h.amount, 0) AS booked,
$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$  v_accounts RECORD;
  v_lines JSONB;
BEGIN
$old$,
       $new$  v_accounts RECORD;
  v_lines JSONB;
  v_by_hand JSONB;
  v_way JSONB;
BEGIN
$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $old$  FOR v_cost IN
$old$,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_cost IN
$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $old$    v_reason := NULL;

    IF v_whole IS NULL THEN
      v_state := 'waits';
      v_reason := 'cost_' || v_cost.state;
$old$,
       $new$    v_reason := NULL;
    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> (v_cost.settlement_account_id::TEXT || '/' || v_cost.component_id),
      -v_amount, TRUE);

    IF v_whole IS NULL THEN
      v_state := 'waits';
      v_reason := 'cost_' || v_cost.state;
    ELSIF v_way IS NOT NULL THEN
      -- A person booked the movement while it was called something else. That entry goes first.
      v_state := 'waits';
      v_reason := v_way ->> 'reason';
$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 4,
       $old$      'accounting_date', v_facts -> 'accounting_date'));

    IF v_state = 'in' THEN
$old$,
       $new$      'accounting_date', v_facts -> 'accounting_date')
      || CASE WHEN v_way IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('by_hand', v_way OPERATOR(pg_catalog.-) 'reason') END);

    IF v_state = 'in' THEN
$new$),
      ('tenant_guard.read_accounting_release_review(uuid,uuid,date,uuid)', 1,
       $old$                 'revision', c.gift -> 'revision')
               ORDER BY c.place), '[]'::JSONB)
$old$,
       $new$                 'revision', c.gift -> 'revision',
                 'by_hand', c.gift -> 'by_hand')
               ORDER BY c.place), '[]'::JSONB)
$new$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 1,
       $old$  v_terms JSONB := '[]';
BEGIN
$old$,
       $new$  v_terms JSONB := '[]';
  v_by_hand JSONB;
  v_way JSONB;
BEGIN
$new$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 2,
       $old$  FOR v_asked IN
$old$,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_asked IN
$new$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 3,
       $old$      v_state := 'released';
      v_reason := NULL;
$old$,
       $new$      v_state := 'released';
      v_reason := NULL;
    ELSIF v_state IN ('in', 'held') AND v_way IS NOT NULL THEN
      -- A person booked the payment before Giving knew the gift. That entry goes first.
      v_state := 'waits';
      v_reason := v_way ->> 'reason';
$new$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 4,
       $old$    IF v_gift.outcome = 'policy_not_ready'
$old$,
       $new$    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> v_asked::TEXT, (v_gift.facts ->> 'amount')::BIGINT, FALSE);

    IF v_gift.outcome = 'policy_not_ready'
$new$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 5,
       $old$      ) || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
$old$,
       $new$      ) || CASE WHEN v_reason = v_way ->> 'reason' THEN pg_catalog.jsonb_build_object(
             'by_hand', v_way OPERATOR(pg_catalog.-) 'reason')
           ELSE '{}'::JSONB END
      || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
$new$),
      ('private.accounting_dispute_moves(uuid,uuid[],text[])', 2,
       $old$    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           c.settlement_account_id AS account_id, c.component_id AS id, c.source_id,
           c.reporting_category = 'dispute' AS taken, c.provider_created_at AS created_at
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = ANY (p_account_ids)
       AND c.reporting_category IN ('dispute', 'dispute_reversal')
       AND CASE WHEN p_dispute_ids IS NULL
                  OR c.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
$old$,
       $new$    -- A movement is what its newest evidence says, whatever the provider called it before.
    SELECT n.account_id, n.id, n.source_id, n.reporting_category = 'dispute' AS taken,
           n.created_at
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id AS account_id, c.component_id AS id, c.source_id,
               c.reporting_category, c.provider_created_at AS created_at
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (c.settlement_account_id, c.component_id) IN (
             SELECT k.settlement_account_id, k.component_id
               FROM private.settlement_components AS k
              WHERE k.settlement_account_id = ANY (p_account_ids)
                AND k.reporting_category IN ('dispute', 'dispute_reversal')
                AND CASE WHEN p_dispute_ids IS NULL
                           OR k.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1)
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS n
     WHERE n.reporting_category IN ('dispute', 'dispute_reversal')
       AND CASE WHEN p_dispute_ids IS NULL
                  OR n.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
$new$),
      ('private.accounting_dispute_moves(uuid,uuid[],text[])', 1,
       $old$       AND i.gift_dispute_id = s.gift_dispute_id
$old$,
       $new$       AND (i.gift_dispute_id = s.gift_dispute_id OR i.money_dispute_id = s.gift_dispute_id)
$new$),
      ('private.accounting_dispute_standing(uuid,uuid)', 1,
       $old$         AND i.gift_dispute_id = p_gift_dispute_id
$old$,
       $new$         AND (i.gift_dispute_id = p_gift_dispute_id OR i.money_dispute_id = p_gift_dispute_id)
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$         AND i.source_fact_id = v_fact.refund_id
    ) THEN
      v_state := 'released';
$old$,
       $new$         AND i.source_fact_id = v_fact.refund_id
    ) OR private.accounting_money_booked(p_tenant_id, v_fact.refund_id) IS NOT NULL THEN
      v_state := 'released';
    ELSIF private.accounting_money_booked(p_tenant_id, v_before) IS NOT NULL THEN
      -- What it gives back was settled by a person, so it goes the same way.
      v_state := 'excluded';
      v_reason := 'settled_by_hand';
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $old$               'above_the_gift', v_fact.dispute -> 'above_the_gift')
$old$,
       $new$               'above_the_gift', v_fact.dispute -> 'above_the_gift')
               || CASE WHEN v_fact.event = 'dispute_won_after_loss' THEN COALESCE((
                    SELECT pg_catalog.jsonb_build_object('comes_back',
                             pg_catalog.jsonb_build_object(
                               'money_id', b.money_id, 'amount', b.amount,
                               'intent_sha256', s.intent_sha256))
                      FROM private.accounting_money_coming_back(
                        p_tenant_id, opening_date, approved_at, (v_fact.dispute ->> 'id')::UUID,
                        (v_fact.dispute ->> 'step')::INTEGER) AS b
                      JOIN private.accounting_posting_intents AS s
                        ON s.tenant_id = p_tenant_id AND s.id = b.settled_id), '{}'::JSONB)
                    ELSE '{}'::JSONB END
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 5,
       $old$  v_before_on DATE;
  v_after UUID[];
$old$,
       $new$  v_before_on DATE;
  v_by_hand JSONB;
  v_way JSONB;
  v_after UUID[];
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 6,
       $old$  FOR v_fact IN
    SELECT f.*, c.treatment
$old$,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_fact IN
    SELECT f.*, c.treatment
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 7,
       $old$       AND i.source_fact_id = v_before;
$old$,
       $new$       AND i.source_fact_id = v_before;

    -- A loss moves only what the dispute hadn't taken before.
    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> v_fact.refund_id::TEXT, CASE
        WHEN v_fact.event IN ('refund', 'dispute_opened') THEN -v_fact.amount
        -- Earlier ready takes in this review draw on the same withdrawal. Released takes
        -- already count in v_by_hand, and a waiting take reserves nothing.
        WHEN v_fact.event = 'dispute_lost_more' THEN -v_fact.amount - COALESCE((
          SELECT pg_catalog.sum((i.item #>> '{shown,amount}')::BIGINT)
            FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
           WHERE i.item #>> '{shown,event}' = 'dispute_lost_more'
             AND i.item #>> '{shown,state}' = 'ready'
             AND i.item #>> '{shown,dispute,id}' = v_fact.dispute ->> 'id'), 0)
        WHEN v_fact.event <> 'dispute_lost' THEN v_fact.amount
        WHEN v_fact.dispute ->> 'opening' IS NOT NULL THEN 0
        ELSE LEAST(0, -v_fact.amount - COALESCE((
          SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
            FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = p_tenant_id
             AND l.posting_intent_id = v_refund.id
             AND l.account_role = 'processor_clearing'), 0)) END::BIGINT, FALSE);
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 8,
       $old$      v_reason := v_fact.dispute ->> 'nothing';
$old$,
       $new$      v_reason := v_fact.dispute ->> 'nothing';
    ELSIF v_way IS NOT NULL THEN
      -- A person booked the movement before Giving knew what it was. That entry goes first.
      v_reason := v_way ->> 'reason';
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 9,
       $old$        'month_state', v_answer -> 'period_state')
$old$,
       $new$        'month_state', v_answer -> 'period_state')
        || CASE WHEN v_reason = v_way ->> 'reason' THEN pg_catalog.jsonb_build_object(
             'by_hand', v_way OPERATOR(pg_catalog.-) 'reason') ELSE '{}'::JSONB END
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 3,
       $old$    'totals', v_totals
  )::TEXT;
$old$,
       $new$    'totals', v_totals
  ) || (
    -- What a person had settled of a dispute and now comes back with its step.
    SELECT CASE WHEN pg_catalog.count(*) = 0 THEN '{}'::JSONB
             ELSE pg_catalog.jsonb_build_object('money_comes_back', pg_catalog.jsonb_agg(
               i.intent #> '{dispute,comes_back}' ORDER BY i.place)) END
      FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place)
     WHERE i.intent #>> '{dispute,comes_back}' IS NOT NULL
  ))::TEXT;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 4,
       $old$  content := pg_catalog.jsonb_build_object(
    'review_version', CASE WHEN v_has_steps THEN 4 ELSE 2 END,
$old$,
       $new$  content := (pg_catalog.jsonb_build_object(
    'review_version', CASE WHEN v_has_steps THEN 4 ELSE 2 END,
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 1,
       $old$  WITH payment AS MATERIALIZED (
    SELECT o.account_id, o.payment_intent_id, a.provider_account_id AS account_ref, a.livemode,
           g.id AS gift_id, g.gift_date >= p_opening_date AS since
      FROM (
        SELECT DISTINCT c.settlement_account_id AS account_id, c.payment_intent_id
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (p_component_ids IS NULL OR c.component_id = ANY (p_component_ids))
           AND c.reporting_category IN (
             'refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND c.payment_intent_id IS NOT NULL
      ) AS o
$old$,
       $new$  WITH named AS MATERIALIZED (
    -- The payment of a refund or a dispute of which one half doesn't say it.
    SELECT h.settlement_account_id AS account_id, h.source_id, h.payment_intent_id
      FROM private.accounting_payments_by_source(p_tenant_id, p_account_ids) AS h
  ), payment AS MATERIALIZED (
    SELECT o.account_id, o.payment_intent_id, a.provider_account_id AS account_ref, a.livemode,
           g.id AS gift_id, g.gift_date >= p_opening_date AS since
      FROM (
        SELECT DISTINCT c.settlement_account_id AS account_id,
               COALESCE(c.payment_intent_id, h.payment_intent_id) AS payment_intent_id
          FROM private.settlement_components AS c
          LEFT JOIN named AS h
            ON h.account_id = c.settlement_account_id
           AND h.source_id = c.source_id
           AND c.payment_intent_id IS NULL
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (p_component_ids IS NULL OR c.component_id = ANY (p_component_ids))
           AND c.reporting_category IN (
             'refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND COALESCE(c.payment_intent_id, h.payment_intent_id) IS NOT NULL
      ) AS o
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 2,
       $old$    SELECT DISTINCT ON (p.account_id, c.component_id)
           p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id AS id,
           c.reporting_category AS category, c.source_id, c.amount,
           c.provider_created_at AS created_at,
           GREATEST(c.provider_created_at, c.available_on) AS there_at
      FROM payment AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.account_id
       AND c.payment_intent_id = p.payment_intent_id
     ORDER BY p.account_id, c.component_id, (c.from_balance IS TRUE) DESC, c.revision DESC
$old$,
       $new$    SELECT DISTINCT ON (o.account_id, o.id)
           o.account_id, o.account_ref, o.livemode, o.gift_id, o.since, o.id, o.category,
           o.source_id, o.amount, o.created_at, o.there_at
      FROM (
        SELECT p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id AS id,
               c.reporting_category AS category, c.source_id, c.amount,
               c.provider_created_at AS created_at,
               GREATEST(c.provider_created_at, c.available_on) AS there_at, c.from_balance,
               c.revision
          FROM payment AS p
          JOIN private.settlement_components AS c
            ON c.settlement_account_id = p.account_id
           AND c.payment_intent_id = p.payment_intent_id
        UNION ALL
        SELECT p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id,
               c.reporting_category, c.source_id, c.amount, c.provider_created_at,
               GREATEST(c.provider_created_at, c.available_on), c.from_balance, c.revision
          FROM payment AS p
          JOIN named AS h
            ON h.account_id = p.account_id AND h.payment_intent_id = p.payment_intent_id
          JOIN private.settlement_components AS c
            ON c.settlement_account_id = h.account_id
           AND c.source_id = h.source_id
           AND c.payment_intent_id IS NULL
      ) AS o
     ORDER BY o.account_id, o.id, (o.from_balance IS TRUE) DESC, o.revision DESC
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 3,
       $old$  ), disputed AS MATERIALIZED (
    SELECT v.settlement_account_id AS account_id, v.component_id AS id, v.gift_dispute_id
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT m.source_id) AS ids
          FROM movement AS m
         WHERE m.category IN ('dispute', 'dispute_reversal')
      ) AS o
     CROSS JOIN LATERAL private.accounting_dispute_moves(p_tenant_id, p_account_ids, o.ids) AS v
     WHERE o.ids IS NOT NULL
       AND v.component_id IS NOT NULL
       AND v.gift_cents > 0
       AND v.posting_intent_ids = '{}'
$old$,
       $new$  ), hand AS MATERIALIZED (
    -- What a person booked. What they took back stands for nothing, but what a payout had taken
    -- of it with its list needs another entry in its place.
    SELECT i.id, i.settlement_account_id AS account_id, i.money_component_id AS component_id,
           (i.id = private.accounting_money_booked(p_tenant_id, i.money_id)) IS TRUE AS stands,
           private.accounting_money_kept(p_tenant_id, i.id) AS kept
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_id IS NOT NULL
  ), disputed AS MATERIALIZED (
    SELECT d.account_id, d.id, d.gift_dispute_id, d.half_booked
      FROM (
        SELECT v.settlement_account_id AS account_id, v.component_id AS id, v.gift_dispute_id,
               v.gift_cents, b.booked, pg_catalog.bool_or(b.booked OR (
                 (v.settlement_account_id, v.component_id) IN (
                   SELECT h.account_id, h.component_id FROM hand AS h WHERE h.kept)) IS TRUE) OVER (
                 PARTITION BY v.gift_dispute_id, v.turn) AS half_booked
          FROM (
            SELECT pg_catalog.array_agg(DISTINCT m.source_id) AS ids
              FROM movement AS m
             WHERE m.category IN ('dispute', 'dispute_reversal')
          ) AS o
         CROSS JOIN LATERAL private.accounting_dispute_moves(
                 p_tenant_id, p_account_ids, o.ids) AS v
         CROSS JOIN LATERAL (
           SELECT NOT v.posting_intent_ids <@ ARRAY(
                    SELECT h.id FROM hand AS h WHERE NOT h.stands)
                  OR ((v.settlement_account_id, v.component_id) IN (
                    SELECT h.account_id, h.component_id FROM hand AS h
                     WHERE h.stands)) IS TRUE AS booked
         ) AS b
         WHERE o.ids IS NOT NULL
      ) AS d
     WHERE d.id IS NOT NULL
       AND d.gift_cents > 0
       AND NOT d.booked
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 4,
       $old$  ), part AS MATERIALIZED (
    SELECT m.*, m.category <> 'charge' AS undone
      FROM movement AS m
     WHERE CASE
$old$,
       $new$  ), half AS MATERIALIZED (
    -- What needs an entry of its own, because its other half has one by now.
    SELECT d.account_id, d.id FROM disputed AS d WHERE d.half_booked
     UNION ALL
    SELECT m.account_id, m.id
      FROM movement AS m
     WHERE m.category IN ('refund', 'refund_failure')
       AND (m.account_id, m.source_id) IN (
         SELECT o.account_id, o.source_id
           FROM movement AS o
          WHERE (o.account_id, o.id) IN (
            SELECT h.account_id, h.component_id FROM hand AS h WHERE h.stands OR h.kept))
  ), told AS MATERIALIZED (
    SELECT m.*, CASE WHEN ((m.account_id, m.id) IN (
                       SELECT h.account_id, h.id FROM half AS h)) IS NOT TRUE
                  THEN m.category <> 'charge' END AS undone
      FROM movement AS m
     WHERE CASE
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 5,
       $old$            AND r.refund_id = m.source_id
            AND r.state = 'failed'
       ) AND NOT EXISTS (
$old$,
       $new$            AND r.refund_id = m.source_id
            AND r.state = 'failed'
       ) AND ((m.account_id, m.id) IN (
         SELECT h.account_id, h.component_id FROM hand AS h WHERE h.stands)) IS NOT TRUE
         AND NOT EXISTS (
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 6,
       $old$     END
  ), list AS MATERIALIZED (
$old$,
       $new$     END
  ), part AS MATERIALIZED (
    SELECT t.* FROM told AS t WHERE t.undone IS NOT NULL
  ), list AS MATERIALIZED (
$new$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 7,
       $old$     ORDER BY r.gift_id, r.created_at DESC, r.id COLLATE "C" DESC
  )
  SELECT p.account_id, p.id, p.gift_id, p.undone,
         (p.account_id, p.id) IN (SELECT t.account_id, t.id FROM taker AS t)
    FROM part AS p;
$old$,
       $new$     -- A pair absent from every payout list cannot take the gift from a listed pair.
     -- Of several listed pairs, the last to come back still carries the gift.
     ORDER BY r.gift_id,
           ((r.account_id, r.source_id) IN (
             SELECT d.account_id, d.source_id
               FROM part AS d
              WHERE d.undone
                AND (d.account_id, d.id) IN (
                  SELECT l.account_id, i.id FROM list AS l
                   CROSS JOIN LATERAL pg_catalog.unnest(l.ids) AS i(id)))) IS TRUE DESC,
           r.created_at DESC, r.id COLLATE "C" DESC
  )
  SELECT p.account_id, p.id, p.gift_id, p.undone,
         (p.account_id, p.id) IN (SELECT t.account_id, t.id FROM taker AS t)
    FROM told AS p;
$new$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 1,
       $old$           o.component_id IS NOT NULL AS of_the_cost
$old$,
       $new$           o.component_id IS NOT NULL AS of_the_cost, o.money_id
$new$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 2,
       $old$        ON o.tenant_id = p_tenant_id AND o.id = t.posting_intent_id
     WHERE i.legal_entity_id = p_legal_entity_id
$old$,
       $new$        ON o.tenant_id = p_tenant_id AND o.id = t.posting_intent_id
     WHERE i.legal_entity_id = p_legal_entity_id
       -- A person can take back what they booked, whoever counted it.
       AND o.source_event <> 'money_taken_back'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = p_tenant_id
            AND b.money_intent_id = o.id
            AND b.source_event = 'money_taken_back')
$new$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 3,
       $old$            SELECT t.account_id, t.id, t.intent_id, TRUE AS taken FROM settled AS t
            UNION
$old$,
       $new$            SELECT t.account_id, t.id, t.intent_id, TRUE AS taken FROM settled AS t
            UNION
            -- What a person booked, took back and booked again belongs to one movement.
            SELECT t.account_id, t.id, i.id, TRUE
              FROM settled AS t
              JOIN private.accounting_posting_intents AS i
                ON i.tenant_id = p_tenant_id AND i.money_id = t.money_id
            UNION
$new$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 4,
       $old$           (k.class IN ('payout', 'payout_reversal')) IS TRUE AS of_a_payout
$old$,
       $new$           (k.class IN ('payout', 'payout_reversal')) IS TRUE AS of_a_payout,
           k.class = 'dispute' AS disputed
$new$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 5,
       $old$           AND ((s.account_id, s.id, s.net = s.cost) IN (
             SELECT t.account_id, t.id, t.of_the_cost FROM settled AS t)) IS NOT TRUE
$old$,
       $new$           -- A payout can take a dispute's booked share without taking an entry for
           -- the excess. Compare the withdrawal together with any return of that excess.
           AND (s.disputed OR ((s.account_id, s.id, s.net = s.cost) IN (
             SELECT t.account_id, t.id, t.of_the_cost FROM settled AS t)) IS NOT TRUE)
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 11,
       $old$              WHEN p_component_ids IS NOT NULL AND n.cost_agrees AND n.reason IS NOT NULL
                THEN n.net - n.cost
$old$,
       $new$              -- A booked fee is already in the books, with or without a payout list.
              -- Another payout took the whole movement, including its fee.
              WHEN n.cost_agrees AND n.reason <> 'already_taken' THEN n.net - n.cost
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $old$       AND i.id = ANY (v.posting_intent_ids)
       AND i.posted_gift_id = m.gift_id
$old$,
       $new$       AND i.id = ANY (v.posting_intent_ids)
       AND (i.posted_gift_id = m.gift_id OR i.money_id IS NOT NULL)
    UNION ALL
    -- What a person settled of a movement that no gift explains.
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = p_account_id
       AND i.money_component_id = m.id
    UNION ALL
    -- And of a refund that the books had nothing left for.
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = m.gift_id
       AND i.money_id = private.accounting_refund_fact_id(
         m.gift_id, m.source_id, CASE m.class WHEN 'refund' THEN 'refund_reversal'
           ELSE 'refund_reinstatement' END)
     WHERE m.class IN ('refund', 'refund_failure') AND NOT m.passes
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 6,
       $old$           t.fee_minor AS fee, t.net_minor AS net, t.contribution_id,
           CASE WHEN v.class IS NULL THEN t.reason END AS doubt,
$old$,
       $new$           t.fee_minor AS fee, t.net_minor AS net,
           COALESCE(t.contribution_id, g.donation_id) AS contribution_id,
           CASE WHEN v.class IS NULL AND (g.donation_id IS NULL OR t.reason <> 'not_in_giving')
                THEN t.reason END AS doubt,
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 7,
       $old$        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
     ) AS c
  ), later AS MATERIALIZED (
$old$,
       $new$        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
     ) AS c
      LEFT JOIN (
        -- What names no payment belongs to the one that Giving knows by its ID.
        SELECT h.source_id, d.id AS donation_id
          FROM private.accounting_payments_by_source(p_tenant_id, ARRAY[p_account_id]) AS h
          JOIN private.settlement_accounts AS a ON a.id = h.settlement_account_id
          JOIN public.donations AS d
            ON d.tenant_id = p_tenant_id
           AND d.legal_entity_id = p_legal_entity_id
           AND d.provider_account_ref = a.provider_account_id
           AND d.livemode = a.livemode
           AND d.stripe_payment_intent_id = h.payment_intent_id
      ) AS g
        ON g.source_id = c.source_id
       AND c.payment_intent_id IS NULL
       AND t.contribution_id IS NULL
       AND t.class IN ('refund', 'refund_failure', 'dispute', 'dispute_reversal')
  ), later AS MATERIALIZED (
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 2,
       $old$  ), booked AS (
$old$,
       $new$  ), pairs AS MATERIALIZED (
    SELECT p.component_id, p.other_component_id, p.crossed, p.undone
      FROM (
        SELECT pg_catalog.array_agg(o.id) AS ids
          FROM (
            SELECT t.id, pg_catalog.count(*) OVER (PARTITION BY t.source_id) > 1
                     OR (t.contribution_id IN (SELECT g.contribution_id FROM gift AS g))
                       IS NOT TRUE AS can
              FROM told AS t
             WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                               'dispute_reversal', 'topup', 'topup_reversal')
               AND NOT t.before
          ) AS o
         WHERE o.can
      ) AS k
     CROSS JOIN LATERAL private.accounting_money_pairs(
       p_tenant_id, p_legal_entity_id, p_opening_date, k.ids) AS p
     WHERE pg_catalog.cardinality(k.ids) > 1
       AND p.settlement_account_id = p_account_id
  ), came_back AS MATERIALIZED (
    -- Both sides must be present. A payout between them can still need the excess.
    SELECT e.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT t.source_id) AS ids
          FROM told AS t
         WHERE t.class IN ('dispute', 'dispute_reversal')
      ) AS d
     CROSS JOIN LATERAL private.accounting_excess_came_back(
       p_tenant_id, ARRAY[p_account_id], d.ids) AS e
     WHERE d.ids IS NOT NULL
       AND e.other_component_id IN (SELECT t.id FROM told AS t WHERE NOT t.before)
       AND (e.partial_dispute_id IS NULL OR EXISTS (
         SELECT 1 FROM pairs AS p
          WHERE NOT p.crossed
            AND p.component_id = CASE WHEN e.booked THEN e.other_component_id ELSE e.component_id END
            AND p.other_component_id = CASE WHEN e.booked THEN e.component_id ELSE e.other_component_id END))
     UNION
    -- And what came and went, whatever it was, before anyone booked a part of it.
    SELECT h.id
      FROM pairs AS p
     CROSS JOIN LATERAL (VALUES (p.component_id), (p.other_component_id)) AS h(id)
     WHERE p.undone
  ), booked AS (
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 3,
       $old$           COALESCE(b.cost, 0) = CASE WHEN m.class IN ('provider_fee', 'tax') THEN m.net
             ELSE -m.fee END AS cost_agrees,
$old$,
       $new$           COALESCE(b.amount, 0) + COALESCE(b.cost, 0) = m.net AS net_agrees,
           EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.settlement_account_id = p_account_id
                AND s.money_component_id = m.id
                AND s.id = private.accounting_money_booked(p_tenant_id, s.money_id)) AS by_hand,
           COALESCE(b.cost, 0) = CASE WHEN m.class IN ('provider_fee', 'tax') THEN m.net
             ELSE -m.fee END AS cost_agrees,
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 5,
       $old$             AND c.source_id <> f.source_id
             AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
$old$,
       $new$             AND c.source_id <> f.source_id
             AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
      -- Once a person booked one half of it, both halves have their own entry.
       AND NOT EXISTS (
         SELECT 1
           FROM told AS o
           JOIN private.accounting_posting_intents AS i
             ON i.tenant_id = p_tenant_id
            AND i.settlement_account_id = p_account_id
            AND i.money_component_id = o.id
          WHERE o.source_id = f.source_id
            AND i.id = private.accounting_money_booked(p_tenant_id, i.money_id))
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 4,
       $old$           WHEN j.in_the_opening THEN CASE WHEN j.doubt = 'repeated' THEN j.doubt END
$old$,
       $new$           WHEN j.in_the_opening THEN CASE WHEN j.doubt = 'repeated' THEN j.doubt END
           -- Core books no part of a movement whose kind it doesn't know.
           WHEN j.by_hand THEN CASE
             WHEN NOT CASE WHEN j.class IS NULL THEN j.net_agrees ELSE j.amount_agrees END
               THEN 'amount_differs'
             WHEN j.class IS NOT NULL AND NOT j.cost_agrees THEN 'cost_not_released' END
           WHEN j.cost_agrees AND j.id IN (SELECT e.id FROM came_back AS e) THEN NULL
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 8,
       $old$     WHERE o.ids IS NOT NULL
  ), turned AS MATERIALIZED (
$old$,
       $new$     WHERE o.ids IS NOT NULL
       -- One whose other half is booked waits for its own entry.
       AND u.undone IS NOT NULL
  ), turned AS MATERIALIZED (
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 9,
       $old$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes
      FROM told AS t
$old$,
       $new$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes,
           -- Of several tries of one payment, the gift is the one that stands.
           r.takes IS TRUE OR t.class = 'charge' AND (
             t.source_id IN (SELECT f.source_id FROM fallen AS f) AND EXISTS (
               SELECT 1 FROM private.settlement_components AS c
                WHERE c.settlement_account_id = p_account_id
                  AND c.payment_intent_id = t.payment_intent_id
                  AND c.reporting_category = 'charge'
                  AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
           ) IS NOT TRUE AS is_the_gift
      FROM told AS t
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 10,
       $old$     WHERE (m.class = 'charge' OR m.takes) AND NOT m.passes
$old$,
       $new$     WHERE m.is_the_gift AND NOT m.passes
$new$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 1,
       $old$     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
  ), fact AS MATERIALIZED (
$old$,
       $new$     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
    UNION
    -- And all of one that a person booked: their entry, what took it back, and what replaced it.
    SELECT b.component_id, (e.entry ->> 'posting_intent_id')::UUID
      FROM private.accounting_movements_booked(
             p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
      JOIN settled AS t ON t.id = b.component_id
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(b.entries) AS e(entry)
     WHERE b.settlement_account_id = (p_debit).settlement_account_id
       AND b.entries @> '[{"by_hand": true}]'
  ), fact AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $old$  ), movement AS MATERIALIZED (
$old$,
       $new$  ), pairs AS MATERIALIZED (
    SELECT p.settlement_account_id AS account_id, p.component_id, p.other_component_id,
           p.crossed, p.undone
      FROM private.accounting_money_pairs(p_tenant_id, p_legal_entity_id, v_opening, NULL) AS p
  ), came_back AS MATERIALIZED (
    -- What a dispute took above its gift and gave back needs no entry, unless the opening has
    -- one half of it.
    SELECT e.settlement_account_id AS account_id, e.component_id AS id, e.excess, e.booked,
           e.partial_dispute_id
      FROM private.accounting_excess_came_back(p_tenant_id, v_accounts, NULL) AS e
      JOIN newest AS n
        ON n.account_id = e.settlement_account_id AND n.id = e.component_id AND n.since
      JOIN newest AS o
        ON o.account_id = e.settlement_account_id AND o.id = e.other_component_id AND o.since
     WHERE e.partial_dispute_id IS NULL OR EXISTS (
       SELECT 1 FROM pairs AS p
        WHERE p.account_id = e.settlement_account_id AND NOT p.crossed
          AND p.component_id = CASE WHEN e.booked THEN e.other_component_id ELSE e.component_id END
          AND p.other_component_id = CASE WHEN e.booked THEN e.component_id ELSE e.other_component_id END)
  ), stood AS MATERIALIZED (
    -- What the books have for each movement that a person booked, that changed, or that Giving
    -- tells otherwise.
    SELECT b.settlement_account_id AS account_id, b.component_id AS id, b.by_hand, b.cost, b.booked,
           b.booked - b.amount AS difference, b.entries, b.by_core
      FROM private.accounting_movements_booked(
             p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
  ), undone AS MATERIALIZED (
    -- What came and went before anyone booked a part of it needs none, either.
    SELECT p.account_id, h.id
      FROM pairs AS p
     CROSS JOIN LATERAL (VALUES (p.component_id), (p.other_component_id)) AS h(id)
     WHERE p.undone
  ), changed AS MATERIALIZED (
    SELECT DISTINCT f.account_id, m.component_id AS id, n.source_id
      FROM finished AS f
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = f.account_id
       AND m.payout_id = f.payout_id
       AND m.snapshot_revision = f.revision
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = m.settlement_account_id
       AND c.component_id = m.component_id
       AND c.revision = m.component_revision
      JOIN newest AS n ON n.account_id = m.settlement_account_id AND n.id = m.component_id
     WHERE f.in_time AND (c.amount, c.currency) IS DISTINCT FROM (n.amount, n.currency)
  ), stands AS MATERIALIZED (
    SELECT s.account_id, s.id, (e.entry ->> 'posting_intent_id')::UUID AS intent_id,
           (e.entry -> 'stands')::BOOLEAN AS now
      FROM stood AS s
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.entries) AS e(entry)
     WHERE s.cost IS NULL OR NOT (e.entry -> 'cost')::BOOLEAN
  ), judged AS MATERIALIZED (
    -- One that an entry stands for is judged by the total of its entries, whoever made them.
    -- Of a fee that Core knows, the list of costs says what is missing.
    SELECT s.*
      FROM stood AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
     WHERE n.since
       AND n.day < v_next
       AND (s.by_hand OR (n.class IN ('provider_fee', 'tax')) IS NOT TRUE)
       AND (s.account_id, s.id) IN (SELECT o.account_id, o.id FROM stands AS o WHERE o.now)
  ), explained AS MATERIALIZED (
    SELECT j.account_id, j.id FROM judged AS j
     UNION
    SELECT b.account_id, b.id FROM came_back AS b
     UNION
    SELECT u.account_id, u.id FROM undone AS u
  ), booked_try AS MATERIALIZED (
    SELECT n.account_id, n.source_id, n.payment_intent_id, s.by_hand,
           n.class = 'charge' AND s.by_core <> 0 AND n.day < v_next AS for_gift
      FROM stood AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
     WHERE (s.by_hand OR s.by_core <> 0)
       AND n.class IN ('charge', 'charge_failure')
       AND n.source_id IS NOT NULL
  ), halved AS MATERIALIZED (
    -- The tries of a payment that a person booked one half of, in whichever month.
    SELECT b.account_id, b.source_id FROM booked_try AS b WHERE b.by_hand
  ), try_fund AS MATERIALIZED (
    -- A payout may already have used the Fund of a charge Finance has since taken back.
    -- A split charge or gift is no proof that the payout took the right Fund.
    SELECT n.account_id, n.source_id, n.payment_intent_id, i.source_event,
           pg_catalog.min(l.fund_id::TEXT) AS fund_id,
           pg_catalog.min(i.posted_gift_id::TEXT)::UUID AS gift_id
      FROM stands AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.id = s.intent_id
      JOIN private.accounting_entries AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
      JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE n.class = 'charge' AND l.account_role = 'processor_clearing'
       AND (n.account_id, n.payment_intent_id) IN (
         SELECT f.account_id, f.payment_intent_id FROM fell AS f)
       AND (i.source_event = 'money_settled' AND NOT s.now OR i.source_event = 'gift_posted' AND s.now)
     GROUP BY n.account_id, n.source_id, n.payment_intent_id, i.source_event
    HAVING pg_catalog.count(DISTINCT l.fund_id) = 1
  ), assigned AS MATERIALIZED (
    -- A failure can arrive after the failure of a later try. When the books name the charge
    -- of the gift, name its own failure, even if a person already settled the other try.
    SELECT t.*,
           -- The gift belongs to a different, successful try. Once neither half of this
           -- failed try stands in the books, a payout between them needs no third entry.
           -- The retry proves whose money it was even when it came in a later month.
           EXISTS (
             SELECT 1 FROM try_fund AS c
               JOIN try_fund AS g ON g.account_id = c.account_id AND g.fund_id = c.fund_id
              WHERE c.account_id = t.account_id AND c.source_id = t.source_id
                AND c.source_event = 'money_settled'
                AND g.payment_intent_id = t.payment_intent_id AND g.source_event = 'gift_posted'
                AND NOT EXISTS (
                  SELECT 1 FROM fell AS f WHERE f.account_id = g.account_id AND f.source_id = g.source_id)
                AND (private.accounting_gift_kind(p_tenant_id, g.gift_id)).kind <> 'gift_correction'
           ) AS retry_booked,
           NOT t.again AND COALESCE(b.source_id = t.source_id,
             t.last AND NOT (t.fallen AND t.stood)) AS for_gift
      FROM tried AS t
      LEFT JOIN (
        SELECT k.account_id, k.payment_intent_id, pg_catalog.min(k.source_id) AS source_id
          FROM booked_try AS k
         WHERE k.for_gift
         GROUP BY k.account_id, k.payment_intent_id
        HAVING pg_catalog.count(*) = 1
      ) AS b ON b.account_id = t.account_id AND b.payment_intent_id = t.payment_intent_id
  ), movement AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 13,
       $old$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.source_id,
           n.created_at, n.class, n.day,
$old$,
       $new$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.source_id,
           n.created_at, n.class, n.day,
           (n.account_id, n.id) IN (SELECT c.account_id, c.id FROM changed AS c) AS changed,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 22,
       $old$           t.amount = 0 AS undone, t.fallen AND NOT t.again AND NOT t.stood AND t.last AS last_try
      FROM newest AS n
      LEFT JOIN tried AS t
$old$,
       $new$           -- A payout between the charge and its failure leaves the failure to explain.
           t.amount = 0 AND (n.account_id, n.source_id) NOT IN (
             SELECT h.account_id, h.source_id FROM halved AS h)
             AND NOT (n.class = 'charge_failure' AND NOT t.retry_booked AND EXISTS (
               SELECT 1 FROM pairs AS p WHERE p.account_id = n.account_id AND p.crossed
                 AND n.id IN (p.component_id, p.other_component_id))) AS undone,
           -- Then the other half needs one too, unless the gift's own entry is that half.
           (n.account_id, n.source_id) IN (SELECT h.account_id, h.source_id FROM halved AS h)
             AND (n.class = 'charge' AND t.for_gift) IS NOT TRUE AS halved,
           t.fallen AND t.for_gift AS last_try
      FROM newest AS n
      LEFT JOIN assigned AS t
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 23,
       $old$      JOIN (
        SELECT n.account_id, n.payment_intent_id, pg_catalog.bool_or(n.held) AS held,
$old$,
       $new$      LEFT JOIN (
        SELECT n.account_id, n.payment_intent_id, pg_catalog.bool_or(n.held) AS held,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 14,
       $old$       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshot_members AS m
          WHERE m.settlement_account_id = n.account_id
            AND m.component_id = n.id
$old$,
       $new$       -- A payout counted it as it was then. What changed since is a difference of its own, and
       -- so is the other half, which can stand alone now.
       AND ((n.account_id, n.id) IN (SELECT c.account_id, c.id FROM changed AS c)
            OR (n.account_id, n.source_id) IN (
              SELECT c.account_id, c.source_id FROM changed AS c WHERE c.source_id IS NOT NULL)
            OR NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshot_members AS m
          WHERE m.settlement_account_id = n.account_id
            AND m.component_id = n.id
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 15,
       $old$                   SELECT p.account_id, p.id, p.snapshot_revision FROM payout AS p
                    WHERE p.event = 'payout_left')))
$old$,
       $new$                   SELECT p.account_id, p.id, p.snapshot_revision FROM payout AS p
                    WHERE p.event = 'payout_left'))))
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 16,
       $old$             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving' END
$old$,
       $new$             WHEN t.halved THEN 'not_in_giving'
             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving'
               WHEN t.changed THEN 'amount_differs' END
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 17,
       $old$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.net, n.source_id,
           n.payment_intent_id, n.created_at, k.class,
$old$,
       $new$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.net, n.source_id,
           COALESCE(n.payment_intent_id, h.payment_intent_id) AS payment_intent_id, n.created_at,
           k.class,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 18,
       $old$        ON l.settlement_account_id = n.account_id AND l.component_id = n.id
  ), behind AS MATERIALIZED (
$old$,
       $new$        ON l.settlement_account_id = n.account_id AND l.component_id = n.id
      LEFT JOIN private.accounting_payments_by_source(p_tenant_id, v_accounts) AS h
        ON h.settlement_account_id = n.account_id
       AND h.source_id = n.source_id
       AND n.payment_intent_id IS NULL
  ), behind AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 19,
       $old$                WHEN i.status IN ('pending', 'processing') THEN NULL
                WHEN w.amount = 0 AND (i.status IN ('failed', 'abandoned') OR EXISTS (
                  SELECT 1 FROM public.staged_gifts AS s
                   WHERE s.tenant_id = p_tenant_id
                     AND s.donation_id = i.donation_id
                     AND s.status IN ('failed', 'refunded', 'voided'))) THEN NULL
                ELSE 'gift_not_posted' END AS problem
$old$,
       $new$                WHEN i.status IN ('pending', 'processing') THEN NULL
                ELSE 'gift_not_posted' END AS problem
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 21,
       $old$           pg_catalog.sum(n.amount) AS amount, pg_catalog.max(n.created_at) AS ended_at,
$old$,
       $new$           -- Money of another currency doesn't make up for it.
           CASE WHEN pg_catalog.count(DISTINCT n.currency) = 1
             THEN pg_catalog.sum(n.amount) END AS amount,
           pg_catalog.max(n.created_at) AS ended_at,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 20,
       $old$                       ON c.account_id = o.account_id AND c.id = o.id AND NOT c.of_the_cost
                    WHERE c.id IS NULL
$old$,
       $new$                       ON c.account_id = o.account_id AND c.id = o.id AND NOT c.of_the_cost
                      -- What was taken back stands for nothing.
                      AND (c.intent_id IN (
                        SELECT s.intent_id FROM stands AS s WHERE NOT s.now)) IS NOT TRUE
                    WHERE c.id IS NULL
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $old$         WHERE t.donation_id IS NOT NULL AND t.gift_id IS NULL AND t.undone IS NOT TRUE
$old$,
       $new$         WHERE t.donation_id IS NOT NULL AND t.gift_id IS NULL AND t.undone IS NOT TRUE
           -- What a person settled of a payment, or what came back, doesn't stand for the rest.
           AND ((t.account_id, t.id) IN (
             SELECT s.account_id, s.id FROM stood AS s WHERE s.by_hand
              UNION
             SELECT u.account_id, u.id FROM undone AS u)) IS NOT TRUE
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 3,
       $old$           CASE
             WHEN t.class IN ('payout', 'payout_reversal') THEN CASE WHEN NOT EXISTS (
$old$,
       $new$           CASE
             WHEN (t.account_id, t.id) IN (SELECT x.account_id, x.id FROM explained AS x) THEN NULL
             WHEN t.class IN ('payout', 'payout_reversal') THEN CASE WHEN NOT EXISTS (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 4,
       $old$           i.source_revision, l.amount, l.moved, e.entry_date >= v_next AS after,
$old$,
       $new$           i.source_revision, l.amount, l.moved, e.entry_date >= v_next AS after,
           i.money_id, i.money_component_id,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 5,
       $old$  ), entry AS MATERIALIZED (
    SELECT o.*
$old$,
       $new$    UNION
    SELECT b.intent_id, n.account_id, n.id, CASE WHEN n.class IS NULL THEN n.net ELSE n.amount END,
           n.created_at, n.day, FALSE
      FROM stands AS s
      JOIN booked AS b ON b.intent_id = s.intent_id
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
  ), entry AS MATERIALIZED (
    SELECT o.*
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 6,
       $old$               pg_catalog.row_number() OVER (side ORDER BY b.source_revision DESC) AS place
$old$,
       $new$               pg_catalog.bool_and(b.money_id IS NOT NULL) OVER side AS by_hand,
               pg_catalog.row_number() OVER (
                 side ORDER BY b.source_revision DESC, b.money_id IS NOT NULL, b.entry_date DESC,
                               b.intent_id) AS place
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 7,
       $old$          PARTITION BY COALESCE(v.gift_dispute_id, b.intent_id), v.taken, v.turn)
      ) AS o
     WHERE o.place = 1
$old$,
       $new$          PARTITION BY COALESCE(v.gift_dispute_id, b.money_id, b.intent_id), v.taken, v.turn)
      ) AS o
     WHERE o.place = 1
       -- One that was taken back is gone, and its movement waits again.
       AND NOT (o.by_hand AND o.amount = 0)
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 10,
       $old$         WHERE NOT b.after AND NOT b.taken
$old$,
       $new$         WHERE NOT b.after AND NOT b.taken
           -- A movement that is judged by its total isn't judged entry by entry.
           AND (b.intent_id IN (
             SELECT s.intent_id
               FROM stands AS s
               JOIN explained AS x ON x.account_id = s.account_id AND x.id = s.id)) IS NOT TRUE
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 11,
       $old$  ), fund AS MATERIALIZED (
$old$,
       $new$    UNION ALL
    -- What stands for a movement is the movement, no more and no less. The entry by hand is the
    -- one to take back, when there is one.
    SELECT 6, 'entry', e.entry ->> 'entry_id', (e.entry ->> 'entry_date')::DATE, NULL, j.booked,
           'usd', e.entry ->> 'event', CASE WHEN EXISTS (
             SELECT 1 FROM pg_catalog.jsonb_array_elements(j.entries) AS o(entry)
              WHERE (o.entry -> 'stands')::BOOLEAN
                AND (o.entry -> 'amount')::BIGINT = j.difference
                AND j.difference <> j.booked)
             THEN 'booked_twice' ELSE 'amount_differs' END,
           j.difference, j.difference, NULL, NULL, NULL
      FROM judged AS j
     CROSS JOIN LATERAL (
       SELECT o.entry FROM pg_catalog.jsonb_array_elements(j.entries) AS o(entry)
        WHERE (o.entry -> 'stands')::BOOLEAN
          AND (j.cost IS NULL OR NOT (o.entry -> 'cost')::BOOLEAN)
        ORDER BY (o.entry -> 'by_hand')::BOOLEAN DESC, o.entry ->> 'entry_date' DESC,
                 o.entry ->> 'entry_id'
        LIMIT 1
     ) AS e
     WHERE j.difference <> 0
       AND ((j.account_id, j.id) IN (SELECT b.account_id, b.id FROM came_back AS b)) IS NOT TRUE
  ), fund AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 12,
       $old$         CROSS JOIN LATERAL (
           SELECT (SELECT COALESCE(pg_catalog.sum(f.amount), 0) FROM fund AS f)::BIGINT AS amount,
$old$,
       $new$         CROSS JOIN LATERAL (
           -- An entry counts once here, also when it stands for more than one movement.
           WITH counted AS (
             SELECT c.intent_id, pg_catalog.min(c.day) AS day FROM counted AS c GROUP BY c.intent_id
           )
           SELECT (SELECT COALESCE(pg_catalog.sum(f.amount), 0) FROM fund AS f)::BIGINT AS amount,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 8,
       $old$       -- Its account is named, or the failure of its payment.
$old$,
       $new$       -- What a dispute took above its gift and gave back makes no difference.
       AND (NOT c.over AND e.intent_id IN (
         SELECT o.intent_id
           FROM counted AS o
           JOIN came_back AS b ON b.account_id = o.account_id AND b.id = o.id)) IS NOT TRUE
       -- Its account is named, or the failure of its payment.
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 9,
       $old$                    WHERE n.since AND n.day < v_next AND n.currency = 'usd')::BIGINT AS amount,
$old$,
       $new$                    WHERE n.since AND n.day < v_next AND n.currency = 'usd')::BIGINT
                    -- What a dispute took above its gift and gave back has no entry.
                    - (SELECT COALESCE(pg_catalog.sum(b.excess), 0)
                         FROM came_back AS b
                         JOIN newest AS n ON n.account_id = b.account_id AND n.id = b.id
                        WHERE n.day < v_next AND (b.booked OR b.partial_dispute_id IS NOT NULL
                          -- A listed payout took the return as well. While it is unlisted its
                          -- full credit is already in the movements with no entry below.
                          AND NOT EXISTS (
                            SELECT 1 FROM movement AS m
                             WHERE m.account_id = b.account_id AND m.id = b.id)))::BIGINT AS amount,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 25,
       $old$      LEFT JOIN tried AS t
        ON t.account_id = n.account_id AND t.source_id = n.source_id AND n.class = 'charge'
     WHERE n.class = CASE p.source_event WHEN 'gift_posted' THEN 'charge'
             WHEN 'refund' THEN 'refund' WHEN 'refund_returned' THEN 'refund_failure' END
       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
$old$,
       $new$      LEFT JOIN assigned AS t
        ON t.account_id = n.account_id AND t.source_id = n.source_id AND n.class = 'charge'
     WHERE n.class = CASE p.source_event WHEN 'gift_posted' THEN 'charge'
             WHEN 'refund' THEN 'refund' WHEN 'refund_returned' THEN 'refund_failure' END
       AND (t.source_id IS NULL OR t.for_gift AND NOT t.fallen)
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 24,
       $old$           n.since AND n.currency = 'usd' AS counts,
           pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     WHERE u.undone
$old$,
       $new$           u.undone AND n.since AND n.currency = 'usd' AS counts,
           u.undone IS NOT NULL AND pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     -- One whose other half is booked needs its own entry, and nothing evens it.
     WHERE u.undone IS NOT FALSE
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 26,
       $old$           pg_catalog.min(n.day) FILTER (WHERE n.class = 'charge_failure') < v_next AS fallen
$old$,
       $new$           pg_catalog.min(n.day) FILTER (WHERE n.class = 'charge_failure') < v_next AS fallen,
           pg_catalog.bool_or(n.class = 'charge' AND n.day < v_next) AS started
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 27,
       $old$           pg_catalog.bool_or(NOT f.fallen) OVER (
$old$,
       $new$           -- A later attempt that also failed cannot settle a shortfall in this month.
           pg_catalog.bool_or(f.started AND NOT f.fallen) OVER (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 28,
       $old$           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
$old$,
       $new$           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
           -- A half already booked by hand is matched to its own entry.
           AND NOT EXISTS (
             SELECT 1 FROM stood AS s
              WHERE s.by_hand AND s.account_id = n.account_id AND s.id = n.id)
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 29,
       $old$             ORDER BY f.ended_at DESC, f.source_id COLLATE "C") = 1 AS last
$old$,
       $new$             -- A try already standing at month end comes before a later charge.
             ORDER BY (f.started AND NOT f.fallen) DESC, f.ended_at DESC, f.source_id COLLATE "C") = 1 AS last
$new$),
      ('private.native_book_guards()', 1,
       $old$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_dispute_key', NULL),
$old$,
       $new$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_dispute_key', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_component_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_dispute_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_intent_fk', NULL),
$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 1,
       $old$    JOIN private.accounting_posting_intents AS g
      ON g.tenant_id = i.tenant_id
$old$,
       $new$    LEFT JOIN private.accounting_posting_intents AS o
      ON i.money_id IS NOT NULL
     AND o.tenant_id = i.tenant_id
     AND o.posted_gift_id = i.posted_gift_id
     AND o.source_event = 'gift_posted'
    JOIN private.accounting_posting_intents AS g
      ON g.tenant_id = i.tenant_id
$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 2,
       $old$     AND g.id = CASE
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
$old$,
       $new$     AND g.id = CASE
       WHEN i.money_id IS NOT NULL THEN o.id
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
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

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_money_to_settle(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_money_to_settle(p_tenant_id, p_legal_entity_id);
$$;
REVOKE ALL ON FUNCTION public.read_money_to_settle(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_money_to_settle(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.read_money_to_settle(UUID, UUID) IS
  'Money at the payment processor that waits for a person''s decision, the disputes that are still open by Fund, what was settled before, and what the provider keeps back. Names no donor and no worker (AL-3702).';

CREATE FUNCTION public.preview_settled_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_money JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.preview_settled_money(p_tenant_id, p_legal_entity_id, p_money);
$$;
REVOKE ALL ON FUNCTION public.preview_settled_money(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_settled_money(UUID, UUID, JSONB) TO authenticated;
COMMENT ON FUNCTION public.preview_settled_money(UUID, UUID, JSONB) IS
  'Shows what the books would take for money at the payment processor that no gift explains, and every reason why it can''t be. p_money: {money_id, role, account_id, fund_id, expense_function, activity_region}, {money_id, take_back: true} or {money_id, confirm: true} for money that came back, and treatment when a closed month asks for one (AL-3702).';

CREATE FUNCTION public.settle_processor_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_money JSONB,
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
  SELECT tenant_guard.settle_processor_money(
    p_tenant_id, p_legal_entity_id, p_money, p_review_sha256, p_reason, p_command_id,
    p_correlation_id
  );
$$;
REVOKE ALL ON FUNCTION public.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID) IS
  'Books money at the payment processor that no gift explains, exactly as previewed: in the Fund and the account that a person chose, or the same entry the other way round when they take it back or the provider gave it back (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
