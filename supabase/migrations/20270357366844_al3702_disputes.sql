-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. Three private functions that only other private functions call are dropped and created again in the same transaction with more columns or one more argument: accounting_refund_facts_stored, accounting_refund_facts and accounting_refund_turns. Four checks are replaced in the same transaction by wider ones: every row that was allowed still is. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The column, checks and keys go on private.accounting_posting_intents, private.accounting_effect_lines and private.accounting_entry_lines while all of them are empty: the same transaction refuses to go on when it finds an admitted gift or an entry, so nothing is scanned. The new foreign key takes SHARE ROW EXCLUSIVE on private.gift_dispute_steps for a moment, so a message about a dispute waits that long and then goes on. No entity can have books in Asym yet, so nobody waits for the other locks.
-- AL-3702 for books in Asym (native fund accounting): a disputed gift. While the dispute is open
-- the payment provider holds the money, so the books show it as owed by the provider and not as
-- cash at the provider. When the dispute is won it comes back. When it is lost, the gift gets
-- smaller in the right Fund.
--
-- 1. One fact is one step of a dispute as Giving keeps it (private.gift_dispute_steps).
--    private.accounting_dispute_fact_id(...) names it, and the intent points at that exact
--    row, which never changes: gift_dispute_id with source_revision as the step. A step is
--    booked once (accounting_posting_intents_dispute_key). The steps are listed, reviewed and
--    released together with the refunds, by the same command, right, fence and locks.
-- 2. The entries, by Fund:
--      dispute_opened          D processor_dispute_receivable        C processor_clearing
--      dispute_won, _called_off  the same lines on the other side
--      dispute_lost            D what private.accounting_refund_parts(...) answers, as for a
--                                refund, with the line that the rules name for lost disputes
--                              C processor_dispute_receivable, what the step that opened it put
--                                there; the difference goes to processor_clearing
--      dispute_won_after_loss  D processor_clearing   C exactly what the loss took
--    An open dispute changes neither revenue nor a liability. called_off is how the provider
--    ends a dispute that it prevented; the money comes back as after a win. The dispute can go
--    on after it: it can be opened again, or be lost at once.
-- 3. private.accounting_dispute_standing(...) says what stands in the receivable for one
--    dispute, by Fund, from posted entries. It is 0 after every end, and what the step opened
--    while the dispute is open. The check at commit proves it.
-- 4. The amount of an intent is what its entry moves. For a loss that can be more than what
--    the gift lost, when a refund took part of the gift while the dispute was open. The text
--    names both, and what of the dispute is above the gift.
-- 5. Order. A step waits for its gift, and for the step of its dispute before it, which may
--    be in the same release. A loss and a win after it also wait for the refunds before them,
--    and those for it, because each takes what the one before left. A step isn't booked before
--    the entry of the step before it.
-- 6. The day of a step is its own, in the entity's time zone. The correction rules turn it
--    into the accounting date, cause subsequent_economic_event, as for a refund.
-- 7. Fund, worker and donor terms come from the gift's own entry. The receivable names no
--    worker.
-- 8. Rules. The text of the rules for books in Asym becomes version 6: an open dispute is
--    covered, and a lost one and one won after it have their credit and their date. The answer
--    lost_disputes decides the line; nobody is asked anything new. Under version 4 or 5 the
--    refunds and the costs go on, and the steps wait for the new text
--    (dispute_rules_not_confirmed).
-- 9. What of a dispute is above its gift posts nothing. The review shows it.
-- 10. A dispute that was open at the opening waits (dispute_open_at_the_opening): the
--    opening holds its receivable, and clearing that is a later slice.
-- 11. private.accounting_posted_gifts_changed(...), which tells the reader of a report what is
--    missing, counts a gift while any step of its disputes has something to book and isn't in
--    the books, and no longer once it is. It asks the same as the list of what waits. A loss
--    of which Giving kept no step isn't in that list, but it lowered its gift, so it counts too.
-- 12. private.accounting_dispute_clearing(...) says what the entry of one step stands on
--    processor_clearing, by Fund, for the matching of payouts. Which steps move it:
--      dispute_opened                    always: the provider takes the money
--      dispute_won, _called_off,
--      _won_after_loss                   always: the provider gives it back
--      dispute_lost after dispute_opened only the difference, when a refund that failed or was
--                                        made meanwhile changed what falls on the gift
--      any other dispute_lost            all of it: nothing stands in the receivable when the
--                                        dispute was called off before, was heard of only as
--                                        lost, or was opened before its gift was posted
-- 13. The texts: an intent of a step is intent_version 5, its effect builder_version 5, its
--    coverage builder_version 4, the review of a release that holds a step review_version 4.
--    A release of refunds alone has the text it had, to the byte.
-- 14. private.native_line_restrictions(...) answers as before. Its join to the gift's own
--    intent is written so that the planner can use the key, because every line of a step
--    asks it at commit.
-- 15. A lost dispute can take more later (lost_more, 20270357366807): a refund of the gift
--    fails, and its money goes to the dispute that had taken more than the gift had. That take
--    is a step of its own, dispute_lost_more, with its own day:
--      dispute_lost_more       D as for dispute_lost, what this take took and not the total
--                              C processor_clearing
--    It follows the rule for lost disputes. A win after it gives back the loss and every later
--    take: private.accounting_dispute_taken(...).
--
-- Not here: the fee of a dispute, which is a cost of the processor (20270357366843), a dispute
-- that an opening carries, and money that no gift explains.
--
-- Locks. As every release: the tenant, the assignment, accounting_intent exclusive,
-- accounting_source shared, accounting_books exclusive, accounting_policy and
-- accounting_mapping shared. No row of Giving is locked: a step never changes.
--
-- Until the application of this change is live, the page of the application before it can't
-- read version 6 of the rules, nor a step in the review of refunds.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ADD COLUMN
-- gift_dispute_id with SQLSTATE 42701 (duplicate_column), or earlier with 23514 when an
-- admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_dispute_fact_id(uuid,integer)') IS NOT NULL;
-- Down: rollback_20270357366844_al3702_disputes.sql, which refuses while an admitted gift, an
-- entry, or confirmed rules of version 6 with a Fund for the processor's costs exist.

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
  ADD COLUMN gift_dispute_id UUID,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check CHECK (
    source_event IN ('gift_posted', 'refund', 'refund_returned', 'processor_cost',
                     'processor_cost_returned', 'dispute_opened', 'dispute_won',
                     'dispute_called_off', 'dispute_lost', 'dispute_lost_more',
                     'dispute_won_after_loss')),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    (gift_dispute_id IS NOT NULL) = (source_event IN (
      'dispute_opened', 'dispute_won', 'dispute_called_off', 'dispute_lost',
      'dispute_lost_more', 'dispute_won_after_loss'))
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
    END),
  ADD CONSTRAINT accounting_posting_intents_dispute_key
    UNIQUE (tenant_id, gift_dispute_id, source_revision),
  ADD CONSTRAINT accounting_posting_intents_dispute_fk
    FOREIGN KEY (tenant_id, gift_dispute_id, source_revision)
    REFERENCES private.gift_dispute_steps (tenant_id, gift_dispute_id, step)
    ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_posting_intents.gift_dispute_id IS
  'The dispute of the gift whose step source_revision this intent books. public.gift_disputes has the provider''s own ID of it. NULL for everything else (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, return of a refund, cost or step of a dispute this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving, private.accounting_cost_fact_id of the processor''s component and its revision, or private.accounting_dispute_fact_id of the dispute and its step. NULL for a gift, which its posted_gift_id names (AL-1091, AL-3702).';

ALTER TABLE private.accounting_effect_lines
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

ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_missionary_check,
  ADD CONSTRAINT accounting_entry_lines_missionary_check CHECK (
    missionary_id IS NULL OR account_role IN (
      'contribution_income', 'refund', 'dispute', 'conditional_gift_liability',
      'agent_gift_liability', 'promise_receivable'));

COMMENT ON COLUMN private.accounting_releases.holds IS
  'What the release holds: gifts, refunds with their returns and the steps of disputes, or costs of the payment processor. Never two of them (AL-1091, AL-3702).';

CREATE FUNCTION private.accounting_dispute_fact_id(p_gift_dispute_id UUID, p_step INTEGER)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.md5('dispute_step:' || p_gift_dispute_id::TEXT || ':' || p_step::TEXT)::UUID;
$$;

COMMENT ON FUNCTION private.accounting_dispute_fact_id(UUID, INTEGER) IS
  'Names one step of a dispute as the fact that an intent books (AL-3702).';

CREATE FUNCTION private.accounting_dispute_standing(p_tenant_id UUID, p_gift_dispute_id UUID)
RETURNS TABLE (fund_id UUID, amount BIGINT)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
    JOIN private.accounting_entry_lines AS l
      ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
   WHERE i.tenant_id = p_tenant_id
     AND i.gift_dispute_id = p_gift_dispute_id
     AND l.account_role = 'processor_dispute_receivable'
   GROUP BY l.fund_id
  HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0;
$$;

COMMENT ON FUNCTION private.accounting_dispute_standing(UUID, UUID) IS
  'What the payment provider owes for one dispute, by Fund, from posted entries. Nothing after every end of the dispute (AL-3702).';

CREATE FUNCTION private.accounting_dispute_clearing(
  p_tenant_id UUID,
  p_gift_dispute_id UUID,
  p_step INTEGER
)
RETURNS TABLE (fund_id UUID, amount BIGINT)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
    JOIN private.accounting_entry_lines AS l
      ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
   WHERE i.tenant_id = p_tenant_id
     AND i.gift_dispute_id = p_gift_dispute_id
     AND i.source_revision = p_step
     AND l.account_role = 'processor_clearing'
   GROUP BY l.fund_id;
$$;

COMMENT ON FUNCTION private.accounting_dispute_clearing(UUID, UUID, INTEGER) IS
  'What the posted entry of one step of a dispute stands on processor_clearing, by Fund: below 0 where the provider took money. For the matching of payouts (AL-3702).';

CREATE FUNCTION private.accounting_dispute_parts(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_lines JSONB,
  p_gift_lines JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.bool_and(COALESCE(o.fund_id, g.fund_id) IS NOT NULL) THEN
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posted_gift_line_id', n.line -> 'posted_gift_line_id',
               'amount', n.line -> 'amount',
               'account_role', 'processor_dispute_receivable',
               'activity', NULL,
               'purpose', NULL,
               'fund_id', COALESCE(o.fund_id, g.fund_id),
               'missionary_id', NULL,
               'donor_restriction', NULL,
               'support_condition', NULL)
             ORDER BY n.place) END
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
    LEFT JOIN LATERAL (
      SELECT l.fund_id
        FROM private.accounting_posting_intents AS i
        JOIN private.accounting_coverage_units AS u
          ON u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = u.tenant_id
         AND l.posting_intent_id = u.posting_intent_id
         AND l.ordinal = u.covered_by_ordinal
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = p_posted_gift_id
         AND i.source_event = 'gift_posted'
         AND u.posted_gift_line_id = (n.line ->> 'posted_gift_line_id')::UUID
    ) AS o ON true
    -- A gift from before the opening has no entry. Its terms name the Fund.
    LEFT JOIN LATERAL (
      SELECT (t.line ->> 'fund_id')::UUID AS fund_id
        FROM pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
       WHERE t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
    ) AS g ON true;
$$;

COMMENT ON FUNCTION private.accounting_dispute_parts(UUID, UUID, JSONB, JSONB) IS
  'What the provider owes for each line of a disputed gift, in the Fund of the gift''s own entry (AL-3702).';

