-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. accounting_payout_candidate gets one more argument that has a default, so it is created again and its older form is dropped in the same transaction: the callers that know it get the same answer. Two checks and two unique keys on private.accounting_posting_intents are replaced in the same transaction by wider ones: every row that was allowed still is. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Columns, checks, keys and indexes go on private.accounting_posting_intents while it is empty: the same transaction refuses to go on when it finds an intent, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the lock.
-- AL-3702 for books in Asym (native fund accounting): a payout that Core can't book. A person
-- says whose money it is, or takes such a booking back.
--
-- 1. tenant_guard.settle_payout books one step of a payout that waits for something that no
--    release ends: a movement that the books can't have, a list that doesn't fit, an amount
--    that what the Funds had doesn't explain, opening balances that hold less, or a payout that
--    came back after the books opened and had left and arrived before
--    (private.accounting_payout_for_a_person). While something of it can still be posted or
--    released, the cost of the payout itself included, that comes first (release_first).
-- 2. The person gives a signed share for each Fund, and a reason. The amount is the
--    processor's and can't be typed: the shares have to add up to it, and Core says by how
--    much they don't. It tells what it knows of the payout: what is booked of it, and what the
--    opening balances have for the rest. Nothing is evened out.
-- 3. It is the same fact with the same ID as when Core books it (payout_left, payout_returned),
--    so Core's own release leaves it alone afterwards, and the other way round. What follows,
--    the arrival, a return, a reversal, is Core's again and moves the same shares.
-- 4. Taking back is the same entry the other way round (payout_taken_back), with a reason and
--    a day of its own, by the same rules for a closed month as every late fact. One step at a
--    time, the last one first: a return before the arrival, and that before the leaving. Only
--    what a person booked and what follows it, and only while no other payout has counted any
--    of it. After that the step waits as if it had never been booked, for Core or for a person.
--    payout_round counts how often it was booked.
-- 5. What can never be released no longer comes first: a payment that was given back, lost or
--    failed before anyone posted it (gift_given_back), a cost that the processor described in a
--    way that Core can't judge (cost_not_ready), and one that it changed after the payout's
--    list was read (amount_differs). A person may book a payout that has one. The cost of such
--    a movement can still be released, so it is asked for apart. So are the cost of a payout
--    that crosses the opening of the books and, before a payout without a list, a cost that the
--    processor changed after an earlier payout had its movement. A payment that a lost dispute
--    took back within one payout passes, as a refund does.
-- 6. A refund that failed, or a dispute that was won, before anyone booked it never gets an
--    entry, also when the gift is posted afterwards (private.accounting_movements_undone). In
--    one payout its two sides pass. When a payout went out with the payment and what undid it,
--    the gift's entry goes with the movement that brought the money back, once, unless an
--    earlier payout that doesn't say what it took can have had the payment. What a payout
--    took with its list, also in the same release, is never undone by what comes after it. What
--    can't be told like that waits for a person (gift_given_back). The end of a month judges
--    each entry of such a gift by itself: the gift's own by what stays of its payment, by now or
--    by the end of that month, and that of a refund or a dispute by its movement, whichever
--    payout had it.
--    A second payment for a gift, and one side of what came to nothing while the other is
--    missing, are named by themselves, in their own month. The gift's own payment is the one
--    that a booked payout took it for, else the first.
-- 7. What a payout counted stays counted, whatever the processor says of it afterwards. Each
--    payout without a list is asked with what Core had read when it was booked (read_at of its
--    row in private.accounting_payout_balances), its own day too. What Core reads or hears of
--    later, a fee, a changed fee or a movement of an earlier day, belongs to the next one and is
--    released before it. One that left before the last one that was booked, by that one's day
--    then or now, waits for a person (later_payout_booked).
-- 8. When the list of a payout that a person booked becomes whole and says other Funds, the
--    end of the month names it (by_hand_differs) until it is taken back and released, or until
--    another payout has counted it.
-- 9. Such a payout names no movements as taken. The books compare what it left behind with the
--    processor at the end of the month (private.close_payouts), so a movement that nobody can
--    explain stays in view there.
-- 10. The rights are those of an entry by hand (accounting.manage_setup), and so is the rule
--    about a second person: who needs one waits for it (second_person_needed).
-- 11. The chart names the Fund that holds what donors add for fees (fee_cover_fund), because a
--    person may give it a share of a payout. An entry by hand still can't name it.
-- 12. The end of a release, which stores it, posts its entries and keeps the evidence, moves
--    into private.accounting_store_release. create_accounting_release calls it, too.
--
-- Not here: money that nobody can explain, without a payout. private.native_books_can_start
-- still answers no, so no organization reaches this.
--
-- Locks. As for a release of payouts (20270357366890): accounting_intent exclusive,
-- accounting_source shared, accounting_books exclusive, then the organization's approval
-- policy shared as for an entry by hand, accounting_policy and the period of the entry. A
-- release of payouts holds the processor accounts of its payouts shared while it works out the
-- shares, so nothing new is read meanwhile. Only the reader of the processor locks them
-- otherwise, and it takes no lock of the books.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ALTER TABLE
-- private.accounting_posting_intents with SQLSTATE 42701 (duplicate_column), or earlier with
-- 23514 when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('public.settle_payout(uuid,uuid,jsonb,text,text,uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270358100300_al3702_settle_payouts.sql, which refuses while an admitted gift
-- exists.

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
  ADD COLUMN payout_by_hand BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN payout_round INTEGER,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check CHECK (
    source_event IN ('gift_posted', 'refund', 'refund_returned', 'processor_cost',
                     'processor_cost_returned', 'dispute_opened', 'dispute_won',
                     'dispute_called_off', 'dispute_lost', 'dispute_lost_more', 'dispute_won_after_loss',
                     'payout_left', 'payout_arrived', 'payout_returned', 'payout_taken_back')),
  ADD CONSTRAINT accounting_posting_intents_round_check CHECK (
    (payout_round IS NOT NULL)
      = (source_event IN ('payout_left', 'payout_arrived', 'payout_returned'))
    AND COALESCE(payout_round, 1) >= 1),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    (gift_dispute_id IS NOT NULL) = (source_event IN (
      'dispute_opened', 'dispute_won', 'dispute_called_off', 'dispute_lost', 'dispute_lost_more',
      'dispute_won_after_loss'))
    AND CASE WHEN source_event IN (
      'payout_left', 'payout_arrived', 'payout_returned', 'payout_taken_back') THEN
      pg_catalog.num_nulls(source_fact_id, settlement_account_id, payout_id) = 0
      AND pg_catalog.num_nonnulls(
            posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0
      AND CASE
        WHEN source_event = 'payout_taken_back' THEN
          NOT payout_by_hand
          AND payout_intent_id IS NOT NULL
          AND pg_catalog.num_nonnulls(snapshot_revision, opening_amount) = 0
        WHEN payout_by_hand THEN
          source_event <> 'payout_arrived'
          AND pg_catalog.num_nonnulls(snapshot_revision, payout_intent_id) = 0
          AND (opening_amount IS NULL OR source_event = 'payout_left')
        WHEN source_event = 'payout_left' THEN
          pg_catalog.num_nonnulls(snapshot_revision, payout_intent_id) <= 1
          AND (opening_amount IS NULL OR payout_intent_id IS NULL)
        ELSE snapshot_revision IS NULL
          AND pg_catalog.num_nonnulls(payout_intent_id, opening_amount) = 1
      END
    ELSE
      NOT payout_by_hand
      AND pg_catalog.num_nonnulls(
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
        WHEN source_event IN (
          'dispute_won', 'dispute_called_off', 'dispute_won_after_loss') THEN
          source_fact_id IS NOT NULL
        ELSE pg_catalog.num_nulls(source_fact_id, returns_intent_id) = 0
        END
      END
    END),
  DROP CONSTRAINT accounting_posting_intents_payout_key,
  ADD CONSTRAINT accounting_posting_intents_payout_key
    UNIQUE (tenant_id, settlement_account_id, payout_id, source_event, payout_round),
  DROP CONSTRAINT accounting_posting_intents_source_key,
  ADD CONSTRAINT accounting_posting_intents_source_key
    UNIQUE NULLS NOT DISTINCT (
      tenant_id, posted_gift_id, source_event, source_fact_id, payout_round);

CREATE INDEX accounting_posting_intents_payout_intent_idx
  ON private.accounting_posting_intents (tenant_id, payout_intent_id)
  WHERE payout_intent_id IS NOT NULL;
CREATE INDEX accounting_posting_intents_payout_fact_idx
  ON private.accounting_posting_intents (tenant_id, source_fact_id)
  WHERE payout_id IS NOT NULL;

COMMENT ON COLUMN private.accounting_posting_intents.payout_by_hand IS
  'TRUE for a step of a payout that Core could not book: a person said each Fund''s share, and the reason is the release''s. Core adds the shares up and nothing else (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.payout_round IS
  'Which time the step of a payout is booked: 1, and one more after each time it was taken back. NULL for everything that is no step of a payout (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.snapshot_revision IS
  'The list of the payout''s movements that the shares by Fund were worked out from. NULL for a payout that was shared by what each Fund had at the processor, for one that a person booked, and for a reversal of another (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.payout_intent_id IS
  'The first booked step of a payout, whose shares this one moves on: its arrival, its return, or a payout that reverses it. For a step that was taken back, the entry that is undone. NULL for a first step (AL-3702).';

CREATE FUNCTION private.accounting_payout_undone(p_tenant_id UUID, p_intent_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.accounting_posting_intents AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.payout_intent_id = p_intent_id
       AND b.source_event = 'payout_taken_back');
$$;
ALTER FUNCTION private.accounting_payout_undone(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_undone(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_undone(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_undone(UUID, UUID) IS
  'Whether a booked step of a payout was taken back. Then it counts as never booked (AL-3702).';

CREATE FUNCTION private.accounting_payout_by_hand_text(
  p_intent private.accounting_posting_intents
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN (p_intent).payout_id IS NOT NULL
                AND (p_intent).intent_content IS JSON OBJECT
           THEN (p_intent).intent_content::JSONB #> '{payout,by_hand}' END;
$$;
ALTER FUNCTION private.accounting_payout_by_hand_text(private.accounting_posting_intents) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_by_hand_text(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_by_hand_text(private.accounting_posting_intents)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_by_hand_text(private.accounting_posting_intents) IS
  'What the text of a step says about a person''s booking: why Core could not book it, and what of it came from the opening balances. NULL for a step that Core worked out (AL-3702).';

CREATE FUNCTION private.accounting_payout_rounds_hold(
  p_intent private.accounting_posting_intents
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_intent).payout_round IS NULL OR (
    SELECT (p_intent).payout_round = pg_catalog.count(*) + 1
           AND COALESCE(pg_catalog.bool_and(
             private.accounting_payout_undone(i.tenant_id, i.id)), TRUE)
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = (p_intent).tenant_id
       AND i.settlement_account_id = (p_intent).settlement_account_id
       AND i.payout_id = (p_intent).payout_id
       AND i.source_event = (p_intent).source_event
       AND i.payout_round < (p_intent).payout_round);
$$;
ALTER FUNCTION private.accounting_payout_rounds_hold(private.accounting_posting_intents) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_rounds_hold(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_payout_rounds_hold(private.accounting_posting_intents) IS
  'Whether a step of a payout was booked again only after each time before had been taken back (AL-3702).';

CREATE FUNCTION private.accounting_payout_choice_valid(p_payout JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_payout) = 'object' THEN (
    pg_catalog.jsonb_typeof(p_payout -> 'fact_id') = 'string'
    AND pg_catalog.pg_input_is_valid(p_payout ->> 'fact_id', 'uuid')
    AND COALESCE(p_payout ->> 'treatment', 'own_date')
      IN ('own_date', 'first_open_month', 'reopen_own_month')
    AND CASE
      WHEN p_payout OPERATOR(pg_catalog.-) ARRAY['fact_id', 'treatment', 'take_back'] = '{}'::JSONB
        THEN p_payout -> 'take_back' = 'true'::JSONB
      WHEN p_payout OPERATOR(pg_catalog.-) ARRAY['fact_id', 'treatment', 'shares'] <> '{}'::JSONB
        OR pg_catalog.jsonb_typeof(p_payout -> 'shares') <> 'array' THEN FALSE
      ELSE (
        SELECT pg_catalog.count(*) BETWEEN 1 AND 500
               AND pg_catalog.count(DISTINCT pg_catalog.lower(s.share ->> 'fund_id'))
                 = pg_catalog.count(*)
               AND pg_catalog.bool_and((
                 pg_catalog.jsonb_typeof(s.share) = 'object'
                 AND s.share OPERATOR(pg_catalog.-) ARRAY['fund_id', 'amount'] = '{}'::JSONB
                 AND pg_catalog.jsonb_typeof(s.share -> 'fund_id') = 'string'
                 AND pg_catalog.pg_input_is_valid(s.share ->> 'fund_id', 'uuid')
                 AND pg_catalog.jsonb_typeof(s.share -> 'amount') = 'number'
                 AND s.share ->> 'amount' ~ '^-?[1-9][0-9]{0,14}$') IS TRUE)
          FROM pg_catalog.jsonb_array_elements(p_payout -> 'shares') AS s(share)) END
    ) IS TRUE ELSE FALSE END;
$$;
ALTER FUNCTION private.accounting_payout_choice_valid(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_choice_valid(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_choice_valid(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_choice_valid(JSONB) IS
  'Whether what a person says about a payout has the right form: a share for each Fund, or that the step is to be taken back (AL-3702).';

CREATE FUNCTION private.accounting_payout_for_a_person(
  p_event TEXT,
  p_reason TEXT,
  p_waits JSONB
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (CASE p_event
    WHEN 'payout_left' THEN
      p_reason IN ('movements_waiting', 'payout_differs', 'payout_unknown_kind', 'balance_differs',
                   'later_payout_booked', 'opening_holds_less', 'amount_differs',
                   'payout_crosses_the_opening')
    WHEN 'payout_returned' THEN p_reason = 'payout_crosses_the_opening'
  END) IS TRUE AND NOT EXISTS (
    -- What can still be posted or released comes first.
    SELECT 1 FROM pg_catalog.jsonb_array_elements(p_waits) AS w(wait)
     WHERE w.wait ->> 'reason' IN (
       'gift_not_posted', 'gift_not_released', 'refund_not_released', 'cost_not_released',
       'dispute_not_released', 'payout_not_released'));
$$;
ALTER FUNCTION private.accounting_payout_for_a_person(TEXT, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_for_a_person(TEXT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_for_a_person(TEXT, TEXT, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_for_a_person(TEXT, TEXT, JSONB) IS
  'Whether a step of a payout waits for something that no release ends, so that a person may say whose money it is (AL-3702).';

CREATE FUNCTION private.accounting_costs_to_release(
  p_tenant_id UUID,
  p_account_id UUID,
  p_component_ids TEXT[]
)
RETURNS TABLE (component_id TEXT, amount BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.component_id,
         CASE WHEN c.state IN ('cost', 'no_cost', 'transfer', 'not_read') THEN
           CASE WHEN c.class IN ('provider_fee', 'tax') THEN c.amount ELSE -c.fee END
             - COALESCE(b.amount, 0) END
    FROM (
      SELECT pg_catalog.array_agg(o.component_id) AS ids,
             pg_catalog.array_agg(o.revision) AS revisions
        FROM pg_catalog.unnest(p_component_ids) AS i(id)
       CROSS JOIN LATERAL (
         SELECT s.component_id, s.revision FROM private.settlement_components AS s
          WHERE s.settlement_account_id = p_account_id AND s.component_id = i.id
          ORDER BY (s.from_balance IS TRUE) DESC, s.revision DESC LIMIT 1
       ) AS o
    ) AS newest
   CROSS JOIN LATERAL private.settlement_costs_at(
     p_tenant_id, p_account_id, newest.ids, newest.revisions) AS c
   CROSS JOIN LATERAL (
     SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT AS amount
       FROM private.accounting_posting_intents AS i
       JOIN private.accounting_effect_lines AS l
         ON l.tenant_id = i.tenant_id
        AND l.posting_intent_id = i.id
        AND l.account_role = 'processor_clearing'
      WHERE i.tenant_id = p_tenant_id
        AND i.settlement_account_id = p_account_id
        AND i.component_id = c.component_id
   ) AS b;
$$;
ALTER FUNCTION private.accounting_costs_to_release(UUID, UUID, TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_costs_to_release(UUID, UUID, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_costs_to_release(UUID, UUID, TEXT[]) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_costs_to_release(UUID, UUID, TEXT[]) IS
  'What the release of its cost still changes at the processor, for each of these movements: nothing once the newest cost is booked, and NULL when the processor described the cost in a way that Core can''t judge, so that no release books it (AL-3702).';

CREATE FUNCTION private.accounting_movements_undone(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_account_ids UUID[],
  p_component_ids TEXT[]
)
RETURNS TABLE (
  settlement_account_id UUID,
  component_id TEXT,
  posted_gift_id UUID,
  undone BOOLEAN,
  takes_the_gift BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', TRUE), '')::UUID)
       IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH payment AS MATERIALIZED (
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
      JOIN private.settlement_accounts AS a
        ON a.tenant_id = p_tenant_id AND a.id = o.account_id
      JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.intake_format = 'line_based'
       AND d.provider_account_ref = a.provider_account_id
       AND d.livemode = a.livemode
       AND d.stripe_payment_intent_id = o.payment_intent_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
  ), movement AS MATERIALIZED (
    SELECT DISTINCT ON (p.account_id, c.component_id)
           p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id AS id,
           c.reporting_category AS category, c.source_id, c.amount,
           c.provider_created_at AS created_at,
           GREATEST(c.provider_created_at, c.available_on) AS there_at
      FROM payment AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.account_id
       AND c.payment_intent_id = p.payment_intent_id
     ORDER BY p.account_id, c.component_id, (c.from_balance IS TRUE) DESC, c.revision DESC
  ), disputed AS MATERIALIZED (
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
  ), waiting AS MATERIALIZED (
    -- As long as a step of a dispute waits, nothing about its money is settled.
    SELECT s.gift_dispute_id
      FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
     CROSS JOIN LATERAL private.accounting_dispute_steps_not_booked(
             p_tenant_id, p_legal_entity_id, b.native_preparation) AS s
     WHERE EXISTS (SELECT 1 FROM disputed)
  ), fallen AS MATERIALIZED (
    -- Tries that failed. The gift is another one.
    SELECT c.settlement_account_id AS account_id, c.source_id
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = ANY (p_account_ids)
       AND c.reporting_category = 'charge_failure'
       AND c.source_id IS NOT NULL
  ), part AS MATERIALIZED (
    SELECT m.*, m.category <> 'charge' AS undone
      FROM movement AS m
     WHERE CASE
       WHEN m.category = 'charge' THEN ((m.account_id, m.source_id) IN (
         SELECT f.account_id, f.source_id FROM fallen AS f)) IS NOT TRUE
       WHEN m.category IN ('refund', 'refund_failure') THEN EXISTS (
         SELECT 1 FROM private.gift_refunds AS r
          WHERE r.tenant_id = p_tenant_id
            AND r.account = m.account_ref
            AND r.livemode = m.livemode
            AND r.refund_id = m.source_id
            AND r.state = 'failed'
       ) AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_entries AS l
          WHERE l.tenant_id = p_tenant_id
            AND l.posted_gift_id = m.gift_id
            AND l.entry_kind = 'refund_reversal'
            AND pg_catalog.split_part(l.source_key, '/', 1) = m.source_id)
       WHEN m.category IN ('dispute', 'dispute_reversal') THEN (m.account_id, m.id) IN (
         SELECT v.account_id, v.id
           FROM disputed AS v
          WHERE NOT EXISTS (
            SELECT 1 FROM waiting AS w WHERE w.gift_dispute_id = v.gift_dispute_id))
     END
  ), list AS MATERIALIZED (
    -- What each payout with a list holds of a gift.
    SELECT o.gift_id, o.account_id, pg_catalog.array_agg(o.id) AS ids,
           pg_catalog.bool_or(NOT o.undone) AS paid, pg_catalog.sum(o.amount) AS amount
      FROM part AS o
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = o.account_id AND m.component_id = o.id
     WHERE NOT EXISTS (
       SELECT 1 FROM private.settlement_snapshots AS n
        WHERE n.settlement_account_id = m.settlement_account_id
          AND n.payout_id = m.payout_id
          AND n.revision > m.snapshot_revision)
     GROUP BY o.gift_id, o.account_id, m.payout_id
  ), silent AS MATERIALIZED (
    -- Payouts that say nothing of what they took: no list adds up, and nobody divided them.
    SELECT p.settlement_account_id AS account_id,
           pg_catalog.min(p.provider_created_at) AS left_at
      FROM private.processor_payouts AS p
     WHERE p.settlement_account_id = ANY (p_account_ids)
       AND EXISTS (SELECT 1 FROM part AS o WHERE o.undone)
       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshots AS n
          WHERE n.settlement_account_id = p.settlement_account_id
            AND n.payout_id = p.payout_id
            AND pg_catalog.cardinality(n.problems) = 0
            AND NOT EXISTS (
              SELECT 1 FROM private.settlement_snapshots AS l
               WHERE l.settlement_account_id = n.settlement_account_id
                 AND l.payout_id = n.payout_id
                 AND l.revision > n.revision))
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = p_tenant_id
            AND i.settlement_account_id = p.settlement_account_id
            AND i.payout_id = p.payout_id
            AND i.source_event = 'payout_left'
            AND i.payout_by_hand
            AND NOT private.accounting_payout_undone(p_tenant_id, i.id))
     GROUP BY p.settlement_account_id, p.payout_id
  ), parted AS MATERIALIZED (
    -- What went back of a payment that such a payout can have taken, before a payout with a
    -- list took what came back.
    SELECT t.account_id, t.source_id
      FROM (
        SELECT o.account_id, o.source_id, o.category,
               LEAST(o.created_at, pg_catalog.min(o.created_at) FILTER (
                 WHERE NOT o.undone) OVER side) AS since,
               LEAST(GREATEST(o.there_at, pg_catalog.max(o.there_at) FILTER (
                       WHERE NOT o.undone) OVER side),
                     pg_catalog.min(l.left_at) OVER (
                       PARTITION BY o.account_id, o.source_id)) AS until
          FROM part AS o
          LEFT JOIN LATERAL (
            SELECT pg_catalog.min(p.provider_created_at) AS left_at
              FROM private.settlement_snapshot_members AS m
              JOIN private.processor_payouts AS p
                ON p.settlement_account_id = m.settlement_account_id
               AND p.payout_id = m.payout_id
             WHERE o.category IN ('refund_failure', 'dispute_reversal')
               AND m.settlement_account_id = o.account_id
               AND m.component_id = o.id
               AND NOT EXISTS (
                 SELECT 1 FROM private.settlement_snapshots AS n
                  WHERE n.settlement_account_id = m.settlement_account_id
                    AND n.payout_id = m.payout_id
                    AND n.revision > m.snapshot_revision)
          ) AS l ON TRUE
        WINDOW side AS (PARTITION BY o.account_id, o.gift_id, pg_catalog.abs(o.amount))
      ) AS t
     WHERE t.category IN ('refund', 'dispute')
       AND EXISTS (
         SELECT 1 FROM silent AS s
          WHERE s.account_id = t.account_id AND s.left_at BETWEEN t.since AND t.until)
  ), taker AS MATERIALIZED (
    -- Not when a payout has the payment and not all that undid it: that one takes the gift's
    -- entry. And not what came and went in one payout: the gift's money is in another.
    SELECT DISTINCT ON (r.gift_id) r.account_id, r.id
      FROM part AS r
     WHERE r.category IN ('refund_failure', 'dispute_reversal')
       AND r.since
       AND ((r.gift_id, r.amount) IN (
         SELECT c.gift_id, c.amount FROM part AS c WHERE NOT c.undone)) IS TRUE
       AND (r.gift_id IN (
         SELECT l.gift_id FROM list AS l WHERE l.paid AND l.amount <> 0)) IS NOT TRUE
       AND ((r.account_id, r.id) IN (
         SELECT l.account_id, i.id FROM list AS l
          CROSS JOIN LATERAL pg_catalog.unnest(l.ids) AS i(id)
          WHERE l.amount = 0)) IS NOT TRUE
       AND ((r.account_id, r.source_id) IN (
         SELECT t.account_id, t.source_id FROM parted AS t)) IS NOT TRUE
     ORDER BY r.gift_id, r.created_at DESC, r.id COLLATE "C" DESC
  )
  SELECT p.account_id, p.id, p.gift_id, p.undone,
         (p.account_id, p.id) IN (SELECT t.account_id, t.id FROM taker AS t)
    FROM part AS p;
END;
$$;
ALTER FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[]) IS
  'The movements of a posted gift that never get an entry of their own (undone), because its refund failed or its dispute was won before anyone booked them, with the payment itself. When a payout went out with the payment and what undid it, the money of the gift came back with a later movement, and that one takes the gift''s entry (takes_the_gift), unless an earlier payout that doesn''t say what it took can have had the payment. Only for the organization that is entered (AL-3702).';

CREATE FUNCTION private.accounting_payout_undo_problem(
  p_intent private.accounting_posting_intents
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH RECURSIVE below AS (
    -- The step and what it follows, down to the first one.
    SELECT (p_intent).payout_intent_id AS follows, (p_intent).payout_by_hand AS by_hand
    UNION ALL
    SELECT f.payout_intent_id, f.payout_by_hand
      FROM below AS b
      JOIN private.accounting_posting_intents AS f
        ON f.tenant_id = (p_intent).tenant_id AND f.id = b.follows
  ), above AS (
    -- The step and what stands on it. What follows the same first step as an arrival came
    -- after it, too.
    SELECT (p_intent).id AS id
    UNION
    SELECT n.id
      FROM above AS a
      JOIN private.accounting_posting_intents AS n
        ON n.tenant_id = (p_intent).tenant_id
       AND n.payout_intent_id = ANY (ARRAY[a.id, CASE
             WHEN a.id = (p_intent).id AND (p_intent).source_event = 'payout_arrived'
               THEN (p_intent).payout_intent_id END])
       AND n.source_event <> 'payout_taken_back'
     WHERE NOT private.accounting_payout_undone(n.tenant_id, n.id)
  )
  SELECT CASE
    WHEN (p_intent).source_event = 'payout_taken_back'
      OR NOT EXISTS (SELECT 1 FROM below AS b WHERE b.by_hand) THEN 'payout_not_by_hand'
    WHEN EXISTS (
      SELECT 1
        FROM above AS a
        JOIN private.accounting_payout_counted AS c
          ON c.tenant_id = (p_intent).tenant_id AND c.posting_intent_id = a.id)
      OR EXISTS (
        SELECT 1
          FROM above AS a
          JOIN private.accounting_payout_sources AS s
            ON s.tenant_id = (p_intent).tenant_id AND s.posting_intent_id = a.id)
      OR (p_intent).opening_amount IS NOT NULL AND EXISTS (
        -- What it gave back to the opening balances, a later payout has taken since.
        SELECT 1
          FROM private.accounting_release_gifts AS g
          JOIN private.accounting_releases AS r
            ON r.tenant_id = g.tenant_id AND r.id = g.release_id
         CROSS JOIN LATERAL (
           SELECT private.accounting_opening_shares(
                    (p_intent).tenant_id, (p_intent).legal_entity_id, r.native_preparation,
                    'processor_clearing') AS held,
                  private.accounting_shares_joined(
                    private.accounting_opening_rest(
                      (p_intent).tenant_id, (p_intent).legal_entity_id, r.native_preparation,
                      'processor_clearing', NULL),
                    CASE WHEN private.accounting_payout_undone(
                                (p_intent).tenant_id, (p_intent).id) THEN '[]'::JSONB
                         ELSE private.accounting_payout_from_the_opening(p_intent) END, 1) AS rest
         ) AS o
         CROSS JOIN LATERAL (
           SELECT CASE WHEN private.accounting_shares_total(o.held) < 0 THEN -1 ELSE 1 END AS side
         ) AS n
         CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(o.rest) AS f(share)
          LEFT JOIN LATERAL (
            SELECT (h.share ->> 'amount')::BIGINT AS amount
              FROM pg_catalog.jsonb_array_elements(o.held) AS h(share)
             WHERE h.share ->> 'fund_id' = f.share ->> 'fund_id'
          ) AS h ON TRUE
         WHERE g.tenant_id = (p_intent).tenant_id
           AND g.posting_intent_id = (p_intent).id
           AND n.side * (f.share ->> 'amount')::BIGINT
                 < LEAST(n.side * COALESCE(h.amount, 0), 0))
      THEN 'payout_counted'
    WHEN EXISTS (SELECT 1 FROM above AS a WHERE a.id <> (p_intent).id) THEN 'later_step_booked'
  END;
$$;
ALTER FUNCTION private.accounting_payout_undo_problem(private.accounting_posting_intents) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_undo_problem(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_undo_problem(private.accounting_posting_intents)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_undo_problem(private.accounting_posting_intents) IS
  'Why a booked step of a payout can''t be taken back: no person booked it or what it follows, a later step stands on it, or another payout has counted it or a later step, or taken what it gave back to the opening balances. NULL when it can (AL-3702).';

CREATE FUNCTION private.accounting_account_holds(
  p_tenant_id UUID,
  p_account_id UUID,
  p_shares JSONB,
  p_given_back JSONB
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_shares) AS s(share)
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)), 0)
              - COALESCE((p_given_back ->> (s.share ->> 'fund_id'))::BIGINT, 0) AS cents
         FROM private.accounting_entry_lines AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.account_id = p_account_id
          AND l.fund_id = (s.share ->> 'fund_id')::UUID
     ) AS held
     WHERE (s.share ->> 'amount')::BIGINT
             NOT BETWEEN LEAST(held.cents, 0) AND GREATEST(held.cents, 0));
$$;
ALTER FUNCTION private.accounting_account_holds(UUID, UUID, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_account_holds(UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_account_holds(UUID, UUID, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_account_holds(UUID, UUID, JSONB, JSONB) IS
  'Whether an account holds each Fund''s share of an amount, after what the same release has taken from it (AL-3702).';

CREATE FUNCTION private.accounting_payout_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_intents JSONB,
  p_blocks JSONB,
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
  v_accounts RECORD;
  v_lines JSONB;
BEGIN
  SELECT * INTO v_accounts
    FROM private.accounting_review_accounts(p_tenant_id, p_legal_entity_id, p_intents);
  blocks := p_blocks || v_accounts.blocks;
  v_lines := private.accounting_review_lines(p_intents);
  recorded := private.accounting_review_recorded(p_tenant_id, v_lines, v_accounts.accounts);

  IF p_intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'review_version', 5,
           'holds', 'payouts',
           'tenant_id', p_tenant_id,
           'legal_entity_id', p_legal_entity_id,
           'destination', pg_catalog.jsonb_build_object(
             'kind', 'core_ledger', 'native_preparation', p_facts -> 'native_preparation'),
           'policy', pg_catalog.jsonb_build_object(
             'version', p_facts -> 'policy_version', 'sha256', p_facts -> 'policy_sha256'),
           'correction_rules', p_facts -> 'correction_rules',
           'source_month', p_facts -> 'source_month',
           'treatment', p_facts -> 'treatment',
           'asked_treatment', p_facts -> 'asked_treatment',
           'period', pg_catalog.jsonb_build_object(
             'start', p_facts -> 'period_start', 'state', p_facts -> 'period_state'),
           'currency', 'usd',
           'accounts', v_accounts.accounts,
           'payout_rounds', pg_catalog.jsonb_agg(
             CASE WHEN i.intent ->> 'event' <> 'payout_taken_back' THEN (
               SELECT pg_catalog.count(*) + 1 FROM private.accounting_posting_intents AS b
                WHERE b.tenant_id = p_tenant_id
                  AND b.settlement_account_id = (i.intent ->> 'settlement_account_id')::UUID
                  AND b.payout_id = i.intent ->> 'payout_id'
                  AND b.source_event = i.intent ->> 'event') END ORDER BY i.place),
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
               FILTER (WHERE i.intent ->> 'event' = 'payout_returned'), 0))
             || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
               'taken_back', pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
                 FILTER (WHERE i.intent ->> 'event' = 'payout_taken_back'))))::TEXT
    INTO content
    FROM pg_catalog.jsonb_array_elements(p_intents) WITH ORDINALITY AS i(intent, place);
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;
ALTER FUNCTION private.accounting_payout_review(UUID, UUID, JSONB, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_review(UUID, UUID, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_review(UUID, UUID, JSONB, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_review(UUID, UUID, JSONB, JSONB, JSONB) IS
  'What a release of steps of payouts would record, and the text that is reviewed. One function for Core''s own steps, for one that a person books and for one that is taken back (AL-3702).';

CREATE FUNCTION private.accounting_store_release(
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
    holds, period_start, currency, gift_count, amount, policy_version, mapping_version,
    review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
    reason, released_by, released_by_assignment_id, command_id
  )
  SELECT (p_release).id, (p_person).tenant_id, (p_release).legal_entity_id,
         COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                    WHERE r.tenant_id = (p_person).tenant_id
                      AND r.legal_entity_id = (p_release).legal_entity_id), 0) + 1,
         'core_ledger', (p_release).native_preparation, 'posted_contributions',
         (p_release).holds, (p_release).period_start,
         c.content ->> 'currency', pg_catalog.cardinality(p_intents),
         (c.content #>> '{totals,amount}')::BIGINT,
         (p_release).policy_version, (p_release).mapping_version,
         (p_release).review_content, (p_release).review_sha256,
         (p_release).mapping_coverage_content, (p_release).mapping_coverage_sha256,
         (p_release).reason, (p_person).actor_id, (p_person).assignment_id,
         (p_release).command_id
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

  -- Each gift, refund, cost or step of a payout is an entry of its own. All Funds of the
  -- release first, in one order, or two of them could take theirs the other way round than
  -- Giving when it closes a Fund.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_release.tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM private.accounting_effect_lines AS l
         WHERE l.tenant_id = v_release.tenant_id AND l.posting_intent_id = ANY (p_intents))
    ORDER BY f.id
      FOR KEY SHARE;

  FOR v_posting IN
    SELECT i.id, COALESCE(i.source_fact_id, i.posted_gift_id) AS fact_id, i.accounting_date, (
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
ALTER FUNCTION private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID) IS
  'Stores a release as it was reviewed, posts an entry for each of its intents, and keeps the evidence. The caller holds the locks and has compared the review. Raises P1063 when an entry can''t be posted (AL-1063, AL-3702).';

CREATE FUNCTION private.accounting_payout_turned(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.accounting_posting_intents AS f
     WHERE f.tenant_id = (p_intent).tenant_id
       AND f.id = (p_intent).payout_intent_id
       AND (f.settlement_account_id, f.payout_id, f.source_revision)
         = ((p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_revision)
       AND (
         SELECT pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_array(
                    l.account_role, l.account_id, l.fund_id,
                    COALESCE(l.debit_amount, -l.credit_amount))
                  ORDER BY l.account_role, l.fund_id)
           FROM private.accounting_effect_lines AS l
          WHERE l.tenant_id = f.tenant_id AND l.posting_intent_id = f.id)
         = (
         SELECT pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_array(
                    l.account_role, l.account_id, l.fund_id,
                    COALESCE(l.credit_amount, -l.debit_amount))
                  ORDER BY l.account_role, l.fund_id)
           FROM private.accounting_effect_lines AS l
          WHERE l.tenant_id = f.tenant_id AND l.posting_intent_id = (p_intent).id));
$$;
ALTER FUNCTION private.accounting_payout_turned(private.accounting_posting_intents) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_turned(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_payout_turned(private.accounting_posting_intents) IS
  'Whether what takes a step of a payout back is that step to the cent, the other way round (AL-3702).';

CREATE FUNCTION private.accounting_payout_undoing(p_intent private.accounting_posting_intents)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'by_hand', (p_intent).payout_by_hand,
           'because', private.accounting_payout_by_hand_text(p_intent) -> 'because',
           'undoes_entry_id', CASE WHEN (p_intent).source_event = 'payout_taken_back' THEN (
             SELECT e.id FROM private.accounting_entries AS e
              WHERE e.tenant_id = (p_intent).tenant_id
                AND e.posting_intent_id = (p_intent).payout_intent_id) END,
           'taken_back_entry_id', k.entry_id,
           'take_back', CASE WHEN k.entry_id IS NULL AND u.problem IS NULL
             AND (p_intent).source_event <> 'payout_taken_back' THEN (p_intent).source_fact_id END,
           'take_back_problem', CASE WHEN k.entry_id IS NULL
             THEN NULLIF(u.problem, 'payout_not_by_hand') END)
    FROM (SELECT private.accounting_payout_undo_problem(p_intent) AS problem) AS u
    LEFT JOIN LATERAL (
      SELECT e.id AS entry_id
        FROM private.accounting_posting_intents AS b
        JOIN private.accounting_entries AS e
          ON e.tenant_id = b.tenant_id AND e.posting_intent_id = b.id
       WHERE b.tenant_id = (p_intent).tenant_id
         AND b.payout_intent_id = (p_intent).id
         AND b.source_event = 'payout_taken_back'
    ) AS k ON TRUE;
$$;
ALTER FUNCTION private.accounting_payout_undoing(private.accounting_posting_intents) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_undoing(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_undoing(private.accounting_posting_intents)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_undoing(private.accounting_posting_intents) IS
  'What the page of an entry says about a person''s part in a step of a payout: whether they booked it and why Core could not, which entry takes which back, and whether it can still be taken back (AL-3702).';

CREATE FUNCTION private.accounting_payout_by_hand(
  p_person tenant_guard.command_context,
  p_legal_entity_id UUID,
  p_payout JSONB,
  p_reason TEXT,
  OUT outcome TEXT,
  OUT refusals JSONB,
  OUT blocks JSONB,
  OUT payout JSONB,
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
  v_fact_id UUID := (p_payout ->> 'fact_id')::UUID;
  v_shares JSONB;
  v_candidate RECORD;
  v_step private.accounting_posting_intents;
  v_booked JSONB;
  v_month RECORD;
  v_facts JSONB;
  v_text RECORD;
  v_from_role TEXT;
  v_to_role TEXT;
  v_retired BOOLEAN;
  v_until DATE;
  v_date DATE;
  v_today DATE;
  v_problem TEXT;
  v_problems JSONB := '[]';
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_tenant_id::TEXT, 0)
  );
  -- Whether a second person has to agree is a rule of the organization, held as for an entry
  -- by hand.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_tenant_id::TEXT, 2896)
  );

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', s.fund_id, 'amount', s.amount)
           ORDER BY s.fund_id)
    INTO v_shares
    FROM pg_catalog.jsonb_to_recordset(p_payout -> 'shares') AS s(fund_id UUID, amount BIGINT);

  -- For a step that is taken back it only tells whether the books can take anything at all.
  SELECT * INTO v_candidate
    FROM private.accounting_payout_candidate(
      v_tenant_id, p_legal_entity_id, p_person, NULL, NULL,
      CASE WHEN v_shares IS NULL THEN '{}'::UUID[] ELSE ARRAY[v_fact_id] END,
      p_payout ->> 'treatment', p_reason, v_shares);

  IF v_candidate.native_preparation IS NULL THEN
    outcome := 'books_not_started';
    RETURN;
  END IF;

  native_preparation := v_candidate.native_preparation;
  policy_version := v_candidate.policy_version;
  policy_sha256 := v_candidate.policy_sha256;

  IF v_shares IS NOT NULL THEN
    payout := v_candidate.payouts -> 0;
  ELSE
    SELECT i.* INTO v_step
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_release_gifts AS g
        ON g.tenant_id = i.tenant_id AND g.posting_intent_id = i.id
      JOIN private.accounting_releases AS r
        ON r.tenant_id = g.tenant_id AND r.id = g.release_id
     WHERE i.tenant_id = v_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.payout_id IS NOT NULL
       AND i.source_fact_id = v_fact_id
       AND i.source_event <> 'payout_taken_back'
       AND r.native_preparation = v_candidate.native_preparation
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id);
  END IF;

  IF payout IS NULL AND v_step.id IS NULL THEN
    outcome := CASE WHEN EXISTS (
      SELECT 1
        FROM private.settlement_accounts AS a
        JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
       CROSS JOIN (VALUES ('payout_left'), ('payout_arrived'), ('payout_returned')) AS s(event)
       WHERE a.tenant_id = v_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND private.accounting_payout_fact_id(a.id, p.payout_id, s.event) = v_fact_id
    ) THEN 'stale' ELSE 'not_found' END;
    RETURN;
  END IF;

  outcome := 'found';

  IF v_step.id IS NULL THEN
    blocks := v_candidate.blocks;
    recorded := v_candidate.recorded;
    decision := v_candidate.decision;
    period_start := v_candidate.period_start;
    period_state := v_candidate.period_state;
    intents := v_candidate.intents;
    content := v_candidate.content;
    content_sha256 := v_candidate.content_sha256;
    v_problem := payout ->> 'reason';

    IF payout -> 'by_hand' = 'null'::JSONB THEN
      v_problem := CASE
        WHEN v_problem IS NOT DISTINCT FROM (decision ->> 'reason') THEN 'core_books_it'
        WHEN v_problem IN ('payout_not_left', 'original_not_released')
          OR payout -> 'waits' <> '[]'::JSONB THEN 'release_first'
        ELSE 'not_for_a_person' END;
    ELSE
      v_problem := CASE WHEN payout ->> 'state' = 'waits' THEN v_problem END;
      v_problems := CASE WHEN private.accounting_shares_total(v_shares) <> (payout ->> 'amount')::BIGINT
             THEN pg_catalog.jsonb_build_object(
               'reason', 'shares_differ',
               'difference', (payout ->> 'amount')::BIGINT
                 - private.accounting_shares_total(v_shares))
             ELSE '[]'::JSONB END
        || COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'reason', 'fund_unknown', 'fund_id', s.share -> 'fund_id') ORDER BY s.place)
               FROM pg_catalog.jsonb_array_elements(v_shares) WITH ORDINALITY AS s(share, place)
              WHERE NOT EXISTS (
                SELECT 1 FROM public.funds AS f
                 WHERE f.tenant_id = v_tenant_id
                   AND f.legal_entity_id = p_legal_entity_id
                   AND f.id = (s.share ->> 'fund_id')::UUID
                   AND f.fund_kind <> 'missionary'
                   AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover))), '[]'::JSONB);
    END IF;

    v_until := (payout ->> 'reconciled_until')::DATE;
  ELSE
    -- The entry of the step once more, the other way round, on the day that it has.
    v_booked := v_step.intent_content::JSONB;
    v_shares := private.accounting_payout_shares(v_tenant_id, v_step.id);

    SELECT (pg_catalog.transaction_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
      INTO v_today
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_tenant_id AND le.id = p_legal_entity_id;

    SELECT pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 1),
           pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 2),
           pg_catalog.bool_or(a.retired_at IS NOT NULL)
      INTO v_from_role, v_to_role, v_retired
      FROM private.accounting_effect_lines AS l
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
     WHERE l.tenant_id = v_tenant_id AND l.posting_intent_id = v_step.id;

    SELECT * INTO v_month
      FROM private.accounting_month_decision(
        v_tenant_id, p_legal_entity_id, p_person, native_preparation,
        GREATEST(
          pg_catalog.date_trunc('month', v_step.accounting_date::TIMESTAMP)::DATE,
          v_candidate.opening_date),
        v_today, 'payout', p_payout ->> 'treatment', p_reason);
    decision := v_month.decision;
    period_start := v_month.period_start;
    period_state := v_month.period_state;
    v_date := CASE WHEN decision ->> 'state' = 'ready'
      THEN COALESCE(v_month.shared_date, v_step.accounting_date) END;

    IF v_date IS NOT NULL AND 'bank' IN (v_from_role, v_to_role) THEN
      SELECT r.end_date INTO v_until
        FROM private.reconciled_balance_problem(
          v_tenant_id, v_date, pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'account_id', v_booked #> '{payout,bank,account_id}',
            'debit_amount', v_booked #> '{payout,amount}'))) AS r;
    END IF;

    v_problem := COALESCE(private.accounting_payout_undo_problem(v_step), CASE
      WHEN v_until IS NOT NULL THEN 'bank_balance_reconciled'
      WHEN v_retired AND v_to_role = 'bank' THEN 'bank_account_retired'
      WHEN v_retired AND NOT private.accounting_account_holds(
        v_tenant_id, (v_booked #>> '{payout,bank,account_id}')::UUID, v_shares, '{}')
        THEN 'bank_money_moved'
      WHEN decision ->> 'state' = 'waits' THEN decision ->> 'reason' END);

    v_facts := pg_catalog.jsonb_build_object(
      'tenant_id', v_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'fact_id', private.accounting_payout_fact_id(
        v_step.settlement_account_id, v_step.payout_id, 'payout_taken_back:' || v_step.id::TEXT),
      'event', 'payout_taken_back',
      'settlement_account_id', v_step.settlement_account_id,
      'payout_id', v_step.payout_id,
      'revision', v_step.source_revision,
      'evidence_sha256', v_booked #> '{source,evidence_sha256}',
      'amount', v_step.amount,
      'payout_amount', v_booked #> '{payout,amount}',
      'follows', v_fact_id,
      'bank', v_booked #> '{payout,bank}',
      'shares', v_shares,
      'from_role', v_from_role,
      'to_role', v_to_role,
      'own_day', v_step.accounting_date,
      'happened_on', v_step.accounting_date,
      'recorded_on', v_today,
      'accounting_date', v_date,
      'month_state', period_state,
      'treatment', decision -> 'treatment',
      'correction_rules', v_month.corrections,
      'policy_version', policy_version,
      'policy_sha256', policy_sha256,
      'rules_version', 7);

    IF v_problem IS NULL AND v_date IS NOT NULL THEN
      SELECT * INTO v_text FROM private.accounting_payout_content(v_facts);
      intents := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'fact_id', v_facts -> 'fact_id',
        'settlement_account_id', v_step.settlement_account_id,
        'payout_id', v_step.payout_id,
        'revision', v_step.source_revision,
        'snapshot_revision', NULL,
        'undoes_intent_id', v_step.id,
        'event', 'payout_taken_back',
        'amount', v_step.amount,
        'payout_amount', v_facts -> 'payout_amount',
        'accounting_date', v_date,
        'sources', '[]'::JSONB,
        'intent', v_text.intent,
        'effect', v_text.effect,
        'coverage', v_text.coverage));
    ELSE
      intents := '[]';
    END IF;

    SELECT w.blocks, w.recorded, w.content, w.content_sha256
      INTO blocks, recorded, content, content_sha256
      FROM private.accounting_payout_review(
        v_tenant_id, p_legal_entity_id, intents, v_candidate.blocks,
        pg_catalog.jsonb_build_object(
          'native_preparation', native_preparation,
          'policy_version', policy_version,
          'policy_sha256', policy_sha256,
          'correction_rules', v_month.corrections,
          'source_month', pg_catalog.date_trunc(
            'month', v_step.accounting_date::TIMESTAMP)::DATE,
          'treatment', decision -> 'treatment',
          'asked_treatment', p_payout -> 'treatment',
          'period_start', period_start,
          'period_state', period_state)) AS w;

    payout := pg_catalog.jsonb_build_object(
      'fact_id', v_fact_id,
      'payout_id', v_step.payout_id,
      'event', 'payout_taken_back',
      'undoes', v_step.source_event,
      'amount', v_booked #> '{payout,amount}',
      'state', CASE WHEN v_problem IS NOT NULL THEN 'waits'
        WHEN v_date IS NULL THEN decision ->> 'state'
        WHEN v_candidate.blocks <> '[]'::JSONB THEN 'held' ELSE 'in' END,
      'reason', v_problem,
      'shares', private.accounting_funds_named(v_tenant_id, v_shares),
      'reconciled_until', v_until,
      'happened_on', v_step.accounting_date,
      'recorded_on', v_today,
      'accounting_date', v_date);
  END IF;

  SELECT v_problems
         || CASE WHEN v_problem IS NOT NULL
              THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                'reason', v_problem, 'until', v_until))
              ELSE '[]'::JSONB END
         || CASE WHEN EXISTS (
              SELECT 1 FROM public.contribution_approval_policies AS a
               WHERE a.tenant_id = v_tenant_id
                 AND (a.ownership_mode = 'separation_of_duties'
                      OR (SELECT pg_catalog.sum(pg_catalog.abs((s.share ->> 'amount')::BIGINT))
                            FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share))
                         > a.second_approver_amount_cents))
              THEN '{"reason": "second_person_needed"}'::JSONB ELSE '[]'::JSONB END
    INTO refusals;

  IF refusals <> '[]'::JSONB THEN
    recorded := '[]';
    content := NULL;
    content_sha256 := NULL;
  END IF;
