-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. create_accounting_release is dropped and created again in the same transaction with one more argument that has a default, so the running release calls it with the arguments it knows and gets the same answer. Four checks are replaced in the same transaction by wider ones: every row that was allowed still is. mapping_version may be NULL for a release of payouts as it already may for one of costs. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The columns, checks and keys go on private.accounting_posting_intents, private.accounting_effect_lines and private.accounting_releases while all of them are empty: the same transaction refuses to go on when it finds an admitted gift or an entry, so nothing is scanned. The new foreign keys take SHARE ROW EXCLUSIVE on private.processor_payouts, private.settlement_snapshots, private.settlement_accounts, private.tenant_bank_accounts and private.accounting_accounts for a moment, so a read of the processor waits that long and then goes on. No entity can have books in Asym yet, so nobody waits for the other locks.
-- AL-3702 for books in Asym (native fund accounting): a payout of the payment processor moves
-- money that the books already hold from the processor to the bank. It changes no income and
-- no cost. #1081 gave the evidence (the kept list of a payout's movements); this file books it.
--
-- 1. A payout has up to three steps, each a fact and an entry of its own: it left the
--    processor (debit payout_in_transit, credit processor_clearing), it arrived as the
--    processor says (debit bank, credit payout_in_transit), or it came back (debit
--    processor_clearing, credit where the money stands: payout_in_transit, or the bank account
--    it had reached). private.accounting_payout_fact_id(...) names a step, and
--    accounting_posting_intents_payout_key lets each be booked once.
-- 2. What each Fund has in a payout is worked out and never typed. For each movement of the
--    kept list it is what the booked entries of that movement put on processor_clearing: the
--    gift, its cost, a refund and its return, a step of a dispute, a payout that came back.
--    Added up by Fund, signed. A Fund whose costs were larger than its gifts takes part with a
--    negative share. The shares must equal the payout to the cent.
--    What the processor withdrew for a dispute is what its opening put there, with what its loss
--    added or gave back. What returned is what its end put there, or the win after its loss.
--    When a dispute that had ended is lost after all, the processor withdraws a second time, and
--    each time has the steps between two returns (private.accounting_dispute_moves). The page
--    of the payouts called every second withdrawal repeated. It still does when Giving knows
--    no step for it (private.settlement_payout_composition). When part
--    of a dispute is above its gift, no entry holds that part yet and the payout waits
--    (dispute_above_gift).
-- 3. A payout leaves only when every movement is booked. Until then it waits and says what is
--    missing: 3 gifts that aren't released, a cost that isn't. Nothing is booked in part.
-- 4. Two kinds of movement need no entry: a payment that failed after the processor had counted
--    it, and one that was given back before anyone posted it. Each comes and goes with nothing
--    left. Their fees are still costs. A failed payment whose gift is posted needs none only
--    when another try of the same payment stands.
-- 5. private.accounting_payout_sources remembers which entries a payout took with it, each
--    once. So what is left at the processor by Fund is always what no payout took.
-- 6. Only a list that adds up (state exact on the page of the payouts) is booked here.
--    private.settlement_payout_state(...) is that page's rule, moved into a function of its own
--    so that both ask the same one.
-- 7. A person says once which bank account a destination of the payouts is
--    (private.payout_destination_links, each change a new row with who, when and why). Core
--    never guesses it from the last digits or the name. private.bank_ledger_links leads from
--    there to the account in the books. Until both are said, a payout can leave and its
--    arrival waits.
-- 8. An arrival isn't proof of the bank. The bank line waits in the reconciliation until a line
--    of the bank's own statement is matched to it. An arrival or a return on a day whose balance
--    is reconciled already waits (bank_balance_reconciled).
--    A return comes out of the bank account that its arrival reached. When that account is
--    retired by then, it gives back what it still holds for each Fund, as any entry may; when
--    the money was moved out of it by hand, the return waits (bank_money_moved).
-- 9. An arrival that isn't booked when the payout comes back never is. A payout that reverses
--    another takes the other's shares, turned. When the processor pays the money again, the
--    returned payout is a movement of the later one.
-- 10. The days: a payout left on the day of its debit, in the entity's time zone; it arrived on
--    the day the processor names, which is a day already; it came back on the day of the
--    movement that brought it back. No step is dated before the one it follows.
-- 11. A release holds the steps of one month, up to 100 of them and 1,000 lines. A closed month
--    asks private.correction_policy_evaluation(...) once for all of them, as for costs.
-- 12. The opening balances hold the money that was at the processor, or on its way from it, when
--    the books opened, and no entry says which gift it came from. So a payout takes what it has
--    from before the opening day as one amount out of the opening's own line, and
--    accounting_posting_intents.opening_amount remembers it. An amount that is all that is left
--    takes every Fund's exact rest, a negative one too. A smaller one is divided in proportion to
--    what the Funds on its side still hold (private.accounting_opening_part), so the last of
--    these payouts ends every Fund at nothing.
--    A refund or fee of before can be paid out earlier than the payment of before that it
--    lessened. It then raises what is left, in proportion to what the Funds held at first, and
--    the payment finds its whole amount. When the line holds less than a payout takes, the payout waits
--    (opening_holds_less): for such a refund, or because the opening or the evidence is wrong.
-- 13. A payout that had left before the opening day and arrives after it begins with its
--    arrival, out of the opening's payout_in_transit, and can come back like any other. One that
--    had arrived as well and comes back after the opening waits for a person: the bank's line
--    of the opening holds much more than that payout. What was over before is only counted.
-- 14. A bank debit that was on its way when the books opened is a gift on the day it succeeds.
--    It isn't money of the opening (private.accounting_payments_decided_later), also while
--    nobody knows yet how it ends, and moves with
--    the entries of its gift. A payment that the opening holds and that was given back before
--    it was a gift waits for a person.
-- 15. Two provider accounts of one entity take from the same line of the opening, because the
--    opening has one amount for each account and Fund and doesn't say whose it is. What each
--    Fund has in the end is the same.
--    While the opening is prepared, private.native_opening_at_processor(...) tells beside its
--    lines what the processor's own records say for that moment. It never stops the opening.
-- 16. The rules in force name the three events (rules version 7, with processor_costs named).
--    Rules confirmed before that don't, so payouts wait until they are confirmed again
--    (payout_rules_not_confirmed); gifts, refunds and costs go on.
-- 17. The texts: an intent of a step is intent_version 6, its effect builder_version 6, its
--    coverage builder_version 5, the review of a release of payouts review_version 5. Only the
--    line of a bank account carries account_id, because a role can have several of those
--    accounts. No text of a gift, a refund or a cost changes, nor does the entry's.
-- 18. The three triggers that let lines and coverage in only with their own intent or entry
--    read its whole text once for every line. A payout that goes to 498 Funds has 1,000 lines,
--    and took over 8 seconds that way. They now fire once for each INSERT, after it, over all
--    of its lines. What they refuse is the same.
--
-- Not here: the part of a dispute above its gift, payouts whose list doesn't name its movements,
-- reserves, advances, what a person ends by hand (a rest of the opening too), and a payout that
-- pays out again what a reversal took back: #1081 finds that its list doesn't add up, and it
-- waits. private.native_books_can_start still answers no, so no
-- organization reaches this.
--
-- Locks. The order is the agreed one: the tenant, the assignment, accounting_intent
-- exclusive, accounting_source shared, accounting_books exclusive, accounting_policy shared. A
-- review takes the last two shared. A destination's link takes accounting_books exclusive.
-- Before checking the review again, the release locks the selected payouts' processor accounts
-- FOR SHARE in id order. A concurrent reading of the processor either finishes before that
-- check or waits for the entry. It takes no lock of the books.
--
-- Until the application of this change is live, the page of the application before it can't
-- read version 7 of the rules, and shows a release of payouts as one of gifts.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN payout_id with SQLSTATE 42701 (duplicate_column), or earlier with 23514 when an
-- admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_payout_fact_id(uuid,text,text)') IS NOT NULL;
-- Down: rollback_20270357366860_al3702_payouts.sql, which refuses while an admitted gift, an
-- entry or a linked destination exists.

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
  ADD COLUMN payout_id TEXT,
  ADD COLUMN snapshot_revision INTEGER,
  ADD COLUMN payout_intent_id UUID,
  ADD COLUMN opening_amount BIGINT,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check CHECK (
    source_event IN ('gift_posted', 'refund', 'refund_returned', 'processor_cost',
                     'processor_cost_returned', 'dispute_opened', 'dispute_won',
                     'dispute_called_off', 'dispute_lost', 'dispute_lost_more', 'dispute_won_after_loss',
                     'payout_left', 'payout_arrived', 'payout_returned')),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    (gift_dispute_id IS NOT NULL) = (source_event IN (
      'dispute_opened', 'dispute_won', 'dispute_called_off', 'dispute_lost', 'dispute_lost_more',
      'dispute_won_after_loss'))
    AND CASE WHEN source_event IN ('payout_left', 'payout_arrived', 'payout_returned') THEN
      pg_catalog.num_nulls(source_fact_id, settlement_account_id, payout_id) = 0
      AND pg_catalog.num_nonnulls(
            posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0
      AND CASE source_event
        WHEN 'payout_left' THEN
          pg_catalog.num_nonnulls(snapshot_revision, payout_intent_id) = 1
          AND (opening_amount IS NULL OR snapshot_revision IS NOT NULL)
        ELSE snapshot_revision IS NULL
          AND pg_catalog.num_nonnulls(payout_intent_id, opening_amount) = 1
      END
    ELSE
      pg_catalog.num_nonnulls(
        payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0
      AND CASE WHEN source_event IN ('processor_cost', 'processor_cost_returned') THEN
        pg_catalog.num_nulls(source_fact_id, settlement_account_id, component_id) = 0
        AND pg_catalog.num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0
      ELSE
        posted_gift_id IS NOT NULL
        AND pg_catalog.num_nonnulls(settlement_account_id, component_id) = 0
        AND CASE WHEN source_event = 'gift_posted' THEN
          pg_catalog.num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0
        WHEN source_event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more') THEN
          source_fact_id IS NOT NULL AND returns_intent_id IS NULL
        ELSE pg_catalog.num_nulls(source_fact_id, returns_intent_id) = 0
        END
      END
    END),
  ADD CONSTRAINT accounting_posting_intents_payout_key
    UNIQUE (tenant_id, settlement_account_id, payout_id, source_event),
  ADD CONSTRAINT accounting_posting_intents_payout_fk
    FOREIGN KEY (settlement_account_id, payout_id, source_revision, tenant_id)
    REFERENCES private.processor_payouts (settlement_account_id, payout_id, revision, tenant_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_posting_intents_snapshot_fk
    FOREIGN KEY (settlement_account_id, payout_id, snapshot_revision, tenant_id)
    REFERENCES private.settlement_snapshots (settlement_account_id, payout_id, revision, tenant_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_posting_intents_payout_intent_fk
    FOREIGN KEY (tenant_id, payout_intent_id, currency)
    REFERENCES private.accounting_posting_intents (tenant_id, id, currency)
    ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_posting_intents.settlement_account_id IS
  'The account at the payment processor whose balance held a cost, or that a payout left. NULL for a gift and a refund (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.component_id IS
  'The component of that balance that the cost is, at the revision source_revision. NULL for everything else (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.payout_id IS
  'The payout that left the processor, arrived or came back, at the revision source_revision. NULL for everything else (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.snapshot_revision IS
  'The list of the payout''s movements that the shares by Fund were worked out from. Only for a payout that left and is no reversal of another (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.payout_intent_id IS
  'The first booked step of a payout, whose shares this one moves on: its arrival, its return, or a payout that reverses it. NULL for a first step (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.opening_amount IS
  'How much of a payout''s step was money that the opening balances held: at the processor for a payout that left, on its way for one that had left before the books opened. NULL when the step has nothing to do with them (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, return of a refund, cost, step of a dispute or payout step this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving, private.accounting_cost_fact_id of the processor''s component and its revision, private.accounting_dispute_fact_id of the dispute and its step, or private.accounting_payout_fact_id of the payout and its step. NULL for a gift, which its posted_gift_id names (AL-1091, AL-3702).';

ALTER TABLE private.accounting_effect_lines
  ADD COLUMN account_id UUID,
  ADD CONSTRAINT accounting_effect_lines_account_check CHECK (
    (account_id IS NOT NULL) = (account_role = 'bank')),
  ADD CONSTRAINT accounting_effect_lines_account_fk
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES private.accounting_accounts (tenant_id, account_id) ON DELETE RESTRICT,
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check CHECK ((
    pg_catalog.num_nonnulls(debit_amount, credit_amount) = 1
    AND COALESCE(debit_amount, credit_amount) > 0
    AND CASE WHEN account_role IN ('processor_fee', 'dispute_fee') THEN
      pg_catalog.num_nonnulls(activity, purpose, support_condition) = 0
      AND fund_id IS NOT NULL AND donor_restriction = 'without_donor_restrictions'
    WHEN account_role IN ('payout_in_transit', 'bank') THEN
      pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
      AND fund_id IS NOT NULL
    ELSE CASE account_role
      WHEN 'processor_clearing' THEN
        pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
      WHEN 'processor_dispute_receivable' THEN
        pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
        AND fund_id IS NOT NULL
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
        account_role IN ('contribution_income', 'refund', 'dispute')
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

COMMENT ON COLUMN private.accounting_effect_lines.account_id IS
  'The account of the books, only for a line on a bank account: the role alone names one account everywhere else (AL-3702).';

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check CHECK (
    holds IN ('gifts', 'refunds', 'costs', 'payouts')
    AND (mapping_version IS NULL) = (holds IN ('costs', 'payouts'))
    AND pg_catalog.num_nonnulls(mapping_coverage_content, mapping_coverage_sha256)
        = CASE holds WHEN 'gifts' THEN 2 ELSE 0 END);

COMMENT ON COLUMN private.accounting_releases.holds IS
  'What the release holds: gifts, refunds with their returns and the steps of disputes, costs of the payment processor, or its payouts. Never two of them (AL-1091, AL-3702).';
COMMENT ON COLUMN private.accounting_releases.mapping_version IS
  'The mapping of missionaries to Funds that the release went by. NULL for costs and payouts, which use none (AL-3702).';
COMMENT ON COLUMN private.accounting_release_gifts.posted_gift_id IS
  'The gift that was released, or whose refund was. NULL for a cost of the payment processor and for a payout (AL-3702).';

CREATE TABLE private.accounting_payout_sources (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  payout_intent_id UUID NOT NULL,
  posting_intent_id UUID NOT NULL,
  component_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, posting_intent_id),
  CONSTRAINT accounting_payout_sources_payout_fk
    FOREIGN KEY (tenant_id, payout_intent_id)
    REFERENCES private.accounting_posting_intents (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_payout_sources_intent_fk
    FOREIGN KEY (tenant_id, posting_intent_id)
    REFERENCES private.accounting_posting_intents (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX accounting_payout_sources_payout_idx
  ON private.accounting_payout_sources (tenant_id, payout_intent_id);

COMMENT ON TABLE private.accounting_payout_sources IS
  'Which booked gifts, refunds, costs and returned payouts a payout took with it from the money at the processor, and for which of its movements. Each is taken once (AL-3702).';

CREATE TABLE private.payout_destination_links (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  settlement_account_id UUID NOT NULL,
  destination_id TEXT NOT NULL
    CONSTRAINT payout_destination_links_destination_check CHECK (
      destination_id ~ '^[A-Za-z0-9_]+$' AND pg_catalog.char_length(destination_id) <= 255
    ),
  revision BIGINT NOT NULL
    CONSTRAINT payout_destination_links_revision_check CHECK (revision >= 1),
  bank_account_id UUID,
  currency TEXT NOT NULL
    CONSTRAINT payout_destination_links_currency_check CHECK (currency = 'usd'),
  reason TEXT NOT NULL
    CONSTRAINT payout_destination_links_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL,
  changed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, settlement_account_id, destination_id, revision),
  CONSTRAINT payout_destination_links_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT payout_destination_links_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT payout_destination_links_bank_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency)
    REFERENCES private.tenant_bank_accounts (tenant_id, legal_entity_id, id, currency)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.payout_destination_links IS
  'Which bank account of the organization a destination of the payment processor''s payouts is, as a person said it. The newest revision holds; without a bank account the link has ended (AL-3702).';

ALTER TABLE private.accounting_payout_sources OWNER TO postgres;
ALTER TABLE private.accounting_payout_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_payout_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_payout_sources
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_payout_sources TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_payout_sources
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.payout_destination_links OWNER TO postgres;
ALTER TABLE private.payout_destination_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.payout_destination_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.payout_destination_links
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.payout_destination_links TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.payout_destination_links
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE OR REPLACE FUNCTION private.accounting_posting_intent_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_closed BOOLEAN;
BEGIN
  IF TG_TABLE_NAME = 'accounting_effect_lines' THEN
    SELECT TRUE INTO v_closed
      FROM (
        SELECT a.tenant_id, a.posting_intent_id, pg_catalog.max(a.ordinal) AS last_ordinal
          FROM added AS a
         GROUP BY a.tenant_id, a.posting_intent_id
      ) AS w
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = w.tenant_id
       AND i.id = w.posting_intent_id
       AND i.admitted_at = pg_catalog.transaction_timestamp()
     WHERE (w.last_ordinal
            <= pg_catalog.jsonb_array_length(i.effect_content::JSONB -> 'lines')) IS NOT TRUE
     LIMIT 1;
  ELSE
    SELECT TRUE INTO v_closed
      FROM (SELECT DISTINCT a.tenant_id, a.posting_intent_id FROM added AS a) AS w
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = w.tenant_id
          AND i.id = w.posting_intent_id
          AND i.admitted_at = pg_catalog.transaction_timestamp())
     LIMIT 1;
  END IF;

  IF v_closed THEN
    RAISE EXCEPTION 'accounting_posting_intent_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_posting_intent_closed()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.accounting_entry_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT a.tenant_id, a.entry_id, pg_catalog.max(a.ordinal) AS last_ordinal
          FROM added AS a
         GROUP BY a.tenant_id, a.entry_id
      ) AS w
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = w.tenant_id
       AND e.id = w.entry_id
       AND e.posted_at BETWEEN pg_catalog.transaction_timestamp() AND pg_catalog.clock_timestamp()
     WHERE (w.last_ordinal
            <= pg_catalog.jsonb_array_length(e.content::JSONB -> 'lines')) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'accounting_entry_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_entry_closed()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER accounting_effect_lines_closed
  AFTER INSERT ON private.accounting_effect_lines
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_posting_intent_closed();
ALTER TABLE private.accounting_effect_lines ENABLE ALWAYS TRIGGER accounting_effect_lines_closed;

CREATE OR REPLACE TRIGGER accounting_coverage_units_closed
  AFTER INSERT ON private.accounting_coverage_units
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_posting_intent_closed();
ALTER TABLE private.accounting_coverage_units
  ENABLE ALWAYS TRIGGER accounting_coverage_units_closed;

CREATE OR REPLACE TRIGGER accounting_entry_lines_closed
  AFTER INSERT ON private.accounting_entry_lines
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_entry_closed();
ALTER TABLE private.accounting_entry_lines ENABLE ALWAYS TRIGGER accounting_entry_lines_closed;

CREATE FUNCTION private.accounting_payout_source_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = NEW.tenant_id
       AND i.id = NEW.payout_intent_id
       AND i.source_event = 'payout_left'
       AND i.snapshot_revision IS NOT NULL
       AND i.admitted_at = pg_catalog.transaction_timestamp()
  ) THEN
    RAISE EXCEPTION 'accounting_posting_intent_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_source_closed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_source_closed() IS
  'Lets a payout name what it takes only in the transaction that books it (AL-3702).';

CREATE TRIGGER accounting_payout_sources_closed
  BEFORE INSERT ON private.accounting_payout_sources
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_payout_source_closed();
ALTER TABLE private.accounting_payout_sources ENABLE ALWAYS TRIGGER accounting_payout_sources_closed;

CREATE TRIGGER accounting_payout_sources_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_payout_sources
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_sources ENABLE ALWAYS TRIGGER accounting_payout_sources_no_mutate;

CREATE TRIGGER accounting_payout_sources_no_truncate
  BEFORE TRUNCATE ON private.accounting_payout_sources
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_sources ENABLE ALWAYS TRIGGER accounting_payout_sources_no_truncate;

CREATE FUNCTION private.guard_payout_destination_link()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.revision <> 1 + (
    SELECT COALESCE(pg_catalog.max(k.revision), 0)
      FROM private.payout_destination_links AS k
     WHERE k.tenant_id = NEW.tenant_id
       AND k.settlement_account_id = NEW.settlement_account_id
       AND k.destination_id = NEW.destination_id
  ) THEN
    RAISE EXCEPTION 'payout_destination_links: a link counts its changes'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM private.settlement_accounts AS a
      JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
     WHERE a.tenant_id = NEW.tenant_id
       AND a.id = NEW.settlement_account_id
       AND a.legal_entity_id = NEW.legal_entity_id
       AND p.destination_id = NEW.destination_id
  ) THEN
    RAISE EXCEPTION 'payout_destination_links: no payout of this account went there'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_payout_destination_link()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.guard_payout_destination_link() IS
  'Counts the changes of a destination''s link and keeps it with destinations that payouts of the account named (AL-3702).';

CREATE TRIGGER payout_destination_links_guard
  BEFORE INSERT ON private.payout_destination_links
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_payout_destination_link();
ALTER TABLE private.payout_destination_links ENABLE ALWAYS TRIGGER payout_destination_links_guard;

CREATE TRIGGER payout_destination_links_no_mutate
  BEFORE UPDATE OR DELETE ON private.payout_destination_links
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.payout_destination_links ENABLE ALWAYS TRIGGER payout_destination_links_no_mutate;

CREATE TRIGGER payout_destination_links_no_truncate
  BEFORE TRUNCATE ON private.payout_destination_links
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.payout_destination_links ENABLE ALWAYS TRIGGER payout_destination_links_no_truncate;

CREATE FUNCTION private.settlement_payout_state(
  p_account_id UUID, p_payout_id TEXT, p_unread JSONB, p_automatic BOOLEAN, p_method TEXT,
  p_reconciliation_status TEXT, p_snapshot_revision INTEGER, p_problems TEXT[])
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_unread ->> 'class' = 'missing' THEN 'gone'
    WHEN NOT (p_automatic AND p_method = 'standard') THEN 'not_attributable'
    WHEN p_unread IS NOT NULL THEN 'not_read'
    WHEN p_reconciliation_status = 'in_progress' THEN 'waiting'
    WHEN NOT private.settlement_payout_listed(p_automatic, p_method, p_reconciliation_status)
      THEN 'not_attributable'
    WHEN p_snapshot_revision IS NULL
      OR private.settlement_snapshot_stale(p_account_id, p_payout_id) THEN 'not_read'
    WHEN pg_catalog.cardinality(p_problems) > 0 THEN 'differs'
    WHEN EXISTS (
      SELECT 1 FROM (
        SELECT DISTINCT c.type, c.reporting_category
          FROM private.settlement_snapshot_members AS m
          CROSS JOIN LATERAL (
            SELECT k.type, k.reporting_category FROM private.settlement_components AS k
             WHERE k.settlement_account_id = m.settlement_account_id
               AND k.component_id = m.component_id
               AND k.revision = m.component_revision
            OFFSET 0
          ) AS c
         WHERE m.settlement_account_id = p_account_id
           AND m.payout_id = p_payout_id
           AND m.snapshot_revision = p_snapshot_revision
      ) AS kind
       WHERE private.settlement_component_class(kind.type, kind.reporting_category) IS NULL
    ) THEN 'unknown_kind'
    ELSE 'exact'
  END;
$$;
REVOKE ALL ON FUNCTION private.settlement_payout_state(UUID, TEXT, JSONB, BOOLEAN, TEXT, TEXT, INTEGER, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_payout_state(UUID, TEXT, JSONB, BOOLEAN, TEXT, TEXT, INTEGER, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.settlement_payout_state(UUID, TEXT, JSONB, BOOLEAN, TEXT, TEXT, INTEGER, TEXT[]) IS
  'Whether the kept list of a payout''s movements adds up to it, or why not. The page of the payouts and the books ask this one rule (AL-1081, AL-3702).';

CREATE FUNCTION private.settlement_exact_snapshot(
  p_account_id UUID, p_payout_id TEXT, OUT state TEXT, OUT snapshot_revision INTEGER)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.settlement_payout_state(
           p.settlement_account_id, p.payout_id, a.unread_payouts -> p.payout_id, p.automatic,
           p.method, p.reconciliation_status, n.revision, n.found),
         n.revision
    FROM private.processor_payouts AS p
    JOIN private.settlement_accounts AS a ON a.id = p.settlement_account_id
    LEFT JOIN LATERAL (
      SELECT s.revision, private.settlement_payout_problems(
               s.settlement_account_id, s.payout_id, s.revision, s.problems) AS found
        FROM private.settlement_snapshots AS s
       WHERE s.settlement_account_id = p.settlement_account_id AND s.payout_id = p.payout_id
       ORDER BY s.revision DESC LIMIT 1
    ) AS n ON TRUE
   WHERE p.settlement_account_id = p_account_id AND p.payout_id = p_payout_id
   ORDER BY p.revision DESC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.settlement_exact_snapshot(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_exact_snapshot(UUID, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.settlement_exact_snapshot(UUID, TEXT) IS
  'The newest kept list of one payout''s movements and whether it adds up to the payout as it is known now (AL-1081, AL-3702).';


CREATE FUNCTION private.accounting_payout_fact_id(
  p_settlement_account_id UUID, p_payout_id TEXT, p_event TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5(
    p_settlement_account_id::TEXT || '/' || p_payout_id || '/' || p_event)::UUID;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_fact_id(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_fact_id(UUID, TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_fact_id(UUID, TEXT, TEXT) IS
  'The ID of one step of a payout: that it left the processor, arrived or came back (AL-3702).';

CREATE FUNCTION private.accounting_dispute_moves(
  p_tenant_id UUID, p_account_ids UUID[], p_dispute_ids TEXT[])
RETURNS TABLE (
  gift_dispute_id UUID, taken BOOLEAN, turn BIGINT, settlement_account_id UUID,
  component_id TEXT, gift_cents BIGINT, posting_intent_ids UUID[])
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
  WITH newest AS MATERIALIZED (
    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           c.settlement_account_id AS account_id, c.component_id AS id, c.source_id,
           c.reporting_category = 'dispute' AS taken, c.provider_created_at AS created_at
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = ANY (p_account_ids)
       AND c.reporting_category IN ('dispute', 'dispute_reversal')
       AND CASE WHEN p_dispute_ids IS NULL
                  OR c.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
  ), movement AS MATERIALIZED (
    -- Of two withdrawals without a return between them, nobody can say which one Giving knows.
    SELECT t.account_id, t.source_id, t.id, t.taken,
           CASE WHEN pg_catalog.count(*) OVER (
             PARTITION BY t.account_id, t.source_id, t.taken, t.turn) = 1 THEN t.turn END AS turn
      FROM (
        SELECT n.account_id, n.source_id, n.id, n.taken,
               pg_catalog.count(*) FILTER (WHERE NOT n.taken) OVER (
                 PARTITION BY n.account_id, n.source_id
                 ORDER BY n.created_at, n.id COLLATE "C"
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS turn
          FROM newest AS n
      ) AS t
  ), step AS MATERIALIZED (
    SELECT a.id AS account_id, d.dispute_id AS source_id, s.gift_dispute_id, s.step,
           s.gift_cents, s.kind IN ('opened', 'lost', 'lost_more') AS taken,
           pg_catalog.count(*) FILTER (WHERE s.kind NOT IN ('opened', 'lost', 'lost_more')) OVER (
             PARTITION BY s.gift_dispute_id ORDER BY s.step
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS turn
      FROM private.settlement_accounts AS a
      JOIN public.gift_disputes AS d
        ON d.tenant_id = p_tenant_id
       AND d.provider_account_ref = a.provider_account_id
       AND d.livemode = a.livemode
      JOIN private.gift_dispute_steps AS s
        ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id
     WHERE a.tenant_id = p_tenant_id
       AND a.id = ANY (p_account_ids)
       AND CASE WHEN p_dispute_ids IS NULL
                  OR d.dispute_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
  ), side AS MATERIALIZED (
    SELECT s.account_id, s.source_id, s.gift_dispute_id, s.taken, s.turn,
           -- Each later take carries the cumulative amount of this withdrawal.
           pg_catalog.max(s.gift_cents) AS gift_cents,
           -- A step that moved nothing at the processor, as most losses, has no part in it.
           pg_catalog.array_agg(i.id ORDER BY s.step) FILTER (WHERE i.id IS NOT NULL) AS intent_ids
      FROM step AS s
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.gift_dispute_id = s.gift_dispute_id
       AND i.source_revision = s.step
       AND EXISTS (
         SELECT 1 FROM private.accounting_effect_lines AS l
          WHERE l.tenant_id = i.tenant_id
            AND l.posting_intent_id = i.id
            AND l.account_role = 'processor_clearing')
     GROUP BY s.account_id, s.source_id, s.gift_dispute_id, s.taken, s.turn
  )
  SELECT s.gift_dispute_id, COALESCE(m.taken, s.taken), COALESCE(m.turn, s.turn),
         COALESCE(m.account_id, s.account_id), m.id, s.gift_cents,
         COALESCE(s.intent_ids, '{}'::UUID[])
    FROM movement AS m
    FULL JOIN side AS s
      ON s.account_id = m.account_id
     AND s.source_id = m.source_id
     AND s.taken = m.taken
     AND s.turn = m.turn;
$$;
REVOKE ALL ON FUNCTION private.accounting_dispute_moves(UUID, UUID[], TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_dispute_moves(UUID, UUID[], TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_dispute_moves(UUID, UUID[], TEXT[]) IS
  'Which steps of a dispute belong to which movement of the payment processor. A movement takes the money (taken) or gives it back, and turn counts the returns before it, so a second withdrawal has the steps after the first return. A side that only Giving knows has no component_id, one that only the processor knows no gift_dispute_id, and so have two movements of one side in the same turn (AL-3702).';

CREATE FUNCTION private.accounting_payout_members(
  p_tenant_id UUID, p_legal_entity_id UUID, p_account_id UUID, p_payout_id TEXT,
  p_snapshot_revision INTEGER, p_opening_date DATE, p_own_intent_id UUID)
RETURNS TABLE (
  component_id TEXT, net BIGINT, reason TEXT, posting_intent_ids UUID[],
  from_the_opening BOOLEAN)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH zone AS MATERIALIZED (
    SELECT private.accounting_opening_zone(
             p_tenant_id, p_legal_entity_id, p_opening_date) AS name
  ), listed AS MATERIALIZED (
    SELECT t.transaction_id AS id, t.class, t.currency, t.amount_minor AS amount,
           t.fee_minor AS fee, t.net_minor AS net, t.contribution_id, t.reason AS doubt,
           (t.created_at AT TIME ZONE (SELECT z.name FROM zone AS z))::DATE < p_opening_date
             AS early,
           c.source_id, c.payment_intent_id
      FROM pg_catalog.jsonb_to_recordset(private.settlement_payout_composition(
             p_tenant_id, p_account_id, p_payout_id, p_snapshot_revision, NULL, 1000000)
               -> 'transactions') AS t(
             transaction_id TEXT, created_at TIMESTAMPTZ, class TEXT, currency TEXT,
             amount_minor BIGINT, fee_minor BIGINT, net_minor BIGINT, contribution_id UUID,
             reason TEXT)
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = p_account_id
       AND m.payout_id = p_payout_id
       AND m.snapshot_revision = p_snapshot_revision
       AND m.component_id = t.transaction_id
     CROSS JOIN LATERAL (
       SELECT k.source_id, k.payment_intent_id FROM private.settlement_components AS k
        WHERE k.settlement_account_id = p_account_id
          AND k.component_id = m.component_id
          AND k.revision = m.component_revision
       OFFSET 0
     ) AS c
  ), later AS MATERIALIZED (
    SELECT d.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(t.id) AS ids FROM listed AS t WHERE t.early
      ) AS e
     CROSS JOIN LATERAL private.accounting_payments_decided_later(
       p_tenant_id, p_legal_entity_id, p_opening_date, (SELECT z.name FROM zone AS z), e.ids) AS d
     WHERE e.ids IS NOT NULL
       AND d.settlement_account_id = p_account_id
  ), told AS MATERIALIZED (
    SELECT t.*, t.early AND NOT EXISTS (SELECT 1 FROM later AS l WHERE l.id = t.id) AS before
      FROM listed AS t
  ), gift AS MATERIALIZED (
    SELECT g.donation_id AS contribution_id, g.id
      FROM (SELECT DISTINCT t.contribution_id AS id FROM told AS t) AS named
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.donation_id = named.id
       AND g.legal_entity_id = p_legal_entity_id
  ), fallen AS MATERIALIZED (
    SELECT c.source_id
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = p_account_id
       AND c.reporting_category = 'charge_failure'
       AND c.source_id IS NOT NULL
  ), failed AS MATERIALIZED (
    -- A payment that failed after the processor had counted it came and went in one payout.
    -- The gift, if there is one, belongs to another try of the same payment that stands.
    SELECT f.source_id
      FROM (
        SELECT t.source_id, pg_catalog.max(t.payment_intent_id) AS payment_intent_id,
               pg_catalog.max(t.contribution_id::TEXT)::UUID AS contribution_id
          FROM told AS t
         WHERE t.class IN ('charge', 'charge_failure') AND t.source_id IS NOT NULL
         GROUP BY t.source_id
        HAVING pg_catalog.bool_or(t.class = 'charge_failure')
           AND pg_catalog.sum(t.amount) = 0
      ) AS f
     WHERE NOT EXISTS (SELECT 1 FROM gift AS g WHERE g.contribution_id = f.contribution_id)
        OR EXISTS (
          SELECT 1 FROM private.settlement_components AS c
           WHERE c.settlement_account_id = p_account_id
             AND c.payment_intent_id = f.payment_intent_id
             AND c.reporting_category = 'charge'
             AND c.source_id <> f.source_id
             AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
  ), never AS MATERIALIZED (
    -- A payment that was given back before anyone posted it never was a gift. When the books
    -- opened in between, they hold its money and nothing that takes it out.
    SELECT t.contribution_id, pg_catalog.bool_or(t.before) AS crosses
      FROM told AS t
     WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure')
       AND t.contribution_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM gift AS g WHERE g.contribution_id = t.contribution_id)
     GROUP BY t.contribution_id
    HAVING pg_catalog.sum(t.amount) = 0
       AND (EXISTS (
              SELECT 1 FROM public.staged_gifts AS s
               WHERE s.tenant_id = p_tenant_id
                 AND s.donation_id = t.contribution_id
                 AND s.status IN ('failed', 'refunded', 'voided'))
            OR EXISTS (
              SELECT 1 FROM public.donations AS d
               WHERE d.tenant_id = p_tenant_id
                 AND d.id = t.contribution_id
                 AND d.status IN ('failed', 'abandoned')))
  ), member AS MATERIALIZED (
    SELECT t.*, g.id AS gift_id,
           (t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure') AND (
              t.source_id IN (SELECT f.source_id FROM failed AS f)
              OR NOT n.crosses)) IS TRUE AS passes,
           n.crosses
      FROM told AS t
      LEFT JOIN gift AS g ON g.contribution_id = t.contribution_id
      LEFT JOIN never AS n ON n.contribution_id = t.contribution_id
  ), disputed AS MATERIALIZED (
    SELECT v.component_id AS id, v.gift_dispute_id, v.gift_cents, v.posting_intent_ids
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT t.source_id) AS ids
          FROM told AS t
         WHERE t.class IN ('dispute', 'dispute_reversal')
      ) AS d
     CROSS JOIN LATERAL private.accounting_dispute_moves(
       p_tenant_id, ARRAY[p_account_id], d.ids) AS v
     WHERE d.ids IS NOT NULL
  ), booked AS (
    SELECT m.id, i.id AS intent_id, FALSE AS of_the_cost
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = m.gift_id
       AND i.source_event = 'gift_posted'
     WHERE m.class = 'charge' AND NOT m.passes
    UNION ALL
    SELECT m.id, i.id, FALSE
      FROM member AS m
     CROSS JOIN LATERAL (VALUES
       ('refund', 'refund', 'refund_reversal'),
       ('refund_failure', 'refund_returned', 'refund_reinstatement')
     ) AS k(class, event, entry_kind)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = m.gift_id
       AND i.source_event = k.event
       AND i.source_fact_id
         = private.accounting_refund_fact_id(m.gift_id, m.source_id, k.entry_kind)
     WHERE m.class = k.class AND NOT m.passes
    UNION ALL
    SELECT m.id, i.id, TRUE
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = p_account_id
       AND i.component_id = m.id
    UNION ALL
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN private.processor_payouts AS p
        ON p.settlement_account_id = p_account_id
       AND p.failure_balance_transaction_id = m.id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = p_account_id
       AND i.payout_id = p.payout_id
       AND i.source_revision = p.revision
       AND i.source_event = 'payout_returned'
     WHERE m.class = 'payout_reversal'
    UNION ALL
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN disputed AS v ON v.id = m.id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.id = ANY (v.posting_intent_ids)
       AND i.posted_gift_id = m.gift_id
  ), brought AS (
    SELECT b.id, pg_catalog.array_agg(b.intent_id) AS intent_ids,
           pg_catalog.count(*) FILTER (WHERE NOT b.of_the_cost) AS facts,
           pg_catalog.sum(l.amount) FILTER (WHERE NOT b.of_the_cost) AS amount,
           pg_catalog.sum(l.amount) FILTER (WHERE b.of_the_cost) AS cost,
           pg_catalog.bool_or(EXISTS (
             SELECT 1 FROM private.accounting_payout_sources AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.posting_intent_id = b.intent_id
                AND s.payout_intent_id IS DISTINCT FROM p_own_intent_id)) AS taken
      FROM booked AS b
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(COALESCE(e.debit_amount, -e.credit_amount)) AS amount
         FROM private.accounting_effect_lines AS e
        WHERE e.tenant_id = p_tenant_id
          AND e.posting_intent_id = b.intent_id
          AND e.account_role = 'processor_clearing'
       OFFSET 0
     ) AS l
     GROUP BY b.id
  ), judged AS (
    SELECT m.*, COALESCE(b.intent_ids, '{}'::UUID[]) AS intent_ids, COALESCE(b.facts, 0) AS facts,
           COALESCE(b.taken, m.before AND EXISTS (
             SELECT 1 FROM private.settlement_snapshot_members AS o
               JOIN private.accounting_posting_intents AS i
                 ON i.tenant_id = p_tenant_id
                AND i.settlement_account_id = p_account_id
                AND i.payout_id = o.payout_id
                AND i.source_event = 'payout_left'
                AND i.snapshot_revision = o.snapshot_revision
              WHERE o.settlement_account_id = p_account_id
                AND o.component_id = m.id
                AND i.id IS DISTINCT FROM p_own_intent_id)) AS taken,
           m.before AND b.id IS NULL AND m.currency = 'usd' AS in_the_opening,
           COALESCE(b.amount, 0) = CASE WHEN m.passes OR m.class IN ('provider_fee', 'tax') THEN 0
             ELSE m.amount END AS amount_agrees,
           COALESCE(b.cost, 0) = CASE WHEN m.class IN ('provider_fee', 'tax') THEN m.net
             ELSE -m.fee END AS cost_agrees
      FROM member AS m
      LEFT JOIN brought AS b ON b.id = m.id
  )
  SELECT j.id, j.net,
         CASE
           WHEN j.taken THEN 'already_taken'
           WHEN j.currency <> 'usd' THEN 'other_currency'
           WHEN j.in_the_opening THEN CASE WHEN j.doubt = 'repeated' THEN j.doubt END
           WHEN j.class IS NOT NULL AND j.amount_agrees AND j.cost_agrees
             AND (j.passes OR (j.doubt IN ('payment_failed', 'identity_differs', 'repeated',
                                           'not_in_giving')) IS NOT TRUE) THEN NULL
           WHEN j.before OR j.crosses THEN 'before_the_opening'
           WHEN (j.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                             'dispute_reversal', 'provider_fee', 'tax', 'payout_reversal'))
             IS NOT TRUE THEN 'movement_not_ready'
           WHEN NOT j.passes AND j.doubt IN ('payment_failed', 'identity_differs', 'repeated',
                                             'not_in_giving') THEN j.doubt
           WHEN j.amount_agrees THEN 'cost_not_released'
           WHEN j.class = 'payout_reversal' THEN 'payout_not_released'
           WHEN j.gift_id IS NULL THEN 'gift_not_posted'
           WHEN j.class IN ('dispute', 'dispute_reversal') THEN
             COALESCE((
               SELECT CASE WHEN j.facts > 0 OR v.gift_cents = 0 THEN 'dispute_above_gift'
                        ELSE 'dispute_not_released' END
                 FROM disputed AS v
                WHERE v.id = j.id AND v.gift_dispute_id IS NOT NULL), 'not_in_giving')
           WHEN j.facts > 0 THEN 'amount_differs'
           WHEN j.class = 'charge' THEN 'gift_not_released'
           ELSE 'refund_not_released'
         END,
         j.intent_ids, j.in_the_opening
    FROM judged AS j;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID) IS
  'Each movement of a payout''s kept list with the booked gift, refund, steps of a dispute, cost or returned payout that it is, or the reason why the books can''t let it go yet. from_the_opening: no entry holds it, because the opening balances do. p_own_intent_id is the payout''s own intent once it is stored (AL-3702).';

CREATE FUNCTION private.accounting_payout_detail(
  p_tenant_id UUID, p_legal_entity_id UUID, p_account_id UUID, p_payout_id TEXT,
  p_snapshot_revision INTEGER, p_opening_date DATE, p_own_intent_id UUID,
  OUT waits JSONB, OUT shares JSONB, OUT sources JSONB, OUT opening BIGINT,
  OUT member_count BIGINT)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH member AS MATERIALIZED (
    SELECT m.*
      FROM private.accounting_payout_members(
        p_tenant_id, p_legal_entity_id, p_account_id, p_payout_id, p_snapshot_revision,
        p_opening_date, p_own_intent_id) AS m
  ), source AS MATERIALIZED (
    SELECT m.component_id, i.id AS intent_id
      FROM member AS m
     CROSS JOIN LATERAL pg_catalog.unnest(m.posting_intent_ids) AS i(id)
  ), share AS MATERIALIZED (
    SELECT l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT AS amount
      FROM source AS s
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posting_intent_id = s.intent_id
       AND l.account_role = 'processor_clearing'
     GROUP BY l.fund_id
  )
  SELECT (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'reason', w.reason, 'count', w.count, 'amount', w.amount)
                   ORDER BY w.reason COLLATE "C"), '[]'::JSONB)
            FROM (
              SELECT m.reason, pg_catalog.count(*) AS count, pg_catalog.sum(m.net) AS amount
                FROM member AS m
               WHERE m.reason IS NOT NULL
               GROUP BY m.reason
            ) AS w),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object('fund_id', s.fund_id, 'amount', s.amount)
                   ORDER BY s.fund_id), '[]'::JSONB)
            FROM share AS s WHERE s.amount <> 0),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'component_id', s.component_id, 'posting_intent_id', s.intent_id)
                   ORDER BY s.intent_id), '[]'::JSONB)
            FROM source AS s),
         (SELECT pg_catalog.sum(m.net)::BIGINT FROM member AS m WHERE m.from_the_opening),
         (SELECT pg_catalog.count(*) FROM member);
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_detail(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_detail(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_detail(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID) IS
  'What a payout takes from each Fund''s money at the processor by the entries of its movements, what all of it that no entry holds takes from the opening balances, and what it still waits for (AL-3702).';

CREATE FUNCTION private.accounting_payout_sources_sha256(p_sources JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           COALESCE(pg_catalog.string_agg(
             (s.source ->> 'component_id') || '/' || (s.source ->> 'posting_intent_id'), E'\n'
             ORDER BY s.source ->> 'posting_intent_id' COLLATE "C"), ''), 'UTF8')), 'hex')
    FROM pg_catalog.jsonb_array_elements(p_sources) AS s(source);
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_sources_sha256(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_sources_sha256(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_sources_sha256(JSONB) IS
  'The digest of the booked facts that a payout takes, for the text of its intent (AL-3702).';

CREATE FUNCTION private.accounting_payout_shares(p_tenant_id UUID, p_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fund_id', l.fund_id, 'amount', COALESCE(l.debit_amount, -l.credit_amount))
           ORDER BY l.fund_id), '[]'::JSONB)
    FROM private.accounting_effect_lines AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.posting_intent_id = p_intent_id
     AND l.ordinal % 2 = 1;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_shares(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_shares(UUID, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_shares(UUID, UUID) IS
  'The share of each Fund in a booked step of a payout, from the first line of each pair (AL-3702).';

CREATE FUNCTION private.accounting_payout_first_step(
  p_tenant_id UUID, p_settlement_account_id UUID, p_payout_id TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.id
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.settlement_account_id = p_settlement_account_id
     AND i.payout_id = p_payout_id
     AND (i.source_event = 'payout_left'
       OR i.source_event = 'payout_arrived' AND i.payout_intent_id IS NULL);
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_first_step(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_first_step(UUID, UUID, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_first_step(UUID, UUID, TEXT) IS
  'The booked step that says how a payout is shared by Fund: that it left, or its arrival when it had left before the books opened (AL-3702).';

CREATE FUNCTION private.accounting_shares_total(p_shares JSONB)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.sum((s.share ->> 'amount')::BIGINT), 0)::BIGINT
    FROM pg_catalog.jsonb_array_elements(p_shares) AS s(share);
$$;
REVOKE ALL ON FUNCTION private.accounting_shares_total(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_shares_total(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_shares_total(JSONB) IS
  'What the shares of the Funds in a payout add up to (AL-3702).';

CREATE FUNCTION private.accounting_shares_joined(
  p_shares JSONB, p_others JSONB, p_times INTEGER)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', t.fund_id, 'amount', t.amount)
           ORDER BY t.fund_id), '[]'::JSONB)
    FROM (
      SELECT (s.share ->> 'fund_id')::UUID AS fund_id,
             pg_catalog.sum(s.times * (s.share ->> 'amount')::BIGINT)::BIGINT AS amount
        FROM (
          SELECT 1 AS times, o.share FROM pg_catalog.jsonb_array_elements(p_shares) AS o(share)
          UNION ALL
          SELECT p_times, o.share FROM pg_catalog.jsonb_array_elements(p_others) AS o(share)
        ) AS s
       GROUP BY 1
    ) AS t
   WHERE t.amount <> 0;
$$;
REVOKE ALL ON FUNCTION private.accounting_shares_joined(JSONB, JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_shares_joined(JSONB, JSONB, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_shares_joined(JSONB, JSONB, INTEGER) IS
  'Shares by Fund plus p_times other shares by Fund, without the Funds that end at nothing (AL-3702).';

CREATE FUNCTION private.accounting_opening_shares(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_account_role TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', t.fund_id, 'amount', t.amount)
           ORDER BY t.fund_id), '[]'::JSONB)
    FROM (
      SELECT l.fund_id,
             pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT AS amount
        FROM private.accounting_entries AS e
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.origin = 'opening'
         AND l.account_role = p_account_role
       GROUP BY l.fund_id
    ) AS t
   WHERE t.amount <> 0;
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_shares(UUID, UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_shares(UUID, UUID, BIGINT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_shares(UUID, UUID, BIGINT, TEXT) IS
  'What the opening balances hold on one account by Fund (AL-3702).';

CREATE FUNCTION private.native_opening_at_processor(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE)
RETURNS JSONB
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
  v_accounts UUID[];
  v_read BOOLEAN;
  v_amount BIGINT;
  v_undecided BIGINT;
  v_on_its_way BIGINT;
  v_payouts BIGINT;
BEGIN
  SELECT pg_catalog.array_agg(a.id),
         pg_catalog.bool_and((
           a.complete_until >= t.opens_at AND a.payouts_complete_until >= t.opens_at) IS TRUE)
    INTO v_accounts, v_read
    FROM private.settlement_accounts AS a
   CROSS JOIN (
     SELECT p_opening_date::TIMESTAMP AT TIME ZONE v_opening_zone AS opens_at
   ) AS t
   WHERE a.tenant_id = p_tenant_id
     AND a.legal_entity_id = p_legal_entity_id
     AND (a.livemode OR private.accounting_environment() IN ('disposable', 'shared'));

  IF v_accounts IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_read THEN
    SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

    WITH newest AS (
      SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
             c.settlement_account_id AS account_id, c.component_id AS id, c.net, c.currency,
             c.provider_created_at AS created_at
        FROM private.settlement_components AS c
       WHERE c.settlement_account_id = ANY (v_accounts)
       ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                c.revision DESC
    )
    SELECT COALESCE(pg_catalog.sum(n.net) FILTER (WHERE d.component_id IS NULL), 0),
           COALESCE(pg_catalog.sum(n.net) FILTER (WHERE d.component_id IS NOT NULL), 0)
      INTO v_amount, v_undecided
      FROM newest AS n
      LEFT JOIN private.accounting_payments_decided_later(
             p_tenant_id, p_legal_entity_id, p_opening_date, v_opening_zone, NULL) AS d
        ON d.settlement_account_id = n.account_id AND d.component_id = n.id
     WHERE n.currency = 'usd'
       AND (n.created_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date;

    SELECT COALESCE(pg_catalog.sum((n.payout).amount), 0), pg_catalog.count(*)
      INTO v_on_its_way, v_payouts
      FROM (
        SELECT DISTINCT ON (p.settlement_account_id, p.payout_id) p AS payout
          FROM private.processor_payouts AS p
         WHERE p.settlement_account_id = ANY (v_accounts)
         ORDER BY p.settlement_account_id, p.payout_id, p.revision DESC
      ) AS n
     CROSS JOIN LATERAL private.accounting_payout_days(
             n.payout, v_zone, v_opening_zone, p_opening_date) AS d
     WHERE (n.payout).currency = 'usd'
       AND d.left_before AND NOT d.arrived_before AND NOT d.returned_before;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'read', v_read, 'amount', v_amount, 'undecided', v_undecided,
    'on_its_way', v_on_its_way, 'payouts', v_payouts);
END;
$$;
REVOKE ALL ON FUNCTION private.native_opening_at_processor(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_opening_at_processor(UUID, UUID, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.native_opening_at_processor(UUID, UUID, DATE) IS
  'What the payment processor''s own records say it held for the entity when the books open, without payments that were still undecided, and what it had sent that hadn''t arrived. read is false until every account is read up to that moment; NULL without an account (AL-3702).';

CREATE FUNCTION private.accounting_opening_rest(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_account_role TEXT,
  p_before_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH own AS (
    SELECT g.release_id, g.ordinal
      FROM private.accounting_release_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.posting_intent_id = p_before_intent_id
  ), taker AS MATERIALIZED (
    SELECT i.id
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_release_gifts AS g
        ON g.tenant_id = i.tenant_id AND g.posting_intent_id = i.id
      JOIN private.accounting_releases AS r
        ON r.tenant_id = g.tenant_id AND r.id = g.release_id
      LEFT JOIN own AS o ON o.release_id = g.release_id
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.opening_amount IS NOT NULL
       AND (i.source_event = 'payout_left') = (p_account_role = 'processor_clearing')
       AND r.native_preparation = p_native_preparation
       AND (o.release_id IS NULL OR g.ordinal < o.ordinal)
  ), taken AS (
    -- What a step moved on, less what of it other entries had brought.
    SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM taker AS t
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posting_intent_id = t.id AND l.ordinal % 2 = 1
    UNION ALL
    SELECT l.fund_id, COALESCE(l.credit_amount, -l.debit_amount)
      FROM taker AS t
      JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = p_tenant_id AND s.payout_intent_id = t.id
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posting_intent_id = s.posting_intent_id
       AND l.account_role = 'processor_clearing'
  )
  SELECT private.accounting_shares_joined(
           private.accounting_opening_shares(
             p_tenant_id, p_legal_entity_id, p_native_preparation, p_account_role),
           COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'fund_id', k.fund_id, 'amount', k.amount))
               FROM (
                 SELECT t.fund_id, pg_catalog.sum(t.amount) AS amount
                   FROM taken AS t GROUP BY t.fund_id
               ) AS k), '[]'::JSONB),
           -1);
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_rest(UUID, UUID, BIGINT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_rest(UUID, UUID, BIGINT, TEXT, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_rest(UUID, UUID, BIGINT, TEXT, UUID) IS
  'What payouts have left of the money that the opening balances hold at the processor, or on its way, by Fund. p_before_intent_id: before that step of a payout (AL-3702).';

CREATE FUNCTION private.accounting_opening_part(p_rest JSONB, p_held JSONB, p_amount BIGINT)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH side AS (
    -- The side of the line as a whole, and the side of this amount.
    SELECT CASE WHEN private.accounting_shares_total(p_held) < 0 THEN -1 ELSE 1 END AS line,
           pg_catalog.sign(p_amount)::BIGINT AS own
  ), fund AS (
    SELECT s.share ->> 'fund_id' AS id,
           pg_catalog.sum((s.share ->> 'amount')::BIGINT) FILTER (WHERE s.of_the_rest) AS rest,
           pg_catalog.sum((s.share ->> 'amount')::BIGINT) FILTER (WHERE NOT s.of_the_rest) AS held
      FROM (
        SELECT r.share, TRUE AS of_the_rest FROM pg_catalog.jsonb_array_elements(p_rest) AS r(share)
        UNION ALL
        SELECT h.share, FALSE FROM pg_catalog.jsonb_array_elements(p_held) AS h(share)
      ) AS s
     GROUP BY s.share ->> 'fund_id'
  ), weight AS MATERIALIZED (
    SELECT f.id, w.place, w.weight::BIGINT,
           pg_catalog.sum(w.weight) OVER (PARTITION BY w.place) AS whole
      FROM fund AS f
     CROSS JOIN side AS s
     CROSS JOIN LATERAL (VALUES
       (1, GREATEST(s.own * f.rest, 0)),
       (2, CASE WHEN s.own <> s.line THEN GREATEST(s.line * f.held, 0) END)
     ) AS w(place, weight)
     WHERE w.weight > 0
  ), chosen AS (
    SELECT pg_catalog.min(w.place) AS place
      FROM weight AS w
     WHERE w.place = 2 OR w.whole >= pg_catalog.abs(p_amount)
  )
  SELECT CASE
    WHEN p_amount = private.accounting_shares_total(p_rest) THEN p_rest
    WHEN p_amount = 0 THEN '[]'::JSONB
    ELSE (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', k.id, 'amount', pg_catalog.sign(p_amount)::BIGINT * k.part)
               ORDER BY k.id) FILTER (WHERE k.part <> 0)
        FROM (
          SELECT w.id, d.parts[pg_catalog.row_number() OVER (ORDER BY w.id)] AS part
            FROM weight AS w
            JOIN chosen AS c ON c.place = w.place
           CROSS JOIN (
             SELECT private.split_by_weight(
                      pg_catalog.abs(p_amount), pg_catalog.array_agg(g.weight ORDER BY g.id)) AS parts
               FROM weight AS g
               JOIN chosen AS c ON c.place = g.place
           ) AS d
        ) AS k)
  END;
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_part(JSONB, JSONB, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_part(JSONB, JSONB, BIGINT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_part(JSONB, JSONB, BIGINT) IS
  'What each Fund has in an amount that comes out of a line of the opening balances: p_rest is what is left of the line, p_held what it held at first. All that is left goes out as it is; less than that in proportion to the Funds on its side. An amount against the side of the line that its own side can''t bear raises the others in proportion to what they held at first. NULL when the line holds less (AL-3702).';

CREATE FUNCTION private.payout_bank_account(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_account_id UUID,
  p_destination_id TEXT, OUT link_revision BIGINT, OUT bank_account_id UUID, OUT account_id UUID,
  OUT problem TEXT)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT k.revision, k.bank_account_id, a.account_id,
         CASE
           WHEN p_destination_id IS NULL THEN 'destination_missing'
           WHEN k.bank_account_id IS NULL THEN 'destination_not_linked'
           WHEN a.account_id IS NULL THEN 'bank_not_in_books'
           WHEN a.retired_at IS NOT NULL THEN 'bank_account_retired'
         END
    FROM (SELECT 1) AS asked
    LEFT JOIN LATERAL (
      SELECT o.revision, o.bank_account_id
        FROM private.payout_destination_links AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.legal_entity_id = p_legal_entity_id
         AND o.settlement_account_id = p_account_id
         AND o.destination_id = p_destination_id
       ORDER BY o.revision DESC
       LIMIT 1
    ) AS k ON TRUE
    LEFT JOIN LATERAL (
      SELECT o.account_id, o.native_preparation
        FROM private.bank_ledger_links AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.bank_account_id = k.bank_account_id
       ORDER BY o.revision DESC
       LIMIT 1
    ) AS b ON TRUE
    LEFT JOIN private.accounting_accounts AS a
      ON a.tenant_id = p_tenant_id
     AND a.legal_entity_id = p_legal_entity_id
     AND a.native_preparation = p_native_preparation
     AND b.native_preparation = p_native_preparation
     AND a.account_id = b.account_id;
$$;
REVOKE ALL ON FUNCTION private.payout_bank_account(UUID, UUID, BIGINT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payout_bank_account(UUID, UUID, BIGINT, UUID, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.payout_bank_account(UUID, UUID, BIGINT, UUID, TEXT) IS
  'The bank account that a destination of the processor''s payouts is, and its account in the books, or what a person has to say first (AL-3702).';

CREATE FUNCTION private.accounting_payout_days(
  p_payout private.processor_payouts, p_zone TEXT, p_opening_zone TEXT, p_opening_date DATE,
  OUT left_on DATE, OUT arrived_on DATE, OUT returned_on DATE,
  OUT left_before BOOLEAN, OUT arrived_before BOOLEAN, OUT returned_before BOOLEAN)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH moment AS (
    SELECT COALESCE((
             SELECT c.provider_created_at FROM private.settlement_components AS c
              WHERE c.settlement_account_id = (p_payout).settlement_account_id
                AND c.component_id = (p_payout).balance_transaction_id
              ORDER BY c.revision LIMIT 1), (p_payout).provider_created_at) AS left_at,
           ((p_payout).arrival_date AT TIME ZONE 'UTC')::DATE AS arrives_on,
           (SELECT c.provider_created_at FROM private.settlement_components AS c
             WHERE c.settlement_account_id = (p_payout).settlement_account_id
               AND c.component_id = (p_payout).failure_balance_transaction_id
             ORDER BY c.revision LIMIT 1) AS returned_at
  ), side AS (
    SELECT m.*, (m.left_at AT TIME ZONE p_opening_zone)::DATE < p_opening_date AS left_early,
           (m.returned_at AT TIME ZONE p_opening_zone)::DATE < p_opening_date AS returned_early
      FROM moment AS m
  ), day AS (
    -- On the side of the opening where the zone of the opening sees it.
    SELECT s.*, CASE WHEN s.left_early
             THEN LEAST((s.left_at AT TIME ZONE p_zone)::DATE, p_opening_date - 1)
             ELSE GREATEST((s.left_at AT TIME ZONE p_zone)::DATE, p_opening_date) END AS left_day,
           CASE WHEN s.returned_early
             THEN LEAST((s.returned_at AT TIME ZONE p_zone)::DATE, p_opening_date - 1)
             ELSE GREATEST((s.returned_at AT TIME ZONE p_zone)::DATE, p_opening_date) END
             AS returned_day
      FROM side AS s
  )
  SELECT d.left_day, GREATEST(d.arrives_on, d.left_day),
         CASE WHEN d.returned_at IS NOT NULL THEN GREATEST(d.returned_day, d.left_day) END,
         d.left_early, d.left_early AND d.arrives_on < p_opening_date,
         d.left_early AND d.returned_early IS TRUE
    FROM day AS d;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_days(private.processor_payouts, TEXT, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_days(private.processor_payouts, TEXT, TEXT, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_days(private.processor_payouts, TEXT, TEXT, DATE) IS
  'The days on which a payout left the processor, arrived as the processor says, and came back, and whether each was before the opening of the books (AL-3702).';

-- One row per step of a payout that the books don't hold yet. Whether a step can be booked is
-- asked for the steps of one page only, because it reads every movement of the payout.
CREATE FUNCTION private.accounting_payouts_open(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE, p_fact_ids UUID[],
  p_after_fact_id UUID)
RETURNS TABLE (
  fact_id UUID,
  settlement_account_id UUID,
  payout_id TEXT,
  revision INTEGER,
  event TEXT,
  own_day DATE,
  happened_on DATE,
  recorded_on DATE,
  kept_out TEXT,
  opening_role TEXT,
  place BIGINT,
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
    SELECT DISTINCT ON (p.settlement_account_id, p.payout_id)
           p AS payout, a.livemode OR v_test_counts AS counts
      FROM private.settlement_accounts AS a
      JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
     ORDER BY p.settlement_account_id, p.payout_id, p.revision DESC
  ), held AS MATERIALIZED (
    SELECT i.settlement_account_id AS account_id, i.payout_id AS payout,
           pg_catalog.max(i.accounting_date) FILTER (WHERE i.source_event = 'payout_left') AS left_on,
           pg_catalog.max(i.accounting_date) FILTER (WHERE i.source_event = 'payout_arrived') AS arrived_on,
           pg_catalog.max(i.accounting_date) FILTER (WHERE i.source_event = 'payout_returned') AS returned_on
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.payout_id IS NOT NULL
     GROUP BY 1, 2
  ), step AS MATERIALIZED (
    SELECT private.accounting_payout_fact_id(
             (n.payout).settlement_account_id, (n.payout).payout_id, s.event) AS id,
           (n.payout).settlement_account_id AS account_id, (n.payout).payout_id AS payout_id,
           (n.payout).revision AS version, (n.payout).provider_created_at AS created_at,
           (n.payout).currency AS currency, n.counts, s.event, s.step, s.open, s.day, s.early,
           CASE WHEN d.left_before AND NOT s.early THEN
             CASE WHEN d.arrived_before THEN 'bank' ELSE 'payout_in_transit' END
           END AS opening_role,
           ((n.payout).recorded_at AT TIME ZONE v_zone)::DATE AS known_on,
           GREATEST(s.day, s.not_before) AS due_on
      FROM newest AS n
     CROSS JOIN LATERAL private.accounting_payout_days(
             n.payout, v_zone, v_opening_zone, p_opening_date) AS d
      LEFT JOIN held AS h
        ON h.account_id = (n.payout).settlement_account_id AND h.payout = (n.payout).payout_id
     CROSS JOIN LATERAL (VALUES
       ('payout_left', 1, h.left_on IS NULL, d.left_on, d.left_before, NULL::DATE),
       ('payout_arrived', 2,
        (n.payout).status = 'paid' AND h.arrived_on IS NULL AND h.returned_on IS NULL,
        d.arrived_on, d.arrived_before, h.left_on),
       ('payout_returned', 3,
        (n.payout).status IN ('failed', 'canceled') AND h.returned_on IS NULL,
        COALESCE(d.returned_on, GREATEST(
          ((n.payout).recorded_at AT TIME ZONE v_zone)::DATE, d.left_on)),
        d.returned_before, GREATEST(h.left_on, h.arrived_on))
     ) AS s(event, step, open, day, early, not_before)
  ), after AS MATERIALIZED (
    SELECT s.* FROM step AS s WHERE s.id = p_after_fact_id
  )
  SELECT s.id, s.account_id, s.payout_id, s.version, s.event, s.day, s.due_on, s.known_on,
         CASE WHEN s.counts IS NOT TRUE THEN 'test_payment'
              WHEN s.early THEN 'payout_in_the_opening'
              WHEN s.currency <> 'usd' THEN 'payout_in_other_currency' END,
         s.opening_role,
         pg_catalog.row_number() OVER (
           ORDER BY s.due_on, s.created_at, s.payout_id COLLATE "C", s.account_id, s.step),
         COALESCE((s.due_on, s.created_at, s.payout_id COLLATE "C", s.account_id, s.step)
           > (a.due_on, a.created_at, a.payout_id COLLATE "C", a.account_id, a.step), TRUE)
    FROM step AS s
    LEFT JOIN after AS a ON TRUE
   WHERE s.open
     AND (p_fact_ids IS NULL OR s.id = ANY (p_fact_ids));
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payouts_open(UUID, UUID, DATE, UUID[], UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payouts_open(UUID, UUID, DATE, UUID[], UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payouts_open(UUID, UUID, DATE, UUID[], UUID) IS
  'The steps of the processor''s payouts that the books don''t hold yet, in the order in which they are booked, and why one is never booked. opening_role: where the opening balances hold a payout that had left before them. follows says whether it comes after p_after_fact_id (AL-3702).';

CREATE FUNCTION private.accounting_payout_ids(p_payouts JSONB)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_payouts) = 'object' THEN
    CASE WHEN p_payouts OPERATOR(pg_catalog.-) ARRAY['fact_ids', 'treatment'] = '{}'::JSONB THEN
      private.accounting_cost_ids(
        p_payouts OPERATOR(pg_catalog.-) 'fact_ids'
          || pg_catalog.jsonb_build_object('cost_ids', p_payouts -> 'fact_ids')) END END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_ids(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_ids(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_ids(JSONB) IS
  'The steps of payouts that a request names, or NULL when it isn''t {fact_ids, treatment} with each ID once (AL-3702).';

CREATE FUNCTION private.accounting_payout_content(
  p_facts JSONB, OUT intent TEXT, OUT effect TEXT, OUT coverage TEXT)
RETURNS RECORD
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intent_sha256 TEXT;
BEGIN
  intent := pg_catalog.jsonb_build_object(
    'intent_version', 6,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'currency', 'usd',
    'amount', p_facts -> 'amount',
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'event', p_facts -> 'event',
      'fact_id', p_facts -> 'fact_id',
      'settlement_account_id', p_facts -> 'settlement_account_id',
      'payout_id', p_facts -> 'payout_id',
      'revision', p_facts -> 'revision',
      'evidence_sha256', p_facts -> 'evidence_sha256')
      || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'snapshot_revision', p_facts -> 'snapshot_revision')),
    'payout', pg_catalog.jsonb_build_object(
      'amount', p_facts -> 'payout_amount',
      'follows', p_facts -> 'follows',
      'taken', p_facts -> 'taken',
      'bank', p_facts -> 'bank')
      || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'from_the_opening', p_facts -> 'from_the_opening')),
    'dates', pg_catalog.jsonb_build_object(
      'source_effective_date', p_facts -> 'own_day',
      'asked_date', p_facts -> 'happened_on',
      'discovery_date', p_facts -> 'recorded_on',
      'accounting_date', p_facts -> 'accounting_date',
      'provider_posting_date', p_facts -> 'arrival_date',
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

  -- Two lines for each Fund. Where a Fund's costs were larger than its gifts, the sides turn.
  effect := pg_catalog.jsonb_build_object(
    'builder_version', 6,
    'destination', 'core_ledger',
    'intent_sha256', v_intent_sha256,
    'currency', 'usd',
    'lines', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', 2 * s.place - 2 + l.half,
                 'line_key', l.account_role || ':' || (s.share ->> 'fund_id'),
                 'side', CASE WHEN ((s.share ->> 'amount')::BIGINT > 0) = (l.half = 1)
                   THEN 'debit' ELSE 'credit' END,
                 'amount', pg_catalog.abs((s.share ->> 'amount')::BIGINT),
                 'account_role', l.account_role,
                 'activity', NULL,
                 'purpose', NULL,
                 'fund_id', s.share -> 'fund_id',
                 'missionary_id', NULL,
                 'donor_restriction', NULL,
                 'support_condition', NULL,
                 'expense_function', NULL,
                 'activity_region', NULL)
               || CASE WHEN l.account_role = 'bank' THEN pg_catalog.jsonb_build_object(
                    'account_id', p_facts #> '{bank,account_id}') ELSE '{}'::JSONB END
               ORDER BY s.place, l.half)
        FROM pg_catalog.jsonb_array_elements(p_facts -> 'shares')
               WITH ORDINALITY AS s(share, place)
       CROSS JOIN LATERAL (VALUES
         (1, p_facts ->> 'to_role'),
         (2, p_facts ->> 'from_role')
       ) AS l(half, account_role))
  )::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 5,
    'intent_sha256', v_intent_sha256,
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', 'usd',
    'amount', p_facts -> 'amount',
    'units', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', s.share -> 'fund_id',
                 'amount', pg_catalog.abs((s.share ->> 'amount')::BIGINT),
                 'disposition', 'included',
                 'exclusion_reason', NULL,
                 'covered_by_ordinal', 2 * s.place - 1)
               ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(p_facts -> 'shares')
               WITH ORDINALITY AS s(share, place))
  )::TEXT;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_content(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_content(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_content(JSONB) IS
  'The one compiler for a step of a payout: the texts of its intent, its two lines for each Fund and their coverage (AL-3702).';

CREATE FUNCTION private.accounting_payout_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_month_start DATE,
  p_after_fact_id UUID,
  p_fact_ids UUID[],
  p_treatment TEXT,
  p_reason TEXT,
  OUT blocks JSONB,
  OUT payouts JSONB,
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
  v_rules_problem TEXT;
  v_reason TEXT;
  v_page JSONB;
  v_month RECORD;
  v_step RECORD;
  v_first UUID;
  v_arrived RECORD;
  v_exact RECORD;
  v_snapshot INTEGER;
  v_detail RECORD;
  v_bank RECORD;
  v_kept RECORD;
  v_back RECORD;
  v_state TEXT;
  v_shares JSONB;
  v_taken JSONB;
  v_sources JSONB;
  v_waits JSONB;
  v_bank_facts JSONB;
  v_follows UUID;
  v_from_role TEXT;
  v_to_role TEXT;
  v_date DATE;
  v_until DATE;
  v_lefts JSONB := '{}';
  v_given_back JSONB := '{}';
  v_opening JSONB := '{}';
  v_opening_role TEXT;
  v_opening_amount BIGINT;
  v_part JSONB;
  v_facts JSONB;
  v_text RECORD;
  v_line_total INTEGER := 0;
  v_accounts RECORD;
  v_lines JSONB;
BEGIN
  blocks := '[]';
  payouts := '[]';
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
  v_rules_problem := CASE
    WHEN v_policy.status <> 'confirmed' THEN v_policy.status
    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5', '6', '7')) IS NOT TRUE THEN 'rules_unsupported'
    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_policy.content #> '{choices,native_books,processor_costs}' IS NULL THEN 'cost_fund_missing'
    WHEN v_policy.content ->> 'rules_version' <> '7' THEN 'payout_rules_not_confirmed'
    WHEN (v_policy.content #>> '{events,payout_left,accounting_date}'
            = 'own_day_or_correction_rules'
          AND v_policy.content #>> '{events,payout_arrived,debit}' = 'bank'
          AND v_policy.content #>> '{events,payout_returned,undoes}'
            = 'payout_left') IS NOT TRUE THEN 'rules_unsupported'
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
      FROM private.accounting_payouts_open(
        p_tenant_id, p_legal_entity_id, opening_date, p_fact_ids, p_after_fact_id) AS o
  ), counted AS MATERIALIZED (
    SELECT w.month, pg_catalog.count(*) AS steps
      FROM waiting AS w
     WHERE w.kept_out IS NULL
     GROUP BY w.month
  ), chosen AS MATERIALIZED (
    SELECT COALESCE(pg_catalog.min(c.month) FILTER (WHERE c.month = p_month_start),
                    pg_catalog.min(c.month)) AS month
      FROM counted AS c
  )
  SELECT (SELECT pg_catalog.count(*) FROM waiting AS w
           WHERE w.kept_out = 'payout_in_the_opening' AND w.event <> 'payout_left'),
         (SELECT pg_catalog.count(*) FROM waiting AS w
           WHERE w.kept_out = 'payout_in_other_currency' AND w.event = 'payout_left'),
         (SELECT c.month FROM chosen AS c),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'month_start', c.month,
                     'state', private.native_period_state(
                       p_tenant_id, p_legal_entity_id, native_preparation, c.month),
                     'payouts', c.steps)
                   ORDER BY c.month), '[]'::JSONB)
            FROM counted AS c),
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.place), '[]'::JSONB)
            FROM (
              SELECT w.fact_id, w.settlement_account_id, w.payout_id, w.revision, w.event,
                     w.own_day, w.happened_on, w.recorded_on, w.opening_role, w.place
                FROM waiting AS w
                JOIN chosen AS c ON c.month = w.month
               WHERE w.kept_out IS NULL
                 AND (w.follows OR p_month_start IS DISTINCT FROM c.month)
               ORDER BY w.place
               LIMIT private.accounting_release_limit() + 1
            ) AS p)
    INTO in_the_opening, in_other_currency, month_start, months, v_page;

  IF month_start IS NULL THEN
    RETURN;
  END IF;

  IF pg_catalog.jsonb_array_length(v_page) > private.accounting_release_limit() THEN
    stopped_by := 'payouts';
    v_page := v_page - private.accounting_release_limit();
    next_after := (v_page -> -1 ->> 'fact_id')::UUID;
  END IF;

  -- What the reviewer chose holds for the month they saw.
  SELECT * INTO v_month
    FROM private.accounting_month_decision(
      p_tenant_id, p_legal_entity_id, p_person, native_preparation,
      GREATEST(month_start, opening_date), (
        SELECT pg_catalog.max((g.step ->> 'recorded_on')::DATE)
          FROM pg_catalog.jsonb_array_elements(v_page) AS g(step)),
      'payout', CASE WHEN p_fact_ids IS NOT NULL OR p_month_start = month_start
        THEN p_treatment END, p_reason);
  decision := v_month.decision;
  correction_version := v_month.correction_version;
  period_start := v_month.period_start;
  period_state := v_month.period_state;

  FOR v_step IN
    SELECT g.*, p.amount, p.status, p.evidence_sha256, p.original_payout_id, p.destination_id,
           p.failure_balance_transaction_id, p.failure_code,
           (p.arrival_date AT TIME ZONE 'UTC')::DATE AS arrival_date
      FROM pg_catalog.jsonb_to_recordset(v_page) AS g(
             fact_id UUID, settlement_account_id UUID, payout_id TEXT, revision INTEGER, event TEXT,
             own_day DATE, happened_on DATE, recorded_on DATE, opening_role TEXT, place BIGINT)
      JOIN private.processor_payouts AS p
        ON p.settlement_account_id = g.settlement_account_id
       AND p.payout_id = g.payout_id
       AND p.revision = g.revision
     ORDER BY g.place
  LOOP
    v_reason := NULL;
    v_waits := '[]';
    v_shares := '[]';
    v_sources := '[]';
    v_taken := NULL;
    v_bank_facts := NULL;
    v_until := NULL;
    v_follows := NULL;
    v_snapshot := NULL;
    v_opening_role := NULL;
    v_opening_amount := NULL;
    v_date := COALESCE(v_month.shared_date, v_step.happened_on);
    v_first := private.accounting_payout_first_step(
      p_tenant_id, v_step.settlement_account_id,
      CASE WHEN v_step.event = 'payout_left' THEN v_step.original_payout_id
           ELSE v_step.payout_id END);

    IF v_step.event = 'payout_left' THEN
      v_from_role := 'processor_clearing';
      v_to_role := 'payout_in_transit';

      IF v_step.original_payout_id IS NOT NULL THEN
        SELECT i.source_fact_id INTO v_follows
          FROM private.accounting_posting_intents AS i
         WHERE i.tenant_id = p_tenant_id AND i.id = v_first;

        IF v_first IS NULL THEN
          v_reason := 'original_not_released';
        ELSE
          SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'fund_id', s.share -> 'fund_id',
                     'amount', -(s.share ->> 'amount')::BIGINT)
                   ORDER BY s.place)
            INTO v_shares
            FROM pg_catalog.jsonb_array_elements(
                   private.accounting_payout_shares(p_tenant_id, v_first))
                   WITH ORDINALITY AS s(share, place);
        END IF;
      ELSE
        SELECT * INTO v_exact
          FROM private.settlement_exact_snapshot(v_step.settlement_account_id, v_step.payout_id);

        IF v_exact.state <> 'exact' THEN
          v_reason := 'payout_' || v_exact.state;
        ELSE
          SELECT * INTO v_detail
            FROM private.accounting_payout_detail(
              p_tenant_id, p_legal_entity_id, v_step.settlement_account_id, v_step.payout_id,
              v_exact.snapshot_revision, opening_date, NULL);
          v_waits := v_detail.waits;
          v_shares := v_detail.shares;
          v_sources := v_detail.sources;
          v_taken := pg_catalog.jsonb_build_object(
            'movements', v_detail.member_count,
            'facts', pg_catalog.jsonb_array_length(v_sources),
            'sha256', private.accounting_payout_sources_sha256(v_sources));
          v_snapshot := v_exact.snapshot_revision;
          v_reason := CASE WHEN v_waits <> '[]'::JSONB THEN 'movements_waiting' END;
          v_opening_role := v_from_role;
          v_opening_amount := v_detail.opening;
        END IF;
      END IF;
    ELSE
      v_from_role := 'payout_in_transit';
      v_to_role := CASE v_step.event WHEN 'payout_arrived' THEN 'bank' ELSE 'processor_clearing' END;
      v_follows := private.accounting_payout_fact_id(
        v_step.settlement_account_id, v_step.payout_id, 'payout_left');

      IF v_first IS NOT NULL THEN
        v_shares := private.accounting_payout_shares(p_tenant_id, v_first);

        SELECT i.source_fact_id INTO v_follows
          FROM private.accounting_posting_intents AS i
         WHERE i.tenant_id = p_tenant_id AND i.id = v_first;
      ELSIF pg_catalog.jsonb_exists(v_lefts, v_follows::TEXT) THEN
        v_shares := v_lefts -> v_follows::TEXT;
      ELSIF v_step.opening_role = 'payout_in_transit' THEN
        -- It had left before the books opened, so nothing is booked before this step.
        v_follows := NULL;
        v_opening_role := v_step.opening_role;
        v_opening_amount := v_step.amount;
      ELSE
        v_reason := CASE WHEN v_step.opening_role IS NOT NULL THEN 'payout_crosses_the_opening'
          ELSE 'payout_not_left' END;
      END IF;

      IF v_step.event = 'payout_arrived' THEN
        SELECT * INTO v_bank
          FROM private.payout_bank_account(
            p_tenant_id, p_legal_entity_id, native_preparation, v_step.settlement_account_id,
            v_step.destination_id);
        v_reason := COALESCE(v_reason, v_bank.problem);
        v_bank_facts := pg_catalog.jsonb_build_object(
          'destination_id', v_step.destination_id,
          'link_revision', v_bank.link_revision,
          'bank_account_id', v_bank.bank_account_id,
          'account_id', v_bank.account_id);
      ELSE
        SELECT c.amount, c.fee INTO v_back
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = v_step.settlement_account_id
           AND c.component_id = v_step.failure_balance_transaction_id
         ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC
         LIMIT 1;

        -- Where the money stands by now: on its way, or at the bank it had reached.
        SELECT i.intent_content::JSONB #> '{payout,bank}' AS bank, a.retired_at IS NOT NULL AS retired
          INTO v_arrived
          FROM private.accounting_posting_intents AS i
          LEFT JOIN private.accounting_accounts AS a
            ON a.tenant_id = i.tenant_id
           AND a.account_id = (i.intent_content::JSONB #>> '{payout,bank,account_id}')::UUID
         WHERE i.tenant_id = p_tenant_id
           AND i.settlement_account_id = v_step.settlement_account_id
           AND i.payout_id = v_step.payout_id
           AND i.source_event = 'payout_arrived';

        IF v_arrived.bank IS NOT NULL THEN
          v_from_role := 'bank';
          v_bank_facts := v_arrived.bank;
        END IF;

        -- A retired account gives back only what it still holds for each Fund, after the
        -- returns before this one.

        v_reason := COALESCE(v_reason, CASE
          WHEN v_back.amount IS NULL THEN 'return_not_read'
          WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
          WHEN v_arrived.retired AND EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share)
             CROSS JOIN LATERAL (
               SELECT COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)), 0)
                      - COALESCE((v_given_back #>> ARRAY[
                          v_bank_facts ->> 'account_id', s.share ->> 'fund_id'])::BIGINT, 0) AS cents
                 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = p_tenant_id
                  AND l.account_id = (v_bank_facts ->> 'account_id')::UUID
                  AND l.fund_id = (s.share ->> 'fund_id')::UUID
             ) AS held
             WHERE (s.share ->> 'amount')::BIGINT
                     NOT BETWEEN LEAST(held.cents, 0) AND GREATEST(held.cents, 0)
          ) THEN 'bank_money_moved' END);
      END IF;
    END IF;

    IF v_opening_amount IS NOT NULL AND v_reason IS NULL THEN
      IF NOT pg_catalog.jsonb_exists(v_opening, v_opening_role) THEN
        v_opening := v_opening || pg_catalog.jsonb_build_object(
          v_opening_role, private.accounting_opening_rest(
            p_tenant_id, p_legal_entity_id, native_preparation, v_opening_role, NULL));
      END IF;

      v_part := private.accounting_opening_part(
        v_opening -> v_opening_role, private.accounting_opening_shares(
          p_tenant_id, p_legal_entity_id, native_preparation, v_opening_role),
        v_opening_amount);

      IF v_part IS NULL THEN
        v_reason := 'opening_holds_less';
      ELSE
        v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
      END IF;
    END IF;

    v_reason := COALESCE(v_reason, CASE
      WHEN v_shares = '[]'::JSONB
        OR private.accounting_shares_total(v_shares) <> v_step.amount THEN 'amount_differs'
      WHEN pg_catalog.jsonb_array_length(v_shares) > 500 THEN 'too_many_funds' END);

    IF v_reason IS NULL AND 'bank' IN (v_from_role, v_to_role) AND decision ->> 'state' = 'ready' THEN
      SELECT r.end_date INTO v_kept
        FROM private.reconciled_balance_problem(
          p_tenant_id, v_date, pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'account_id', v_bank_facts -> 'account_id',
            'debit_amount', v_step.amount))) AS r;

      IF FOUND THEN
        v_reason := 'bank_balance_reconciled';
        v_until := v_kept.end_date;
      END IF;
    END IF;

    IF v_reason IS NOT NULL THEN
      v_state := 'waits';
    ELSIF decision ->> 'state' <> 'ready' THEN
      v_state := decision ->> 'state';
      v_reason := decision ->> 'reason';
    ELSIF v_rules_problem IS NOT NULL THEN
      v_state := 'held';
    ELSE
      v_state := 'in';
      v_line_total := v_line_total + 2 * pg_catalog.jsonb_array_length(v_shares);

      IF v_line_total > 1000 AND intents <> '[]'::JSONB THEN
        stopped_by := 'lines';
        next_after := (payouts -> -1 ->> 'fact_id')::UUID;
        EXIT;
      END IF;
    END IF;

    v_facts := pg_catalog.jsonb_build_object(
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'fact_id', v_step.fact_id,
      'event', v_step.event,
      'settlement_account_id', v_step.settlement_account_id,
      'payout_id', v_step.payout_id,
      'revision', v_step.revision,
      'evidence_sha256', v_step.evidence_sha256,
      'snapshot_revision', v_snapshot,
      'amount', (
        SELECT COALESCE(pg_catalog.sum(pg_catalog.abs((s.share ->> 'amount')::BIGINT)), 0)
          FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share)),
      'payout_amount', v_step.amount,
      'follows', v_follows,
      'taken', v_taken,
      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
      'shares', v_shares,
      'from_role', v_from_role,
      'to_role', v_to_role,
      'own_day', v_step.own_day,
      'happened_on', v_step.happened_on,
      'recorded_on', v_step.recorded_on,
      'arrival_date', CASE WHEN v_step.event = 'payout_arrived' THEN v_step.arrival_date END,
      'accounting_date', CASE WHEN v_state IN ('in', 'held') THEN v_date END,
      'month_state', period_state,
      'treatment', decision -> 'treatment',
      'correction_rules', v_month.corrections,
      'policy_version', v_policy.policy_version,
      'policy_sha256', v_policy.content_sha256,
      'rules_version', v_policy.content -> 'rules_version');

    payouts := payouts || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'fact_id', v_step.fact_id,
      'payout_id', v_step.payout_id,
      'event', v_step.event,
      'amount', v_step.amount,
      'from_the_opening', v_opening_amount,
      'reverses_payout_id', v_step.original_payout_id,
      'failure_code', v_step.failure_code,
      'state', v_state,
      'reason', v_reason,
      'waits', v_waits,
      'shares', CASE WHEN v_reason IS NULL OR v_state = 'choose'
        THEN private.accounting_funds_named(p_tenant_id, v_shares) ELSE '[]'::JSONB END,
      'bank', CASE WHEN v_bank_facts ->> 'account_id' IS NOT NULL THEN (
        SELECT pg_catalog.jsonb_build_object(
                 'label', b.label, 'last4', b.last4, 'number', a.number, 'name', a.name)
          FROM private.tenant_bank_accounts AS b
          JOIN private.accounting_accounts AS a
            ON a.tenant_id = b.tenant_id
           AND a.account_id = (v_bank_facts ->> 'account_id')::UUID
         WHERE b.tenant_id = p_tenant_id
           AND b.id = (v_bank_facts ->> 'bank_account_id')::UUID) END,
      'destination_id', v_step.destination_id,
      'settlement_account_id', v_step.settlement_account_id,
      'reconciled_until', v_until,
      'arrival_date', v_step.arrival_date,
      'happened_on', v_step.own_day,
      'recorded_on', v_step.recorded_on,
      'accounting_date', v_facts -> 'accounting_date'));

    IF v_state = 'in' THEN
      IF v_opening_amount IS NOT NULL THEN
        v_opening := v_opening || pg_catalog.jsonb_build_object(
          v_opening_role,
          private.accounting_shares_joined(v_opening -> v_opening_role, v_part, -1));
      END IF;

      IF v_step.event = 'payout_left' THEN
        v_lefts := v_lefts || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_shares);
      ELSIF v_step.event = 'payout_returned' AND v_from_role = 'bank' THEN
        v_given_back := v_given_back || pg_catalog.jsonb_build_object(
          v_bank_facts ->> 'account_id', (
            SELECT COALESCE(v_given_back -> (v_bank_facts ->> 'account_id'), '{}'::JSONB)
                   || pg_catalog.jsonb_object_agg(
                        s.share ->> 'fund_id',
                        (s.share ->> 'amount')::BIGINT + COALESCE((v_given_back #>> ARRAY[
                          v_bank_facts ->> 'account_id', s.share ->> 'fund_id'])::BIGINT, 0))
              FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share)));
      END IF;

      SELECT * INTO v_text FROM private.accounting_payout_content(v_facts);

      intents := intents || pg_catalog.jsonb_build_object(
        'fact_id', v_step.fact_id,
        'settlement_account_id', v_step.settlement_account_id,
        'payout_id', v_step.payout_id,
        'revision', v_step.revision,
        'snapshot_revision', v_facts -> 'snapshot_revision',
        'opening_amount', v_opening_amount,
        'follows_payout_id', CASE WHEN v_follows IS NOT NULL
          THEN COALESCE(CASE WHEN v_step.event = 'payout_left' THEN v_step.original_payout_id END,
                        v_step.payout_id) END,
        'event', v_step.event,
        'amount', v_facts -> 'amount',
        'payout_amount', v_step.amount,
        'accounting_date', v_facts -> 'accounting_date',
        'sources', v_sources,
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
           'review_version', 5,
           'holds', 'payouts',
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
           'payouts', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fact_id', i.intent -> 'fact_id',
               'settlement_account_id', i.intent -> 'settlement_account_id',
               'payout_id', i.intent -> 'payout_id',
               'revision', i.intent -> 'revision',
               'snapshot_revision', i.intent -> 'snapshot_revision',
               'event', i.intent -> 'event',
               'amount', i.intent -> 'amount',
               'payout_amount', i.intent -> 'payout_amount',
               'accounting_date', i.intent -> 'accounting_date',
               'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
               'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
             ORDER BY i.place),
           'lines', v_lines,
           'totals', pg_catalog.jsonb_build_object(
             'payouts', pg_catalog.count(*),
             'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT),
             'left', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_left'), 0),
             'arrived', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_arrived'), 0),
             'returned', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_returned'), 0)))::TEXT
    INTO content
    FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place);
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT) IS
  'The next steps of the processor''s payouts of one month, or the ones named, with what a release would record and its text. The review and the command read the same function. A step that can''t be booked says why (AL-3702).';