CREATE FUNCTION private.accounting_dispute_taken(
  p_tenant_id UUID,
  p_gift_dispute_id UUID,
  p_step INTEGER,
  p_given JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH ended AS (
    SELECT s.step, s.kind
      FROM private.gift_dispute_steps AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.gift_dispute_id = p_gift_dispute_id
       AND s.step = p_step
  ), take AS (
    SELECT s.step, COALESCE(
             private.accounting_effect_parts(p_tenant_id, i.id),
             p_given -> private.accounting_dispute_fact_id(p_gift_dispute_id, s.step)::TEXT) AS parts
      FROM ended AS n
      JOIN private.gift_dispute_steps AS s
        ON s.tenant_id = p_tenant_id AND s.gift_dispute_id = p_gift_dispute_id
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = s.tenant_id
       AND i.gift_dispute_id = s.gift_dispute_id
       AND i.source_revision = s.step
     WHERE CASE WHEN n.kind = 'won_after_loss' THEN
             s.step < n.step
             AND s.kind IN ('lost', 'lost_more')
             -- A loss of a gift with nothing left took nothing from it.
             AND s.gift_cents > 0
             AND s.step >= (
               SELECT pg_catalog.max(l.step) FROM private.gift_dispute_steps AS l
                WHERE l.tenant_id = p_tenant_id
                  AND l.gift_dispute_id = p_gift_dispute_id
                  AND l.kind = 'lost'
                  AND l.step < n.step)
           ELSE s.step = n.step - 1 END
  )
  SELECT CASE WHEN pg_catalog.bool_and(t.parts IS NOT NULL)
           THEN pg_catalog.jsonb_agg(p.part ORDER BY t.step, p.place) END
    FROM take AS t
    LEFT JOIN LATERAL pg_catalog.jsonb_array_elements(t.parts)
      WITH ORDINALITY AS p(part, place) ON true;
$$;

COMMENT ON FUNCTION private.accounting_dispute_taken(UUID, UUID, INTEGER, JSONB) IS
  'What a step that ends a dispute gives back: what the step before it took, or after a loss what the loss and every later take took, in that order. p_given holds the parts of steps that are not in the books yet, by fact. NULL while one of them is known nowhere (AL-3702).';

CREATE FUNCTION private.accounting_dispute_content(
  p_facts JSONB,
  p_lines JSONB,
  p_held JSONB,
  OUT amount BIGINT,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_event TEXT := p_facts ->> 'event';
  v_takes BOOLEAN := v_event IN ('dispute_opened', 'dispute_lost', 'dispute_lost_more');
  v_returns BOOLEAN := v_event IN ('dispute_won', 'dispute_called_off', 'dispute_won_after_loss');
  -- What the lost dispute had taken before. Only a later take has that.
  v_taken BIGINT := COALESCE((p_facts ->> 'taken_before')::BIGINT, 0);
  v_facts_known BOOLEAN;
  v_lines_known BOOLEAN;
  v_lines JSONB;
  v_units JSONB;
  v_intent_sha256 TEXT;
BEGIN
  SELECT pg_catalog.array_agg(f.name ORDER BY f.name COLLATE "C") = ARRAY[
           'accounting_date', 'amount_scale', 'contract_version', 'correction_rules', 'currency',
           'destination', 'discovery_date', 'dispute_step_id', 'disputed_amount', 'event',
           'gift_amount', 'gift_dating_fact_id', 'gift_dispute_id', 'gift_intent_sha256',
           'legal_entity_id', 'month_state', 'not_before_date', 'occurrence_type',
           'policy_sha256', 'policy_version', 'posted_gift_id', 'readiness_revision',
           'readiness_sha256', 'rules_version', 'source_effective_date', 'source_family',
           'source_revision', 'step_before_sha256', 'tenant_id', 'terms', 'treatment'
         ]
         AND (v_event = 'dispute_lost_more') = (p_facts ->> 'taken_before' IS NOT NULL)
         AND pg_catalog.bool_and(
           f.value <> 'null'::JSONB
           OR f.name IN ('gift_intent_sha256', 'step_before_sha256', 'terms'))
    INTO v_facts_known
    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'taken_before') AS f(name, value);

  SELECT COALESCE(pg_catalog.sum((l.line ->> 'amount')::BIGINT), 0)
           = (p_facts ->> 'gift_amount')::BIGINT
         AND COALESCE(pg_catalog.bool_and((
           (l.line ->> 'amount')::BIGINT > 0
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND CASE WHEN v_event IN ('dispute_lost', 'dispute_lost_more', 'dispute_won_after_loss')
                 THEN l.line ->> 'account_role' IN (
                   'conditional_gift_liability', 'agent_gift_liability', 'contribution_income',
                   'dispute', 'promise_receivable')
                 ELSE l.line ->> 'account_role' = 'processor_dispute_receivable' END) IS TRUE), TRUE)
    INTO v_lines_known
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF (v_facts_known
      AND v_lines_known
      AND (v_takes OR v_returns)
      AND p_facts ->> 'destination' = 'core_ledger'
      AND p_facts ->> 'source_family' = 'posted_contributions'
      AND v_taken >= 0
      AND (p_facts ->> 'disputed_amount')::BIGINT >= v_taken + (p_facts ->> 'gift_amount')::BIGINT
      AND (NOT v_returns OR p_facts ->> 'step_before_sha256' IS NOT NULL)
      AND (p_facts ->> 'gift_intent_sha256' IS NULL OR p_facts ->> 'terms' IS NULL)
      AND (v_event = 'dispute_lost' OR p_held = '[]'::JSONB)
      AND p_lines || p_held <> '[]'::JSONB) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_dispute_content_invalid' USING ERRCODE = '22023';
  END IF;

  -- First the lines of the gift, then what the receivable gives up, then what is left for the
  -- money at the provider. A refund that took part of the gift while the dispute was open can
  -- leave less to take than the receivable holds, so the last can stand on either side.
  WITH part AS (
    SELECT l.line, l.place, l.line ->> 'fund_id' AS fund_id, (l.line ->> 'amount')::BIGINT AS cents
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, place)
  ), held AS (
    SELECT h.owed ->> 'fund_id' AS fund_id, (h.owed ->> 'amount')::BIGINT AS cents, h.place
      FROM pg_catalog.jsonb_array_elements(p_held) WITH ORDINALITY AS h(owed, place)
  ), cash AS (
    SELECT f.fund_id, pg_catalog.sum(f.cents) AS cents, pg_catalog.min(f.place) AS place
      FROM (
        SELECT p.fund_id, p.cents, p.place FROM part AS p
         UNION ALL
        SELECT h.fund_id, -h.cents, pg_catalog.jsonb_array_length(p_lines) + h.place FROM held AS h
      ) AS f
     GROUP BY 1
    HAVING pg_catalog.sum(f.cents) <> 0
  ), empty AS (
    SELECT pg_catalog.jsonb_build_object(
             'activity', NULL, 'purpose', NULL, 'missionary_id', NULL,
             'donor_restriction', NULL, 'support_condition', NULL) AS line
  ), written AS (
    SELECT 1 AS block, p.place, v_takes AS debits, p.cents,
           p.line OPERATOR(pg_catalog.-) 'posted_gift_line_id' AS line,
           v_event || ':' || (p.line ->> 'posted_gift_line_id') || ':' || p.place AS line_key
      FROM part AS p
     UNION ALL
    SELECT 2, h.place, FALSE, h.cents,
           n.line || pg_catalog.jsonb_build_object(
             'fund_id', h.fund_id, 'account_role', 'processor_dispute_receivable'),
           v_event || ':owed:' || h.fund_id
      FROM held AS h CROSS JOIN empty AS n
     UNION ALL
    SELECT 3, c.place, v_takes = (c.cents < 0), pg_catalog.abs(c.cents),
           n.line || pg_catalog.jsonb_build_object(
             'fund_id', c.fund_id, 'account_role', 'processor_clearing'),
           v_event || ':' || (p_facts ->> 'posted_gift_id') || ':' || c.fund_id
      FROM cash AS c CROSS JOIN empty AS n
  ), ordered AS (
    SELECT w.*, pg_catalog.row_number() OVER (ORDER BY w.block, w.place) AS ordinal
      FROM written AS w
  )
  SELECT pg_catalog.jsonb_agg(
           o.line || pg_catalog.jsonb_build_object(
             'ordinal', o.ordinal,
             'line_key', o.line_key,
             'side', CASE WHEN o.debits THEN 'debit' ELSE 'credit' END,
             'amount', o.cents)
           ORDER BY o.ordinal),
         pg_catalog.sum(o.cents) FILTER (WHERE o.debits)
    INTO v_lines, amount
    FROM ordered AS o;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', l.line -> 'posted_gift_line_id',
             'amount', l.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', l.place)
           ORDER BY l.place), '[]'::JSONB)
    INTO v_units
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, place);

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 5,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'source', pg_catalog.jsonb_build_object(
      'family', p_facts -> 'source_family',
      'contract_version', p_facts -> 'contract_version',
      'occurrence_type', p_facts -> 'occurrence_type',
      'event', p_facts -> 'event',
      'dispute_step_id', p_facts -> 'dispute_step_id',
      'gift_dispute_id', p_facts -> 'gift_dispute_id',
      'posted_gift_id', p_facts -> 'posted_gift_id',
      'revision', p_facts -> 'source_revision',
      'input_order', 'gift_line_number'
    ),
    'cause', 'subsequent_economic_event',
    'follows', pg_catalog.jsonb_build_object(
      'gift_intent_sha256', p_facts -> 'gift_intent_sha256',
      'gift_dating_fact_id', p_facts -> 'gift_dating_fact_id',
      'step_before_sha256', p_facts -> 'step_before_sha256'
    ),
    'readiness', pg_catalog.jsonb_build_object(
      'revision', p_facts -> 'readiness_revision',
      'evidence_sha256', p_facts -> 'readiness_sha256'
    ),
    'terms', p_facts -> 'terms',
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'amount', amount,
    'dispute', pg_catalog.jsonb_build_object(
      'disputed', p_facts -> 'disputed_amount',
      'of_the_gift', p_facts -> 'gift_amount',
      'above_the_gift', (p_facts ->> 'disputed_amount')::BIGINT - v_taken
        - (p_facts ->> 'gift_amount')::BIGINT
    ) || CASE WHEN v_event = 'dispute_lost_more'
           THEN pg_catalog.jsonb_build_object('taken_before', v_taken) ELSE '{}'::JSONB END,
    'dates', pg_catalog.jsonb_build_object(
      'source_effective_date', p_facts -> 'source_effective_date',
      'discovery_date', p_facts -> 'discovery_date',
      'not_before_date', p_facts -> 'not_before_date',
      'accounting_basis', 'correction_rules',
      'treatment', p_facts -> 'treatment',
      'accounting_date', p_facts -> 'accounting_date',
      'month_state', p_facts -> 'month_state',
      'provider_posting_date', NULL
    ),
    'correction_rules', p_facts -> 'correction_rules',
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version',
      'sha256', p_facts -> 'policy_sha256',
      'rules_version', p_facts -> 'rules_version'
    ),
    'corrects', NULL
  )::TEXT;
  v_intent_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex');

  effect := pg_catalog.jsonb_build_object(
    'builder_version', 5,
    'intent_sha256', v_intent_sha256,
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'destination', p_facts -> 'destination',
    'lines', v_lines
  )::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 4,
    'intent_sha256', v_intent_sha256,
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount', p_facts -> 'gift_amount',
    'units', v_units
  )::TEXT;
END;
$$;

COMMENT ON FUNCTION private.accounting_dispute_content(JSONB, JSONB, JSONB) IS
  'The intent, the entry and the coverage that one step of a dispute asks for, as text (AL-3702).';