END;
$$;
ALTER FUNCTION private.accounting_payout_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT) IS
  'What would be booked when a person says whose money a payout is, or takes such a step back, with every reason why it can''t be. The preview and the command ask the same function (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.preview_settled_payout(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_payout JSONB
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

  IF private.accounting_payout_choice_valid(p_payout) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_payout_invalid'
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
    FROM private.accounting_payout_by_hand(v_ctx, v_entity, p_payout, NULL);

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
    'payout', v_asked.payout,
    'recorded', v_asked.recorded,
    'decision', v_asked.decision,
    'period_start', v_asked.period_start,
    'period_state', v_asked.period_state,
    'review_sha256', v_asked.content_sha256,
    'may_choose', COALESCE(
      'accounting.adjust_closed_periods'
        = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE)
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.preview_settled_payout(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_settled_payout(UUID, UUID, JSONB) TO authenticated;
COMMENT ON FUNCTION tenant_guard.preview_settled_payout(UUID, UUID, JSONB) IS
  'Shows what a payout would book with the shares that a person gives it, or what taking such a step back would, and every reason why it can''t be. Needs accounting.manage_setup, as an entry by hand does (AL-3702).';

CREATE FUNCTION tenant_guard.settle_payout(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_payout JSONB,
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
  v_intent_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  ELSIF p_command_id IS NULL
        OR p_correlation_id IS NULL
        OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
        OR private.accounting_payout_choice_valid(p_payout) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_payout_invalid'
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
      AND (v_release.review_content::JSONB ->> 'asked_treatment')
            IS NOT DISTINCT FROM (p_payout ->> 'treatment')
      AND v_release.reason = v_reason
      AND EXISTS (
        SELECT 1
          FROM private.accounting_release_gifts AS g
          JOIN private.accounting_posting_intents AS i
            ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
         WHERE g.tenant_id = v_ctx.tenant_id
           AND g.release_id = v_release.id
           AND CASE WHEN pg_catalog.jsonb_exists(p_payout, 'take_back')
             THEN i.source_event = 'payout_taken_back'
               AND i.intent_content::JSONB #>> '{payout,follows}'
                 = pg_catalog.lower(p_payout ->> 'fact_id')
             ELSE i.payout_by_hand
               AND i.source_fact_id = (p_payout ->> 'fact_id')::UUID
               AND private.accounting_shares_joined(
                     private.accounting_payout_shares(i.tenant_id, i.id),
                     p_payout -> 'shares', -1) = '[]'::JSONB END)) IS TRUE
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
    FROM private.accounting_payout_by_hand(v_ctx, v_entity, p_payout, v_reason);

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
  v_release.holds := 'payouts';
  v_release.period_start := v_asked.period_start;
  v_release.policy_version := v_asked.policy_version;
  v_release.review_content := v_asked.content;
  v_release.review_sha256 := v_asked.content_sha256;
  v_release.reason := v_reason;
  v_release.command_id := p_command_id;

  BEGIN
    v_intent_id := private.accounting_store_payout(
      v_ctx.tenant_id, v_entity, v_asked.policy_version, v_asked.policy_sha256,
      v_asked.intents -> 0, pg_catalog.md5(
        p_command_id::TEXT || ':' || (v_asked.intents #>> '{0,fact_id}'))::UUID);
    v_release := private.accounting_store_release(
      v_ctx, v_release, ARRAY[v_intent_id], p_correlation_id);
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE WHEN pg_catalog.jsonb_exists(p_payout, 'take_back')
      THEN 'accounting_payout_taken_back' ELSE 'accounting_payout_settled' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'payout_id', v_asked.payout -> 'payout_id',
      'event', v_asked.payout -> 'event',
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
REVOKE ALL ON FUNCTION tenant_guard.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID) IS
  'Books a payout that Core can''t, with the share of each Fund that a person gives it, or takes such a step back by the same entry the other way round. The amount is the processor''s. Needs accounting.manage_setup and a reason (AL-3702).';
RESET ROLE;

-- Each function below changes in the named places only, so whatever else its text says stays.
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
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $old$      'restrictions', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)$old$,
       $new$      -- Restoring the exact balances by reversal does not restore an earlier approval.
      'previous_postings', (
        SELECT pg_catalog.count(*)
          FROM private.accounting_entries AS prior
         WHERE prior.tenant_id = p_tenant_id
           AND prior.legal_entity_id = p_legal_entity_id
           AND prior.native_preparation = v_gate.native_preparation
           AND prior.entry_date = entry.entry_date
           AND prior.origin = p_origin
           AND prior.request_sha256 = entry.request_sha256
      ),
      'restrictions', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$p_treatment text, p_reason text, OUT blocks jsonb$old$,
       $new$p_treatment text, p_reason text, p_by_hand jsonb DEFAULT NULL::jsonb, OUT blocks jsonb$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $old$  v_accounts RECORD;
  v_lines JSONB;
$old$,
       $new$  v_listed JSONB := '{}';
  v_list INTEGER;
  v_known JSONB;
  v_open JSONB;
  v_by_hand JSONB;
  v_review RECORD;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $old$    v_counted := '[]';
    v_date := COALESCE($old$,
       $new$    v_counted := '[]';
    v_part := NULL;
    v_list := NULL;
    v_known := '[]';
    v_open := NULL;
    v_by_hand := NULL;
    v_date := COALESCE($new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 4,
       $old$          v_reason := 'original_not_released';
$old$,
       $new$          -- What left and arrived before the books opened has no entry whose shares could turn.
          v_reason := CASE WHEN (
            SELECT d.arrived_before
              FROM private.processor_payouts AS o
             CROSS JOIN private.accounting_opening_zone(
                     p_tenant_id, p_legal_entity_id, opening_date) AS z(name)
             CROSS JOIN LATERAL private.accounting_payout_days(
                     o, z.name, z.name, opening_date) AS d
             WHERE o.settlement_account_id = v_step.settlement_account_id
               AND o.payout_id = v_step.original_payout_id
             ORDER BY o.revision DESC LIMIT 1
          ) THEN 'payout_crosses_the_opening' ELSE 'original_not_released' END;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 5,
       $old$          FROM private.settlement_exact_snapshot(v_step.settlement_account_id, v_step.payout_id);
$old$,
       $new$          FROM private.settlement_exact_snapshot(v_step.settlement_account_id, v_step.payout_id);
        v_list := v_exact.snapshot_revision;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 6,
       $old$              v_lefts || pg_catalog.jsonb_build_object('from_the_opening', v_used),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
$old$,
       $new$              v_lefts || pg_catalog.jsonb_build_object(
                'from_the_opening', v_used, 'listed', v_listed),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
          v_known := v_balance.held;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 7,
       $old$          v_reason := 'payout_' || v_exact.state;
$old$,
       $new$          v_reason := 'payout_' || v_exact.state;

          -- Its list doesn't fit or holds a kind that Core doesn't know. What is booked of it can
          -- still help a person.
          IF v_exact.state IN ('differs', 'unknown_kind') AND v_list IS NOT NULL THEN
            SELECT * INTO v_detail
              FROM private.accounting_payout_detail(
                p_tenant_id, p_legal_entity_id, v_step.settlement_account_id, v_step.payout_id,
                v_list, opening_date, NULL);
            v_known := v_detail.shares;
            v_opening_role := v_from_role;
            v_opening_amount := v_detail.opening;

            -- What the processor keeps for the payout itself is on no list.
            SELECT COALESCE(pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'reason', w.reason, 'count', w.count, 'amount', w.amount)
                     ORDER BY w.reason COLLATE "C"), '[]')
              INTO v_waits
              FROM (
                SELECT k.reason, pg_catalog.sum(k.count) AS count, pg_catalog.sum(k.amount) AS amount
                  FROM (
                    SELECT t.reason, t.count, t.amount
                      FROM pg_catalog.jsonb_to_recordset(v_detail.waits)
                             AS t(reason TEXT, count BIGINT, amount BIGINT)
                    UNION ALL
                    SELECT 'cost_not_released', 1, c.amount
                      FROM private.processor_payouts AS p
                     CROSS JOIN LATERAL private.accounting_costs_to_release(
                       p_tenant_id, p.settlement_account_id, ARRAY[p.balance_transaction_id]) AS c
                     WHERE p.settlement_account_id = v_step.settlement_account_id
                       AND p.payout_id = v_step.payout_id
                       AND p.revision = v_step.revision
                       AND c.amount <> 0
                  ) AS k
                 GROUP BY k.reason
              ) AS w;
          END IF;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 8,
       $old$          v_shares := v_detail.shares;
$old$,
       $new$          v_shares := v_detail.shares;
          v_known := v_detail.shares;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 9,
       $old$           AND i.source_event = 'payout_arrived';
$old$,
       $new$           AND i.source_event = 'payout_arrived'
           AND NOT private.accounting_payout_undone(i.tenant_id, i.id);
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 10,
       $old$          WHEN v_arrived.retired AND EXISTS (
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
$old$,
       $new$          WHEN v_arrived.retired AND NOT private.accounting_account_holds(
            p_tenant_id, (v_bank_facts ->> 'account_id')::UUID, v_shares,
            v_given_back -> (v_bank_facts ->> 'account_id')) THEN 'bank_money_moved' END);
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 11,
       $old$    IF v_opening_amount IS NOT NULL AND v_reason IS NULL THEN
$old$,
       $new$    IF v_reason = 'payout_crosses_the_opening' THEN
      -- What the processor keeps for the step itself can be released, so it comes first.
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'reason', 'cost_not_released', 'count', 1, 'amount', c.amount)), '[]')
        INTO v_waits
        FROM private.processor_payouts AS p
       CROSS JOIN LATERAL private.accounting_costs_to_release(
         p_tenant_id, p.settlement_account_id, ARRAY[CASE v_step.event
           WHEN 'payout_left' THEN p.balance_transaction_id
           ELSE p.failure_balance_transaction_id END]) AS c
       WHERE p.settlement_account_id = v_step.settlement_account_id
         AND p.payout_id = v_step.payout_id
         AND p.revision = v_step.revision
         AND c.amount <> 0;
    END IF;

    IF v_opening_amount IS NOT NULL AND (
      v_reason IS NULL
      OR private.accounting_payout_for_a_person(v_step.event, v_reason, v_waits)
    ) THEN
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 12,
       $old$        v_reason := 'opening_holds_less';