CREATE FUNCTION private.accounting_store_payout(
  p_tenant_id UUID, p_legal_entity_id UUID, p_policy_version BIGINT, p_policy_sha256 TEXT,
  p_step JSONB, p_command_id UUID)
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
    settlement_account_id, payout_id, source_revision, snapshot_revision, opening_amount,
    payout_intent_id, currency, amount, accounting_date, policy_version, policy_sha256, intent_content,
    intent_sha256, effect_content, effect_sha256, coverage_content, coverage_sha256, command_id
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, p_step ->> 'event',
    (p_step ->> 'fact_id')::UUID, (p_step ->> 'settlement_account_id')::UUID,
    p_step ->> 'payout_id', (p_step ->> 'revision')::INTEGER,
    (p_step ->> 'snapshot_revision')::INTEGER, (p_step ->> 'opening_amount')::BIGINT,
    private.accounting_payout_first_step(
      p_tenant_id, (p_step ->> 'settlement_account_id')::UUID, p_step ->> 'follows_payout_id'),
    'usd', (p_step ->> 'amount')::BIGINT, (p_step ->> 'accounting_date')::DATE,
    p_policy_version, p_policy_sha256,
    p_step ->> 'intent',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_step ->> 'intent', 'UTF8')), 'hex'),
    p_step ->> 'effect',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_step ->> 'effect', 'UTF8')), 'hex'),
    p_step ->> 'coverage',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_step ->> 'coverage', 'UTF8')), 'hex'),
    p_command_id
  )
  RETURNING * INTO v_stored;

  INSERT INTO private.accounting_effect_lines (
    tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, account_id,
    debit_amount, credit_amount, fund_id
  )
  SELECT p_tenant_id, v_stored.id, l.ordinal, l.line_key, v_stored.currency, l.account_role,
         l.account_id, CASE WHEN l.side = 'debit' THEN l.amount END,
         CASE WHEN l.side = 'credit' THEN l.amount END, l.fund_id
    FROM pg_catalog.jsonb_to_recordset(v_stored.effect_content::JSONB -> 'lines') AS l(
      ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT,
      account_id UUID, fund_id UUID);

  INSERT INTO private.accounting_payout_sources (
    tenant_id, payout_intent_id, posting_intent_id, component_id
  )
  SELECT p_tenant_id, v_stored.id, s.posting_intent_id, s.component_id
    FROM pg_catalog.jsonb_to_recordset(p_step -> 'sources') AS s(
      posting_intent_id UUID, component_id TEXT);

  RETURN v_stored.id;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_store_payout(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_payout(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_payout(UUID, UUID, BIGINT, TEXT, JSONB, UUID) IS
  'Stores the intent of one step of a payout, its lines by Fund and the booked facts it takes. The deferred checks prove it against the evidence when the transaction commits (AL-3702).';

CREATE FUNCTION private.accounting_intent_release(p_tenant_id UUID, p_intent_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT g.release_id FROM private.accounting_release_gifts AS g
   WHERE g.tenant_id = p_tenant_id AND g.posting_intent_id = p_intent_id;
$$;
REVOKE ALL ON FUNCTION private.accounting_intent_release(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_intent_release(UUID, UUID) IS
  'The release that booked a fact (AL-3702).';

CREATE FUNCTION private.accounting_payout_complete(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_entered TEXT := COALESCE(pg_catalog.current_setting('app.current_tenant_id', TRUE), '');
  v_intent JSONB := (p_intent).intent_content::JSONB;
  v_books RECORD;
  v_payout private.processor_payouts;
  v_days RECORD;
  v_follows private.accounting_posting_intents;
  v_arrived private.accounting_posting_intents;
  v_detail RECORD;
  v_bank RECORD;
  v_bank_facts JSONB;
  v_shares JSONB;
  v_sources JSONB := '[]';
  v_taken JSONB;
  v_from_role TEXT;
  v_to_role TEXT;
  v_own_day DATE;
  v_day DATE;
  v_release UUID;
  v_step_holds BOOLEAN;
  v_opening_role TEXT;
  v_opening_amount BIGINT;
  v_part JSONB;
  v_text RECORD;
BEGIN
  SELECT p.opening_date, p.preparation, COALESCE(le.tax_time_zone, 'UTC') AS zone,
         private.accounting_opening_zone(
           (p_intent).tenant_id, (p_intent).legal_entity_id, p.opening_date) AS opening_zone
    INTO v_books
    FROM private.accounting_books_state((p_intent).tenant_id, (p_intent).legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = (p_intent).tenant_id
     AND p.legal_entity_id = (p_intent).legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN public.legal_entities AS le
      ON le.tenant_id = (p_intent).tenant_id AND le.id = (p_intent).legal_entity_id;

  SELECT p.* INTO v_payout
    FROM private.processor_payouts AS p
    JOIN private.settlement_accounts AS a
      ON a.id = p.settlement_account_id
     AND a.tenant_id = (p_intent).tenant_id
     AND a.legal_entity_id = (p_intent).legal_entity_id
   WHERE p.settlement_account_id = (p_intent).settlement_account_id
     AND p.payout_id = (p_intent).payout_id
     AND p.revision = (p_intent).source_revision;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT * INTO v_days
    FROM private.accounting_payout_days(
      v_payout, v_books.zone, v_books.opening_zone, v_books.opening_date);

  SELECT i.* INTO v_follows
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.id = (p_intent).payout_intent_id
     AND i.id = private.accounting_payout_first_step(
           (p_intent).tenant_id, (p_intent).settlement_account_id,
           CASE WHEN (p_intent).source_event = 'payout_left'
             THEN v_payout.original_payout_id ELSE v_payout.payout_id END);

  SELECT i.* INTO v_arrived
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.settlement_account_id = (p_intent).settlement_account_id
     AND i.payout_id = (p_intent).payout_id
     AND i.source_event = 'payout_arrived';

  IF (p_intent).source_event = 'payout_left' THEN
    v_from_role := 'processor_clearing';
    v_to_role := 'payout_in_transit';
    v_own_day := v_days.left_on;
    v_day := v_own_day;
    v_step_holds := NOT v_days.left_before;

    IF v_payout.original_payout_id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', s.share -> 'fund_id', 'amount', -(s.share ->> 'amount')::BIGINT)
               ORDER BY s.place)
        INTO v_shares
        FROM pg_catalog.jsonb_array_elements(
               private.accounting_payout_shares((p_intent).tenant_id, v_follows.id))
               WITH ORDINALITY AS s(share, place);
      v_step_holds := v_step_holds AND v_follows.id IS NOT NULL;
    ELSE
      -- The kept list is read for the entered tenant only. A commit can come after the call that
      -- entered it, so the check enters the tenant of its own row and puts back what was there.
      PERFORM pg_catalog.set_config(
        'app.current_tenant_id', (p_intent).tenant_id::TEXT, TRUE);
      SELECT * INTO v_detail
        FROM private.accounting_payout_detail(
          (p_intent).tenant_id, (p_intent).legal_entity_id, (p_intent).settlement_account_id,
          (p_intent).payout_id, (p_intent).snapshot_revision, v_books.opening_date,
          (p_intent).id);
      PERFORM pg_catalog.set_config('app.current_tenant_id', v_entered, TRUE);
      v_shares := v_detail.shares;
      v_sources := v_detail.sources;
      v_opening_role := v_from_role;
      v_opening_amount := v_detail.opening;
      v_taken := pg_catalog.jsonb_build_object(
        'movements', v_detail.member_count,
        'facts', pg_catalog.jsonb_array_length(v_sources),
        'sha256', private.accounting_payout_sources_sha256(v_sources));
      v_step_holds := v_step_holds
        AND v_detail.waits = '[]'::JSONB
        AND v_payout.automatic
        AND v_payout.method = 'standard'
        AND EXISTS (
          SELECT 1 FROM private.settlement_snapshots AS n
           WHERE n.settlement_account_id = (p_intent).settlement_account_id
             AND n.payout_id = (p_intent).payout_id
             AND n.revision = (p_intent).snapshot_revision
             AND n.problems = '{}'
             AND n.member_count = v_detail.member_count);
    END IF;
  ELSE
    v_shares := private.accounting_payout_shares((p_intent).tenant_id, v_follows.id);
    v_from_role := 'payout_in_transit';
    v_release := private.accounting_intent_release((p_intent).tenant_id, (p_intent).id);
    -- A step that another release booked puts a floor under the day of the next one. Within one
    -- release both go by their own days.
    v_day := CASE WHEN private.accounting_intent_release((p_intent).tenant_id, v_follows.id)
                       IS DISTINCT FROM v_release THEN v_follows.accounting_date END;

    IF (p_intent).payout_intent_id IS NOT NULL THEN
      v_step_holds := v_follows.id IS NOT NULL
        AND v_follows.accounting_date <= (p_intent).accounting_date;
    ELSE
      -- It had left before the books opened and was on its way then: it is a first step.
      v_opening_role := v_from_role;
      v_opening_amount := v_payout.amount;
      v_step_holds := v_days.left_before AND NOT v_days.arrived_before
        AND NOT v_days.returned_before
        AND private.accounting_payout_first_step(
              (p_intent).tenant_id, (p_intent).settlement_account_id, (p_intent).payout_id)
            IS NOT DISTINCT FROM
              CASE WHEN (p_intent).source_event = 'payout_arrived' THEN (p_intent).id END;
    END IF;

    IF (p_intent).source_event = 'payout_arrived' THEN
      v_to_role := 'bank';
      v_own_day := v_days.arrived_on;
      v_day := GREATEST(v_own_day, v_day);

      SELECT * INTO v_bank
        FROM private.payout_bank_account(
          (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.preparation,
          (p_intent).settlement_account_id, v_payout.destination_id);
      v_bank_facts := pg_catalog.jsonb_build_object(
        'destination_id', v_payout.destination_id,
        'link_revision', v_bank.link_revision,
        'bank_account_id', v_bank.bank_account_id,
        'account_id', v_bank.account_id);
      v_step_holds := v_step_holds
        AND v_payout.status = 'paid'
        AND v_bank.problem IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS i
           WHERE i.tenant_id = (p_intent).tenant_id
             AND i.settlement_account_id = (p_intent).settlement_account_id
             AND i.payout_id = (p_intent).payout_id
             AND i.source_event = 'payout_returned');
    ELSE
      v_to_role := 'processor_clearing';
      v_own_day := v_days.returned_on;
      v_day := GREATEST(v_own_day, v_day, CASE
        WHEN private.accounting_intent_release((p_intent).tenant_id, v_arrived.id)
             IS DISTINCT FROM v_release THEN v_arrived.accounting_date END);

      -- What had reached the bank comes back from there.
      IF v_arrived.id IS NOT NULL THEN
        v_from_role := 'bank';
        v_bank_facts := v_arrived.intent_content::JSONB #> '{payout,bank}';
      END IF;

      v_step_holds := v_step_holds
        AND v_payout.status IN ('failed', 'canceled')
        AND COALESCE(v_arrived.accounting_date <= (p_intent).accounting_date, TRUE)
        AND (v_payout.amount, 0::BIGINT) = (
          SELECT c.amount, c.fee FROM private.settlement_components AS c
           WHERE c.settlement_account_id = v_payout.settlement_account_id
             AND c.component_id = v_payout.failure_balance_transaction_id
           ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC
           LIMIT 1);
    END IF;
  END IF;

  IF v_opening_amount IS NOT NULL THEN
    v_part := private.accounting_opening_part(
      private.accounting_opening_rest(
        (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.preparation, v_opening_role,
        (p_intent).id),
      private.accounting_opening_shares(
        (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.preparation, v_opening_role),
      v_opening_amount);
    v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
    v_step_holds := v_step_holds AND v_part IS NOT NULL;
  END IF;

  SELECT * INTO v_text
    FROM private.accounting_payout_content(pg_catalog.jsonb_build_object(
      'tenant_id', (p_intent).tenant_id,
      'legal_entity_id', (p_intent).legal_entity_id,
      'fact_id', (p_intent).source_fact_id,
      'event', (p_intent).source_event,
      'settlement_account_id', (p_intent).settlement_account_id,
      'payout_id', (p_intent).payout_id,
      'revision', (p_intent).source_revision,
      'evidence_sha256', v_payout.evidence_sha256,
      'snapshot_revision', (p_intent).snapshot_revision,
      'amount', (p_intent).amount,
      'payout_amount', v_payout.amount,
      'follows', v_follows.source_fact_id,
      'taken', v_taken,
      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
      'shares', v_shares,
      'from_role', v_from_role,
      'to_role', v_to_role,
      'own_day', v_own_day,
      'happened_on', v_day,
      'recorded_on', (v_payout.recorded_at AT TIME ZONE v_books.zone)::DATE,
      'arrival_date', CASE WHEN (p_intent).source_event = 'payout_arrived'
        THEN (v_payout.arrival_date AT TIME ZONE 'UTC')::DATE END,
      'accounting_date', (p_intent).accounting_date,
      'month_state', v_intent #> '{dates,month_state}',
      'treatment', v_intent -> 'treatment',
      'correction_rules', v_intent -> 'correction_rules',
      'policy_version', (p_intent).policy_version,
      'policy_sha256', (p_intent).policy_sha256,
      'rules_version', 7));

  RETURN (
    v_step_holds
    AND v_payout.currency = (p_intent).currency
    AND (p_intent).source_fact_id = private.accounting_payout_fact_id(
      (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
    AND private.accounting_shares_total(v_shares) = v_payout.amount
    AND (p_intent).opening_amount IS NOT DISTINCT FROM v_opening_amount
    AND (p_intent).amount = (
      SELECT pg_catalog.sum(pg_catalog.abs((s.share ->> 'amount')::BIGINT))
        FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share))
    AND EXISTS (
      SELECT 1 FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = (p_intent).tenant_id
         AND v.legal_entity_id = (p_intent).legal_entity_id
         AND v.source_family = (p_intent).source_family
         AND v.version = (p_intent).policy_version
         AND v.content_sha256 = (p_intent).policy_sha256
         AND v.content::JSONB -> 'rules_version' = '7'::JSONB)
    AND CASE v_intent ->> 'treatment'
          WHEN 'own_date' THEN (p_intent).accounting_date = v_day
          WHEN 'first_open_month' THEN (p_intent).accounting_date > v_day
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
    AND ((p_intent).intent_content, (p_intent).effect_content, (p_intent).coverage_content)
      = (v_text.intent, v_text.effect, v_text.coverage)
    AND v_text.effect::JSONB -> 'lines'
      = private.accounting_effect_lines_shown((p_intent).tenant_id, (p_intent).id)
    -- The lines once more without the compiler: a pair for each Fund, its share on the side
    -- the money goes to and the same share turned where it comes from.
    AND (
      SELECT pg_catalog.count(*) = 2 * pg_catalog.jsonb_array_length(v_shares)
             AND pg_catalog.bool_and((
               l.fund_id::TEXT = s.share ->> 'fund_id'
               AND l.account_role = CASE l.ordinal % 2 WHEN 1 THEN v_to_role ELSE v_from_role END
               AND COALESCE(l.debit_amount, -l.credit_amount)
                 = CASE l.ordinal % 2 WHEN 1 THEN 1 ELSE -1 END * (s.share ->> 'amount')::BIGINT
               AND l.account_id::TEXT IS NOT DISTINCT FROM CASE WHEN l.account_role = 'bank'
                 THEN v_bank_facts ->> 'account_id' END) IS TRUE)
        FROM private.accounting_effect_lines AS l
        LEFT JOIN pg_catalog.jsonb_array_elements(v_shares) WITH ORDINALITY AS s(share, place)
          ON s.place = (l.ordinal + 1) / 2
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    AND v_sources = (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'component_id', s.component_id, 'posting_intent_id', s.posting_intent_id)
               ORDER BY s.posting_intent_id), '[]'::JSONB)
        FROM private.accounting_payout_sources AS s
       WHERE s.tenant_id = (p_intent).tenant_id AND s.payout_intent_id = (p_intent).id)
    AND NOT EXISTS (
      SELECT 1 FROM private.accounting_coverage_units AS u
       WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id)
  ) IS TRUE;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_complete(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_complete(private.accounting_posting_intents) IS
  'Whether the stored intent of a payout''s step says what the kept evidence, the entries of its movements and the steps before it say, in its columns, its texts and its lines. Asked at commit (AL-3702).';

CREATE FUNCTION private.accounting_payout_release_complete(p_release private.accounting_releases)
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
              b.payout_id IS NOT NULL
              AND b.gift IS NULL
              AND (b.legal_entity_id, b.currency, b.admitted_at, b.source_family, b.policy_version)
                = ((p_release).legal_entity_id, (p_release).currency, (p_release).released_at,
                   (p_release).source_family, (p_release).policy_version)
              AND pg_catalog.date_trunc('month', b.accounting_date::TIMESTAMP)::DATE
                = (p_release).period_start
              AND pg_catalog.date_trunc(
                    'month', (b.text #>> '{dates,asked_date}')::TIMESTAMP)::DATE::TEXT
                = r.content ->> 'source_month'
              AND b.text -> 'treatment' = r.content -> 'treatment'
              AND b.text -> 'correction_rules' = r.content -> 'correction_rules'
              AND b.text #> '{dates,month_state}' = r.content #> '{period,state}') IS TRUE)
            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'fact_id', b.source_fact_id,
                'settlement_account_id', b.settlement_account_id,
                'payout_id', b.payout_id,
                'revision', b.source_revision,
                'snapshot_revision', b.snapshot_revision,
                'event', b.source_event,
                'amount', b.amount,
                'payout_amount', b.text #> '{payout,amount}',
                'accounting_date', b.accounting_date,
                'intent_sha256', b.intent_sha256,
                'effect_sha256', b.effect_sha256)
              ORDER BY b.ordinal) = r.content -> 'payouts'
       FROM booked AS b)
    AND r.content -> 'lines' = (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(r.lines) WITH ORDINALITY AS s(line, place))
    AND r.content -> 'accounts' = (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'role', a.account_role, 'account_id', a.account_id,
                 'number', a.number, 'name', a.name)
               ORDER BY a.account_role COLLATE "C", a.account_id)
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = (p_release).tenant_id
         AND a.legal_entity_id = (p_release).legal_entity_id
         AND a.native_preparation = (p_release).native_preparation
         AND (a.retired_at IS NULL OR a.account_role = 'bank')
         AND r.lines @> pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('role', a.account_role)
             || CASE WHEN a.account_role = 'bank'
                  THEN pg_catalog.jsonb_build_object('account_id', a.account_id)
                  ELSE '{}'::JSONB END))
    AND r.content @> pg_catalog.jsonb_build_object(
      'review_version', 5,
      'holds', 'payouts',
      'tenant_id', (p_release).tenant_id,
      'legal_entity_id', (p_release).legal_entity_id,
      'destination', pg_catalog.jsonb_build_object(
        'kind', (p_release).destination, 'native_preparation', (p_release).native_preparation),
      'policy', pg_catalog.jsonb_build_object('version', (p_release).policy_version),
      'period', pg_catalog.jsonb_build_object('start', (p_release).period_start),
      'currency', (p_release).currency,
      'totals', (
        SELECT pg_catalog.jsonb_build_object(
                 'payouts', (p_release).gift_count,
                 'amount', (p_release).amount,
                 'left', COALESCE(pg_catalog.sum((b.text #>> '{payout,amount}')::BIGINT)
                   FILTER (WHERE b.source_event = 'payout_left'), 0),
                 'arrived', COALESCE(pg_catalog.sum((b.text #>> '{payout,amount}')::BIGINT)
                   FILTER (WHERE b.source_event = 'payout_arrived'), 0),
                 'returned', COALESCE(pg_catalog.sum((b.text #>> '{payout,amount}')::BIGINT)
                   FILTER (WHERE b.source_event = 'payout_returned'), 0))
          FROM booked AS b))
    AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
          WHERE a.tenant_id = (p_release).tenant_id AND a.release_id = (p_release).id)
        = private.accounting_release_evidence((p_release).tenant_id, (p_release).id)
  ) IS TRUE
    FROM review AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_release_complete(private.accounting_releases) IS
  'Whether a stored release of payouts holds what its reviewed text says. Asked at commit (AL-3702).';

CREATE FUNCTION private.accounting_opening_covers_payouts(
  p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH books AS (
    SELECT r.native_preparation,
           CASE WHEN (p_intent).source_event = 'payout_left' THEN 'processor_clearing'
                ELSE 'payout_in_transit' END AS account_role
      FROM private.accounting_releases AS r
     WHERE r.tenant_id = (p_intent).tenant_id
       AND r.id = private.accounting_intent_release((p_intent).tenant_id, (p_intent).id)
  ), held AS (
    SELECT o.share ->> 'fund_id' AS fund_id, (o.share ->> 'amount')::BIGINT AS amount
      FROM books AS b
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(private.accounting_opening_shares(
       (p_intent).tenant_id, (p_intent).legal_entity_id, b.native_preparation,
       b.account_role)) AS o(share)
  ), rest AS (
    SELECT o.share ->> 'fund_id' AS fund_id, (o.share ->> 'amount')::BIGINT AS amount
      FROM books AS b
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(private.accounting_opening_rest(
       (p_intent).tenant_id, (p_intent).legal_entity_id, b.native_preparation,
       b.account_role, NULL)) AS o(share)
  ), line AS (
    SELECT CASE WHEN COALESCE(pg_catalog.sum(h.amount), 0) < 0 THEN -1 ELSE 1 END AS side
      FROM held AS h
  ), raised AS (
    -- What was taken against the side of the line, which raised what was left.
    SELECT COALESCE(pg_catalog.sum(pg_catalog.abs(i.opening_amount)), 0) AS amount
      FROM line AS n
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = (p_intent).tenant_id
       AND i.legal_entity_id = (p_intent).legal_entity_id
       AND (i.source_event = 'payout_left') = ((p_intent).source_event = 'payout_left')
       AND pg_catalog.sign(i.opening_amount) = -n.side
  )
  SELECT EXISTS (SELECT 1 FROM books) AND NOT EXISTS (
    SELECT 1 FROM rest AS r
     CROSS JOIN line AS n
     CROSS JOIN raised AS u
      LEFT JOIN held AS h ON h.fund_id = r.fund_id
     WHERE (n.side * r.amount BETWEEN LEAST(n.side * h.amount, 0)
              AND CASE WHEN n.side * h.amount > 0 THEN n.side * h.amount + u.amount ELSE 0 END)
             IS NOT TRUE);
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_covers_payouts(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_covers_payouts(private.accounting_posting_intents) IS
  'Whether all payouts together took from no Fund more than the opening balances hold of it, for the check of the books after a restore (AL-3702).';

CREATE FUNCTION private.native_payout_intent_holds(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS MATERIALIZED (
    SELECT l.ordinal, l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM private.accounting_effect_lines AS l
     WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id
  ), source AS MATERIALIZED (
    SELECT s.posting_intent_id, s.component_id
      FROM private.accounting_payout_sources AS s
     WHERE s.tenant_id = (p_intent).tenant_id AND s.payout_intent_id = (p_intent).id
  ), moved AS (
    SELECT l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS amount
      FROM source AS s
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = (p_intent).tenant_id
       AND l.posting_intent_id = s.posting_intent_id
       AND l.account_role = 'processor_clearing'
     GROUP BY l.fund_id
    UNION ALL
    SELECT (s.share ->> 'fund_id')::UUID,
           CASE WHEN (p_intent).source_event = 'payout_left' THEN -1 ELSE 1 END
             * (s.share ->> 'amount')::BIGINT
      FROM pg_catalog.jsonb_array_elements(private.accounting_payout_shares(
             (p_intent).tenant_id, (p_intent).payout_intent_id)) AS s(share)
  ), opening AS MATERIALIZED (
    -- What the step has beyond the entries it moved on came from the opening balances.
    SELECT t.fund_id, pg_catalog.sum(t.amount) AS amount
      FROM (
        SELECT l.fund_id, l.amount FROM line AS l WHERE l.ordinal % 2 = 1
        UNION ALL
        SELECT m.fund_id, -m.amount FROM moved AS m
      ) AS t
     GROUP BY t.fund_id
    HAVING pg_catalog.sum(t.amount) <> 0
  )
  SELECT COALESCE((
    SELECT (p_intent).source_fact_id = private.accounting_payout_fact_id(
             (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
           AND p.currency = (p_intent).currency
           AND a.legal_entity_id = (p_intent).legal_entity_id
           AND p.amount = (SELECT pg_catalog.sum(l.amount) FROM line AS l WHERE l.ordinal % 2 = 1)
           AND CASE WHEN (p_intent).opening_amount IS NULL
                 THEN NOT EXISTS (SELECT 1 FROM opening)
                 ELSE (SELECT COALESCE(pg_catalog.sum(o.amount), 0) FROM opening AS o)
                        = (p_intent).opening_amount
                      AND private.accounting_opening_covers_payouts(p_intent) END
           AND ((p_intent).payout_intent_id IS NULL
             OR (p_intent).payout_intent_id = private.accounting_payout_first_step(
                  (p_intent).tenant_id, (p_intent).settlement_account_id,
                  CASE WHEN (p_intent).source_event = 'payout_left'
                    THEN p.original_payout_id ELSE p.payout_id END))
           AND NOT EXISTS (
             SELECT 1 FROM source AS s
              WHERE NOT EXISTS (
                SELECT 1 FROM private.settlement_snapshot_members AS m
                 WHERE m.settlement_account_id = (p_intent).settlement_account_id
                   AND m.payout_id = (p_intent).payout_id
                   AND m.snapshot_revision = (p_intent).snapshot_revision
                   AND m.component_id = s.component_id))
           AND CASE WHEN (p_intent).intent_content IS JSON OBJECT THEN
                 (p_intent).intent_content::JSONB #>> '{source,evidence_sha256}'
                   = p.evidence_sha256
                 AND (p_intent).intent_content::JSONB #> '{payout,amount}'
                   = pg_catalog.to_jsonb(p.amount)
                 AND (p_intent).intent_content::JSONB #> '{payout,from_the_opening}'
                   IS NOT DISTINCT FROM pg_catalog.to_jsonb((p_intent).opening_amount)
                 AND CASE WHEN (p_intent).snapshot_revision IS NOT NULL THEN
                       (p_intent).intent_content::JSONB #>> '{payout,taken,sha256}'
                         = private.accounting_payout_sources_sha256((
                           SELECT COALESCE(pg_catalog.jsonb_agg(
                                    pg_catalog.to_jsonb(s)), '[]'::JSONB)
                             FROM source AS s))
                     ELSE NOT EXISTS (SELECT 1 FROM source) END END
           AND CASE WHEN (p_intent).coverage_content IS JSON OBJECT THEN
                 (p_intent).coverage_content::JSONB -> 'units' = (
                   SELECT pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'fund_id', l.fund_id,
                              'amount', pg_catalog.abs(l.amount),
                              'disposition', 'included',
                              'exclusion_reason', NULL,
                              'covered_by_ordinal', l.ordinal)
                            ORDER BY l.ordinal)
                     FROM line AS l WHERE l.ordinal % 2 = 1) END
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_coverage_units AS u
              WHERE u.tenant_id = (p_intent).tenant_id
                AND u.posting_intent_id = (p_intent).id)
      FROM private.processor_payouts AS p
      JOIN private.settlement_accounts AS a ON a.id = p.settlement_account_id
     WHERE p.tenant_id = (p_intent).tenant_id
       AND p.settlement_account_id = (p_intent).settlement_account_id
       AND p.payout_id = (p_intent).payout_id
       AND p.revision = (p_intent).source_revision), FALSE);
$$;
REVOKE ALL ON FUNCTION private.native_payout_intent_holds(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.native_payout_intent_holds(private.accounting_posting_intents) IS
  'Whether a booked step of a payout still is what the kept evidence and the entries it moved on hold, for the check of the books after a restore. It goes by what was stored with it and judges no movement anew (AL-3702).';

CREATE FUNCTION private.accounting_payout_totals(p_review JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'left', pg_catalog.jsonb_build_object(
             'payouts', pg_catalog.count(*) FILTER (WHERE s.step ->> 'event' = 'payout_left'),
             'amount', p_review #> '{totals,left}'),
           'arrived', pg_catalog.jsonb_build_object(
             'payouts', pg_catalog.count(*) FILTER (WHERE s.step ->> 'event' = 'payout_arrived'),
             'amount', p_review #> '{totals,arrived}'),
           'returned', pg_catalog.jsonb_build_object(
             'payouts', pg_catalog.count(*) FILTER (WHERE s.step ->> 'event' = 'payout_returned'),
             'amount', p_review #> '{totals,returned}'))
    FROM pg_catalog.jsonb_array_elements(p_review -> 'payouts') AS s(step)
  HAVING p_review ->> 'holds' = 'payouts';
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_totals(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_totals(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_totals(JSONB) IS
  'What the payouts of a release came to: what left the processor, arrived and came back, from its reviewed text. NULL for a release of anything else (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_payout_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_month_start DATE,
  p_after_fact_id UUID,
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
    FROM private.accounting_payout_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, p_month_start, p_after_fact_id, NULL, p_treatment, NULL);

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
               'known_until', CASE
                 WHEN pg_catalog.count(*) = pg_catalog.count(a.payouts_complete_until)
                 THEN pg_catalog.min(a.payouts_complete_until) END)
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
    'payouts', v_candidate.payouts,
    'recorded', v_candidate.recorded,
    'review_sha256', v_candidate.content_sha256
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_payout_destinations(
  p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_scope RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id,
    'may_change', COALESCE(
      'accounting.manage_setup' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)),
      FALSE),
    'destinations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'settlement_account_id', d.settlement_account_id,
                 'destination_id', d.destination_id,
                 'livemode', d.livemode,
                 'payouts', d.payouts,
                 'last_payout', d.last_payout,
                 'revision', COALESCE(b.link_revision, 0),
                 'bank_account_id', b.bank_account_id,
                 'problem', b.problem)
               ORDER BY d.last_at DESC, d.destination_id COLLATE "C"), '[]'::JSONB)
        FROM (
          SELECT n.settlement_account_id, n.destination_id, n.livemode,
                 pg_catalog.count(*) AS payouts, pg_catalog.max(n.provider_created_at) AS last_at,
                 (pg_catalog.array_agg(
                   pg_catalog.jsonb_build_object(
                     'payout_id', n.payout_id,
                     'amount', n.amount,
                     'currency', n.currency,
                     'arrival_date', (n.arrival_date AT TIME ZONE 'UTC')::DATE)
                   ORDER BY n.provider_created_at DESC, n.payout_id COLLATE "C" DESC))[1]
                   AS last_payout
            FROM (
              SELECT DISTINCT ON (p.settlement_account_id, p.payout_id) p.*, a.livemode
                FROM private.settlement_accounts AS a
                JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
               WHERE a.tenant_id = v_ctx.tenant_id
                 AND a.legal_entity_id = v_scope.legal_entity_id
                 AND (a.livemode
                      OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
               ORDER BY p.settlement_account_id, p.payout_id, p.revision DESC
            ) AS n
           WHERE n.destination_id IS NOT NULL
           GROUP BY n.settlement_account_id, n.destination_id, n.livemode
        ) AS d
       CROSS JOIN LATERAL private.payout_bank_account(
               v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation,
               d.settlement_account_id, d.destination_id) AS b
    ),
    'bank_accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', a.id,
                 'label', a.label,
                 'last4', a.last4,
                 'currency', a.currency,
                 'account', CASE WHEN c.account_id IS NOT NULL THEN
                   pg_catalog.jsonb_build_object(
                     'number', c.number, 'name', c.name,
                     'retired', c.retired_at IS NOT NULL) END)
               ORDER BY a.label, a.id), '[]'::JSONB)
        FROM private.tenant_bank_accounts AS a
        LEFT JOIN LATERAL (
          SELECT k.account_id, k.native_preparation
            FROM private.bank_ledger_links AS k
           WHERE k.tenant_id = a.tenant_id AND k.bank_account_id = a.id
           ORDER BY k.revision DESC
           LIMIT 1
        ) AS k ON k.native_preparation = v_scope.native_preparation
        LEFT JOIN private.accounting_accounts AS c
          ON c.tenant_id = a.tenant_id AND c.account_id = k.account_id
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_scope.legal_entity_id
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_payout_destinations(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_payout_destinations(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.link_payout_destination(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_settlement_account_id UUID,
  p_destination_id TEXT,
  p_bank_account_id UUID,
  p_reason TEXT,
  p_expected_revision BIGINT,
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
  v_scope RECORD;
  v_bank private.tenant_bank_accounts;
  v_link private.payout_destination_links;
  v_reason TEXT;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_settlement_account_id IS NULL
     OR p_destination_id IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'payout_destination_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM private.settlement_accounts AS a
      JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_scope.legal_entity_id
       AND a.id = p_settlement_account_id
       AND p.destination_id = p_destination_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_bank_account_id IS NOT NULL THEN
    SELECT a.* INTO v_bank
      FROM private.tenant_bank_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_scope.legal_entity_id
       AND a.id = p_bank_account_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT k.* INTO v_link
    FROM private.payout_destination_links AS k
   WHERE k.tenant_id = v_ctx.tenant_id AND k.command_id = p_command_id;

  IF FOUND THEN
    IF (v_link.settlement_account_id, v_link.destination_id, v_link.bank_account_id,
        v_link.changed_by, v_link.revision, v_link.reason)
       IS DISTINCT FROM
       (p_settlement_account_id, p_destination_id, p_bank_account_id, v_ctx.actor_id,
        p_expected_revision + 1, v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id, 'revision', v_link.revision);
  END IF;

  SELECT k.* INTO v_link
    FROM private.payout_destination_links AS k
   WHERE k.tenant_id = v_ctx.tenant_id
     AND k.settlement_account_id = p_settlement_account_id
     AND k.destination_id = p_destination_id
   ORDER BY k.revision DESC
   LIMIT 1;

  IF p_expected_revision <> COALESCE(v_link.revision, 0) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := CASE
    WHEN v_bank.currency <> 'usd' THEN 'currency_not_supported'
    WHEN v_link.bank_account_id IS NOT DISTINCT FROM p_bank_account_id THEN 'nothing_changes'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  INSERT INTO private.payout_destination_links (
    tenant_id, legal_entity_id, settlement_account_id, destination_id, revision,
    bank_account_id, currency, reason, changed_at, changed_by, changed_by_assignment_id,
    command_id
  )
  VALUES (
    v_ctx.tenant_id, v_scope.legal_entity_id, p_settlement_account_id, p_destination_id,
    p_expected_revision + 1, p_bank_account_id, 'usd', v_reason,
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'payout_destination_linked', 'settlement_account',
    p_settlement_account_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'destination_id', p_destination_id,
      'bank_account_id', p_bank_account_id,
      'reason', v_reason,
      'revision', p_expected_revision + 1,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'revision', p_expected_revision + 1);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID)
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
       $old$CASE WHEN v_native THEN 6$old$,
       $new$CASE WHEN v_costs THEN 7 WHEN v_native THEN 6$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 2,
       $old$        'dispute_fee', 'expense'),
$old$,
       $new$        'dispute_fee', 'expense',
        'payout_in_transit', 'asset',
        'bank', 'asset'),
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 3,
       $old$          'undoes', 'processor_cost')),
$old$,
       $new$          'undoes', 'processor_cost'),
        'payout_left', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'day_it_left_the_processor',
          'accounting_date', 'own_day_or_correction_rules',
          'funds', 'as_the_entries_of_its_movements',
          'without_a_list', 'in_proportion_to_the_balance',
          'debit', 'payout_in_transit',
          'credit', 'processor_clearing'),
        'payout_arrived', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'arrival_day_the_processor_names',
          'accounting_date', 'own_day_or_correction_rules',
          'funds', 'as_it_left',
          'debit', 'bank',
          'credit', 'payout_in_transit'),
        'payout_returned', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'day_it_came_back_to_the_processor',
          'accounting_date', 'own_day_or_correction_rules',
          'undoes', 'payout_left')),
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 4,
       $old$ARRAY['processor_fee', 'dispute_fee']$old$,
       $new$ARRAY['processor_fee', 'dispute_fee', 'payout']$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 1,
       $old$                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1) END