CREATE FUNCTION private.accounting_dispute_complete(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_intent JSONB := (p_intent).intent_content::JSONB;
  v_effect JSONB := (p_intent).effect_content::JSONB;
  v_coverage JSONB := (p_intent).coverage_content::JSONB;
  v_takes BOOLEAN := (p_intent).source_event
    IN ('dispute_opened', 'dispute_lost', 'dispute_lost_more');
  v_ends_a_loss BOOLEAN := (p_intent).source_event = 'dispute_won_after_loss';
  v_books RECORD;
  v_fact RECORD;
  v_gift RECORD;
  v_before RECORD;
  v_last RECORD;
BEGIN
  SELECT p.preparation, p.opening_date, d.decided_at
    INTO v_books
    FROM private.accounting_books_state((p_intent).tenant_id, (p_intent).legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = (p_intent).tenant_id
     AND p.legal_entity_id = (p_intent).legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation;

  SELECT * INTO v_fact
    FROM private.accounting_refund_facts_stored(
      (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.opening_date, v_books.decided_at,
      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

  SELECT i.id, i.intent_sha256, e.entry_date INTO v_gift
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.posted_gift_id = (p_intent).posted_gift_id
     AND i.source_event = 'gift_posted';

  SELECT i.id, i.source_event, i.intent_sha256, e.entry_date INTO v_before
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.gift_dispute_id = (p_intent).gift_dispute_id
     AND i.source_fact_id = (v_fact.dispute ->> 'before_fact_id')::UUID;

  SELECT i.id, i.source_event INTO v_last
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.gift_dispute_id = (p_intent).gift_dispute_id
   ORDER BY i.source_revision DESC
   LIMIT 1;

  RETURN (
    (v_fact.event, v_fact.posted_gift_id, v_fact.currency, v_fact.revision,
     (v_fact.dispute ->> 'id')::UUID)
      = ((p_intent).source_event, (p_intent).posted_gift_id, (p_intent).currency,
         (p_intent).source_revision, (p_intent).gift_dispute_id)
    AND v_fact.lines_known
    AND v_fact.gift_left_out IS NULL
    AND NOT v_fact.in_the_opening
    AND (p_intent).gift_intent_id IS NOT DISTINCT FROM v_gift.id
    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
      (p_intent).tenant_id, (p_intent).posted_gift_id, v_books.opening_date,
      v_books.decided_at))
    -- The step before is booked, and not on a later day.
    AND (v_fact.dispute ->> 'before_fact_id' IS NULL OR v_before.id IS NOT NULL)
    AND (p_intent).accounting_date >= GREATEST(
      v_fact.happened_on, v_gift.entry_date, v_before.entry_date)
    AND v_intent @> pg_catalog.jsonb_build_object(
      'intent_version', 5,
      'tenant_id', (p_intent).tenant_id,
      'legal_entity_id', (p_intent).legal_entity_id,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'cause', 'subsequent_economic_event',
      'source', pg_catalog.jsonb_build_object(
        'family', (p_intent).source_family,
        'contract_version', (p_intent).contract_version,
        'event', (p_intent).source_event,
        'dispute_step_id', (p_intent).source_fact_id,
        'gift_dispute_id', (p_intent).gift_dispute_id,
        'posted_gift_id', (p_intent).posted_gift_id,
        'revision', (p_intent).source_revision),
      'dispute', pg_catalog.jsonb_build_object(
        'disputed', v_fact.dispute -> 'disputed',
        'of_the_gift', v_fact.amount,
        'above_the_gift', v_fact.dispute -> 'above_the_gift')
        || CASE WHEN (p_intent).source_event = 'dispute_lost_more'
             THEN pg_catalog.jsonb_build_object('taken_before', v_fact.dispute -> 'taken_before')
             ELSE '{}'::JSONB END,
      'follows', pg_catalog.jsonb_build_object(
        'gift_intent_sha256', v_gift.intent_sha256,
        'gift_dating_fact_id', v_fact.gift_dating_fact_id,
        'step_before_sha256', v_before.intent_sha256),
      'dates', pg_catalog.jsonb_build_object(
        'source_effective_date', v_fact.happened_on,
        'discovery_date', v_fact.recorded_on,
        'accounting_date', (p_intent).accounting_date,
        'provider_posting_date', NULL),
      'policy', pg_catalog.jsonb_build_object(
        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND EXISTS (
      SELECT 1 FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = (p_intent).tenant_id
         AND v.legal_entity_id = (p_intent).legal_entity_id
         AND v.source_family = 'corrections'
         AND v.version = (v_intent #>> '{correction_rules,version}')::BIGINT
         AND v.content_sha256 = v_intent #>> '{correction_rules,sha256}')
    AND v_effect @> pg_catalog.jsonb_build_object(
      'builder_version', 5,
      'destination', 'core_ledger',
      'intent_sha256', (p_intent).intent_sha256,
      'currency', (p_intent).currency)
    AND v_coverage @> pg_catalog.jsonb_build_object(
      'builder_version', 4,
      'intent_sha256', (p_intent).intent_sha256,
      'effect_sha256', (p_intent).effect_sha256,
      'currency', (p_intent).currency,
      'amount', v_fact.amount)
    AND v_effect -> 'lines' = (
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
                 'support_condition', l.support_condition)
               ORDER BY l.ordinal)
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    AND v_coverage -> 'units' = COALESCE((
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', u.posted_gift_line_id,
                 'amount', u.amount,
                 'disposition', u.disposition,
                 'exclusion_reason', u.exclusion_reason,
                 'covered_by_ordinal', u.covered_by_ordinal)
               ORDER BY u.covered_by_ordinal)
        FROM private.accounting_coverage_units AS u
       WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id), '[]'::JSONB)
    AND (p_intent).amount = (
      SELECT pg_catalog.sum(l.debit_amount)
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    -- A line that names a gift line is of the gift or, while the dispute is open, of the
    -- receivable. The money at the provider names none, nor does what a loss clears.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_effect_lines AS l
        LEFT JOIN private.accounting_coverage_units AS u
          ON u.tenant_id = l.tenant_id
         AND u.posting_intent_id = l.posting_intent_id
         AND u.covered_by_ordinal = l.ordinal
       WHERE l.tenant_id = (p_intent).tenant_id
         AND l.posting_intent_id = (p_intent).id
         AND (l.fund_id IS NOT NULL
              AND CASE
                WHEN u.amount IS NOT NULL THEN
                  u.amount = COALESCE(l.debit_amount, l.credit_amount)
                  AND (l.debit_amount IS NOT NULL) = v_takes
                  AND l.account_role <> 'processor_clearing'
                  AND (l.account_role = 'processor_dispute_receivable')
                    = ((p_intent).source_event NOT IN (
                      'dispute_lost', 'dispute_lost_more', 'dispute_won_after_loss'))
                WHEN l.account_role = 'processor_clearing' THEN
                  (p_intent).source_event = 'dispute_lost'
                  OR (l.debit_amount IS NOT NULL) <> v_takes
                ELSE
                  l.account_role = 'processor_dispute_receivable'
                  AND (p_intent).source_event = 'dispute_lost'
                  AND l.credit_amount IS NOT NULL
              END) IS NOT TRUE)
    AND NOT EXISTS (
      SELECT 1 FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id
       GROUP BY l.fund_id
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)
    -- Per gift line exactly the shares of the step.
    AND NOT EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(v_fact.lines) AS f(
               posted_gift_line_id UUID, amount BIGINT)
        FULL JOIN (
          SELECT u.posted_gift_line_id, pg_catalog.sum(u.amount) AS amount
            FROM private.accounting_coverage_units AS u
           WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id
           GROUP BY 1
        ) AS u
          ON u.posted_gift_line_id = f.posted_gift_line_id
       WHERE u.amount IS DISTINCT FROM f.amount)
    -- The provider owes in the Fund where the gift stands.
    AND ((p_intent).source_event <> 'dispute_opened' OR v_gift.id IS NULL OR NOT EXISTS (
      SELECT 1
        FROM private.accounting_coverage_units AS u
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = u.tenant_id
         AND l.posting_intent_id = u.posting_intent_id
         AND l.ordinal = u.covered_by_ordinal
        LEFT JOIN private.accounting_coverage_units AS g
          ON g.tenant_id = u.tenant_id
         AND g.posting_intent_id = v_gift.id
         AND g.posted_gift_line_id = u.posted_gift_line_id
        LEFT JOIN private.accounting_effect_lines AS o
          ON o.tenant_id = g.tenant_id
         AND o.posting_intent_id = g.posting_intent_id
         AND o.ordinal = g.covered_by_ordinal
       WHERE u.tenant_id = (p_intent).tenant_id
         AND u.posting_intent_id = (p_intent).id
         AND o.fund_id IS DISTINCT FROM l.fund_id))
    -- What comes back is what the dispute took, all of it and nothing else. After a loss that is
    -- the loss with every later take.
    AND CASE WHEN v_takes THEN (p_intent).returns_intent_id IS NULL
          ELSE (p_intent).returns_intent_id = v_before.id
               AND CASE WHEN v_ends_a_loss
                     THEN v_before.source_event IN ('dispute_lost', 'dispute_lost_more')
                     ELSE v_before.source_event = 'dispute_opened' END
               AND private.accounting_dispute_taken(
                     (p_intent).tenant_id, (p_intent).gift_dispute_id, (p_intent).source_revision,
                     '{}')
                 = private.accounting_effect_parts((p_intent).tenant_id, (p_intent).id)
        END
    -- The receivable holds what the last step opened, and nothing once the dispute is over.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_dispute_standing(
               (p_intent).tenant_id, (p_intent).gift_dispute_id) AS s
        FULL JOIN (
          SELECT l.fund_id, pg_catalog.sum(l.debit_amount) AS amount
            FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = (p_intent).tenant_id
             AND l.posting_intent_id = v_last.id
             AND v_last.source_event = 'dispute_opened'
             AND l.account_role = 'processor_dispute_receivable'
           GROUP BY l.fund_id
        ) AS o ON o.fund_id = s.fund_id
       WHERE o.amount IS DISTINCT FROM s.amount)
    -- Nothing of the gift is taken twice.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_gift_standing(
               (p_intent).tenant_id, (p_intent).posted_gift_id, '[]') AS s
       WHERE s.amount < 0)
  ) IS TRUE;
END;
$$;

COMMENT ON FUNCTION private.accounting_dispute_complete(private.accounting_posting_intents) IS
  'Whether the entry of a step of a dispute says what Giving kept of that step. Asked at commit (AL-3702).';

CREATE FUNCTION private.native_dispute_intent_holds(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH step AS (
    SELECT s.kind, s.line_shares, d.dispute_id
      FROM private.gift_dispute_steps AS s
      JOIN public.gift_disputes AS d
        ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
     WHERE s.tenant_id = (p_intent).tenant_id
       AND s.gift_dispute_id = (p_intent).gift_dispute_id
       AND s.step = (p_intent).source_revision
  )
  SELECT (p_intent).source_fact_id = private.accounting_dispute_fact_id(
           (p_intent).gift_dispute_id, (p_intent).source_revision)
     AND (p_intent).source_event = (SELECT 'dispute_' || s.kind FROM step AS s)
     AND (p_intent).amount = (
           SELECT pg_catalog.sum(l.debit_amount)
             FROM private.accounting_effect_lines AS l
            WHERE l.tenant_id = (p_intent).tenant_id
              AND l.posting_intent_id = (p_intent).id)
     AND NOT EXISTS (
       SELECT 1
         FROM (
           SELECT u.posted_gift_line_id::TEXT AS line_id, pg_catalog.sum(u.amount) AS amount
             FROM private.accounting_coverage_units AS u
            WHERE u.tenant_id = (p_intent).tenant_id
              AND u.posting_intent_id = (p_intent).id
            GROUP BY u.posted_gift_line_id
         ) AS c
         FULL JOIN (
           SELECT g.key AS line_id, g.value::NUMERIC AS amount
             FROM step AS s
            CROSS JOIN LATERAL pg_catalog.jsonb_each_text(
                    CASE WHEN s.kind IN ('lost', 'won_after_loss')
                      THEN private.gift_dispute_entry_shares(
                        (p_intent).tenant_id, (p_intent).posted_gift_id, s.dispute_id, s.kind)
                      -- The shares of a later take are totals. Its own entries say what it took.
                      WHEN s.kind = 'lost_more' THEN (
                        SELECT pg_catalog.jsonb_object_agg(
                                 e.posted_gift_line_id, -e.amount_delta_cents)
                          FROM public.posted_gift_entries AS e
                         WHERE e.tenant_id = (p_intent).tenant_id
                           AND e.posted_gift_id = (p_intent).posted_gift_id
                           AND e.entry_kind = 'dispute_reversal'
                           AND e.source_key = s.dispute_id || '/' || (p_intent).source_revision::TEXT
                                 || '/' || e.posted_gift_line_id::TEXT)
                      ELSE s.line_shares END) AS g
         ) AS g ON g.line_id = c.line_id
        WHERE c.amount IS DISTINCT FROM g.amount)
     AND CASE WHEN (p_intent).intent_content IS JSON OBJECT
           THEN (p_intent).intent_content::JSONB -> 'follows' @> pg_catalog.jsonb_build_object(
                  'gift_intent_sha256', (
                    SELECT o.intent_sha256 FROM private.accounting_posting_intents AS o
                     WHERE o.tenant_id = (p_intent).tenant_id
                       AND o.id = (p_intent).gift_intent_id
                       AND o.intent_content IS JSON OBJECT))
                AND ((p_intent).returns_intent_id IS NULL
                     OR (p_intent).intent_content::JSONB #>> '{follows,step_before_sha256}' = (
                       SELECT o.intent_sha256 FROM private.accounting_posting_intents AS o
                        WHERE o.tenant_id = (p_intent).tenant_id
                          AND o.id = (p_intent).returns_intent_id))
         END
     AND CASE WHEN (p_intent).returns_intent_id IS NOT NULL
           THEN private.accounting_effect_parts((p_intent).tenant_id, (p_intent).id)
                  = private.accounting_dispute_taken(
                      (p_intent).tenant_id, (p_intent).gift_dispute_id,
                      (p_intent).source_revision, '{}')
           ELSE TRUE END;
$$;