$old$,
       $new$        v_reason := COALESCE(v_reason, 'opening_holds_less');
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 13,
       $old$      WHEN pg_catalog.jsonb_array_length(v_shares) > 500 THEN 'too_many_funds' END);
$old$,
       $new$      WHEN pg_catalog.jsonb_array_length(v_shares) > 500 THEN 'too_many_funds' END);

    IF private.accounting_payout_for_a_person(v_step.event, v_reason, v_waits) THEN
      -- No release ends this, so a person may say whose money it is. What Core knows of it comes
      -- along: what is booked of it, and what the opening balances have for the rest.
      IF v_opening_amount IS NOT NULL THEN
        v_part := COALESCE(v_part, v_opening -> v_opening_role);
      END IF;

      v_open := pg_catalog.jsonb_build_object(
        'because', v_reason,
        'known', private.accounting_funds_named(p_tenant_id, private.accounting_shares_joined(
          v_known, COALESCE(v_part, '[]'::JSONB), 1)));

      IF p_by_hand IS NOT NULL THEN
        -- A payout that is shared by what each Fund had stays out of that count, and leaves the
        -- opening balances to the next one.
        v_part := CASE WHEN NOT v_by_balance THEN NULLIF(v_part, '[]'::JSONB) END;
        v_opening_amount := CASE WHEN v_part IS NOT NULL
          THEN private.accounting_shares_total(v_part) END;
        v_opening_role := v_from_role;
        v_by_hand := pg_catalog.jsonb_build_object(
          'because', v_reason,
          'waits', NULLIF(v_waits, '[]'::JSONB),
          'snapshot_revision', v_list,
          'opening', v_part);
        v_shares := p_by_hand;
        v_waits := '[]';
        v_sources := '[]';
        v_counted := '[]';
        v_taken := NULL;
        v_snapshot := NULL;
        v_follows := NULL;
        v_balance_facts := NULL;
        v_after_payout_id := NULL;
        v_by_balance := FALSE;
        v_reason := NULL;

        IF v_step.event = 'payout_returned' THEN
          -- It had reached the bank before the books opened, so it comes back from there.
          SELECT * INTO v_bank
            FROM private.payout_bank_account(
              p_tenant_id, p_legal_entity_id, native_preparation, v_step.settlement_account_id,
              v_step.destination_id);
          v_from_role := 'bank';
          v_bank_facts := pg_catalog.jsonb_build_object(
            'destination_id', v_step.destination_id,
            'link_revision', v_bank.link_revision,
            'bank_account_id', v_bank.bank_account_id,
            'account_id', v_bank.account_id);
          v_reason := CASE
            WHEN v_back.amount IS NULL THEN 'return_not_read'
            WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
            ELSE v_bank.problem END;
        END IF;
      END IF;
    END IF;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 14,
       $old$      'balance', v_balance_facts,