$old$,
       $new$                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1)
                           -- A dispute that is lost after its money came back is withdrawn again.
                           AND NOT (m.class IN ('dispute', 'dispute_reversal') AND EXISTS (
                             SELECT 1 FROM private.accounting_dispute_moves(
                               p_tenant_id, ARRAY[p_account_id], ARRAY[m.source_id]) AS v
                              WHERE v.component_id = m.component_id
                                AND v.gift_dispute_id IS NOT NULL)) END
$new$),
      ('private.accounting_gift_admission(uuid,uuid,uuid)', 1,
       $old$IN ('1', '2', '3', '4', '5', '6')$old$,
       $new$IN ('1', '2', '3', '4', '5', '6', '7')$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$'rules_version' IN ('4', '5', '6')$old$,
       $new$'rules_version' IN ('4', '5', '6', '7')$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $old$'rules_version' = '6'$old$,
       $new$'rules_version' IN ('6', '7')$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$'rules_version' IN ('4', '5', '6')$old$,
       $new$'rules_version' IN ('4', '5', '6', '7')$new$),
      ('private.accounting_posting_intent_complete()', 1,
       $old$THEN private.accounting_cost_complete(NEW)
$old$,
       $new$THEN private.accounting_cost_complete(NEW)
          WHEN NEW.payout_id IS NOT NULL THEN private.accounting_payout_complete(NEW)
$new$),
      ('private.accounting_release_complete()', 1,
       $old$WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
$old$,
       $new$WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
$new$),
      ('private.accounting_release_complete()', 2,
       $old$           SELECT l.ordinal, v_accounts ->> l.account_role AS account_id, l.account_role,
$old$,
       $new$           SELECT l.ordinal,
                  COALESCE(l.account_id::TEXT, v_accounts ->> l.account_role) AS account_id,
                  l.account_role,
$new$),
      ('private.accounting_release_lines(uuid,uuid)', 1,
       $old$             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C")
$old$,
       $new$             'gifts', s.gifts)
           || CASE WHEN s.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', s.account_id) END
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C", s.account_id)
$new$),
      ('private.accounting_release_lines(uuid,uuid)', 2,
       $old$             l.account_role, l.fund_id, l.donor_restriction, l.purpose,
$old$,
       $new$             l.account_role, l.fund_id, l.donor_restriction, l.purpose, l.account_id,
$new$),
      ('private.accounting_release_lines(uuid,uuid)', 3,
       $old$GROUP BY 1, 2, 3, 4, 5
$old$,
       $new$GROUP BY 1, 2, 3, 4, 5, 6
$new$),
      ('private.accounting_review_lines(jsonb)', 1,
       $old$             'amount', s.amount)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id), '[]'::JSONB)