COMMENT ON FUNCTION private.native_dispute_intent_holds(private.accounting_posting_intents) IS
  'Whether a booked step of a dispute still agrees with Giving, for the check of the books after a restore (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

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
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5')) IS NOT TRUE THEN 'rules_unsupported'
$old$,
       $new$    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5', '6')) IS NOT TRUE THEN 'rules_unsupported'
$new$),
      ('private.accounting_gift_admission(uuid,uuid,uuid)', 1,
       $old$IN ('1', '2', '3', '4', '5')
$old$,
       $new$IN ('1', '2', '3', '4', '5', '6')
$new$),
      -- Each loss asks what still stands on its gift. Plan that lookup once per session.
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 0,
       $old$ LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH gift AS (
$old$,
       $new$ LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
BEGIN
  RETURN QUERY
  WITH gift AS (
$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 1,
       $old$                WHEN l.account_role IN ('contribution_income', 'refund') THEN 'revenue'
$old$,
       $new$                WHEN l.account_role IN ('contribution_income', 'refund', 'dispute') THEN 'revenue'
$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 2,
       $old$  HAVING pg_catalog.sum(s.net) <> 0;
$old$,
       $new$  HAVING pg_catalog.sum(s.net) <> 0;
END;
$new$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 1,
       $old$          -- A refund of a gift from before the opening asks for its Fund.
$old$,
       $new$          -- A refund or a dispute of a gift from before the opening asks for its Fund.
$new$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 2,
       $old$              AND EXISTS (
                SELECT 1 FROM public.posted_gift_entries AS e
                 WHERE e.tenant_id = g.tenant_id
                   AND e.posted_gift_id = g.id
                   AND e.entry_kind = 'refund_reversal'
                   AND e.created_at >= p_from - INTERVAL '1 day'
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = e.tenant_id
                        AND r.posted_gift_id = e.posted_gift_id
                        AND r.source_fact_id = private.accounting_refund_fact_id(
                          e.posted_gift_id, e.source_key, e.entry_kind)))))
$old$,
       $new$              AND (EXISTS (
                SELECT 1 FROM public.posted_gift_entries AS e
                 WHERE e.tenant_id = g.tenant_id
                   AND e.posted_gift_id = g.id
                   AND e.entry_kind = 'refund_reversal'
                   AND e.created_at >= p_from - INTERVAL '1 day'
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = e.tenant_id
                        AND r.posted_gift_id = e.posted_gift_id
                        AND r.source_fact_id = private.accounting_refund_fact_id(
                          e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
                SELECT 1
                  FROM public.gift_disputes AS d
                  JOIN private.gift_dispute_steps AS s
                    ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id
                 WHERE d.tenant_id = g.tenant_id
                   AND d.donation_id = g.donation_id
                   AND s.kind IN ('opened', 'lost', 'lost_more')
                   AND s.recorded_at >= p_from - INTERVAL '1 day'
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = s.tenant_id
                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)))))
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 1,
       $old$    'rules_version', CASE WHEN v_costs THEN 5 WHEN v_native THEN 4 ELSE 2 END,
$old$,
       $new$    'rules_version', CASE WHEN v_native THEN 6 ELSE 2 END,
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 2,
       $old$        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
$old$,
       $new$        'accounting_date', CASE WHEN v_native THEN 'correction_rules' ELSE 'not_covered_yet' END,
        'debit', v_dispute_role,
        'credit', CASE WHEN v_native THEN 'processor_dispute_receivable' ELSE 'not_covered_yet' END
      ),
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 3,
       $old$        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
$old$,
       $new$        'accounting_date', CASE WHEN v_native THEN 'correction_rules' ELSE 'not_covered_yet' END,
        'undoes', 'dispute_lost'
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 4,
       $old$    ) OPERATOR(pg_catalog.-) CASE WHEN v_native THEN 'gift_toward_missionary' ELSE '' END,
$old$,
       $new$    ) OPERATOR(pg_catalog.-) CASE WHEN v_native
        THEN ARRAY['open_dispute', 'gift_toward_missionary'] ELSE ARRAY[]::TEXT[] END,
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 5,
       $old$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
$old$,
       $new$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;

  IF v_native THEN
    v_rules := content::JSONB;
    content := (v_rules || pg_catalog.jsonb_build_object(
      'account_roles', v_rules -> 'account_roles' || pg_catalog.jsonb_build_object(
        'processor_dispute_receivable', 'asset'),
      'events', v_rules -> 'events' || pg_catalog.jsonb_build_object(
        'dispute_opened', pg_catalog.jsonb_build_object(
          'recorded_as', 'step_of_the_dispute',
          'source_date', 'source_effective_date',
          'accounting_date', 'correction_rules',
          'debit', 'processor_dispute_receivable',
          'credit', 'processor_clearing'),
        'dispute_won', pg_catalog.jsonb_build_object(
          'recorded_as', 'step_of_the_dispute',
          'source_date', 'source_effective_date',
          'accounting_date', 'correction_rules',
          'undoes', 'dispute_opened'),
        'dispute_called_off', pg_catalog.jsonb_build_object(
          'recorded_as', 'step_of_the_dispute',
          'source_date', 'source_effective_date',
          'accounting_date', 'correction_rules',
          'undoes', 'dispute_opened'),
        'dispute_lost', v_rules #> '{events,dispute_lost}' || pg_catalog.jsonb_build_object(
          'credit_beyond_what_is_owed', 'processor_clearing'))))::TEXT;
  END IF;
$new$),
      ('private.accounting_posted_gifts_changed(uuid,uuid,bigint,date)', 1,
       $old$       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
    )
$old$,
       $new$       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
       UNION
      -- A step of a dispute that has something to book, by the same rule as the list of what
      -- waits, so that nobody is sent to an empty one.
      SELECT g.id
        FROM private.effective_gift_dispute_steps AS s
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
        JOIN public.posted_gifts AS g
          ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
        LEFT JOIN private.gift_dispute_steps AS b
          ON b.tenant_id = s.tenant_id
         AND b.gift_dispute_id = s.gift_dispute_id
         AND b.step = s.step - 1
        LEFT JOIN LATERAL (
          SELECT pg_catalog.min(l.created_at) AS written_at
            FROM public.posted_gift_entries AS l
           WHERE l.tenant_id = s.tenant_id
             AND l.posted_gift_id = g.id
             AND l.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                                  WHEN 'lost_more' THEN 'dispute_reversal'
                                  WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
             AND pg_catalog.split_part(l.source_key, '/', 1) = d.dispute_id
             -- A later take names its step between the dispute and the line.
             AND CASE s.kind
                   WHEN 'lost' THEN pg_catalog.split_part(l.source_key, '/', 3) = ''
                   WHEN 'lost_more' THEN pg_catalog.split_part(l.source_key, '/', 3) <> ''
                     AND pg_catalog.split_part(l.source_key, '/', 2) = s.step::TEXT
                   ELSE TRUE END
        ) AS w ON true
       WHERE s.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = s.tenant_id
              AND i.gift_dispute_id = s.gift_dispute_id
              AND i.source_revision = s.step)
         AND CASE WHEN w.written_at IS NOT NULL THEN
                 s.kind IN ('lost', 'lost_more') OR b.kind IN ('lost', 'lost_more')
               WHEN s.kind = 'lost' THEN
                 b.kind = 'opened' AND b.gift_cents > 0 AND b.line_shares IS NOT NULL
               ELSE s.kind NOT IN ('won_after_loss', 'lost_more') AND s.gift_cents > 0 AND s.line_shares IS NOT NULL
             END
         AND NOT (GREATEST(w.written_at, s.recorded_at) < v_approved
                  AND (s.happened_at AT TIME ZONE v_zone)::DATE < v_opening)
       UNION
      -- A loss that has no kept step. The list can't show it, but it lowered its gift.
      SELECT l.posted_gift_id
        FROM public.posted_gift_entries AS l
        JOIN public.posted_gifts AS g
          ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
       WHERE l.tenant_id = p_tenant_id
         AND l.legal_entity_id = p_legal_entity_id
         AND l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
         AND NOT EXISTS (
           SELECT 1
             FROM public.gift_disputes AS d
             JOIN private.gift_dispute_steps AS s
               ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id AND s.kind = 'lost'
            WHERE d.tenant_id = l.tenant_id
              AND d.donation_id = g.donation_id
              AND d.dispute_id = pg_catalog.split_part(l.source_key, '/', 1))
         AND NOT (l.created_at < v_approved
                  AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
    )
