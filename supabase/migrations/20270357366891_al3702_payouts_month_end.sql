-- AL-3702 (task 5.3): what of the payment processor keeps a month from closing for good.
--
-- private.close_payouts answers for one month in the form that every reason of the hard close has:
-- clear or open, how many findings, an amount, and at most twenty of them. It compares two
-- lists, both up to the last day of the month in the entity's time zone: what the processor
-- says and what the books hold. The month is clear when neither has anything the other lacks
-- and both add up to the same.
--
--  1. provider_account: an account isn't read to the end of the month. Nothing below can be
--     trusted before that. An account that is disconnected can't be read any more: it is done
--     when it was empty and Giving knows no payment that it doesn't have, and named otherwise.
--  2. opening: the opening balances hold something else at the processor, or on its way, than
--     the processor held then. Books that opened with nothing hold nothing there.
--  3. payout: a step of a payout that the books don't hold, with the state of its list. One
--     item for each payout, its first missing step. A payout that is a cent more than its list
--     says so in difference.
--  4. processor_cost: a cost that isn't booked, or that Asym can't judge.
--  5. provider_movement: a movement that no payout holds yet and that nothing else would
--     name: a payment, refund or dispute Giving doesn't know, a payment that is still in intake
--     (gift_not_posted, one item with what was given back of it), one that the opening holds
--     and that was given back before it was a gift (before_the_opening), a payment that failed
--     after its gift was posted, a dispute that is wholly above its gift, and kinds the books
--     have no entry for, except what the processor lent or kept back and has settled again. Of
--     several tries of one payment, only the last failure is named, and none when another try
--     stands.
--  6. entry: a booked entry whose money the processor never counted, counted with another
--     amount, or has already paid out without it. The opening of a dispute and its loss are one
--     item, and so are its end and a win after the loss, because the processor moves the money
--     once for both. A dispute that is partly above its gift is counted with another amount.
--  7. balance: nothing of the above, and still the account of the money at the processor
--     doesn't stand at what the processor says. It finds what no single entry or movement
--     shows, such as an entry that isn't what its payout took. When a processor account
--     is empty, the Funds there must each be empty too. These timing differences are allowed:
--     what the books have in a later month than the processor (a bank debit that succeeds
--     later, a fact that was booked after its month closed), or in an earlier one (a gift of the
--     last seconds), and every movement that has no entry and isn't named in 5: what waits for
--     its release, payments on their way, and payments that came and went.
--
-- amount is what doesn't add up, each difference without its sign so that none hides another.
-- What only waits for a release has no part in it. It is NULL when nothing is off, or when a
-- difference isn't in US dollars.
--
-- What Giving has posted and nobody released (gifts, refunds, disputes) has reasons of its own
-- in the hard close and isn't named here. A bank debit that is still on its way isn't a gift
-- yet and keeps no month open.
--
-- Money that only a person can end (an old account's own payments, a rest of the opening, what
-- the processor held when books opened with nothing) keeps its months open until #1082 gives a way to end it. That is meant: the other way
-- would close a month on a balance that nobody can explain.
--
-- Locks. One new function that only reads. Nothing is locked.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at CREATE FUNCTION
-- private.close_payouts with SQLSTATE 42723 (duplicate_function) and changes nothing. Whether
-- the file has committed:
-- SELECT to_regprocedure('private.close_payouts(uuid,uuid,bigint,date)') IS NOT NULL;
-- Down: rollback_20270357366891_al3702_payouts_month_end.sql, which drops the function.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.close_payouts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
DECLARE
  v_count ALIAS FOR $6;
  v_next DATE := (p_month + INTERVAL '1 month')::DATE;
  v_opening DATE;
  v_zone TEXT;
  v_opening_zone TEXT;
  v_ends_at TIMESTAMPTZ;
  v_accounts UUID[];
  v_test_counts BOOLEAN := (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE;
BEGIN
  IF (p_tenant_id = tenant_guard.current_tenant_id()) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation;

  SELECT COALESCE(pg_catalog.max(le.tax_time_zone), 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  v_opening_zone := private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, v_opening);
  v_ends_at := v_next::TIMESTAMP AT TIME ZONE v_zone;

  SELECT pg_catalog.array_agg(a.id) INTO v_accounts
    FROM private.settlement_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.legal_entity_id = p_legal_entity_id
     AND (a.livemode OR v_test_counts);

  WITH provider AS MATERIALIZED (
    SELECT b.provider_account_ref AS ref, b.livemode,
           pg_catalog.bool_and(b.status = 'disconnected') AS disconnected
      FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.legal_entity_id = p_legal_entity_id
       AND (b.livemode OR v_test_counts)
     GROUP BY b.provider_account_ref, b.livemode
    HAVING pg_catalog.min(b.created_at) < v_ends_at
  ), account AS MATERIALIZED (
    SELECT p.*, a.id,
           CASE WHEN a.payouts_complete_until < a.complete_until THEN a.payouts_complete_until
                WHEN a.payouts_complete_until IS NOT NULL THEN a.complete_until END AS known_until
      FROM provider AS p
      LEFT JOIN private.settlement_accounts AS a
        ON a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.provider_account_id = p.ref
       AND a.livemode = p.livemode
  ), kind AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (
        SELECT DISTINCT c.type, c.reporting_category FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (v_accounts)
      ) AS k
  ), newest AS MATERIALIZED (
    -- since: the books are to have it in an entry. held: the opening balances have it. A
    -- payment from before that nobody has decided yet is neither.
    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.net, n.source_id,
           n.payment_intent_id, n.created_at, k.class,
           GREATEST((n.created_at AT TIME ZONE v_zone)::DATE, v_opening) AS day,
           NOT o.early OR l.decided IS TRUE AS since, o.early AND l.decided IS NULL AS held
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id AS account_id, c.component_id AS id, c.type,
               c.reporting_category, c.currency, c.amount, c.net, c.source_id,
               c.payment_intent_id, c.provider_created_at AS created_at
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (v_accounts)
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS n
     CROSS JOIN LATERAL (
       SELECT (n.created_at AT TIME ZONE v_opening_zone)::DATE < v_opening AS early) AS o
      LEFT JOIN kind AS k ON k.type = n.type AND k.reporting_category = n.reporting_category
      LEFT JOIN private.accounting_payments_decided_later(
             p_tenant_id, p_legal_entity_id, v_opening, v_opening_zone, NULL) AS l
        ON l.settlement_account_id = n.account_id AND l.component_id = n.id
  ), behind AS MATERIALIZED (
    SELECT a.*
      FROM account AS a
     WHERE (a.known_until >= v_ends_at) IS NOT TRUE
       AND NOT (a.disconnected AND CASE
         WHEN a.known_until IS NULL THEN NOT EXISTS (
           SELECT 1 FROM public.donations AS d
            WHERE d.tenant_id = p_tenant_id
              AND d.legal_entity_id = p_legal_entity_id
              AND d.provider_account_ref = a.ref
              AND d.livemode = a.livemode
              AND d.status NOT IN ('failed', 'abandoned'))
         ELSE NOT EXISTS (
           SELECT 1 FROM newest AS n
            WHERE n.account_id = a.id
            GROUP BY n.currency
           HAVING pg_catalog.sum(n.net) <> 0)
           AND NOT EXISTS (
             SELECT 1 FROM public.donations AS d
              WHERE d.tenant_id = p_tenant_id
                AND d.legal_entity_id = p_legal_entity_id
                AND d.provider_account_ref = a.ref
                AND d.livemode = a.livemode
                AND d.status NOT IN ('failed', 'abandoned')
                AND d.stripe_payment_intent_id IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM newest AS n
                   WHERE n.account_id = a.id
                     AND n.payment_intent_id = d.stripe_payment_intent_id))
           AND NOT EXISTS (
             SELECT 1 FROM (
               SELECT DISTINCT ON (p.payout_id) p.status
                 FROM private.processor_payouts AS p
                WHERE p.settlement_account_id = a.id
                ORDER BY p.payout_id, p.revision DESC
             ) AS last
              WHERE last.status IN ('pending', 'in_transit'))
       END)
  ), held AS MATERIALIZED (
    SELECT COALESCE(e.id, p_legal_entity_id) AS id, COALESCE(e.entry_date, v_opening) AS entry_date,
           r.role,
           COALESCE(private.accounting_shares_total(private.accounting_opening_shares(
             p_tenant_id, p_legal_entity_id, p_native_preparation, r.role)), 0) AS amount,
           (t.told ->> 'read')::BOOLEAN IS FALSE AS unread,
           COALESCE((t.told ->> r.says)::BIGINT, 0) AS counted
      FROM (VALUES ('processor_clearing', 'amount'), ('payout_in_transit', 'on_its_way'))
             AS r(role, says)
     CROSS JOIN (
       SELECT private.native_opening_at_processor(
                p_tenant_id, p_legal_entity_id, v_opening) AS told
       OFFSET 0
     ) AS t
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.origin = 'opening'
  ), step AS MATERIALIZED (
    SELECT o.*
      FROM private.accounting_payouts_open(
        p_tenant_id, p_legal_entity_id, v_opening, NULL, NULL) AS o
  ), payout AS MATERIALIZED (
    SELECT DISTINCT ON (s.settlement_account_id, s.payout_id)
           s.settlement_account_id AS account_id, s.payout_id AS id, s.event, s.own_day,
           s.kept_out, p.amount, p.currency, n.revision AS snapshot_revision, n.net AS listed
      FROM step AS s
      JOIN private.processor_payouts AS p
        ON p.settlement_account_id = s.settlement_account_id
       AND p.payout_id = s.payout_id
       AND p.revision = s.revision
      LEFT JOIN LATERAL (
        SELECT o.revision, o.net FROM private.settlement_snapshots AS o
         WHERE o.settlement_account_id = s.settlement_account_id AND o.payout_id = s.payout_id
         ORDER BY o.revision DESC LIMIT 1
      ) AS n ON TRUE
     WHERE s.own_day < v_next
       AND (s.kept_out IN ('test_payment', 'payout_in_the_opening')) IS NOT TRUE
     ORDER BY s.settlement_account_id, s.payout_id, s.place
  ), finished AS MATERIALIZED (
    SELECT i.settlement_account_id AS account_id, i.payout_id, i.snapshot_revision AS revision,
           i.id AS intent_id, i.accounting_date < v_next AS in_time
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.source_event = 'payout_left'
       AND i.snapshot_revision IS NOT NULL
  ), fell AS MATERIALIZED (
    SELECT n.account_id, n.source_id, pg_catalog.max(n.payment_intent_id) AS payment_intent_id,
           pg_catalog.sum(n.amount) AS amount, pg_catalog.max(n.created_at) AS ended_at,
           pg_catalog.min(n.day) FILTER (WHERE n.class = 'charge_failure') < v_next AS fallen
      FROM newest AS n
     WHERE n.class IN ('charge', 'charge_failure') AND n.source_id IS NOT NULL
     GROUP BY n.account_id, n.source_id
    HAVING pg_catalog.bool_or(n.class = 'charge_failure')
  ), tried AS MATERIALIZED (
    -- The tries of a payment that failed. Its gift is the try that stands, or stood at the
    -- end of the month. Without one, the last failure is the one to name.
    SELECT f.*, g.account_id IS NOT NULL AS again,
           pg_catalog.bool_or(NOT f.fallen) OVER (
             PARTITION BY f.account_id, f.payment_intent_id) AS stood,
           pg_catalog.row_number() OVER (
             PARTITION BY f.account_id, f.payment_intent_id, f.fallen
             ORDER BY f.ended_at DESC, f.source_id COLLATE "C") = 1 AS last
      FROM fell AS f
      LEFT JOIN (
        SELECT DISTINCT n.account_id, n.payment_intent_id
          FROM (SELECT DISTINCT o.account_id, o.payment_intent_id FROM fell AS o) AS p
          JOIN newest AS n
            ON n.account_id = p.account_id AND n.payment_intent_id = p.payment_intent_id
          LEFT JOIN fell AS x ON x.account_id = n.account_id AND x.source_id = n.source_id
         WHERE n.class = 'charge' AND x.source_id IS NULL
      ) AS g ON g.account_id = f.account_id AND g.payment_intent_id = f.payment_intent_id
  ), dispute AS MATERIALIZED (
    SELECT v.*
      FROM private.accounting_dispute_moves(p_tenant_id, v_accounts, NULL) AS v
  ), movement AS MATERIALIZED (
    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.source_id,
           n.created_at, n.class, n.day,
           COALESCE(n.payment_intent_id, t.payment_intent_id) AS payment_intent_id,
           t.amount = 0 AS undone, t.fallen AND NOT t.again AND NOT t.stood AND t.last AS last_try
      FROM newest AS n
      LEFT JOIN tried AS t
        ON t.account_id = n.account_id
       AND t.source_id = n.source_id
       AND n.class IN ('charge', 'charge_failure')
     WHERE n.since
       AND n.amount <> 0
       AND n.class NOT IN ('provider_fee', 'tax')
       AND n.day < v_next
       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshot_members AS m
          WHERE m.settlement_account_id = n.account_id
            AND m.component_id = n.id
            AND ((m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                   SELECT f.account_id, f.payout_id, f.revision FROM finished AS f
                    WHERE f.in_time)
              OR (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                   SELECT p.account_id, p.id, p.snapshot_revision FROM payout AS p
                    WHERE p.event = 'payout_left')))
  ), paid AS MATERIALIZED (
    SELECT DISTINCT p.settlement_account_id AS account_id, x.id
      FROM private.processor_payouts AS p
     CROSS JOIN LATERAL (VALUES
       (p.balance_transaction_id), (p.failure_balance_transaction_id)) AS x(id)
     WHERE p.settlement_account_id = ANY (v_accounts) AND x.id IS NOT NULL
  ), told AS MATERIALIZED (
    SELECT m.*, d.id AS donation_id, d.status, g.id AS gift_id
      FROM movement AS m
      JOIN private.settlement_accounts AS a ON a.id = m.account_id
      LEFT JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.intake_format = 'line_based'
       AND d.provider_account_ref = a.provider_account_id
       AND d.livemode = a.livemode
       AND d.stripe_payment_intent_id = m.payment_intent_id
      LEFT JOIN public.posted_gifts AS g ON g.tenant_id = d.tenant_id AND g.donation_id = d.id
  ), intake AS MATERIALIZED (
    -- The payments that Giving knows and never posted, each with the movement that stands for it.
    SELECT i.account_id, i.id, i.amount,
           CASE WHEN w.held THEN 'before_the_opening'
                WHEN i.status IN ('pending', 'processing') THEN NULL
                WHEN w.amount = 0 AND (i.status IN ('failed', 'abandoned') OR EXISTS (
                  SELECT 1 FROM public.staged_gifts AS s
                   WHERE s.tenant_id = p_tenant_id
                     AND s.donation_id = i.donation_id
                     AND s.status IN ('failed', 'refunded', 'voided'))) THEN NULL
                ELSE 'gift_not_posted' END AS problem
      FROM (
        SELECT t.account_id, t.payment_intent_id, t.donation_id, t.status,
               pg_catalog.sum(t.amount)::BIGINT AS amount,
               (pg_catalog.array_agg(t.id ORDER BY t.class <> 'charge', t.created_at,
                                     t.id COLLATE "C"))[1] AS id
          FROM told AS t
         WHERE t.donation_id IS NOT NULL AND t.gift_id IS NULL AND t.undone IS NOT TRUE
         GROUP BY t.account_id, t.payment_intent_id, t.donation_id, t.status
      ) AS i
      JOIN (
        SELECT n.account_id, n.payment_intent_id, pg_catalog.bool_or(n.held) AS held,
               pg_catalog.sum(n.amount) AS amount
          FROM newest AS n
          LEFT JOIN tried AS t
            ON t.account_id = n.account_id
           AND t.source_id = n.source_id
           AND n.class IN ('charge', 'charge_failure')
         WHERE n.payment_intent_id IS NOT NULL AND (t.amount = 0) IS NOT TRUE
         GROUP BY n.account_id, n.payment_intent_id
      ) AS w ON w.account_id = i.account_id AND w.payment_intent_id = i.payment_intent_id
  ), unknown AS MATERIALIZED (
    SELECT t.id, t.day, t.created_at, t.amount, t.currency, t.reporting_category,
           COALESCE(i.amount, t.amount) AS off,
           CASE
             WHEN t.class IN ('payout', 'payout_reversal') THEN CASE WHEN NOT EXISTS (
               SELECT 1 FROM paid AS p WHERE p.account_id = t.account_id AND p.id = t.id)
               THEN 'payout_not_read' END
             WHEN t.class IN ('advance', 'minimum_balance', 'reserve')
               AND pg_catalog.sum(t.amount) OVER (
                     PARTITION BY t.account_id, t.class, t.currency) = 0 THEN NULL
             WHEN t.class NOT IN ('charge', 'charge_failure', 'refund', 'refund_failure',
                                  'dispute', 'dispute_reversal') THEN 'movement_not_ready'
             WHEN t.undone THEN CASE WHEN t.last_try AND t.gift_id IS NOT NULL
               AND t.class = 'charge_failure' THEN 'payment_failed' END
             WHEN t.donation_id IS NULL THEN 'not_in_giving'
             WHEN t.gift_id IS NULL THEN i.problem
             WHEN t.class = 'charge' THEN NULL
             WHEN t.class = 'charge_failure' THEN 'payment_failed'
             WHEN t.class IN ('dispute', 'dispute_reversal') THEN
               CASE WHEN v.gift_dispute_id IS NULL THEN 'not_in_giving'
                    WHEN v.gift_cents = 0 THEN 'dispute_above_gift' END
             WHEN NOT EXISTS (
               SELECT 1 FROM public.posted_gift_entries AS l
                WHERE l.tenant_id = p_tenant_id
                  AND l.posted_gift_id = t.gift_id
                  AND l.entry_kind = CASE t.class WHEN 'refund' THEN 'refund_reversal'
                        ELSE 'refund_reinstatement' END
                  AND pg_catalog.split_part(l.source_key, '/', 1) = t.source_id)
               THEN 'not_in_giving'
           END AS problem
      FROM told AS t
      LEFT JOIN intake AS i ON i.account_id = t.account_id AND i.id = t.id
      LEFT JOIN dispute AS v ON v.settlement_account_id = t.account_id AND v.component_id = t.id
  ), booked AS MATERIALIZED (
    -- Every entry of the month that no payout of the month took, and every entry after it.
    SELECT i.id AS intent_id, e.id, e.entry_date, i.source_event, i.source_fact_id,
           i.posted_gift_id, i.settlement_account_id, i.component_id, i.payout_id,
           i.source_revision, l.amount, l.moved, e.entry_date >= v_next AS after,
           s.posting_intent_id IS NOT NULL AS taken
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
      LEFT JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = i.tenant_id AND s.posting_intent_id = i.id
      LEFT JOIN finished AS f ON f.intent_id = s.payout_intent_id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(f.amount)::BIGINT AS amount,
              pg_catalog.sum(f.amount) FILTER (WHERE f.amount > 0)::BIGINT AS moved
         FROM (
           SELECT pg_catalog.sum(COALESCE(o.debit_amount, -o.credit_amount)) AS amount
             FROM private.accounting_entry_lines AS o
            WHERE o.tenant_id = e.tenant_id
              AND o.entry_id = e.id
              AND o.account_role = 'processor_clearing'
            GROUP BY o.fund_id
         ) AS f
     ) AS l
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.source_event <> 'payout_arrived'
       AND e.native_preparation = p_native_preparation
       AND (e.entry_date >= v_next OR i.source_event <> 'payout_left' AND f.in_time IS NOT TRUE)
       AND (l.amount <> 0 OR l.moved > 0)
  ), payment AS MATERIALIZED (
    SELECT n.intent_id, n.source_event, n.source_fact_id, n.posted_gift_id, a.id AS account_id,
           d.stripe_payment_intent_id AS payment_intent_id, d.provider_account_ref AS ref,
           d.livemode
      FROM booked AS n
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = n.posted_gift_id
      JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
      LEFT JOIN private.settlement_accounts AS a
        ON a.tenant_id = d.tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.provider_account_id = d.provider_account_ref
       AND a.livemode = d.livemode
  ), counted AS MATERIALIZED (
    SELECT p.intent_id, n.account_id, n.id, n.amount, n.created_at, n.day, FALSE AS of_the_cost
      FROM payment AS p
      JOIN newest AS n
        ON n.account_id = p.account_id AND n.payment_intent_id = p.payment_intent_id
      LEFT JOIN tried AS t
        ON t.account_id = n.account_id AND t.source_id = n.source_id AND n.class = 'charge'
     WHERE n.class = CASE p.source_event WHEN 'gift_posted' THEN 'charge'
             WHEN 'refund' THEN 'refund' WHEN 'refund_returned' THEN 'refund_failure' END
       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
       AND (p.source_event = 'gift_posted'
         OR p.source_fact_id = private.accounting_refund_fact_id(
              p.posted_gift_id, n.source_id, CASE p.source_event WHEN 'refund'
                THEN 'refund_reversal' ELSE 'refund_reinstatement' END))
    UNION ALL
    SELECT i.id, n.account_id, n.id, n.amount, n.created_at, n.day, FALSE
      FROM dispute AS v
     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
      JOIN newest AS n ON n.account_id = v.settlement_account_id AND n.id = v.component_id
    UNION ALL
    SELECT b.intent_id, n.account_id, n.id, b.amount, NULL, n.day, TRUE
      FROM booked AS b
      JOIN newest AS n ON n.account_id = b.settlement_account_id AND n.id = b.component_id
    UNION ALL
    SELECT b.intent_id, n.account_id, n.id, n.amount, n.created_at, n.day, FALSE
      FROM booked AS b
     CROSS JOIN LATERAL (
       SELECT CASE b.source_event WHEN 'payout_left' THEN p.balance_transaction_id
                ELSE p.failure_balance_transaction_id END AS id
         FROM private.processor_payouts AS p
        WHERE p.settlement_account_id = b.settlement_account_id AND p.payout_id = b.payout_id
        ORDER BY p.revision DESC LIMIT 1
     ) AS f
      JOIN newest AS n ON n.account_id = b.settlement_account_id AND n.id = f.id
  ), entry AS MATERIALIZED (
    SELECT o.*
      FROM (
        SELECT b.intent_id, b.id, b.entry_date, b.source_event, v.intent_id IS NOT NULL AS disputed,
               (pg_catalog.sum(b.amount) OVER side)::BIGINT AS amount,
               (pg_catalog.sum(b.moved) OVER side)::BIGINT AS moved,
               pg_catalog.row_number() OVER (side ORDER BY b.source_revision DESC) AS place
          FROM booked AS b
          LEFT JOIN (
            SELECT i.id AS intent_id, d.gift_dispute_id, d.taken, d.turn
              FROM dispute AS d
             CROSS JOIN LATERAL pg_catalog.unnest(d.posting_intent_ids) AS i(id)
          ) AS v ON v.intent_id = b.intent_id
         WHERE NOT b.after AND NOT b.taken
        WINDOW side AS (
          PARTITION BY COALESCE(v.gift_dispute_id, b.intent_id), v.taken, v.turn)
      ) AS o
     WHERE o.place = 1
  ), left_over AS MATERIALIZED (
    SELECT e.*, CASE
             WHEN c.intent_id IS NULL THEN 'not_at_the_processor'
             WHEN NOT c.agrees THEN 'amount_differs'
             ELSE 'left_behind'
           END AS problem, e.amount - c.amount AS difference
      FROM entry AS e
      LEFT JOIN (
        SELECT o.intent_id,
               -- What a loss leaves after a payout took the withdrawal is all left behind.
               pg_catalog.bool_or(o.agrees OR (o.disputed AND o.over)) AS agrees,
               (pg_catalog.array_agg(o.amount ORDER BY o.created_at DESC, o.id))[1] AS amount,
               pg_catalog.bool_or(o.over) AS over
          FROM (
            SELECT c.*, c.amount = n.amount AS agrees, n.disputed,
                   NOT c.of_the_cost AND EXISTS (
                     SELECT 1 FROM private.settlement_snapshot_members AS m
                      WHERE m.settlement_account_id = c.account_id
                        AND m.component_id = c.id
                        AND (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                          SELECT f.account_id, f.payout_id, f.revision FROM finished AS f)) AS over
              FROM counted AS c
              JOIN entry AS n ON n.intent_id = c.intent_id
            OFFSET 0
          ) AS o
         GROUP BY o.intent_id
      ) AS c ON c.intent_id = e.intent_id
     WHERE (c.agrees AND NOT c.over) IS NOT TRUE
       -- Its account is named, or the failure of its payment.
       AND NOT (c.intent_id IS NULL AND EXISTS (
         SELECT 1 FROM payment AS p
          WHERE p.intent_id = e.intent_id
            AND (EXISTS (
                   SELECT 1 FROM behind AS b WHERE b.ref = p.ref AND b.livemode = p.livemode)
              OR p.source_event = 'gift_posted' AND EXISTS (
                   SELECT 1 FROM tried AS t
                    WHERE t.account_id = p.account_id
                      AND t.payment_intent_id = p.payment_intent_id))))
  ), finding AS MATERIALIZED (
    SELECT 1 AS rank, 'provider_account' AS kind, b.ref AS id,
           (b.known_until AT TIME ZONE v_zone)::DATE AS day, NULL::TIMESTAMPTZ AS moment,
           NULL::BIGINT AS amount, NULL::TEXT AS currency, NULL::TEXT AS what,
           CASE WHEN b.disconnected THEN 'disconnected' ELSE 'not_read' END AS state,
           NULL::BIGINT AS difference, NULL::BIGINT AS off, NULL::UUID AS account_id,
           NULL::INTEGER AS revision, NULL::BIGINT AS booked
      FROM behind AS b
    UNION ALL
    SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.amount, 'usd', h.role,
           CASE WHEN h.unread THEN 'opening_not_read' ELSE 'opening_differs' END,
           CASE WHEN NOT h.unread THEN h.amount - h.counted END,
           CASE WHEN NOT h.unread THEN h.amount - h.counted END, NULL, NULL, NULL
      FROM held AS h
     WHERE CASE WHEN h.unread THEN h.amount <> 0 AND NOT EXISTS (SELECT 1 FROM behind)
             ELSE h.amount <> h.counted END
    UNION ALL
    SELECT 3, 'payout', p.id, p.own_day, NULL, p.amount, p.currency, p.event, p.kept_out,
           x.difference, x.difference, p.account_id, NULL, NULL
      FROM payout AS p
     CROSS JOIN LATERAL (
       SELECT CASE WHEN p.event = 'payout_left' AND p.listed <> p.amount THEN (
                SELECT CASE WHEN s.state = 'differs' THEN p.amount - p.listed END
                  FROM private.settlement_exact_snapshot(p.account_id, p.id) AS s) END AS difference
       OFFSET 0
     ) AS x
    UNION ALL
    SELECT 4, 'processor_cost', c.component_id, c.happened_on, c.happened_at, NULL, NULL, NULL,
           c.kept_out, NULL, NULL, c.settlement_account_id, c.revision, c.booked
      FROM private.accounting_costs_open(
        p_tenant_id, p_legal_entity_id, v_opening, NULL, NULL) AS c
     WHERE c.happened_on < v_next
       AND (c.kept_out IN ('test_payment', 'cost_in_the_opening')) IS NOT TRUE
    UNION ALL
    SELECT 5, 'provider_movement', u.id, u.day, u.created_at, u.amount, u.currency,
           u.reporting_category, u.problem, NULL, u.off, NULL, NULL, NULL
      FROM unknown AS u
     WHERE u.problem IS NOT NULL
    UNION ALL
    SELECT 6, 'entry', l.id::TEXT, l.entry_date, NULL, x.amount, 'usd', l.source_event,
           l.problem, CASE WHEN l.problem = 'amount_differs' THEN l.difference END,
           CASE WHEN l.problem = 'amount_differs' THEN l.difference ELSE x.amount END,
           NULL, NULL, NULL
      FROM left_over AS l
     -- Two Funds can stand against each other and add up to nothing.
     CROSS JOIN LATERAL (
       SELECT CASE WHEN l.amount <> 0 THEN l.amount ELSE l.moved END AS amount) AS x
  ), fund AS MATERIALIZED (
    -- Gifts identify the processor through the donation. Fees and payouts name it directly.
    -- With only one account the opening belongs to it too, and no lookup is needed.
    SELECT CASE WHEN pg_catalog.cardinality(v_accounts) = 1 THEN v_accounts[1]
                ELSE COALESCE(i.settlement_account_id, a.id) END AS account_id,
           l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS amount
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      LEFT JOIN private.accounting_posting_intents AS i
        ON pg_catalog.cardinality(v_accounts) > 1
       AND i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = i.tenant_id AND g.id = i.posted_gift_id
      LEFT JOIN public.donations AS d
        ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
      LEFT JOIN private.settlement_accounts AS a
        ON a.tenant_id = d.tenant_id AND a.legal_entity_id = p_legal_entity_id
       AND a.provider_account_id = d.provider_account_ref AND a.livemode = d.livemode
     WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation AND e.entry_date < v_next
       AND l.account_role = 'processor_clearing'
     GROUP BY 1, l.fund_id
  ), found AS MATERIALIZED (
    SELECT f.* FROM finding AS f
    UNION ALL
    SELECT 7, 'balance', p_legal_entity_id::TEXT, v_next - 1, NULL, b.books, 'usd',
           'processor_clearing', 'balance_differs', b.difference, b.difference, NULL, NULL, NULL
      FROM (
        SELECT e.amount AS books,
               e.amount - h.amount + e.later - e.sooner + m.unbooked - m.amount AS difference
          FROM held AS h
         CROSS JOIN LATERAL (
           SELECT (SELECT COALESCE(pg_catalog.sum(f.amount), 0) FROM fund AS f)::BIGINT AS amount,
                  COALESCE(pg_catalog.sum(o.amount) FILTER (
                    WHERE o.after AND c.day < v_next), 0)::BIGINT AS later,
                  COALESCE(pg_catalog.sum(o.amount) FILTER (
                    WHERE NOT o.after AND c.day >= v_next), 0)::BIGINT AS sooner
             FROM booked AS o
             JOIN counted AS c ON c.intent_id = o.intent_id
         ) AS e
         CROSS JOIN LATERAL (
           SELECT (SELECT COALESCE(pg_catalog.sum(n.net), 0) FROM newest AS n
                    WHERE n.since AND n.day < v_next AND n.currency = 'usd')::BIGINT AS amount,
                  (SELECT COALESCE(pg_catalog.sum(o.amount), 0)
                     FROM movement AS o
                     LEFT JOIN counted AS c
                       ON c.account_id = o.account_id AND c.id = o.id AND NOT c.of_the_cost
                    WHERE c.id IS NULL
                      AND o.currency = 'usd'
                      AND o.class NOT IN ('payout', 'payout_reversal'))::BIGINT AS unbooked
         ) AS m
         WHERE h.role = 'processor_clearing'
       ) AS b
     WHERE NOT EXISTS (SELECT 1 FROM finding) AND b.difference <> 0
    UNION ALL
    SELECT 7, 'balance', COALESCE(f.account_id, p_legal_entity_id)::TEXT, v_next - 1, NULL,
           0, 'usd', 'processor_clearing', 'balance_differs', pg_catalog.sum(f.amount)
             FILTER (WHERE f.amount > 0), pg_catalog.sum(f.amount) FILTER (WHERE f.amount > 0),
           NULL, NULL, NULL
      FROM fund AS f
     WHERE NOT EXISTS (SELECT 1 FROM finding)
     GROUP BY f.account_id
    HAVING pg_catalog.sum(f.amount) = 0 AND pg_catalog.max(f.amount) > 0
  ), shown AS MATERIALIZED (
    SELECT f.*, pg_catalog.row_number() OVER (
             ORDER BY f.rank, f.day, f.moment, f.id COLLATE "C", f.what) AS place
      FROM found AS f
     ORDER BY place
     LIMIT 20
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         CASE WHEN pg_catalog.bool_and(f.currency = 'usd') FILTER (WHERE f.off IS NOT NULL)
           THEN pg_catalog.sum(pg_catalog.abs(f.off)) END,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'kind', s.kind, 'id', s.id, 'date', s.day, 'amount', s.amount,
                      'currency', s.currency, 'what', s.what, 'state', s.state,
                      'difference', s.difference)
                    || CASE
                      WHEN s.kind = 'processor_cost' THEN (
                        SELECT pg_catalog.jsonb_build_object(
                                 'amount', CASE WHEN o.state IN ('cost', 'no_cost')
                                   THEN COALESCE(o.cost_minor, 0) - s.booked END,
                                 'currency', o.currency, 'state', COALESCE(s.state, o.state))
                          FROM private.settlement_costs_at(
                            p_tenant_id, s.account_id, ARRAY[s.id], ARRAY[s.revision]) AS o)
                      WHEN s.kind = 'payout' AND s.what = 'payout_left' AND s.state IS NULL THEN (
                        SELECT pg_catalog.jsonb_build_object('state', o.state)
                          FROM private.settlement_exact_snapshot(s.account_id, s.id) AS o)
                      ELSE '{}'::JSONB END
                    ORDER BY s.place)
             FROM shown AS s), '[]'::JSONB)
    INTO state, v_count, amount, items
    FROM found AS f;
END;
$$;

ALTER FUNCTION private.close_payouts(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_payouts(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_payouts(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_payouts(UUID, UUID, BIGINT, DATE) IS
  'What of the payment processor, up to the end of a month, the books don''t hold or hold differently: accounts that aren''t read so far, the opening, payouts, costs, movements nobody knows, entries whose money the processor doesn''t have, and the two totals. amount is what doesn''t add up (AL-3702).';

COMMIT;