$old$,
       $new$      'balance', v_balance_facts,
      'by_hand', v_by_hand,
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 15,
       $old$        'rule', v_balance_facts -> 'rule') END,
$old$,
       $new$        'rule', v_balance_facts -> 'rule') END,
      'by_hand', v_open,
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 16,
       $old$        'by_balance', v_by_balance,
$old$,
       $new$        'by_balance', v_by_balance,
        'by_hand', v_by_hand IS NOT NULL,
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 18,
       $old$        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;
$old$,
       $new$        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;

      IF v_snapshot IS NOT NULL THEN
        v_listed := v_listed || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_snapshot);
      END IF;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 19,
       $old$  SELECT * INTO v_accounts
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
$old$,
       $new$  SELECT * INTO v_review
    FROM private.accounting_payout_review(
      p_tenant_id, p_legal_entity_id, intents, blocks, pg_catalog.jsonb_build_object(
        'native_preparation', native_preparation,
        'policy_version', policy_version,
        'policy_sha256', policy_sha256,
        'correction_rules', v_month.corrections,
        'source_month', month_start,
        'treatment', decision -> 'treatment',
        'asked_treatment', CASE WHEN p_by_hand IS NOT NULL THEN p_treatment END,
        'period_start', period_start,
        'period_state', period_state));
  blocks := v_review.blocks;
  recorded := v_review.recorded;
  content := v_review.content;
  content_sha256 := v_review.content_sha256;