$new$),
      ('private.accounting_posted_gifts_changed(uuid,uuid,bigint,date)', 2,
       $old$         HAVING pg_catalog.sum(l.amount_delta_cents) FILTER (
                  WHERE l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')) < 0
             OR pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
$old$,
       $new$         HAVING pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
$new$),
      ('private.accounting_posting_intent_complete()', 1,
       $old$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
$old$,
       $new$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
          WHEN NEW.gift_dispute_id IS NOT NULL THEN private.accounting_dispute_complete(NEW)
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$  v_refund_role TEXT;
$old$,
       $new$  v_refund_role TEXT;
  v_dispute_role TEXT;
  v_before UUID;
  v_before_on DATE;
  v_after UUID[];
  v_facts JSONB;
  v_has_steps BOOLEAN;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $old$  v_undecided := private.native_policy_undecided(v_policy.content);
$old$,
       $new$  -- Rules from before version 6 don't cover an open dispute. The refunds go on under them.
  v_dispute_role := CASE WHEN (
      v_policy.content ->> 'rules_version' = '6'
      AND v_policy.content #>> '{events,dispute_opened,debit}' = 'processor_dispute_receivable'
      AND v_policy.content #>> '{events,dispute_lost,accounting_date}' = 'correction_rules'
      AND v_policy.content #>> '{events,dispute_lost,debit}' IN ('contribution_income', 'dispute')
    ) IS TRUE THEN v_policy.content #>> '{events,dispute_lost,debit}' END;
  v_undecided := private.native_policy_undecided(v_policy.content);
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 3,
       $old$    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5')
$old$,
       $new$    WHEN (v_policy.content ->> 'rules_version' IN ('4', '5', '6')
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 4,
       $old$    v_first := NULL;
    v_first_month := NULL;
$old$,
       $new$    v_first := NULL;
    v_first_month := NULL;
    v_before := COALESCE(v_fact.returns_refund_id, (v_fact.dispute ->> 'before_fact_id')::UUID);
    v_before_on := NULL;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 5,
       $old$       AND i.source_event = 'refund'
       AND i.source_fact_id = v_fact.returns_refund_id;

    IF EXISTS (
$old$,
       $new$       AND i.source_event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more',
                              'dispute_called_off')
       AND i.source_fact_id = v_before;

    IF EXISTS (
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 6,
       $old$      v_state := 'excluded';
      v_reason := 'refund_in_the_opening';
    ELSIF v_fact.happened_on IS NULL THEN
$old$,
       $new$      v_state := 'excluded';
      v_reason := CASE WHEN v_fact.dispute IS NULL THEN 'refund_in_the_opening'
        ELSE 'dispute_in_the_opening' END;
    ELSIF v_fact.dispute ->> 'nothing' IS NOT NULL THEN
      v_state := 'excluded';
      v_reason := v_fact.dispute ->> 'nothing';
    ELSIF v_fact.dispute IS NOT NULL AND v_dispute_role IS NULL THEN
      v_reason := 'dispute_rules_not_confirmed';
    ELSIF v_fact.happened_on IS NULL THEN
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 7,
       $old$               v_refund_role, v_gift_lines, v_kind IS NOT NULL) AS t;
$old$,
       $new$               v_refund_role, v_gift_lines, v_kind IS NOT NULL, v_dispute_role) AS t;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 8,
       $old$      SELECT (t.turn ->> 'refund_id')::UUID INTO v_first
        FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
       WHERE (t.turn ->> 'turn')::INTEGER = (v_turn ->> 'turn')::INTEGER - 1;

      -- One that is ready has all before it in its own month, so the one before is enough.
      SELECT pg_catalog.date_trunc(
               'month', (i.item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE
        INTO v_first_month
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item #>> '{shown,refund_id}' = v_first::TEXT
         AND i.item #>> '{shown,state}' = 'ready';
$old$,
       $new$      v_after := ARRAY(
        SELECT a.id::UUID FROM pg_catalog.jsonb_array_elements_text(v_turn -> 'after') AS a(id));
      v_first := v_after[1];

      -- One that is ready has all before it in its own month, so those just before are enough.
      SELECT CASE WHEN pg_catalog.count(*) = pg_catalog.cardinality(v_after)
                       AND pg_catalog.count(DISTINCT m.month) = 1 THEN pg_catalog.min(m.month) END,
             pg_catalog.max(m.booked_on) FILTER (WHERE m.id = v_before)
        INTO v_first_month, v_before_on
        FROM (
          SELECT (i.item #>> '{shown,refund_id}')::UUID AS id, d.booked_on,
                 pg_catalog.date_trunc('month', d.booked_on::TIMESTAMP)::DATE AS month
            FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
           CROSS JOIN LATERAL (
             SELECT (i.item #>> '{shown,accounting_date}')::DATE AS booked_on) AS d
           WHERE (i.item #>> '{shown,refund_id}')::UUID = ANY (v_after)
             AND i.item #>> '{shown,state}' = 'ready'
        ) AS m;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 9,
       $old$        v_reason := COALESCE(v_reason, 'refund_not_released');
      ELSIF v_fact.event = 'refund' AND v_known ->> 'waits_for' IS NOT NULL THEN
        v_reason := v_known ->> 'waits_for';
$old$,
       $new$        v_reason := COALESCE(v_reason, 'refund_not_released');
      ELSIF v_fact.dispute IS NOT NULL AND v_before IS NOT NULL AND v_refund.id IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
               WHERE t.turn ->> 'refund_id' = v_before::TEXT) THEN
        SELECT CASE WHEN r.in_the_opening THEN 'dispute_open_at_the_opening'
                    ELSE 'dispute_step_first' END
          INTO v_reason
          FROM private.accounting_refund_facts(
            p_tenant_id, p_legal_entity_id, opening_date, approved_at, ARRAY[v_before], NULL,
            v_fact.posted_gift_id) AS r;
      ELSIF v_fact.event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
            AND v_known ->> 'waits_for' IS NOT NULL THEN
        v_reason := v_known ->> 'waits_for';
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 10,
       $old$      ELSIF v_first IS NOT NULL AND v_first_month IS NULL THEN
        v_reason := 'another_refund_first';
      END IF;
$old$,
       $new$      ELSIF v_first IS NOT NULL AND v_first_month IS NULL THEN
        v_reason := CASE WHEN v_before = ANY (v_after) AND v_before_on IS NULL
          THEN 'dispute_step_first' ELSE 'another_refund_first' END;
      END IF;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 11,
       $old$      v_not_before := GREATEST(v_fact.happened_on, v_gift.entry_date, v_refund.entry_date);
$old$,
       $new$      v_not_before := GREATEST(
        v_fact.happened_on, v_gift.entry_date, v_refund.entry_date, v_before_on);
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 12,
       $old$           <> v_first_month THEN
      v_reason := 'another_refund_first';
$old$,
       $new$           <> v_first_month THEN
      v_reason := CASE WHEN v_before = ANY (v_after) THEN 'dispute_step_first'
        ELSE 'another_refund_first' END;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 13,
       $old$        'month_state', v_answer -> 'period_state'),
      'revision', v_fact.revision,
      'gift_lines', CASE WHEN v_fact.event = 'refund' THEN v_known -> 'lines' END,
      'parts', v_turn -> 'parts',
$old$,
       $new$        'month_state', v_answer -> 'period_state')
        || CASE WHEN v_fact.dispute IS NULL THEN '{}'::JSONB
             ELSE pg_catalog.jsonb_build_object('dispute', pg_catalog.jsonb_build_object(
               'id', v_fact.dispute -> 'id',
               'step', v_fact.dispute -> 'step',
               'disputed', v_fact.dispute -> 'disputed',
               'above_the_gift', v_fact.dispute -> 'above_the_gift')
               || CASE WHEN v_fact.event = 'dispute_lost_more'
                    THEN pg_catalog.jsonb_build_object(
                      'taken_before', v_fact.dispute -> 'taken_before')
                    ELSE '{}'::JSONB END) END,
      'revision', v_fact.revision,
      'gift_lines', CASE WHEN v_fact.event IN (
          'refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
        THEN v_known -> 'lines' END,
      'parts', v_turn -> 'parts',
      'held', v_turn -> 'held',
      'before_id', CASE WHEN v_fact.dispute IS NOT NULL THEN v_before END,
      'returns_refund_id', v_fact.returns_refund_id,
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 14,
       $old$      'returns_intent_id', v_refund.id,
      'returns_intent_sha256', v_refund.intent_sha256));
$old$,
       $new$      'returns_intent_id', CASE WHEN v_fact.returns_refund_id IS NOT NULL THEN v_refund.id END,
      'returns_intent_sha256', v_refund.intent_sha256));
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 15,
       $old$      SELECT * INTO v_compiled
        FROM private.accounting_gift_content(
          pg_catalog.jsonb_build_object(
            'tenant_id', p_tenant_id,
$old$,
       $new$      v_facts := pg_catalog.jsonb_build_object(
            'tenant_id', p_tenant_id,
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 16,
       $old$            'readiness_revision', v_evidence.revision,
            'readiness_sha256', v_evidence.evidence_sha256),
          v_parts);

$old$,
       $new$            'readiness_revision', v_evidence.revision,
            'readiness_sha256', v_evidence.evidence_sha256);

      IF v_item #> '{shown,dispute}' IS NULL THEN
        SELECT (v_item #>> '{shown,amount}')::BIGINT AS amount, c.* INTO v_compiled
          FROM private.accounting_gift_content(v_facts, v_parts) AS c;
      ELSE
        SELECT * INTO v_compiled
          FROM private.accounting_dispute_content(
            v_facts OPERATOR(pg_catalog.-) ARRAY['refund_id', 'amount', 'returns_intent_sha256']
              || pg_catalog.jsonb_build_object(
                'dispute_step_id', v_item #> '{shown,refund_id}',
                'gift_dispute_id', v_item #> '{shown,dispute,id}',
                'gift_amount', v_item #> '{shown,amount}',
                'disputed_amount', v_item #> '{shown,dispute,disputed}',
                'taken_before', v_item #> '{shown,dispute,taken_before}',
                'step_before_sha256', COALESCE(v_item ->> 'returns_intent_sha256', (
                  SELECT pg_catalog.encode(pg_catalog.sha256(
                           pg_catalog.convert_to(b.intent ->> 'intent', 'UTF8')), 'hex')
                    FROM pg_catalog.jsonb_array_elements(intents) AS b(intent)
                   WHERE b.intent -> 'refund_id' = v_item -> 'before_id'))),
            v_parts, v_item -> 'held');
      END IF;

$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 17,
       $old$        'currency', v_item #> '{shown,currency}',
        'amount', v_item #> '{shown,amount}',
        'accounting_date', v_item #> '{shown,accounting_date}',
        'gift_intent_id', v_item -> 'gift_intent_id',
        'returns_intent_id', v_item -> 'returns_intent_id',
$old$,
       $new$        'currency', v_item #> '{shown,currency}',
        'amount', v_compiled.amount,
        'gift_amount', v_item #> '{shown,amount}',
        'dispute', v_item #> '{shown,dispute}',
        'accounting_date', v_item #> '{shown,accounting_date}',
        'gift_intent_id', v_item -> 'gift_intent_id',
        'returns_intent_id', v_item -> 'returns_intent_id',
        'returns_refund_id', v_item -> 'returns_refund_id',
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 18,
       $old$      SELECT v_unposted || pg_catalog.jsonb_agg(
               p.part || pg_catalog.jsonb_build_object(
$old$,
       $new$      SELECT v_unposted || COALESCE(pg_catalog.jsonb_agg(
               p.part || pg_catalog.jsonb_build_object(
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 23,
       $old$      ELSIF v_turn IS NULL THEN
        v_reason := 'nothing_left';
$old$,
       $new$      ELSIF v_turn IS NULL AND v_fact.event = 'dispute_lost_more' AND EXISTS (
        SELECT 1
          FROM private.accounting_refund_facts(
                 p_tenant_id, p_legal_entity_id, opening_date, approved_at, NULL, NULL,
                 v_fact.posted_gift_id) AS r
         WHERE r.place < v_fact.place
           AND r.event IN ('refund_returned', 'dispute_won_after_loss')
           AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
              WHERE t.turn ->> 'refund_id' = r.refund_id::TEXT)) THEN
        v_reason := 'another_refund_first';
      ELSIF v_turn IS NULL THEN
        v_reason := 'nothing_left';
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 22,
       $old$                 'net', CASE WHEN v_item #>> '{shown,event}' = 'refund' THEN -1 ELSE 1 END
                          * (p.part ->> 'amount')::BIGINT))
$old$,
       $new$                 'net', CASE WHEN v_item #>> '{shown,event}'
                               IN ('refund', 'dispute_lost', 'dispute_lost_more')
                          THEN -1 ELSE 1 END
                          * (p.part ->> 'amount')::BIGINT)), '[]'::JSONB)
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 19,
       $old$             FILTER (WHERE i.intent ->> 'event' = 'refund_returned'), 0))
    INTO v_totals
$old$,
       $new$             FILTER (WHERE i.intent ->> 'event' = 'refund_returned'), 0)),
         pg_catalog.bool_or(i.intent ->> 'dispute' IS NOT NULL)
    INTO v_totals, v_has_steps
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 20,
       $old$  content := pg_catalog.jsonb_build_object(
    'review_version', 2,
$old$,
       $new$  -- A release of refunds alone keeps the text it always had.
  IF v_has_steps THEN
    v_totals := v_totals || pg_catalog.jsonb_build_object('disputes', (
      SELECT pg_catalog.jsonb_object_agg(d.event, d.amount)
        FROM (
          SELECT i.intent ->> 'event' AS event,
                 pg_catalog.sum((i.intent ->> 'gift_amount')::BIGINT) AS amount
            FROM pg_catalog.jsonb_array_elements(intents) AS i(intent)
           WHERE i.intent ->> 'dispute' IS NOT NULL
           GROUP BY 1
        ) AS d));
  END IF;

  content := pg_catalog.jsonb_build_object(
    'review_version', CASE WHEN v_has_steps THEN 4 ELSE 2 END,
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 21,
       $old$      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'refund_id', i.intent -> 'refund_id',
                 'event', i.intent -> 'event',
$old$,
       $new$      SELECT pg_catalog.jsonb_agg(
               CASE WHEN i.intent ->> 'dispute' IS NULL
                 THEN pg_catalog.jsonb_build_object('refund_id', i.intent -> 'refund_id')
                 ELSE pg_catalog.jsonb_build_object(
                   'dispute_step_id', i.intent -> 'refund_id',
                   'gift_dispute_id', i.intent #> '{dispute,id}',
                   'gift_amount', i.intent -> 'gift_amount') END
               || pg_catalog.jsonb_build_object(
                 'event', i.intent -> 'event',
$new$),
      ('private.accounting_refund_facts(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $old$opening_holds bigint, place bigint)$old$,
       $new$opening_holds bigint, place bigint, dispute jsonb)$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 0,
       $old$    p_tenant_id, p_legal_entity_id, p_opening_date);
BEGIN
$old$,
       $new$    p_tenant_id, p_legal_entity_id, p_opening_date);
  -- Use a single key for one gift and the full UUID range for a review of all gifts.
  v_first_gift UUID := COALESCE(p_posted_gift_id, '00000000-0000-0000-0000-000000000000');
  v_last_gift UUID := COALESCE(p_posted_gift_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff');
BEGIN
  -- Each gift on the page asks for its own turns. Reuse that plan, but keep the
  -- custom plan for the whole entity. The function's SET restores the caller's mode.
  IF p_posted_gift_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('plan_cache_mode', 'force_generic_plan', true);
  END IF;

$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $old$opening_holds bigint, place bigint)$old$,
       $new$opening_holds bigint, place bigint, dispute jsonb)$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 2,
       $old$ SET plan_cache_mode TO 'force_custom_plan'
$old$,
       $new$ SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 3,
       $old$                     AND (private.accounting_environment() IN ('disposable', 'shared')) IS NOT TRUE