$old$,
       $new$             'amount', s.amount)
           || CASE WHEN s.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', s.account_id) END
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id, s.account_id), '[]'::JSONB)
$new$),
      ('private.accounting_review_lines(jsonb)', 2,
       $old$      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction,
$old$,
       $new$      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.account_id,
$new$),
      ('private.accounting_review_lines(jsonb)', 3,
       $old$fund_id UUID, donor_restriction TEXT)
$old$,
       $new$fund_id UUID, donor_restriction TEXT,
                 account_id UUID)
$new$),
      ('private.accounting_review_lines(jsonb)', 4,
       $old$GROUP BY 1, 2, 3, 4
$old$,
       $new$GROUP BY 1, 2, 3, 4, 5
$new$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 1,
       $old$SELECT l.account_role, pg_catalog.bool_or($old$,
       $new$SELECT l.account_role, l.account_id, pg_catalog.bool_or($new$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 2,
       $old$account_role TEXT, activity_region TEXT)
$old$,
       $new$account_role TEXT, account_id UUID, activity_region TEXT)
$new$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 3,
       $old$         GROUP BY l.account_role
$old$,
       $new$         GROUP BY l.account_role, l.account_id
$new$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 4,
       $old$p_legal_entity_id, r.account_role, NULL, FALSE,$old$,
       $new$p_legal_entity_id, r.account_role, r.account_id, r.account_id IS NOT NULL,$new$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 5,
       $old$     ORDER BY r.account_role COLLATE "C"
$old$,
       $new$     ORDER BY r.account_role COLLATE "C", r.account_id
$new$),
      ('private.accounting_review_recorded(uuid,jsonb,jsonb)', 1,
       $old$                WHERE a.account ->> 'role' = s.line ->> 'role'),