$new$),
      ('private.accounting_payout_content(jsonb)', 1,
       $old$        'balance', p_facts -> 'balance')),
$old$,
       $new$        'balance', p_facts -> 'balance',
        'by_hand', p_facts -> 'by_hand')),
$new$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 1,
       $old$    payout_intent_id, currency, amount,$old$,
       $new$    payout_intent_id, payout_by_hand, payout_round, currency, amount,$new$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 2,
       $old$    private.accounting_payout_first_step(
      p_tenant_id, (p_step ->> 'settlement_account_id')::UUID, p_step ->> 'follows_payout_id'),
$old$,
       $new$    COALESCE((p_step ->> 'undoes_intent_id')::UUID, private.accounting_payout_first_step(
      p_tenant_id, (p_step ->> 'settlement_account_id')::UUID, p_step ->> 'follows_payout_id')),
    COALESCE((p_step ->> 'by_hand')::BOOLEAN, FALSE),
    CASE WHEN p_step ->> 'event' <> 'payout_taken_back' THEN (
      SELECT pg_catalog.count(*) + 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.settlement_account_id = (p_step ->> 'settlement_account_id')::UUID
         AND i.payout_id = p_step ->> 'payout_id'
         AND i.source_event = p_step ->> 'event') END,
$new$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 3,
       $old$                AND i.source_fact_id = c.fact_id)), c.component_id
$old$,
       $new$                AND i.source_fact_id = c.fact_id
                AND NOT private.accounting_payout_undone(i.tenant_id, i.id))), c.component_id
$new$),
      ('private.accounting_payout_first_step(uuid,uuid,text)', 1,
       $old$       OR i.source_event = 'payout_arrived' AND i.payout_intent_id IS NULL);
$old$,
       $new$       OR i.source_event = 'payout_arrived' AND i.payout_intent_id IS NULL)
     AND NOT private.accounting_payout_undone(i.tenant_id, i.id);