$old$,
       $new$                     AND ((SELECT private.accounting_environment()) IN ('disposable', 'shared'))
                       IS NOT TRUE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 4,
       $old$  WITH found AS (
$old$,
       $new$  -- A gift has nothing to show when every step of its disputes is booked and nothing was
  -- refunded, unless one of them is asked for. Its steps stay out of the sorting.
  WITH shown AS MATERIALIZED (
    SELECT g.id
      FROM private.gift_dispute_steps AS s
      JOIN public.gift_disputes AS d
        ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = s.tenant_id
       AND i.gift_dispute_id = s.gift_dispute_id
       AND i.source_revision = s.step
     WHERE s.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.id BETWEEN v_first_gift AND v_last_gift
       AND (g.id = p_posted_gift_id) IS NOT FALSE
       AND (i.id IS NULL OR i.source_fact_id = ANY (p_refund_ids || p_after_refund_id))
     UNION
    SELECT e.posted_gift_id
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement')
       AND e.posted_gift_id BETWEEN v_first_gift AND v_last_gift
       AND (e.posted_gift_id = p_posted_gift_id) IS NOT FALSE
  ), found AS (
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 5,
       $old$           (pg_catalog.array_agg(e.id ORDER BY e.id))[1] AS one_entry
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement')
       AND (p_posted_gift_id IS NULL OR e.posted_gift_id = p_posted_gift_id)
$old$,
       $new$           (pg_catalog.array_agg(e.id ORDER BY e.id))[1] AS one_entry,
           NULL::UUID AS dispute_id, NULL::INTEGER AS step, NULL::BIGINT AS gift_cents,
           NULL::BOOLEAN AS shared, NULL::TIMESTAMPTZ AS accepted_at
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement')
       AND e.posted_gift_id BETWEEN v_first_gift AND v_last_gift
       AND (e.posted_gift_id = p_posted_gift_id) IS NOT FALSE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 6,
       $old$     GROUP BY e.posted_gift_id, e.entry_kind, pg_catalog.split_part(e.source_key, '/', 1)
  ), fact AS MATERIALIZED (
    -- Within a gift the order is the one Giving wrote its changes in. A transaction that began
    -- first may have written last, so a change never stands before an earlier one of its gift.
    SELECT p.*, pg_catalog.row_number() OVER (
             ORDER BY p.placed_at, p.gift_id, p.last_number, p.recorded_at, p.id) AS place
      FROM (
        SELECT f.*, pg_catalog.max(f.recorded_at) OVER (
                 PARTITION BY f.gift_id ORDER BY f.last_number, f.recorded_at, f.id) AS placed_at
          FROM found AS f
      ) AS p
$old$,
       $new$     GROUP BY e.posted_gift_id, e.entry_kind, pg_catalog.split_part(e.source_key, '/', 1)
     UNION ALL
    -- A step of a dispute. A loss, and a win after it, count from what Giving wrote for them.
    -- Keep the entry's order but check acceptance separately. The entry can bear
    -- the start of a transaction begun before the approval of the opening.
    -- The ID of a step is worked out for the few that are asked for.
    SELECT NULL::UUID, 'dispute_' || s.kind, g.id, d.dispute_id,
           COALESCE(w.recorded_at, s.recorded_at), s.happened_at, COALESCE(w.last_number, 0),
           w.one_entry, s.gift_dispute_id, s.step, s.gift_cents, s.line_shares IS NOT NULL,
           s.recorded_at
      FROM private.effective_gift_dispute_steps AS s
      JOIN public.gift_disputes AS d
        ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
      LEFT JOIN (
        SELECT e.posted_gift_id, e.entry_kind,
               pg_catalog.split_part(e.source_key, '/', 1) AS reference,
               -- A later take names its step between the dispute and the line. A win gives back
               -- all of them, so there the step tells nothing.
               CASE WHEN e.entry_kind = 'dispute_reversal'
                         AND pg_catalog.split_part(e.source_key, '/', 3) <> ''
                 THEN pg_catalog.split_part(e.source_key, '/', 2)::INTEGER END AS late_step,
               pg_catalog.min(e.created_at) AS recorded_at,
               COALESCE(pg_catalog.max(e.entry_number), 0) AS last_number,
               (pg_catalog.array_agg(e.id ORDER BY e.id))[1] AS one_entry
          FROM public.posted_gift_entries AS e
         WHERE e.tenant_id = p_tenant_id
           AND e.legal_entity_id = p_legal_entity_id
           AND e.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
           AND e.posted_gift_id IN (SELECT o.id FROM shown AS o)
         GROUP BY 1, 2, 3, 4
      ) AS w
        ON w.posted_gift_id = g.id
       AND w.reference = d.dispute_id
       AND w.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                            WHEN 'lost_more' THEN 'dispute_reversal'
                            WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
       AND w.late_step IS NOT DISTINCT FROM CASE s.kind WHEN 'lost_more' THEN s.step END
     WHERE s.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.id IN (SELECT o.id FROM shown AS o)
  ), fact AS MATERIALIZED (
    -- Within a gift the order is the one Giving wrote its changes in. A transaction that began
    -- first may have written last, so a change never stands before an earlier one of its gift.
    -- A step that changed no line has no number in that order. It stands where it was
    -- recorded, and never behind a later step of its dispute.
    SELECT q.*,
           -- What a lost dispute takes later follows the loss when that has something to book.
           CASE WHEN q.entry_kind = 'dispute_lost_more' THEN
                  q.entry_before IS NOT NULL
                  OR q.kind_two_before = 'dispute_opened'
                     AND q.cents_two_before > 0 AND q.shared_two_before
                WHEN q.kind_before IN ('dispute_lost', 'dispute_lost_more')
                  THEN q.one_entry IS NOT NULL
             ELSE q.cents_before > 0 AND q.shared_before END AS follows,
           CASE WHEN q.step IS NULL THEN NULL
                WHEN q.entry_kind = 'dispute_won_after_loss'
                     AND (q.kind_before IN ('dispute_lost', 'dispute_lost_more')) IS NOT TRUE
                  THEN 'dispute_loss_not_recorded'
                WHEN q.one_entry IS NOT NULL THEN NULL
                WHEN q.entry_kind = 'dispute_lost' AND q.kind_before = 'dispute_opened'
                     AND q.cents_before > 0 AND q.shared_before THEN NULL
                WHEN q.entry_kind = 'dispute_opened' AND NOT q.shared
                  THEN 'dispute_before_the_gift'
                WHEN q.entry_kind IN ('dispute_lost', 'dispute_won_after_loss')
                     OR q.gift_cents = 0
                  THEN 'dispute_above_the_gift' END AS nothing,
           pg_catalog.row_number() OVER (
             ORDER BY q.placed_at, q.gift_id, q.last_number, q.dispute_id, q.step,
                      q.recorded_at, q.id) AS place
      FROM (
        SELECT p.*,
               pg_catalog.min(p.written_in_turn) OVER (
                 steps ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS placed_at,
               pg_catalog.lag(p.entry_kind) OVER steps AS kind_before,
               pg_catalog.lag(p.gift_cents) OVER steps AS cents_before,
               pg_catalog.lag(p.shared) OVER steps AS shared_before,
               pg_catalog.lag(p.one_entry) OVER steps AS entry_before,
               pg_catalog.lag(p.entry_kind, 2) OVER steps AS kind_two_before,
               pg_catalog.lag(p.gift_cents, 2) OVER steps AS cents_two_before,
               pg_catalog.lag(p.shared, 2) OVER steps AS shared_two_before,
               pg_catalog.lead(p.entry_kind) OVER steps AS kind_after,
               pg_catalog.lead(p.one_entry) OVER steps AS entry_after
          FROM (
            SELECT f.*, CASE WHEN f.one_entry IS NULL THEN f.recorded_at
                          ELSE pg_catalog.max(f.recorded_at) OVER (
                            PARTITION BY f.gift_id, f.one_entry IS NULL
                            ORDER BY f.last_number, f.recorded_at, f.id) END AS written_in_turn
              FROM found AS f
          ) AS p
        WINDOW steps AS (PARTITION BY COALESCE(p.dispute_id, p.id) ORDER BY p.step)
      ) AS q
     -- The way a dispute that was opened without shares ended took nothing either.
     WHERE (q.entry_kind IN ('dispute_won', 'dispute_called_off') AND NOT q.shared) IS NOT TRUE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 7,
       $old$     WHERE CASE WHEN p_refund_ids IS NOT NULL THEN f.id = ANY (p_refund_ids)
$old$,
       $new$     WHERE CASE WHEN p_refund_ids IS NOT NULL THEN COALESCE(
                    f.id, private.accounting_dispute_fact_id(f.dispute_id, f.step))
                  = ANY (p_refund_ids)
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 8,
       $old$                         SELECT a.place FROM fact AS a WHERE a.id = p_after_refund_id))
$old$,
       $new$                         SELECT a.place FROM fact AS a
                          WHERE COALESCE(
                              a.id, private.accounting_dispute_fact_id(a.dispute_id, a.step))
                            = p_after_refund_id))
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 9,
       $old$  SELECT a.id,
$old$,
       $new$  SELECT COALESCE(a.id, private.accounting_dispute_fact_id(a.dispute_id, a.step)),
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 10,
       $old$                     WHERE i.tenant_id = p_tenant_id
                       AND i.posted_gift_id = f.gift_id
                       AND i.source_fact_id = f.id)