$old$,
       $new$                WHERE a.account ->> 'role' = s.line ->> 'role'
                  AND a.account ->> 'account_id'
                    = COALESCE(s.line ->> 'account_id', a.account ->> 'account_id')),
$new$),
      ('private.accounting_review_recorded(uuid,jsonb,jsonb)', 2,
       $old$f.id = (s.line ->> 'fund_id')::UUID;
$old$,
       $new$f.id = (s.line ->> 'fund_id')::UUID
     AND f.missionary_id IS NULL AND f.fund_kind <> 'missionary';
$new$),
      ('private.accounting_effect_lines_shown(uuid,uuid)', 1,
       $old$             'activity_region', l.activity_region)
$old$,
       $new$             'activity_region', l.activity_region)
           || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
$new$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $old$                      'component_id', i.component_id)
$old$,
       $new$                      'component_id', i.component_id)
                    WHEN i.payout_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'fact_id', i.source_fact_id,
                      'settlement_account_id', i.settlement_account_id,
                      'payout_id', i.payout_id)
$new$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.payout_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'payout', pg_catalog.jsonb_build_object(
                  'payout_id', i.payout_id,
                  'amount', i.intent_content::JSONB #> '{payout,amount}',
                  'left_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id)),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$                             'refund_id', CASE WHEN i.component_id IS NULL AND i.gift_dispute_id IS NULL
$old$,
       $new$                             'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$                             'component_id', i.component_id,
$old$,
       $new$                             'component_id', i.component_id,
                             'fact_id', CASE WHEN i.payout_id IS NOT NULL THEN i.source_fact_id END,
                             'payout_id', i.payout_id,
                             'snapshot_revision', i.snapshot_revision,
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$                     AND (i.component_id IS NOT NULL OR (
$old$,
       $new$                     AND (i.posted_gift_id IS NULL OR (
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 4,
       $old$THEN private.native_cost_intent_holds(i)
$old$,
       $new$THEN private.native_cost_intent_holds(i)
                    WHEN i.payout_id IS NOT NULL THEN private.native_payout_intent_holds(i)
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 5,
       $old$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'restriction_key'])
$old$,
       $new$                      - ARRAY['tenant_id', 'entry_id', 'restriction_key',
                              CASE WHEN l.account_role = 'bank' THEN '' ELSE 'account_id' END])
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 6,
       $old$                      WHERE l.line ->> 'account_id'
$old$,
       $new$                      WHERE l.line ->> 'account_role' <> 'bank'
                        AND l.line ->> 'account_id'
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $old$WHEN i.component_id IS NOT NULL THEN 'costs'
$old$,
       $new$WHEN i.component_id IS NOT NULL THEN 'costs'
                                  WHEN i.payout_id IS NOT NULL THEN 'payouts'
$new$),
      ('private.native_book_guards()', 1,
       $old$    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL);
$old$,
       $new$    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL),
    ('accounting_effect_lines', 'foreign_key', 'accounting_effect_lines_account_fk', NULL),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_closed', 'accounting_payout_source_closed'),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_intent_fk', NULL),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_payout_fk', NULL),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_tenant_id_fkey', NULL),
    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_payout_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_payout_intent_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_snapshot_fk', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_payout_key', NULL);