$new$),
      ('private.accounting_payout_from_the_opening(private.accounting_posting_intents)', 1,
       $old$      THEN COALESCE(private.accounting_payout_balance_text(p_intent) -> 'opening', '[]'::JSONB)
$old$,
       $new$      THEN COALESCE(private.accounting_payout_balance_text(p_intent) -> 'opening', '[]'::JSONB)
    WHEN (p_intent).payout_by_hand
      THEN COALESCE(private.accounting_payout_by_hand_text(p_intent) -> 'opening', '[]'::JSONB)
$new$),
      ('private.accounting_payout_totals(jsonb)', 1,
       $old$             'amount', p_review #> '{totals,returned}'))
$old$,
       $new$             'amount', p_review #> '{totals,returned}'))
         || CASE WHEN pg_catalog.jsonb_exists(p_review -> 'totals', 'taken_back')
              THEN pg_catalog.jsonb_build_object('taken_back', pg_catalog.jsonb_build_object(
                'payouts', pg_catalog.count(*) FILTER (
                  WHERE s.step ->> 'event' = 'payout_taken_back'),
                'amount', p_review #> '{totals,taken_back}'))
              ELSE '{}'::JSONB END
$new$),
      ('private.accounting_payouts_open(uuid,uuid,date,uuid[],uuid)', 1,
       $old$       AND i.payout_id IS NOT NULL
     GROUP BY 1, 2
$old$,
       $new$       AND i.payout_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = i.tenant_id
            AND b.payout_intent_id = i.id
            AND b.source_event = 'payout_taken_back')
     GROUP BY 1, 2
$new$),
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 1,
       $old$       AND i.opening_amount IS NOT NULL
$old$,
       $new$       AND i.opening_amount IS NOT NULL
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$),
      ('private.accounting_opening_covers_payouts(private.accounting_posting_intents)', 1,
       $old$       AND pg_catalog.sign(i.opening_amount) = -n.side
$old$,
       $new$       AND pg_catalog.sign(i.opening_amount) = -n.side
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $old$       AND i.source_revision = p.revision
       AND i.source_event = 'payout_returned'
$old$,
       $new$       AND i.source_revision = p.revision
       AND i.source_event = 'payout_returned'
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 2,
       $old$  ), never AS MATERIALIZED (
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
$old$,
       $new$  ), gone AS MATERIALIZED (
    -- Payments that were given back, lost or failed before anyone posted them, so nobody can
    -- post them any more.
    SELECT u.contribution_id
      FROM (SELECT DISTINCT t.contribution_id FROM told AS t) AS u
     WHERE NOT EXISTS (SELECT 1 FROM gift AS g WHERE g.contribution_id = u.contribution_id)
       AND (EXISTS (
              SELECT 1 FROM public.staged_gifts AS s
               WHERE s.tenant_id = p_tenant_id
                 AND s.donation_id = u.contribution_id
                 AND s.status IN ('failed', 'refunded', 'voided'))
            OR EXISTS (
              SELECT 1 FROM public.donations AS d
               WHERE d.tenant_id = p_tenant_id
                 AND d.id = u.contribution_id
                 AND d.status IN ('failed', 'abandoned')))
  ), never AS MATERIALIZED (
    -- What came and went in one payout never was a gift. When the books opened in between,
    -- they hold its money and nothing that takes it out.
    SELECT t.contribution_id, pg_catalog.bool_or(t.before) AS crosses
      FROM told AS t
      JOIN gone AS u ON u.contribution_id = t.contribution_id
     WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                       'dispute_reversal')
     GROUP BY t.contribution_id
    HAVING pg_catalog.sum(t.amount) = 0
  ), part AS MATERIALIZED (
    SELECT u.component_id AS id, u.undone, u.takes_the_gift
      FROM (
        SELECT pg_catalog.array_agg(t.id) AS ids
          FROM told AS t
          JOIN gift AS g ON g.contribution_id = t.contribution_id
         WHERE t.class IN ('refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND NOT t.before
      ) AS o
     CROSS JOIN LATERAL private.accounting_movements_undone(
       p_tenant_id, p_legal_entity_id, p_opening_date, ARRAY[p_account_id], o.ids) AS u
     WHERE o.ids IS NOT NULL
  ), turned AS MATERIALIZED (
    -- What was undone before anyone booked it passes with what turned it, or with the payment.
    -- Once a payout went out like that, the gift's money is what came back after it.
    SELECT o.id, o.undone, o.takes,
           NOT o.takes AND (o.undone AND o.apart = 0
             OR COALESCE(o.apart + o.paid = 0, o.apart = o.came_back, FALSE)) AS evens
      FROM (
        SELECT s.*, s.takes_the_gift AND s.paid IS NULL AS takes
          FROM (
            SELECT t.id, p.undone, p.takes_the_gift,
                   pg_catalog.sum(t.amount) FILTER (WHERE p.undone) OVER same AS apart,
                   pg_catalog.sum(t.amount) FILTER (WHERE NOT p.undone) OVER same AS paid,
                   pg_catalog.sum(t.amount) FILTER (WHERE p.takes_the_gift) OVER same AS came_back
              FROM told AS t
              JOIN part AS p ON p.id = t.id
             WHERE NOT t.before
            WINDOW same AS (PARTITION BY t.contribution_id)
          ) AS s
      ) AS o
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 3,
       $old$           (t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure') AND (
              t.source_id IN (SELECT f.source_id FROM failed AS f)
              OR NOT n.crosses)) IS TRUE
$old$,
       $new$           (t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                        'dispute_reversal') AND (
              t.source_id IN (SELECT f.source_id FROM failed AS f)
              OR NOT n.crosses OR r.evens)) IS TRUE
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 4,
       $old$             ELSE -m.fee END AS cost_agrees
      FROM member AS m
      LEFT JOIN brought AS b ON b.id = m.id
  )
  SELECT j.id, j.net,
         CASE
$old$,
       $new$             ELSE -m.fee END AS cost_agrees,
           COALESCE(b.cost, 0) AS cost
      FROM member AS m
      LEFT JOIN brought AS b ON b.id = m.id
  ), named AS MATERIALIZED (
    SELECT j.id, j.net, j.cost, j.in_the_opening, j.cost_agrees,
           -- What another payout took is booked for that one.
           CASE WHEN j.taken THEN '{}' ELSE j.intent_ids END AS intent_ids,
           -- With ids alone we already read the newest cost. A payout list may be older.
           NOT (j.taken OR j.before) AND j.currency = 'usd'
             AND (p_component_ids IS NULL OR NOT j.cost_agrees) AS costs_count,
         CASE
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 5,
       $old$         END,
         j.intent_ids, j.in_the_opening
    FROM judged AS j;
$old$,
       $new$         END AS reason
      FROM judged AS j
  ), costed AS MATERIALIZED (
    -- Where nothing but the cost can be released, that comes first, and it is told apart from
    -- what the movement waits for.
    SELECT r.component_id AS id, r.amount
      FROM (
        SELECT pg_catalog.array_agg(n.id) AS ids
          FROM named AS n
         WHERE n.costs_count
           AND (n.reason = 'cost_not_released' OR n.reason IN (
             SELECT o.reason FROM (SELECT DISTINCT k.reason FROM named AS k) AS o
              WHERE private.accounting_payout_for_a_person(
                'payout_left', 'movements_waiting', pg_catalog.jsonb_build_array(
                  pg_catalog.jsonb_build_object('reason', o.reason)))))
      ) AS c
     CROSS JOIN LATERAL private.accounting_costs_to_release(p_tenant_id, p_account_id, c.ids) AS r
     WHERE c.ids IS NOT NULL
  )
  SELECT n.id,
         CASE WHEN n.reason = 'cost_not_released' THEN n.net
              WHEN c.amount IS NOT NULL THEN n.net - n.cost - c.amount
              WHEN p_component_ids IS NOT NULL AND n.cost_agrees AND n.reason IS NOT NULL
                THEN n.net - n.cost
              ELSE n.net END,
         CASE WHEN n.reason = 'cost_not_released' THEN
                -- Once the newest cost is booked, only the list says another one.
                CASE WHEN c.amount IS NULL THEN 'cost_not_ready'
                     WHEN c.amount = 0 THEN 'amount_differs' ELSE n.reason END
              ELSE n.reason END,
         n.intent_ids, n.in_the_opening
    FROM named AS n
    LEFT JOIN costed AS c ON c.id = n.id
   UNION ALL
  SELECT c.id, c.amount, 'cost_not_released', NULL, FALSE
    FROM costed AS c
    JOIN named AS n ON n.id = c.id
   WHERE n.reason <> 'cost_not_released' AND c.amount <> 0;
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 6,
       $old$           WHEN j.gift_id IS NULL THEN 'gift_not_posted'
$old$,
       $new$           WHEN j.gift_id IS NULL THEN
             CASE WHEN j.contribution_id IN (SELECT u.contribution_id FROM gone AS u)
               THEN 'gift_given_back' ELSE 'gift_not_posted' END
           WHEN j.undone AND NOT j.takes THEN 'gift_given_back'
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 7,
       $old$           n.crosses
      FROM told AS t
      LEFT JOIN gift AS g ON g.contribution_id = t.contribution_id
      LEFT JOIN never AS n ON n.contribution_id = t.contribution_id
$old$,
       $new$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes
      FROM told AS t
      LEFT JOIN gift AS g ON g.contribution_id = t.contribution_id
      LEFT JOIN never AS n ON n.contribution_id = t.contribution_id
      LEFT JOIN turned AS r ON r.id = t.id
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 8,
       $old$     WHERE m.class = 'charge' AND NOT m.passes