$old$,
       $new$                     WHERE i.tenant_id = p_tenant_id
                       AND i.posted_gift_id = f.gift_id
                       AND i.source_fact_id = f.id)
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_posting_intents AS i
                     WHERE i.tenant_id = p_tenant_id
                       AND i.gift_dispute_id = f.dispute_id
                       AND i.source_revision = f.step)
                  -- What books nothing is shown while it is the last that is known of its
                  -- dispute, and what the books can't show stays beside the loss it explains.
                  AND (f.nothing IS NULL
                       OR f.entry_kind IN ('dispute_opened', 'dispute_lost') AND f.kind_after IS NULL
                       OR f.nothing = 'dispute_before_the_gift'
                          AND f.kind_after = 'dispute_lost'
                          AND f.entry_after IS NOT NULL
                          AND NOT EXISTS (
                            SELECT 1 FROM private.accounting_posting_intents AS i
                             WHERE i.tenant_id = p_tenant_id
                               AND i.gift_dispute_id = f.dispute_id
                               AND i.source_revision = f.step + 1))
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 11,
       $old$                WHEN (f.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date THEN TRUE
                ELSE COALESCE((
$old$,
       $new$                WHEN f.accepted_at >= p_approved_at THEN FALSE
                WHEN (f.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date THEN TRUE
                -- A step has the provider's own time already.
                WHEN f.step IS NOT NULL THEN FALSE
                ELSE COALESCE((
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 12,
       $old$        AND e.posted_gift_id = a.gift_id
        AND e.id = a.one_entry
$old$,
       $new$        AND e.posted_gift_id = a.gift_id
        AND e.id = a.one_entry
        AND a.step IS NULL
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 13,
       $old$         CASE a.entry_kind WHEN 'refund_reinstatement' THEN private.accounting_refund_fact_id(
           a.gift_id, a.reference, 'refund_reversal') END,
         CASE a.entry_kind WHEN 'refund_reversal' THEN 'refund' ELSE 'refund_returned' END,
$old$,
       $new$         CASE WHEN a.entry_kind = 'refund_reinstatement' THEN private.accounting_refund_fact_id(
                a.gift_id, a.reference, 'refund_reversal')
              WHEN a.entry_kind IN ('dispute_won', 'dispute_called_off', 'dispute_won_after_loss')
                THEN b.before_id END,
         CASE a.entry_kind WHEN 'refund_reversal' THEN 'refund'
           WHEN 'refund_reinstatement' THEN 'refund_returned' ELSE a.entry_kind END,
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 14,
       $old$         m.amount, m.lines, m.known AND t.id IS NOT NULL, m.revision,
         a.recorded_at, (a.recorded_at AT TIME ZONE v_zone)::DATE, d.happened_on,
         a.held, n.opening_holds, a.place
    FROM (
      SELECT pg_catalog.count(*) FILTER (
               WHERE j.held AND NOT j.recorded_outside_asym) AS opening_holds
$old$,
       $new$         CASE WHEN a.step IS NULL THEN m.amount ELSE COALESCE(m.amount, o.amount, 0) END,
         CASE WHEN a.step IS NULL THEN m.lines ELSE COALESCE(m.lines, o.lines, '[]'::JSONB) END,
         CASE WHEN a.step IS NULL THEN m.known
              WHEN m.lines IS NOT NULL THEN m.known
              ELSE a.nothing IS NULL AND o.known IS NOT FALSE END AND t.id IS NOT NULL,
         COALESCE(a.step, m.revision),
         a.recorded_at, (a.recorded_at AT TIME ZONE v_zone)::DATE,
         CASE WHEN a.step IS NULL THEN d.happened_on ELSE s.happened_on END,
         a.held, n.opening_holds, a.place,
         CASE WHEN a.step IS NOT NULL THEN pg_catalog.jsonb_build_object(
           'id', a.dispute_id,
           'step', a.step,
           'disputed', o.disputed,
           'above_the_gift', o.disputed - COALESCE(o.taken, m.amount, o.amount, 0),
           'taken_before', o.taken - m.amount,
           'before_fact_id', b.before_id,
           'before_event', CASE WHEN b.before_id IS NOT NULL THEN a.kind_before END,
           'nothing', a.nothing) END
    FROM (
      SELECT pg_catalog.count(*) FILTER (
               WHERE j.held AND NOT j.recorded_outside_asym AND j.step IS NULL) AS opening_holds
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 15,
       $old$              AND (e.amount_delta_cents < 0) = (a.entry_kind = 'refund_reversal')) IS TRUE)
$old$,
       $new$              AND (e.amount_delta_cents < 0)
                = (a.entry_kind IN ('refund_reversal', 'dispute_lost', 'dispute_lost_more'))) IS TRUE)
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 16,
       $old$       FROM public.posted_gift_entries AS e
       LEFT JOIN public.posted_gift_lines AS l
         ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
      WHERE e.tenant_id = p_tenant_id
        AND e.posted_gift_id = a.gift_id
        AND e.entry_kind = a.entry_kind
        AND pg_catalog.split_part(e.source_key, '/', 1) = a.reference
   ) AS m ON true
$old$,
       $new$       FROM (
         -- A win gives back the loss and every later take, each in its own entry, so a line of
         -- the gift can come back in more than one of them.
         SELECT w.tenant_id, w.posted_gift_line_id, w.currency,
                pg_catalog.sum(w.amount_delta_cents)::BIGINT AS amount_delta_cents,
                pg_catalog.max(w.entry_number) AS entry_number
           FROM public.posted_gift_entries AS w
          WHERE w.tenant_id = p_tenant_id
           AND w.posted_gift_id = a.gift_id
           AND w.entry_kind = CASE a.entry_kind
                 WHEN 'dispute_lost' THEN 'dispute_reversal'
                 WHEN 'dispute_lost_more' THEN 'dispute_reversal'
                 WHEN 'dispute_won_after_loss' THEN 'dispute_reinstatement'
                 ELSE a.entry_kind END
           AND pg_catalog.split_part(w.source_key, '/', 1) = a.reference
           AND CASE a.entry_kind
                 WHEN 'dispute_lost' THEN pg_catalog.split_part(w.source_key, '/', 3) = ''
                 WHEN 'dispute_lost_more' THEN pg_catalog.split_part(w.source_key, '/', 3) <> ''
                   AND pg_catalog.split_part(w.source_key, '/', 2) = a.step::TEXT
                 ELSE TRUE END
          GROUP BY w.tenant_id, w.posted_gift_line_id, w.currency,
                   CASE WHEN a.entry_kind <> 'dispute_won_after_loss' THEN w.id END
       ) AS e
       LEFT JOIN public.posted_gift_lines AS l
         ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
   ) AS m ON true
   LEFT JOIN LATERAL (
     -- The cents of a later take are the total, so it knows what the dispute took before.
     SELECT k.amount_cents AS disputed,
            CASE k.kind WHEN 'lost_more' THEN k.gift_cents END AS taken, h.*
       FROM private.gift_dispute_steps AS k
      CROSS JOIN LATERAL (
        SELECT pg_catalog.sum(c.cents::BIGINT)::BIGINT AS amount,
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'posted_gift_line_id', l.id,
                   'is_fee_cover', l.is_fee_cover,
                   'amount', c.cents::BIGINT)
                 ORDER BY l.line_number) AS lines,
               pg_catalog.bool_and(l.id IS NOT NULL) AS known
          FROM pg_catalog.jsonb_each_text(k.line_shares) AS c(line_id, cents)
          LEFT JOIN public.posted_gift_lines AS l
            ON l.tenant_id = p_tenant_id
           AND l.posted_gift_id = a.gift_id
           AND l.id = c.line_id::UUID
         WHERE k.kind IN ('opened', 'won', 'called_off')
      ) AS h
      WHERE k.tenant_id = p_tenant_id
        AND k.gift_dispute_id = a.dispute_id
        AND k.step = a.step
   ) AS o ON true
   LEFT JOIN LATERAL (
     SELECT private.accounting_dispute_fact_id(a.dispute_id, k.step) AS before_id
       FROM private.effective_gift_dispute_steps AS k
      WHERE a.follows
        AND k.tenant_id = p_tenant_id
        AND k.gift_dispute_id = a.dispute_id
        -- A win gives back the loss and every later take. When the opening holds one of them,
        -- the win waits for that one.
        AND k.step = CASE WHEN a.entry_kind = 'dispute_won_after_loss' THEN COALESCE((
              SELECT pg_catalog.min(t.step)
                FROM private.effective_gift_dispute_steps AS t
               WHERE t.tenant_id = p_tenant_id
                 AND t.gift_dispute_id = a.dispute_id
                 AND t.step < a.step
                 AND t.kind IN ('lost', 'lost_more')
                 AND t.gift_cents > 0
                 AND t.recorded_at < p_approved_at
                 AND (t.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date), a.step - 1)
              ELSE a.step - 1 END
        -- A dispute that was called off before the opening left nothing there. What came after
        -- it begins anew. So does what a lost dispute took later: the opening has the gift
        -- without what the loss took.
        AND ((k.kind = 'called_off' OR a.entry_kind = 'dispute_lost_more')
             AND k.recorded_at < p_approved_at
             AND (k.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) IS NOT TRUE
   ) AS b ON true
   LEFT JOIN LATERAL (
     SELECT CASE WHEN (a.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
              THEN LEAST((a.written_at AT TIME ZONE v_zone)::DATE, p_opening_date - 1)
              ELSE GREATEST((a.written_at AT TIME ZONE v_zone)::DATE, p_opening_date)
            END AS happened_on
   ) AS s ON true
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 17,
       $old$     SELECT CASE WHEN pg_catalog.isfinite(
$old$,
       $new$     -- The planner can evaluate the date before applying the outer join condition.
     SELECT CASE WHEN a.step IS NOT NULL THEN NULL
                 WHEN pg_catalog.isfinite(
$new$),
      ('private.accounting_refund_release_complete(private.accounting_releases)', 1,
       $old$            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'refund_id', b.source_fact_id,
                'event', b.source_event,
$old$,
       $new$            AND pg_catalog.jsonb_agg(
              CASE WHEN b.gift_dispute_id IS NULL
                THEN pg_catalog.jsonb_build_object('refund_id', b.source_fact_id)
                ELSE pg_catalog.jsonb_build_object(
                  'dispute_step_id', b.source_fact_id,
                  'gift_dispute_id', b.gift_dispute_id,
                  'gift_amount', b.text #> '{dispute,of_the_gift}') END
              || pg_catalog.jsonb_build_object(
                'event', b.source_event,
$new$),
      ('private.accounting_refund_release_complete(private.accounting_releases)', 2,
       $old$      'review_version', 2,
$old$,
       $new$      'review_version', CASE WHEN EXISTS (
        SELECT 1 FROM booked AS b WHERE b.gift_dispute_id IS NOT NULL) THEN 4 ELSE 2 END,
$new$),
      ('private.accounting_refund_release_complete(private.accounting_releases)', 3,
       $old$          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund_returned')))
$old$,
       $new$          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund_returned')))
    AND r.content #> '{totals,disputes}' IS NOT DISTINCT FROM (
      SELECT pg_catalog.jsonb_object_agg(d.source_event, d.amount)
        FROM (
          SELECT b.source_event, pg_catalog.sum((b.text #>> '{dispute,of_the_gift}')::BIGINT) AS amount
            FROM booked AS b
           WHERE b.gift_dispute_id IS NOT NULL
           GROUP BY 1
        ) AS d)
$new$),
      ('private.accounting_refund_totals(jsonb)', 1,
       $old$             'amount', p_review #> '{totals,returned}'))
$old$,
       $new$             'amount', p_review #> '{totals,returned}'))
         || CASE WHEN p_review #> '{totals,disputes}' IS NULL THEN '{}'::JSONB
              ELSE pg_catalog.jsonb_build_object('disputes', (
                SELECT pg_catalog.jsonb_agg(
                         pg_catalog.jsonb_build_object(
                           'event', d.event, 'steps', d.steps,
                           'amount', p_review #> ARRAY['totals', 'disputes', d.event])
                         ORDER BY pg_catalog.array_position(ARRAY[
                           'dispute_opened', 'dispute_won', 'dispute_called_off', 'dispute_lost',
                           'dispute_lost_more', 'dispute_won_after_loss'], d.event))
                  FROM (
                    SELECT s.step ->> 'event' AS event, pg_catalog.count(*) AS steps
                      FROM pg_catalog.jsonb_array_elements(p_review -> 'refunds') AS s(step)
                     WHERE pg_catalog.jsonb_exists(s.step, 'dispute_step_id')
                     GROUP BY 1
                  ) AS d)) END
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 1,
       $old$p_gift_lines jsonb, p_undecided boolean)$old$,
       $new$p_gift_lines jsonb, p_undecided boolean, p_dispute_role text)$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 2,
       $old$RETURNS TABLE(turn integer, refund_id uuid, parts jsonb)$old$,
       $new$RETURNS TABLE(turn integer, refund_id uuid, parts jsonb, held jsonb, after uuid[])$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 3,
       $old$  v_unposted JSONB := '[]';
BEGIN
$old$,
       $new$  v_unposted JSONB := '[]';
  v_event TEXT;
  v_before UUID;
  v_last_change UUID;
BEGIN
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 4,
       $old$             'returns_refund_id', f.returns_refund_id,
             'returns_intent_id', i.id)
$old$,
       $new$             'returns_refund_id', f.returns_refund_id,
             'gift_dispute_id', f.dispute -> 'id',
             'step', f.dispute -> 'step',
             'before_id', f.dispute -> 'before_fact_id',
             'before_event', f.dispute -> 'before_event',
             'usable', f.happened_on IS NOT NULL AND f.lines_known
               AND (f.dispute IS NULL OR p_dispute_role IS NOT NULL),
             'before_intent_id', i.id)
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 5,
       $old$     AND i.source_event = 'refund'
     AND i.source_fact_id = f.returns_refund_id
   WHERE f.happened_on IS NOT NULL
     AND f.lines_known;
$old$,
       $new$     AND i.source_event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more',
                              'dispute_called_off')
     AND i.source_fact_id = COALESCE(
       f.returns_refund_id, (f.dispute ->> 'before_fact_id')::UUID)
   WHERE f.happened_on IS NOT NULL
     AND f.lines_known
     AND (f.dispute IS NULL OR p_dispute_role IS NOT NULL)
      OR f.event IN ('refund_returned', 'dispute_won_after_loss');
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 6,
       $old$    CONTINUE WHEN v_given -> refund_id::TEXT IS NOT NULL;

    parts := CASE
      WHEN v_change ->> 'event' = 'refund' AND p_undecided THEN '[]'::JSONB
      WHEN v_change ->> 'event' = 'refund' THEN private.accounting_refund_parts(
        p_tenant_id, p_posted_gift_id, v_change -> 'lines', p_refund_role, p_gift_lines,
        v_unposted)
      WHEN v_change ->> 'returns_intent_id' IS NOT NULL THEN private.accounting_effect_parts(
        p_tenant_id, (v_change ->> 'returns_intent_id')::UUID)
      ELSE v_given -> (v_change ->> 'returns_refund_id') END;
    CONTINUE WHEN parts IS NULL;

    turn := turn + 1;
    RETURN NEXT;
    v_given := v_given || pg_catalog.jsonb_build_object(refund_id, parts);
$old$,
       $new$    CONTINUE WHEN v_given -> refund_id::TEXT IS NOT NULL;

    CONTINUE WHEN (v_change ->> 'usable')::BOOLEAN IS NOT TRUE;

    v_event := v_change ->> 'event';
    v_before := (v_change ->> 'before_id')::UUID;

    -- What a lost dispute takes later came back to the gift just before. While what gave it
    -- back can't go into the books, the take would lower a gift that was never raised again.
    CONTINUE WHEN v_event = 'dispute_lost_more' AND EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_array_elements(v_open) WITH ORDINALITY AS o(change, place)
       WHERE o.place < v_at
         AND o.change ->> 'event' IN ('refund_returned', 'dispute_won_after_loss')
         AND NOT pg_catalog.jsonb_exists(v_given, o.change ->> 'refund_id'));

    parts := CASE
      WHEN v_event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
           AND p_undecided
        THEN '[]'::JSONB
      WHEN v_event IN ('refund', 'dispute_lost', 'dispute_lost_more')
        THEN private.accounting_refund_parts(
        p_tenant_id, p_posted_gift_id, v_change -> 'lines',
        CASE v_event WHEN 'refund' THEN p_refund_role ELSE p_dispute_role END, p_gift_lines,
        v_unposted)
      WHEN v_event = 'dispute_opened' THEN private.accounting_dispute_parts(
        p_tenant_id, p_posted_gift_id, v_change -> 'lines', p_gift_lines)
      WHEN v_event = 'dispute_won_after_loss' THEN private.accounting_dispute_taken(
        p_tenant_id, (v_change ->> 'gift_dispute_id')::UUID, (v_change ->> 'step')::INTEGER,
        v_given)
      WHEN v_change ->> 'before_intent_id' IS NOT NULL THEN private.accounting_effect_parts(
        p_tenant_id, (v_change ->> 'before_intent_id')::UUID)
      ELSE v_given -> (v_change ->> 'returns_refund_id') END;
    CONTINUE WHEN parts IS NULL;

    -- What a loss clears: what the step before it put in the receivable. Only an open dispute
    -- has something there. After a dispute that was called off it is 0 already.
    held := '[]';

    IF v_event = 'dispute_lost' AND v_change ->> 'before_event' = 'dispute_opened' THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('fund_id', o.fund_id, 'amount', o.amount)
               ORDER BY o.place), '[]'::JSONB)
        INTO held
        FROM (
          SELECT p.part -> 'fund_id' AS fund_id,
                 pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount,
                 pg_catalog.min(p.place) AS place
            FROM pg_catalog.jsonb_array_elements(COALESCE(
                   private.accounting_effect_parts(
                     p_tenant_id, (v_change ->> 'before_intent_id')::UUID),
                   v_given -> v_before::TEXT)) WITH ORDINALITY AS p(part, place)
           WHERE p.part ->> 'account_role' = 'processor_dispute_receivable'
           GROUP BY 1
        ) AS o;
    END IF;

    -- What changes the gift goes in one order, because each takes what the one before left. An
    -- open dispute changes nothing of the gift, so it waits only for its own steps.
    after := ARRAY(
      SELECT DISTINCT o.id
        FROM (VALUES
          (CASE WHEN v_event IN ('refund', 'refund_returned', 'dispute_lost', 'dispute_lost_more',
                                 'dispute_won_after_loss') THEN v_last_change END),
          (CASE WHEN pg_catalog.jsonb_exists(v_given, v_before::TEXT) THEN v_before END)
        ) AS o(id)
       WHERE o.id IS NOT NULL);

    turn := turn + 1;
    RETURN NEXT;
    v_given := v_given || pg_catalog.jsonb_build_object(refund_id, parts);
    CONTINUE WHEN v_event IN ('dispute_opened', 'dispute_won', 'dispute_called_off');

    v_last_change := refund_id;
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 7,
       $old$               'net', CASE WHEN v_change ->> 'event' = 'refund' THEN -1 ELSE 1 END
$old$,
       $new$               'net', CASE WHEN v_event IN ('refund', 'dispute_lost', 'dispute_lost_more')
                            THEN -1 ELSE 1 END
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)', 8,
       $old$    IF v_change ->> 'event' = 'refund_returned' THEN
$old$,
       $new$    IF v_event IN ('refund_returned', 'dispute_won_after_loss') THEN
$new$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $old$                      'component_id', i.component_id)
                    ELSE pg_catalog.jsonb_build_object(
$old$,
       $new$                      'component_id', i.component_id)
                    WHEN i.gift_dispute_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'dispute_step_id', i.source_fact_id,
                      'gift_dispute_id', i.gift_dispute_id)
                    ELSE pg_catalog.jsonb_build_object(
$new$),
      ('private.accounting_store_refund(uuid,uuid,bigint,text,jsonb,uuid)', 1,
       $old$    source_fact_id, gift_intent_id, returns_intent_id, source_revision, currency, amount,
$old$,
       $new$    source_fact_id, gift_dispute_id, gift_intent_id, returns_intent_id, source_revision, currency, amount,
$new$),
      ('private.accounting_store_refund(uuid,uuid,bigint,text,jsonb,uuid)', 2,
       $old$    (p_refund ->> 'gift_intent_id')::UUID, (p_refund ->> 'returns_intent_id')::UUID,
$old$,
       $new$    (p_refund #>> '{dispute,id}')::UUID,
    (p_refund ->> 'gift_intent_id')::UUID,
    -- The step that this one ends may have been stored a moment ago, in the same release.
    COALESCE((p_refund ->> 'returns_intent_id')::UUID, (
      SELECT i.id FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = (p_refund ->> 'posted_gift_id')::UUID
         AND i.source_fact_id = (p_refund ->> 'returns_refund_id')::UUID)),
$new$),
      ('private.accounting_terms_sets(uuid,uuid,date)', 1,
       $old$            -- A refund of a gift from before the opening asks for its terms.
            OR (v_native AND EXISTS (
              SELECT 1 FROM public.posted_gift_entries AS e
               WHERE e.tenant_id = g.tenant_id
                 AND e.posted_gift_id = g.id
                 AND e.entry_kind = 'refund_reversal'
                 AND e.created_at >= p_from - INTERVAL '1 day'
                 AND NOT EXISTS (
                   SELECT 1 FROM private.accounting_posting_intents AS r
                    WHERE r.tenant_id = e.tenant_id
                      AND r.posted_gift_id = e.posted_gift_id
                      AND r.source_fact_id = private.accounting_refund_fact_id(
                        e.posted_gift_id, e.source_key, e.entry_kind)))))
$old$,
       $new$            -- A refund or a dispute of a gift from before the opening asks for its terms.
            OR (v_native AND (EXISTS (
              SELECT 1 FROM public.posted_gift_entries AS e
               WHERE e.tenant_id = g.tenant_id
                 AND e.posted_gift_id = g.id
                 AND e.entry_kind = 'refund_reversal'
                 AND e.created_at >= p_from - INTERVAL '1 day'
                 AND NOT EXISTS (
                   SELECT 1 FROM private.accounting_posting_intents AS r
                    WHERE r.tenant_id = e.tenant_id
                      AND r.posted_gift_id = e.posted_gift_id
                      AND r.source_fact_id = private.accounting_refund_fact_id(
                        e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
                SELECT 1
                  FROM public.gift_disputes AS d
                  JOIN private.gift_dispute_steps AS s
                    ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id
                 WHERE d.tenant_id = g.tenant_id
                   AND d.donation_id = g.donation_id
                   AND s.kind IN ('opened', 'lost', 'lost_more')
                   AND s.recorded_at >= p_from - INTERVAL '1 day'
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = s.tenant_id
                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)))))
$new$),
      ('private.native_book_guards()', 1,
       $old$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_component_key', NULL),
$old$,
       $new$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_component_key', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_dispute_fk', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_dispute_key', NULL),
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$                             'refund_id', CASE WHEN i.component_id IS NULL THEN i.source_fact_id END,
$old$,
       $new$                             'refund_id', CASE WHEN i.component_id IS NULL AND i.gift_dispute_id IS NULL
                               THEN i.source_fact_id END,
                             'dispute_step_id', CASE WHEN i.gift_dispute_id IS NOT NULL
                               THEN i.source_fact_id END,
                             'gift_dispute_id', i.gift_dispute_id,
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$                         FROM pg_catalog.jsonb_array_elements(
                                i.coverage_content::JSONB -> 'units') AS w(unit)
                     ) = (
$old$,
       $new$                         FROM pg_catalog.jsonb_array_elements(
                                i.coverage_content::JSONB -> 'units') AS w(unit)
                     ) IS NOT DISTINCT FROM (
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
$old$,
       $new$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
                    WHEN i.gift_dispute_id IS NOT NULL THEN private.native_dispute_intent_holds(i)
$new$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $old$                'dates', i.intent_content::JSONB -> 'dates') END
$old$,
       $new$                'dates', i.intent_content::JSONB -> 'dates')
                || CASE WHEN i.gift_dispute_id IS NULL THEN '{}'::JSONB
                     ELSE pg_catalog.jsonb_build_object('dispute',
                       i.intent_content::JSONB -> 'dispute') END END