$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 1,
       $old$CASE WHEN p_origin = 'opening' THEN 500 ELSE 200 END$old$,
       $new$CASE p_origin WHEN 'opening' THEN 500 WHEN 'source_fact' THEN 1000 ELSE 200 END$new$),
      ('tenant_guard.read_opening_package(uuid,uuid,bigint)', 1,
       $old$    'open_disputes', CASE WHEN v_outcome IS NULL THEN ($old$,
       $new$    'at_the_processor', private.native_opening_at_processor(
      v_ctx.tenant_id, v_entity, v_shown.opening_date),
    'open_disputes', CASE WHEN v_outcome IS NULL THEN ($new$),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', 1,
       $old$             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
$old$,
       $new$             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
             'payout_totals', private.accounting_payout_totals(r.review_content::JSONB),
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $old$    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
$old$,
       $new$    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
    'payout_totals', private.accounting_payout_totals(v_release.review_content::JSONB),
    'payouts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fact_id', i.source_fact_id,
                 'payout_id', i.payout_id,
                 'event', i.source_event,
                 'amount', i.intent_content::JSONB #> '{payout,amount}',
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
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.payout_id IS NOT NULL
    ),
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 2,
       $old$                    WHERE a.account ->> 'role' = s.line ->> 'role'),
$old$,
       $new$                    WHERE a.account ->> 'role' = s.line ->> 'role'
                      AND a.account ->> 'account_id'
                        = COALESCE(s.line ->> 'account_id', a.account ->> 'account_id')),
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 1,
       $old$p_costs jsonb DEFAULT NULL::jsonb)