$old$,
       $new$     WHERE (m.class = 'charge' OR m.takes) AND NOT m.passes
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 9,
       $old$           WHEN j.class IN ('dispute', 'dispute_reversal') THEN
             COALESCE((
$old$,
       $new$           WHEN j.class IN ('dispute', 'dispute_reversal') AND NOT j.takes THEN
             COALESCE((
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 10,
       $old$           WHEN j.class = 'charge' THEN 'gift_not_released'
$old$,
       $new$           WHEN j.class = 'charge' OR j.takes THEN 'gift_not_released'
$new$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 7,
       $old$       AND i.payout_id = o.payout_id
       AND i.source_event = o.event
$old$,
       $new$       AND i.payout_id = o.payout_id
       AND i.source_event = o.event
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 8,
       $old$  ), judged AS MATERIALIZED (
    SELECT m.*
      FROM (
        SELECT pg_catalog.array_agg(f.id) AS ids FROM fresh AS f
         WHERE NOT f.before AND (f.class IN ('payout', 'payout_reversal')) IS NOT TRUE
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
      ) AS e
$old$,
       $new$  ), listed AS MATERIALIZED (
    -- What payouts with a list take in this release.
    SELECT m.component_id AS id
      FROM sent AS o
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = o.intent_id AND i.id = ANY (p_release_intents)
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = (p_debit).settlement_account_id
       AND m.payout_id = o.payout_id
       AND m.snapshot_revision = COALESCE(i.snapshot_revision,
             (p_booked #>> ARRAY['listed', o.fact_id::TEXT])::INTEGER)
     WHERE o.event = 'payout_left'
  ), judged AS MATERIALIZED (
    -- That is judged by itself, as for those payouts. Otherwise the rest could undo here what one
    -- of them took whole.
    SELECT m.*
      FROM (
        SELECT pg_catalog.array_agg(f.id) AS ids FROM fresh AS f
         WHERE NOT f.before AND (f.class IN ('payout', 'payout_reversal')) IS NOT TRUE
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
         GROUP BY (f.id IN (SELECT l.id FROM listed AS l)) IS TRUE
      ) AS e
$new$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 9,
       $old$         WHERE NOT f.before AND f.class IN ('payout', 'payout_reversal')
        UNION ALL
$old$,
       $new$         WHERE NOT f.before AND f.class IN ('payout', 'payout_reversal')
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
        UNION ALL
$new$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 10,
       $old$            SELECT j.component_id AS id, i.id AS intent_id
              FROM judged AS j
             CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
$old$,
       $new$            -- An entry counts once, and for the movement that a list took it for, if one did. That
            -- payout stands only while its list and this name agree.
            (SELECT DISTINCT ON (i.id) j.component_id AS id, i.id AS intent_id
               FROM judged AS j
              CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
              ORDER BY i.id, (j.component_id IN (SELECT l.id FROM listed AS l)) IS TRUE DESC,
                       j.component_id COLLATE "C")
$new$),
      ('private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean)', 1,
       $old$        OR pg_catalog.num_nonnulls(
             (p_intent).snapshot_revision, (p_intent).payout_intent_id) = 1)
$old$,
       $new$        OR pg_catalog.num_nonnulls(
             (p_intent).snapshot_revision, (p_intent).payout_intent_id,
             NULLIF((p_intent).payout_by_hand, FALSE)) = 1)
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $old$  v_text RECORD;
BEGIN
$old$,
       $new$  v_by_hand JSONB;
  v_text RECORD;
BEGIN
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 2,
       $old$     AND i.id = (p_intent).payout_intent_id
     AND i.id = private.accounting_payout_first_step(
           (p_intent).tenant_id, (p_intent).settlement_account_id,
           CASE WHEN (p_intent).source_event = 'payout_left'
             THEN v_payout.original_payout_id ELSE v_payout.payout_id END);
$old$,
       $new$     AND i.id = (p_intent).payout_intent_id
     AND CASE WHEN (p_intent).source_event = 'payout_taken_back'
           THEN private.accounting_payout_undo_problem(i) IS NULL
           ELSE i.id = private.accounting_payout_first_step(
             (p_intent).tenant_id, (p_intent).settlement_account_id,
             CASE WHEN (p_intent).source_event = 'payout_left'
               THEN v_payout.original_payout_id ELSE v_payout.payout_id END) END;
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 3,
       $old$     AND i.source_event = 'payout_arrived';

  IF (p_intent).source_event = 'payout_left' THEN
$old$,
       $new$     AND i.source_event = 'payout_arrived'
     AND NOT private.accounting_payout_undone(i.tenant_id, i.id);

  IF (p_intent).source_event = 'payout_taken_back' THEN
    -- The entry of the step once more, the other way round, on the day that it has.
    SELECT pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 1),
           pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 2)
      INTO v_from_role, v_to_role
      FROM private.accounting_effect_lines AS l
     WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = v_follows.id;
    v_shares := private.accounting_payout_shares((p_intent).tenant_id, v_follows.id);
    v_bank_facts := v_follows.intent_content::JSONB #> '{payout,bank}';
    v_own_day := v_follows.accounting_date;
    v_day := v_own_day;
    v_step_holds := (v_follows.settlement_account_id, v_follows.payout_id, v_follows.source_revision)
      = ((p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_revision);
  ELSIF (p_intent).source_event = 'payout_left' THEN
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 4,
       $old$    IF v_payout.original_payout_id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
$old$,
       $new$    IF (p_intent).payout_by_hand THEN
      v_shares := private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id);
      v_opening_role := v_from_role;
      v_opening_amount := (p_intent).opening_amount;
    ELSIF v_payout.original_payout_id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 5,
       $old$        AND v_follows.accounting_date <= (p_intent).accounting_date;
    ELSE
$old$,
       $new$        AND v_follows.accounting_date <= (p_intent).accounting_date;
    ELSIF (p_intent).payout_by_hand THEN
      v_shares := private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id);
      v_step_holds := v_days.arrived_before AND NOT v_days.returned_before;
    ELSE
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 6,
       $old$        v_bank_facts := v_arrived.intent_content::JSONB #> '{payout,bank}';
      END IF;
$old$,
       $new$        v_bank_facts := v_arrived.intent_content::JSONB #> '{payout,bank}';
      ELSIF (p_intent).payout_by_hand THEN
        SELECT * INTO v_bank
          FROM private.payout_bank_account(
            (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.preparation,
            (p_intent).settlement_account_id, v_payout.destination_id);
        v_from_role := 'bank';
        v_bank_facts := pg_catalog.jsonb_build_object(
          'destination_id', v_payout.destination_id,
          'link_revision', v_bank.link_revision,
          'bank_account_id', v_bank.bank_account_id,
          'account_id', v_bank.account_id);
        v_step_holds := v_step_holds AND v_bank.problem IS NULL;
      END IF;
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 7,
       $old$    v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
    v_step_holds := v_step_holds AND v_part IS NOT NULL;
$old$,
       $new$    v_step_holds := v_step_holds AND v_part IS NOT NULL;

    -- The shares that a person gave are the whole payout already.
    IF NOT (p_intent).payout_by_hand THEN
      v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
    END IF;
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 8,
       $old$    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;

$old$,
       $new$    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;

  IF (p_intent).payout_by_hand THEN
    v_by_hand := v_intent #> '{payout,by_hand}';
    v_step_holds := v_step_holds
      AND private.accounting_payout_for_a_person(
        (p_intent).source_event, v_by_hand ->> 'because',
        COALESCE(v_by_hand -> 'waits', '[]'::JSONB))
      AND (v_by_hand ->> 'snapshot_revision' IS NULL OR EXISTS (
        SELECT 1 FROM private.settlement_snapshots AS n
         WHERE n.settlement_account_id = (p_intent).settlement_account_id
           AND n.payout_id = (p_intent).payout_id
           AND n.revision = (v_by_hand ->> 'snapshot_revision')::INTEGER));
    v_by_hand := pg_catalog.jsonb_build_object(
      'because', v_by_hand -> 'because',
      'waits', v_by_hand -> 'waits',
      'snapshot_revision', v_by_hand -> 'snapshot_revision',
      'opening', v_part);
  END IF;

$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 9,
       $old$      'balance', v_balance_facts,
$old$,
       $new$      'balance', v_balance_facts,
      'by_hand', v_by_hand,
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 10,
       $old$      'recorded_on', (v_payout.recorded_at AT TIME ZONE v_books.zone)::DATE,
$old$,
       $new$      'recorded_on', (CASE WHEN (p_intent).source_event = 'payout_taken_back'
        THEN (p_intent).admitted_at ELSE v_payout.recorded_at END AT TIME ZONE v_books.zone)::DATE,
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 11,
       $old$      (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
    AND private.accounting_shares_total(v_shares) = v_payout.amount
$old$,
       $new$      (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event
        || CASE WHEN (p_intent).source_event = 'payout_taken_back'
             THEN ':' || (p_intent).payout_intent_id::TEXT ELSE '' END)
    AND private.accounting_payout_rounds_hold(p_intent)
    AND private.accounting_shares_total(v_shares) = v_payout.amount
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 1,
       $old$     WHERE l.ordinal % 2 = 1 AND private.accounting_payout_balance_text(p_intent) IS NOT NULL
$old$,
       $new$     WHERE l.ordinal % 2 = 1
       AND ((p_intent).payout_by_hand
         OR private.accounting_payout_balance_text(p_intent) IS NOT NULL)
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 2,
       $old$    -- Of a payout that was shared from a balance, its text says what the opening held.
$old$,
       $new$    -- Of a payout that was shared from a balance, or by a person, its text says what the opening
    -- held.
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 3,
       $old$             private.accounting_payout_balance_text(p_intent) -> 'opening') AS o(share)
$old$,
       $new$             COALESCE(
               private.accounting_payout_balance_text(p_intent),
               private.accounting_payout_by_hand_text(p_intent)) -> 'opening') AS o(share)
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 4,
       $old$             (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
           AND p.currency = (p_intent).currency
$old$,
       $new$             (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event
               || CASE WHEN (p_intent).source_event = 'payout_taken_back'
                    THEN ':' || (p_intent).payout_intent_id::TEXT ELSE '' END)
           AND private.accounting_payout_rounds_hold(p_intent)
           AND (private.accounting_payout_by_hand_text(p_intent) IS NOT NULL)
                 = (p_intent).payout_by_hand
           AND p.currency = (p_intent).currency
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 5,
       $old$           AND ((p_intent).payout_intent_id IS NULL
             OR (p_intent).payout_intent_id = private.accounting_payout_first_step(
                  (p_intent).tenant_id, (p_intent).settlement_account_id,
                  CASE WHEN (p_intent).source_event = 'payout_left'
                    THEN p.original_payout_id ELSE p.payout_id END))
$old$,
       $new$           AND CASE
             WHEN (p_intent).payout_intent_id IS NULL THEN TRUE
             WHEN (p_intent).source_event = 'payout_taken_back'
               THEN private.accounting_payout_turned(p_intent)
             -- What was taken back may name a first step that was taken back after it.
             WHEN private.accounting_payout_undone((p_intent).tenant_id, (p_intent).id) THEN EXISTS (
               SELECT 1 FROM private.accounting_posting_intents AS f
                WHERE f.tenant_id = (p_intent).tenant_id
                  AND f.id = (p_intent).payout_intent_id
                  AND f.settlement_account_id = (p_intent).settlement_account_id
                  AND f.payout_id = CASE WHEN (p_intent).source_event = 'payout_left'
                        THEN p.original_payout_id ELSE p.payout_id END
                  AND f.source_event = 'payout_left')
             ELSE (p_intent).payout_intent_id = private.accounting_payout_first_step(
                  (p_intent).tenant_id, (p_intent).settlement_account_id,
                  CASE WHEN (p_intent).source_event = 'payout_left'
                    THEN p.original_payout_id ELSE p.payout_id END) END
$new$),
      ('private.accounting_payout_release_complete(private.accounting_releases)', 1,
       $old$                   FILTER (WHERE b.source_event = 'payout_returned'), 0))
$old$,
       $new$                   FILTER (WHERE b.source_event = 'payout_returned'), 0))
               || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                 'taken_back', pg_catalog.sum((b.text #>> '{payout,amount}')::BIGINT)
                   FILTER (WHERE b.source_event = 'payout_taken_back')))