$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 1,
       $old$     AND g.id = COALESCE(i.gift_intent_id, i.id)
$old$,
       $new$     -- COALESCE keeps the planner from the key here, because the table has row security.
     AND g.id = CASE WHEN i.gift_intent_id IS NULL THEN i.id ELSE i.gift_intent_id END
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $old$                 'gift_date', p.gift_date,
                 'amount', i.amount,
$old$,
       $new$                 'gift_date', p.gift_date,
                 'amount', COALESCE(
                   i.intent_content::JSONB #> '{dispute,of_the_gift}', pg_catalog.to_jsonb(i.amount)),
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 2,
       $old$                      AND e.posting_intent_id = i.gift_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates')
               ORDER BY g.ordinal), '[]'::JSONB)
$old$,
       $new$                      AND e.posting_intent_id = i.gift_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates')
               || CASE WHEN i.gift_dispute_id IS NULL THEN '{}'::JSONB
                    ELSE pg_catalog.jsonb_build_object('dispute', pg_catalog.jsonb_build_object(
                      'id', i.gift_dispute_id,
                      'step', i.source_revision,
                      'disputed', i.intent_content::JSONB #> '{dispute,disputed}',
                      'above_the_gift', i.intent_content::JSONB #> '{dispute,above_the_gift}')) END
               ORDER BY g.ordinal), '[]'::JSONB)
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

    -- What a function answers with, and what it is asked, can't change in place.
    IF change.target IN (
      'private.accounting_refund_facts(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)',
      'private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)',
      'private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean)'
    ) THEN
      EXECUTE 'DROP FUNCTION ' || change.target;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE ALL ON FUNCTION
  private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID),
  private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID),
  private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN, TEXT),
  private.accounting_dispute_fact_id(UUID, INTEGER),
  private.accounting_dispute_standing(UUID, UUID),
  private.accounting_dispute_clearing(UUID, UUID, INTEGER),
  private.accounting_dispute_parts(UUID, UUID, JSONB, JSONB),
  private.accounting_dispute_taken(UUID, UUID, INTEGER, JSONB),
  private.accounting_dispute_content(JSONB, JSONB, JSONB),
  private.accounting_dispute_complete(private.accounting_posting_intents),
  private.native_dispute_intent_holds(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID)
  TO postgres;
GRANT EXECUTE ON FUNCTION
  private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID),
  private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN, TEXT),
  private.accounting_dispute_fact_id(UUID, INTEGER),
  private.accounting_dispute_standing(UUID, UUID),
  private.accounting_dispute_clearing(UUID, UUID, INTEGER),
  private.accounting_dispute_parts(UUID, UUID, JSONB, JSONB),
  private.accounting_dispute_taken(UUID, UUID, INTEGER, JSONB),
  private.accounting_dispute_content(JSONB, JSONB, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID) IS
  'Refunds, returns of refunds and steps of disputes as Giving recorded them, one row each with its amount per gift line. place is the one order of all of them: within a gift the order of posted_gift_entries.entry_number, across gifts the time Giving recorded them. Given names, those; without, the next ones that no release holds, without gifts recorded outside Asym and without what the opening holds. p_posted_gift_id reads the refunds of that gift only. opening_holds says how many the opening holds, on every row, and on a row of its own when there is no refund to answer with, so that one reading answers both. happened_on is NULL when the provider''s record holds no day (AL-1091). dispute is NULL for a refund. For a step it names the dispute and the step, what is disputed, what of it is above the gift, the step before it that has something to book, what that step was, and in nothing why this step books nothing. A step has none before it when the opening holds that the dispute was called off (AL-3702).';
COMMENT ON FUNCTION private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID) IS
  'private.accounting_refund_facts_stored() for a command: only for the organization it entered. The checks at commit, where no command is running, ask the stored facts themselves (AL-1091).';
COMMENT ON FUNCTION private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN, TEXT) IS
  'The order in which the refunds and returns of one gift that no release holds yet go into the books, and what each takes or puts back in its turn. The next is always the earliest in Giving''s order that fits what stands by then, so whatever was released already, the rest of the order is the same. One that never gets a turn is not in the answer: its day or lines are not known, too little of the gift stands, or it returns a refund that is not in the books. p_undecided says that a choice of the accountant is open that decides where refunds go: then each gets its turn without parts (AL-1091). p_dispute_role is the line that the rules name for lost disputes. The steps of disputes take part only when it is given: held is what a loss clears of the receivable, and after names those that have to be in the books first and are not yet (AL-3702).';

NOTIFY pgrst, 'reload schema';

COMMIT;