$old$,
       $new$p_costs jsonb DEFAULT NULL::jsonb, p_payouts jsonb DEFAULT NULL::jsonb)
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 2,
       $old$  v_holds := CASE WHEN p_costs IS NOT NULL THEN 'costs'
$old$,
       $new$  v_holds := CASE WHEN p_payouts IS NOT NULL THEN 'payouts'
                  WHEN p_costs IS NOT NULL THEN 'costs'
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 3,
       $old$           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
$old$,
       $new$           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
           WHEN v_holds = 'payouts' THEN private.accounting_payout_ids(p_payouts)
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 4,
       $old$pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs) <> 1$old$,
       $new$pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs, p_payouts) <> 1$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 5,
       $old$  IF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
$old$,
       $new$  IF v_holds = 'payouts' THEN
    -- No record of the processor comes in between what a payout is shared by and its entry. The
    -- next payout takes what is recorded after it as told later.
    PERFORM 1
       FROM private.settlement_accounts AS a
      WHERE a.tenant_id = v_ctx.tenant_id
        AND a.legal_entity_id = v_entity
        AND EXISTS (
          SELECT 1 FROM private.processor_payouts AS p
           WHERE p.settlement_account_id = a.id
             AND private.accounting_payout_fact_id(a.id, p.payout_id, 'payout_left') = ANY (v_ids))
      ORDER BY a.id
        FOR SHARE;

    SELECT * INTO v_candidate
      FROM private.accounting_payout_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, v_ids, p_payouts ->> 'treatment', v_reason);

    IF pg_catalog.jsonb_array_length(v_candidate.months) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    ELSIF v_candidate.stopped_by = 'lines' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'too_many_payouts');
    ELSIF v_candidate.native_preparation IS NOT NULL
          AND v_candidate.payouts = '[]'::JSONB THEN
      -- A step that someone else released, or that no longer is one, was one of the entity's.
      RETURN pg_catalog.jsonb_build_object('outcome', CASE WHEN EXISTS (
        SELECT 1
          FROM private.settlement_accounts AS a
          JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
         CROSS JOIN (VALUES ('payout_left'), ('payout_arrived'), ('payout_returned')) AS s(event)
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND private.accounting_payout_fact_id(a.id, p.payout_id, s.event) = ANY (v_ids)
      ) THEN 'stale' ELSE 'not_found' END);
    END IF;

    v_periods := ARRAY[v_candidate.period_start];
    v_items := v_candidate.payouts;
  ELSIF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 6,
       $old$    IF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