$new$),
      ('private.accounting_payout_release_complete(private.accounting_releases)', 2,
       $old$    AND r.content -> 'lines' = (
$old$,
       $new$    AND r.content -> 'payout_rounds' = (
      SELECT pg_catalog.jsonb_agg(b.payout_round ORDER BY b.ordinal) FROM booked AS b)
    -- What a person booked or took back stands alone, so its reason is about nothing else.
    AND ((p_release).gift_count = 1 OR NOT EXISTS (
      SELECT 1 FROM booked AS b
       WHERE b.payout_by_hand OR b.source_event = 'payout_taken_back'))
    AND r.content -> 'lines' = (
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 1,
       $old$  v_mapped RECORD;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
$old$,
       $new$  v_mapped RECORD;
BEGIN
$new$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 3,
       $old$    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      holds, period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions',
           v_holds, v_periods[1],
           c.content ->> 'currency', pg_catalog.cardinality(v_intents),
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

    -- Each gift, refund, cost or step of a payout is an entry of its own. All Funds of the release first, in one order,
    -- or two of them could take theirs the other way round than Giving when it closes a Fund.
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = v_ctx.tenant_id
        AND f.id IN (
          SELECT l.fund_id FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = v_ctx.tenant_id AND l.posting_intent_id = ANY (v_intents))
      ORDER BY f.id
        FOR KEY SHARE;

    FOR v_posting IN
      SELECT i.id, COALESCE(i.source_fact_id, i.posted_gift_id) AS fact_id, i.accounting_date, (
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
          p_command_id::TEXT || ':entry:' || v_posting.fact_id::TEXT)::UUID,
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
$old$,
       $new$    v_release.id := v_release_id;
    v_release.legal_entity_id := v_entity;
    v_release.native_preparation := v_candidate.native_preparation;
    v_release.holds := v_holds;
    v_release.period_start := v_periods[1];
    v_release.policy_version := v_candidate.policy_version;
    v_release.mapping_version := v_candidate.mapping_version;
    v_release.review_content := v_candidate.content;
    v_release.review_sha256 := v_candidate.content_sha256;
    v_release.mapping_coverage_content := v_mapped.content;
    v_release.mapping_coverage_sha256 := v_mapped.content_sha256;
    v_release.reason := v_reason;
    v_release.command_id := p_command_id;
    v_release := private.accounting_store_release(
      v_ctx, v_release, v_intents, p_correlation_id);
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $old$       AND (e.entry_date >= v_next OR i.source_event <> 'payout_left' AND f.in_time IS NOT TRUE)
$old$,
       $new$       AND (e.entry_date >= v_next
         OR i.source_event NOT IN ('payout_left', 'payout_taken_back') AND f.in_time IS NOT TRUE)
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $old$       SELECT CASE b.source_event WHEN 'payout_left' THEN p.balance_transaction_id
                ELSE p.failure_balance_transaction_id END AS id
         FROM private.processor_payouts AS p
$old$,
       $new$       SELECT CASE COALESCE(u.source_event, b.source_event)
                WHEN 'payout_left' THEN p.balance_transaction_id
                ELSE p.failure_balance_transaction_id END AS id
         FROM private.processor_payouts AS p
         -- A step that was taken back stands for the movement that it had.
         LEFT JOIN private.accounting_posting_intents AS t
           ON t.tenant_id = p_tenant_id
          AND t.id = b.intent_id
          AND t.source_event = 'payout_taken_back'
         LEFT JOIN private.accounting_posting_intents AS u
           ON u.tenant_id = t.tenant_id AND u.id = t.payout_intent_id
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 3,
       $old$  ), dispute AS MATERIALIZED (
    SELECT v.*
$old$,
       $new$  ), turned AS MATERIALIZED (
    -- What was undone before anyone booked it needs no entry, once it came back.
    SELECT u.settlement_account_id AS account_id, u.component_id AS id,
           u.posted_gift_id AS gift_id, n.day, n.amount,
           n.since AND n.currency = 'usd' AS counts,
           pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     WHERE u.undone
  ), named AS MATERIALIZED (
    -- The payment that a booked payout took a gift for.
    SELECT t.component_id AS id
      FROM (
        SELECT s.posting_intent_id, s.component_id
          FROM private.accounting_payout_sources AS s WHERE s.tenant_id = p_tenant_id
        UNION ALL
        SELECT c.posting_intent_id, c.component_id
          FROM private.accounting_payout_counted AS c WHERE c.tenant_id = p_tenant_id
      ) AS t
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.id = t.posting_intent_id
       AND i.source_event = 'gift_posted'
  ), doubled AS MATERIALIZED (
    -- A payment that went through once more. The gift is the one that a payout took, else the
    -- first, and Giving knows of no other.
    SELECT o.account_id, o.id
      FROM (
        SELECT t.account_id, t.id, pg_catalog.row_number() OVER (
                 PARTITION BY t.account_id, t.payment_intent_id
                 ORDER BY (t.id IN (SELECT k.id FROM named AS k)) IS TRUE DESC, t.created_at,
                          t.id COLLATE "C") AS place
          FROM (
            SELECT n.account_id, n.id, n.payment_intent_id, n.created_at,
                   pg_catalog.count(*) OVER (
                     PARTITION BY n.account_id, n.payment_intent_id) AS tries
              FROM newest AS n
              LEFT JOIN fell AS f ON f.account_id = n.account_id AND f.source_id = n.source_id
             WHERE n.class = 'charge' AND n.payment_intent_id IS NOT NULL AND f.source_id IS NULL
          ) AS t
         WHERE t.tries > 1
      ) AS o
     WHERE o.place > 1
  ), dispute AS MATERIALIZED (
    SELECT v.*
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 4,
       $old$             WHEN t.gift_id IS NULL THEN i.problem
             WHEN t.class = 'charge' THEN NULL
$old$,
       $new$             WHEN t.gift_id IS NULL THEN i.problem
             WHEN r.id IS NOT NULL THEN CASE WHEN NOT r.evens THEN 'not_in_giving' END
             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving' END
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 5,
       $old$      LEFT JOIN dispute AS v ON v.settlement_account_id = t.account_id AND v.component_id = t.id
$old$,
       $new$      LEFT JOIN dispute AS v ON v.settlement_account_id = t.account_id AND v.component_id = t.id
      LEFT JOIN turned AS r ON r.account_id = t.account_id AND r.id = t.id
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 6,
       $old$       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
$old$,
       $new$       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
       AND ((n.account_id, n.id) IN (SELECT o.account_id, o.id FROM doubled AS o)) IS NOT TRUE
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 7,
       $old$  ), left_over AS MATERIALIZED (
$old$,
       $new$  ), gone AS MATERIALIZED (
    -- An entry that a payout with a list left behind when it took the movement. A cost never
    -- is: the processor's own sum has it, and the end of the month compares that with the books.
    SELECT DISTINCT b.intent_id, b.posted_gift_id AS gift_id
      FROM booked AS b
      JOIN counted AS c ON c.intent_id = b.intent_id AND NOT c.of_the_cost
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = c.account_id AND m.component_id = c.id
      JOIN finished AS f
        ON f.account_id = m.settlement_account_id
       AND f.payout_id = m.payout_id
       AND f.revision = m.snapshot_revision
     WHERE NOT b.after AND NOT b.taken
  ), doubt AS MATERIALIZED (
    SELECT g.id AS gift_id, a.id AS account_id, d.stripe_payment_intent_id AS payment_intent_id
      FROM (SELECT o.gift_id FROM gone AS o UNION SELECT t.gift_id FROM turned AS t) AS x
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = x.gift_id
      JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
      JOIN private.settlement_accounts AS a
        ON a.tenant_id = d.tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.provider_account_id = d.provider_account_ref
       AND a.livemode = d.livemode
  ), whole AS MATERIALIZED (
    -- The gift's own entry is right when it is what stays of its payment, by now or at the end
    -- of the month, whichever payout has which part: the charge that stands, both sides of every
    -- try that failed, and what was undone before anyone booked it. A refund or a dispute that
    -- has its own entry is judged by itself. So is a second payment, and one side of what was
    -- undone, unless a payout with a list took it.
    SELECT o.*, 0 IN (pg_catalog.sum(o.amount) OVER gift,
                      pg_catalog.sum(o.amount) FILTER (WHERE o.day < v_next) OVER gift) AS evens
      FROM (
        SELECT g.gift_id, i.id AS intent_id, NULL::UUID AS account_id, NULL::TEXT AS id,
               e.entry_date AS day, COALESCE(l.credit_amount, -l.debit_amount) AS amount
          FROM doubt AS g
          JOIN private.accounting_posting_intents AS i
            ON i.tenant_id = p_tenant_id
           AND i.legal_entity_id = p_legal_entity_id
           AND i.posted_gift_id = g.gift_id
           AND i.source_event = 'gift_posted'
          JOIN private.accounting_entries AS e
            ON e.tenant_id = i.tenant_id
           AND e.posting_intent_id = i.id
           AND e.native_preparation = p_native_preparation
          JOIN private.accounting_entry_lines AS l
            ON l.tenant_id = e.tenant_id
           AND l.entry_id = e.id
           AND l.account_role = 'processor_clearing'
        UNION ALL
        SELECT t.gift_id, NULL, t.account_id, t.id, t.day, t.amount
          FROM turned AS t
         WHERE t.counts
           AND (t.evens OR EXISTS (
             SELECT 1 FROM private.settlement_snapshot_members AS m
              WHERE m.settlement_account_id = t.account_id
                AND m.component_id = t.id
                AND (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                  SELECT f.account_id, f.payout_id, f.revision FROM finished AS f
                   WHERE f.in_time)))
        UNION ALL
        SELECT g.gift_id, NULL, n.account_id, n.id, n.day, n.amount
          FROM newest AS n
          -- The failure of a try can name its charge alone.
          LEFT JOIN fell AS f ON f.account_id = n.account_id AND f.source_id = n.source_id
          JOIN doubt AS g
            ON g.account_id = n.account_id
           AND g.payment_intent_id = COALESCE(f.payment_intent_id, n.payment_intent_id)
         WHERE n.class IN ('charge', 'charge_failure')
           AND n.since
           AND n.currency = 'usd'
           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
  ), left_over AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 8,
       $old$               pg_catalog.bool_or(o.over) AS over
          FROM (
            SELECT c.*, c.amount = n.amount AS agrees, n.disputed,
                   NOT c.of_the_cost AND EXISTS (
                     SELECT 1 FROM private.settlement_snapshot_members AS m
                      WHERE m.settlement_account_id = c.account_id
                        AND m.component_id = c.id
                        AND (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                          SELECT f.account_id, f.payout_id, f.revision FROM finished AS f)) AS over
              FROM counted AS c
$old$,
       $new$               pg_catalog.bool_or(o.over) AS over,
               -- A refund or a dispute that is its movement is right, whichever payout had that:
               -- all that the payout had of the gift came and went before anyone booked it.
               pg_catalog.bool_or(o.agrees AND (
                 o.disputed OR o.source_event = 'refund')) AS passed
          FROM (
            SELECT c.*, c.amount = n.amount AS agrees, n.disputed, n.source_event,
                   (c.intent_id IN (SELECT g.intent_id FROM gone AS g)) IS TRUE AS over
              FROM counted AS c
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 9,
       $old$     WHERE (c.agrees AND NOT c.over) IS NOT TRUE
$old$,
       $new$     WHERE (c.agrees AND (NOT c.over OR c.passed OR (e.intent_id IN (
         SELECT w.intent_id FROM whole AS w WHERE w.evens AND w.intent_id IS NOT NULL
       )) IS TRUE)) IS NOT TRUE
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 10,
       $old$  ), finding AS MATERIALIZED (
$old$,
       $new$  ), by_hand AS MATERIALIZED (
    -- What a person said of a payout whose list has become whole since and says otherwise. It
    -- can be taken back and released, unless another payout stands on it.
    SELECT o.settlement_account_id AS account_id, o.payout_id, o.accounting_date, o.amount, k.off
      FROM (
        SELECT i AS intent, i.settlement_account_id, i.payout_id, i.accounting_date,
               (i.intent_content::JSONB #>> '{payout,amount}')::BIGINT AS amount,
               s.snapshot_revision
          FROM private.accounting_posting_intents AS i
         CROSS JOIN LATERAL private.settlement_exact_snapshot(
                 i.settlement_account_id, i.payout_id) AS s
         WHERE i.tenant_id = p_tenant_id
           AND i.legal_entity_id = p_legal_entity_id
           AND i.source_event = 'payout_left'
           AND i.payout_by_hand
           AND i.accounting_date < v_next
           AND s.state = 'exact'
           AND NOT private.accounting_payout_goes_by_balance(
                 i.settlement_account_id, i.payout_id, s.state, s.snapshot_revision)
           AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
           AND private.accounting_payout_undo_problem(i) IS DISTINCT FROM 'payout_counted'
        OFFSET 0
      ) AS o
     CROSS JOIN LATERAL private.accounting_payout_detail(
             p_tenant_id, p_legal_entity_id, o.settlement_account_id, o.payout_id,
             o.snapshot_revision, v_opening, NULL) AS d
     CROSS JOIN LATERAL (
       -- What Core books for it once it is taken back.
       SELECT private.accounting_shares_joined(
                d.shares, private.accounting_opening_part(
                  private.accounting_shares_joined(
                    private.accounting_opening_rest(
                      p_tenant_id, p_legal_entity_id, p_native_preparation,
                      'processor_clearing', NULL),
                    private.accounting_payout_from_the_opening(o.intent), 1),
                  private.accounting_opening_shares(
                    p_tenant_id, p_legal_entity_id, p_native_preparation, 'processor_clearing'),
                  d.opening), 1) AS shares
     ) AS l
     CROSS JOIN LATERAL (
       SELECT (pg_catalog.sum(pg_catalog.abs((x.share ->> 'amount')::BIGINT)) / 2)::BIGINT AS off
         FROM pg_catalog.jsonb_array_elements(private.accounting_shares_joined(
                l.shares, private.accounting_payout_shares(p_tenant_id, (o.intent).id), -1))
                AS x(share)
     ) AS k
     WHERE d.waits = '[]'::JSONB
       AND private.accounting_shares_total(l.shares) = o.amount
       AND k.off <> 0
  ), finding AS MATERIALIZED (
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 11,
       $old$       OFFSET 0
     ) AS x
    UNION ALL
    SELECT 4, 'processor_cost', c.component_id, c.happened_on, c.happened_at, NULL, NULL, NULL,
$old$,
       $new$       OFFSET 0
     ) AS x
    UNION ALL
    SELECT 3, 'payout', h.payout_id, h.accounting_date, NULL, h.amount, 'usd', 'payout_left',
           'by_hand_differs', h.off, h.off, h.account_id, NULL, NULL
      FROM by_hand AS h
    UNION ALL
    SELECT 4, 'processor_cost', c.component_id, c.happened_on, c.happened_at, NULL, NULL, NULL,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 12,
       $old$               e.amount - h.amount + e.later - e.sooner + m.unbooked - m.amount AS difference
$old$,
       $new$               e.amount - h.amount + e.later - e.sooner + m.unbooked + m.passed - m.amount AS difference
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 13,
       $old$             FROM booked AS o
             JOIN counted AS c ON c.intent_id = o.intent_id
         ) AS e
$old$,
       $new$             FROM booked AS o
             JOIN counted AS c ON c.intent_id = o.intent_id
            WHERE (o.intent_id IN (
              SELECT w.intent_id FROM whole AS w
               WHERE w.evens AND w.intent_id IS NOT NULL)) IS NOT TRUE
         ) AS e
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 14,
       $old$                    WHERE c.id IS NULL
                      AND o.currency = 'usd'
                      AND o.class NOT IN ('payout', 'payout_reversal'))::BIGINT AS unbooked
$old$,
       $new$                    WHERE c.id IS NULL
                      AND o.currency = 'usd'
                      AND o.class NOT IN ('payout', 'payout_reversal')
                      AND ((o.account_id, o.id) IN (
                        SELECT w.account_id, w.id FROM whole AS w
                         WHERE w.evens AND w.id IS NOT NULL)) IS NOT TRUE)::BIGINT AS unbooked,
                  -- What such an entry and its payment are apart in the month.
                  (SELECT COALESCE(pg_catalog.sum(w.amount), 0) FROM whole AS w
                    WHERE w.evens AND w.day < v_next)::BIGINT AS passed
$new$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $old$                  'left_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id)),
$old$,
       $new$                  'left_entry_id', CASE WHEN i.source_event <> 'payout_taken_back' THEN (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id) END)
                  || private.accounting_payout_undoing(i),
$new$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 1,
       $old$         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
$old$,
       $new$         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
    -- Only a payout that a person books may name it.
    'fee_cover_fund', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'name', f.name, 'is_active', COALESCE(f.is_active, FALSE))
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover
    ) END,
$new$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $old$                 'amount', i.intent_content::JSONB #> '{payout,amount}',
                 'date', i.accounting_date,
$old$,
       $new$                 'amount', i.intent_content::JSONB #> '{payout,amount}',
                 'by_hand', i.payout_by_hand,
                 'date', i.accounting_date,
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

DROP FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT);
REVOKE ALL ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT, JSONB) IS
  'The next steps of the processor''s payouts of one month, or the ones named, with what a release would record and its text. The review and the command read the same function. A step that can''t be booked says why. p_by_hand: the share of each Fund that a person gives the one step that p_fact_ids names, which takes the place of what Core can''t work out (AL-3702).';
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMENT ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[]) IS
  'Each movement of a payout''s kept list, or each one that the caller names, with the booked gift, refund, steps of a dispute, cost or returned payout that it is, or the reason why the books can''t let it go yet. from_the_opening: no entry holds it, because the opening balances do. A movement whose cost can be released before the rest is there twice, and posting_intent_ids is NULL for the cost. p_own_intent_id is the payout''s own intent once it is stored (AL-3702).';
COMMENT ON FUNCTION private.accounting_payout_window(UUID, UUID, DATE, private.settlement_components, BOOLEAN, private.settlement_components, BOOLEAN, UUID[], UUID[], JSONB, JSONB) IS
  'What the processor''s balance gained and lost between two payouts that name no gifts, by Fund, from the entries of its movements: p_debit is the later payout''s own movement, p_before the earlier one''s. p_everything takes what wasn''t available yet as well. p_booked and p_counted are what the same release has booked and counted and not stored; p_booked also says what the payouts among them took of the opening balances (from_the_opening), which of them went by their list and by which reading of it (listed), and which took money that was still to come (took_all); p_release_intents is all that the release stored, and p_later_intents what it stored after this payout, with the payout itself. What a payout with a list took whole in an earlier release isn''t judged or named again: it goes with that payout. What one takes in the same release is judged by itself. opening is what no entry holds because the opening balances still do (AL-3702).';

CREATE FUNCTION public.preview_settled_payout(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_payout JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.preview_settled_payout(p_tenant_id, p_legal_entity_id, p_payout);
$$;
REVOKE ALL ON FUNCTION public.preview_settled_payout(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_settled_payout(UUID, UUID, JSONB) TO authenticated;
COMMENT ON FUNCTION public.preview_settled_payout(UUID, UUID, JSONB) IS
  'Shows what a payout would book with the share of each Fund that a person gives it, or what taking such a step back would, and every reason why it can''t be. p_payout: {fact_id, shares: [{fund_id, amount}]} or {fact_id, take_back: true}, and treatment when a closed month asks for one (AL-3702).';

CREATE FUNCTION public.settle_payout(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_payout JSONB,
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
  SELECT tenant_guard.settle_payout(
    p_tenant_id, p_legal_entity_id, p_payout, p_review_sha256, p_reason, p_command_id,
    p_correlation_id
  );
$$;
REVOKE ALL ON FUNCTION public.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID) IS
  'Books a payout that Core can''t, exactly as previewed: with the share of each Fund that a person gives it, or the same entry the other way round when they take such a step back (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