$old$,
       $new$    IF v_holds = 'payouts' THEN
      -- One after the other: an arrival names the payout's leaving, which may come just before it.
      FOR v_gift IN
        SELECT i.intent
          FROM pg_catalog.jsonb_array_elements(v_candidate.intents) WITH ORDINALITY AS i(intent, place)
         ORDER BY i.place
      LOOP
        v_intents := v_intents || private.accounting_store_payout(
          v_ctx.tenant_id, v_entity, v_candidate.policy_version, v_candidate.policy_sha256,
          v_gift.intent, pg_catalog.md5(
            p_command_id::TEXT || ':' || (v_gift.intent ->> 'fact_id'))::UUID);
      END LOOP;

      SELECT NULL::TEXT AS content, NULL::TEXT AS content_sha256 INTO v_mapped;
    ELSIF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 7,
       $old$    -- Each gift, refund or cost is an entry of its own.$old$,
       $new$    -- Each gift, refund, cost or step of a payout is an entry of its own.$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 8,
       $old$                               'activity_region', l.activity_region) END
$old$,
       $new$                               'activity_region', l.activity_region) END
                        || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 9,
       $old$      CASE v_holds WHEN 'costs' THEN 'cost_count' WHEN$old$,
       $new$      CASE v_holds WHEN 'payouts' THEN 'payout_count' WHEN 'costs' THEN 'cost_count' WHEN$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 1,
       $old$    'activity_location', COALESCE((
$old$,
       $new$    'payouts_not_released', (
      SELECT pg_catalog.count(DISTINCT (o.settlement_account_id, o.payout_id))
        FROM private.accounting_payouts_open(
          p_ctx.tenant_id, v_entity, v_opening, NULL, NULL) AS o
       WHERE o.kept_out IS NULL
         AND o.happened_on < v_before
    ),
    'activity_location', COALESCE((
$new$),
      ('private.settlement_payout_entries(uuid,uuid,text,timestamptz,text,integer)', 1,
       $old$           CASE
             WHEN p.unread ->> 'class' = 'missing' THEN 'gone'
             WHEN NOT (p.automatic AND p.method = 'standard') THEN 'not_attributable'
             WHEN p.unread IS NOT NULL THEN 'not_read'
             WHEN p.reconciliation_status = 'in_progress' THEN 'waiting'
             WHEN NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status)
               THEN 'not_attributable'
             WHEN n.revision IS NULL
               OR private.settlement_snapshot_stale(p.settlement_account_id, p.payout_id) THEN 'not_read'
             WHEN pg_catalog.cardinality(n.found) > 0 THEN 'differs'
             WHEN EXISTS (
               SELECT 1 FROM (
                 SELECT DISTINCT c.type, c.reporting_category
                   FROM private.settlement_snapshot_members AS m
                   CROSS JOIN LATERAL (
                     SELECT k.type, k.reporting_category FROM private.settlement_components AS k
                      WHERE k.settlement_account_id = m.settlement_account_id
                        AND k.component_id = m.component_id
                        AND k.revision = m.component_revision
                     OFFSET 0
                   ) AS c
                  WHERE m.settlement_account_id = p.settlement_account_id
                    AND m.payout_id = p.payout_id
                    AND m.snapshot_revision = n.revision
               ) AS kind
                WHERE private.settlement_component_class(kind.type, kind.reporting_category) IS NULL
             ) THEN 'unknown_kind'
             ELSE 'exact'
           END AS state
$old$,
       $new$           private.settlement_payout_state(
             p.settlement_account_id, p.payout_id, p.unread, p.automatic, p.method,
             p.reconciliation_status, n.revision, n.found) AS state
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

DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB);
REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB)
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
  p_costs JSONB DEFAULT NULL,
  p_payouts JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id,
    p_correlation_id, p_refunds, p_costs, p_payouts
  );
$$;
REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB)
  TO authenticated;
COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB) IS
  'Releases up to 100 gifts of one month, up to 100 refunds and returns of one month, up to 100 costs of the payment processor of one month, or up to 100 steps of its payouts of one month, exactly as reviewed, and posts their entries. Exactly one of p_posted_gift_ids, p_refunds, p_costs and p_payouts (AL-1063, AL-1091, AL-3702).';

CREATE FUNCTION public.read_accounting_payout_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_month_start DATE,
  p_after_fact_id UUID,
  p_treatment TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_payout_review(
    p_tenant_id, p_legal_entity_id, p_month_start, p_after_fact_id, p_treatment
  );
$$;
REVOKE ALL ON FUNCTION public.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT)
  TO authenticated;
COMMENT ON FUNCTION public.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT) IS
  'What the next release of the payment processor''s payouts would record: the steps of one month that the books don''t hold yet, what one waits for, the choice a person has when the month is closed, and the lines and digest (AL-3702).';

CREATE FUNCTION public.read_payout_destinations(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_payout_destinations(
    p_tenant_id, p_legal_entity_id
  );
$$;
REVOKE ALL ON FUNCTION public.read_payout_destinations(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_payout_destinations(UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.read_payout_destinations(UUID, UUID) IS
  'Where the payment processor sent its payouts, which bank account of the organization each place is as a person said, and what is still missing (AL-3702).';

CREATE FUNCTION public.link_payout_destination(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_settlement_account_id UUID,
  p_destination_id TEXT,
  p_bank_account_id UUID,
  p_reason TEXT,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.link_payout_destination(
    p_tenant_id, p_legal_entity_id, p_settlement_account_id, p_destination_id, p_bank_account_id,
    p_reason, p_expected_revision, p_command_id, p_correlation_id
  );
$$;
REVOKE ALL ON FUNCTION public.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID) IS
  'Records which bank account of the organization a destination of the processor''s payouts is, or ends that with NULL. What is booked already stays (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
